-- Queue services and numbers (docs/feature-specs/queue-services.md), part B of the patient flow of 18 Dec 2026.
-- 1. A clinic's list of services (Consultation, Lab, Pharmacy, Imaging) with a letter each; Settings turns them on/off.
-- 2. Each visit belongs to one service and gets that service's number of the day at its site: C-001, L-001, P-001…
--    The counters start again each day; two services each have a number 1. Visits made before keep their old number.
-- 3. A walk-in for Lab, Pharmacy or Imaging goes straight to that service's list (no Booked card, no consultation fee);
--    Pharmacy and Imaging have a simple list with Done. The lab's list is its worklist ("waiting for tests").

-- ---------------------------------------------------------------------------
-- 1. The clinic's services
-- ---------------------------------------------------------------------------
alter table public.organizations add column queue_services jsonb not null default
  '[{"service": "consultation", "prefix": "C", "enabled": true}, {"service": "lab", "prefix": "L", "enabled": true},
    {"service": "pharmacy", "prefix": "P", "enabled": true}, {"service": "imaging", "prefix": "I", "enabled": true}]'::jsonb;

create function private.service_prefix(p_organization_id uuid, p_service text) returns text
language sql stable set search_path = '' as $$
  select coalesce(
    (select e ->> 'prefix' from public.organizations o, jsonb_array_elements(o.queue_services) e
      where o.id = p_organization_id and e ->> 'service' = p_service limit 1),
    case p_service when 'consultation' then 'C' when 'lab' then 'L' when 'pharmacy' then 'P' else 'I' end);
$$;

create function private.service_enabled(p_organization_id uuid, p_service text) returns boolean
language sql stable set search_path = '' as $$
  select coalesce(
    (select (e ->> 'enabled')::boolean from public.organizations o, jsonb_array_elements(o.queue_services) e
      where o.id = p_organization_id and e ->> 'service' = p_service limit 1), false);
$$;

-- Settings: the four services in this order, each with 1 to 3 capital letters (all different); Consultation stays on.
create function public.set_queue_services(
  p_organization_id uuid, p_row_version integer, p_services jsonb, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'version', p_row_version, 'services', p_services);
  v_existing jsonb;
  v_org public.organizations;
  v_clean jsonb;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('set_queue_services', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'clinic.settings.manage');
  if p_services is null or jsonb_typeof(p_services) <> 'array' then raise exception 'INVALID_REQUEST'; end if;
  select jsonb_agg(jsonb_build_object('service', s.service, 'prefix', upper(btrim(e ->> 'prefix')),
           'enabled', s.service = 'consultation' or coalesce((e ->> 'enabled')::boolean, false)) order by s.n)
    into v_clean
    from unnest(array['consultation', 'lab', 'pharmacy', 'imaging']) with ordinality s(service, n)
    left join lateral (select x from jsonb_array_elements(p_services) x where x ->> 'service' = s.service limit 1) j(e) on true;
  if jsonb_array_length(p_services) <> 4
     or exists (select 1 from jsonb_array_elements(v_clean) c where coalesce(c ->> 'prefix', '') !~ '^[A-Z]{1,3}$')
     or (select count(distinct c ->> 'prefix') from jsonb_array_elements(v_clean) c) <> 4 then
    raise exception 'INVALID_SERVICES';
  end if;
  select * into v_org from public.organizations o where o.id = p_organization_id for update;
  if v_org.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_org.queue_services is distinct from v_clean then
    update public.organizations o set queue_services = v_clean, row_version = o.row_version + 1
      where o.id = p_organization_id returning * into v_org;
    perform private.write_audit(p_organization_id, null, 'clinic.queue_services', 'organization', p_organization_id,
      jsonb_build_object('services', v_clean));
  end if;
  v_response := jsonb_build_object('queue_services', v_org.queue_services, 'row_version', v_org.row_version);
  perform private.idempotency_store('set_queue_services', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 2. A service and a number for every visit
-- ---------------------------------------------------------------------------
alter table private.number_sequences drop constraint number_sequences_kind_check;
alter table private.number_sequences add constraint number_sequences_kind_check
  check (kind in ('patient', 'invoice', 'receipt', 'visit_ticket', 'lab_order', 'specimen', 'expense', 'supplier_bill',
                  'purchase_order', 'goods_receipt', 'service_ticket'));

alter table public.visits drop constraint visits_visit_type_check;
alter table public.visits add constraint visits_visit_type_check
  check (visit_type in ('consultation', 'follow_up', 'emergency', 'lab_only', 'procedure', 'pharmacy_only', 'imaging_only'));
alter table public.visits drop constraint visits_waiting_for_check;
alter table public.visits add constraint visits_waiting_for_check
  check (waiting_for in ('triage', 'doctor', 'lab', 'pharmacy', 'imaging'));

alter table public.visits
  add column service text check (service in ('consultation', 'lab', 'pharmacy', 'imaging')),
  add column service_prefix text check (service_prefix ~ '^[A-Z]{1,3}$'),
  add column service_number integer check (service_number > 0),
  add constraint visits_service_number_pair check ((service_prefix is null) = (service_number is null));
-- Data: the service of the visits made before. They keep their old number (no service number).
update public.visits v set service = case when v.visit_type = 'lab_only' then 'lab' else 'consultation' end;
alter table public.visits alter column service set not null;
create unique index visits_service_number on public.visits (facility_id, ticket_date, service, service_number)
  where service_number is not null;

-- Every new visit, whoever makes it (reception, the lab's walk-in, an appointment): its service from its type, and the
-- service's next number of the day at the site (the callers lock the site row, so numbers follow arrival order).
create function private.visits_service_number() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.service := coalesce(new.service, case new.visit_type when 'lab_only' then 'lab' when 'pharmacy_only' then 'pharmacy'
                                                           when 'imaging_only' then 'imaging' else 'consultation' end);
  new.service_prefix := private.service_prefix(new.organization_id, new.service);
  new.service_number := private.next_number(new.organization_id, new.facility_id, 'service_ticket',
                                            new.ticket_date::text || ':' || new.service);
  return new;
end $$;
create trigger visits_service_number before insert on public.visits
  for each row execute function private.visits_service_number();

-- "C-007"; null for visits made before the services.
create function private.service_label(p_visit public.visits) returns text
language sql immutable set search_path = '' as $$
  select case when p_visit.service_number is null then null
              else p_visit.service_prefix || '-' || lpad(p_visit.service_number::text, 3, '0') end;
$$;

-- ---------------------------------------------------------------------------
-- 3. One status for a visit (replaced from 20270221000001): Lab, Pharmacy and Imaging walk-ins wait "after the
--    doctor" (as lab-only visits did); + service and service_label; no "set the fee" for pharmacy or imaging.
-- ---------------------------------------------------------------------------
create or replace function private.visit_flow(p_visit public.visits) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_lab uuid;
  v_rx uuid;
  v_due boolean;
  v_today date;
  v_pay jsonb;
  v_journey text;
begin
  select o.id into v_lab from public.lab_orders o
    where o.visit_id = p_visit.id
      and exists (select 1 from public.lab_order_items it where it.order_id = o.id
                    and it.status in ('requested', 'collected', 'resulted'))
    order by o.created_at limit 1;
  select n.id into v_rx from public.clinical_notes n
    join public.clinical_note_versions cv on cv.note_id = n.id and cv.version = n.current_version
    where n.visit_id = p_visit.id and n.kind = 'consultation' and n.current_version > 0
      and jsonb_array_length(coalesce(cv.content -> 'prescriptions', '[]'::jsonb)) > 0
      and private.rx_dispensing_json(n.id) ->> 'state' <> 'done'
    order by cv.signed_at limit 1;
  v_due := exists (select 1 from public.invoices i where i.visit_id = p_visit.id and i.total_minor > i.paid_minor
                     and i.status <> 'void');
  v_pay := private.visit_payment(p_visit);
  if p_visit.status = 'clinically_closed' and p_visit.left_queue_at is null then
    v_today := (now() at time zone private.site_timezone(p_visit.organization_id, p_visit.facility_id))::date;
  end if;
  v_journey := case
    when p_visit.status = 'cancelled' then 'cancelled'
    when p_visit.waiting_for in ('lab', 'pharmacy', 'imaging') and p_visit.status in ('checked_in', 'in_care') then 'after_doctor'
    when p_visit.status = 'checked_in' then case when p_visit.waiting_for = 'doctor' then 'waiting_doctor' else 'waiting_nurse' end
    when p_visit.status = 'in_care' then 'being_seen'
    when p_visit.left_queue_at is null
         and (p_visit.ticket_date >= v_today or v_lab is not null or v_rx is not null or v_due) then 'after_doctor'
    else 'done' end;
  return jsonb_build_object('journey', v_journey, 'lab_order_id', v_lab, 'rx_note_id', v_rx, 'to_pay', v_due,
    'pay_tag', v_pay ->> 'pay_tag', 'due_minor', (v_pay ->> 'due_minor')::bigint,
    'invoiced_minor', (v_pay ->> 'invoiced_minor')::bigint, 'payer_kind', v_pay ->> 'payer_kind',
    'currency', v_pay ->> 'currency',
    'fee_missing', (v_pay ->> 'fee_missing')::boolean and p_visit.visit_type not in ('pharmacy_only', 'imaging_only'),
    'has_vitals', private.has_vitals(p_visit.id), 'payment_required', private.payment_required(p_visit),
    'service', p_visit.service, 'service_label', private.service_label(p_visit),
    'vitals_at', (select max(s.recorded_at) from public.vital_signs s where s.visit_id = p_visit.id and s.struck_at is null));
end $$;

-- ---------------------------------------------------------------------------
-- 4. No consultation bill for a pharmacy or imaging walk-in (replaced from 20270214000001)
-- ---------------------------------------------------------------------------
create or replace function private.bill_visit_at_check_in() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_service public.services;
  v_price public.service_prices;
  v_currency text;
  v_invoice uuid;
begin
  if new.visit_type in ('lab_only', 'pharmacy_only', 'imaging_only') or not private.billing_in_use(new.organization_id) then return null; end if;
  select o.default_currency into v_currency from public.organizations o where o.id = new.organization_id;
  select s.* into v_service from public.visit_type_services m
    join public.services s on s.organization_id = m.organization_id and s.id = m.service_id
    where m.organization_id = new.organization_id and m.visit_type = new.visit_type and s.archived_at is null;
  if found then
    v_price := private.current_price(v_service.id);
    if v_price.id is null or v_price.currency <> v_currency then v_service := null; end if;
  end if;

  insert into public.invoices (organization_id, facility_id, visit_id, patient_id, currency, created_by)
    values (new.organization_id, new.facility_id, new.id, new.patient_id, v_currency, new.created_by)
    returning id into v_invoice;
  perform private.write_audit(new.organization_id, new.facility_id, 'invoice.create', 'invoice', v_invoice,
    jsonb_build_object('visit_ticket', new.ticket_number, 'source', 'check_in'));
  if v_service.id is null then return null; end if;

  insert into public.invoice_items (organization_id, invoice_id, service_id, description, unit_price_minor, quantity,
      line_total_minor, added_by)
    values (new.organization_id, v_invoice, v_service.id, v_service.name, v_price.amount_minor, 1, v_price.amount_minor,
            new.created_by);
  update public.invoices i set total_minor = v_price.amount_minor, updated_at = now(), row_version = i.row_version + 1
    where i.id = v_invoice;
  perform private.write_audit(new.organization_id, new.facility_id, 'invoice.item_add', 'invoice', v_invoice,
    jsonb_build_object('category', v_service.category, 'quantity', 1, 'line_total_minor', v_price.amount_minor,
                       'source', 'check_in'));
  return null;
end $$;

-- ---------------------------------------------------------------------------
-- 5. The board (replaced from 20270219000001): only visits for the doctor; + the clinic's services that are on.
-- ---------------------------------------------------------------------------
create or replace function public.reception_board(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_tz text;
  v_today date;
  v_currency text;
  v_walk_in_fee bigint;
begin
  perform private.require_user();
  if not private.can_work_board(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  perform private.require_site_member(p_organization_id, p_facility_id);
  v_tz := private.site_timezone(p_organization_id, p_facility_id);
  v_today := (now() at time zone v_tz)::date;
  select o.default_currency into v_currency from public.organizations o where o.id = p_organization_id;
  v_walk_in_fee := private.visit_type_fee(p_organization_id, 'consultation');
  return jsonb_build_object(
    'today', v_today, 'timezone', v_tz, 'currency', v_currency,
    'closes_at', (select o ->> 'end' from public.facilities f, jsonb_array_elements(coalesce(f.opening_hours, '[]'::jsonb)) o
                  where f.id = p_facility_id and (o ->> 'day')::int = extract(isodow from v_today)::int limit 1),
    'walk_in_pay_first', private.pay_first(p_organization_id, v_walk_in_fee),
    'services', (select coalesce(jsonb_agg(e), '[]'::jsonb) from public.organizations o, jsonb_array_elements(o.queue_services) e
                 where o.id = p_organization_id and (e ->> 'enabled')::boolean),
    'booked', coalesce((
      select jsonb_agg(x.j order by x.at, x.id) from (
        select a.starts_at as at, a.id, jsonb_build_object(
                 'appointment_id', a.id, 'walk_in_id', null, 'row_version', a.row_version, 'starts_at', a.starts_at,
                 'appointment_type', a.appointment_type, 'membership_id', a.membership_id, 'doctor_name', pr.full_name,
                 'patient_id', p.id, 'patient_number', p.patient_number, 'family_name', p.family_name,
                 'given_names', p.given_names, 'sex', p.sex, 'date_of_birth', p.date_of_birth,
                 'dob_is_estimated', p.dob_is_estimated,
                 'incomplete', coalesce(btrim(p.address_text), '') = '',
                 'pay_choice', a.pay_choice, 'payer_kind', a.payer_kind, 'payer_name', a.payer_name,
                 'payer_due_on', a.payer_due_on, 'prepaid_minor', private.appointment_prepaid(a.id),
                 'credit_minor', private.patient_credit(p_organization_id, p.id),
                 'fee_minor', coalesce(fee.minor, 0), 'pay_first', private.pay_first(p_organization_id, fee.minor),
                 'already_in', exists (select 1 from public.visits v2 where v2.patient_id = p.id
                                         and v2.status in ('checked_in', 'in_care'))) as j
        from public.appointments a
        join public.patients p on p.organization_id = a.organization_id and p.id = a.patient_id
        left join public.memberships m on m.organization_id = a.organization_id and m.id = a.membership_id
        left join public.profiles pr on pr.id = m.user_id
        cross join lateral (select private.visit_type_fee(p_organization_id, a.appointment_type) as minor) fee
        where a.organization_id = p_organization_id and a.facility_id = p_facility_id and a.status = 'booked'
          and (a.starts_at at time zone v_tz)::date = v_today
        union all
        select c.created_at as at, c.id, jsonb_build_object(
                 'appointment_id', null, 'walk_in_id', c.id, 'row_version', c.row_version, 'starts_at', c.created_at,
                 'appointment_type', 'consultation', 'membership_id', null, 'doctor_name', null,
                 'patient_id', p.id, 'patient_number', p.patient_number, 'family_name', p.family_name,
                 'given_names', p.given_names, 'sex', p.sex, 'date_of_birth', p.date_of_birth,
                 'dob_is_estimated', p.dob_is_estimated,
                 'incomplete', coalesce(btrim(p.address_text), '') = '',
                 'pay_choice', null, 'prepaid_minor', 0, 'credit_minor', private.patient_credit(p_organization_id, p.id),
                 'fee_minor', coalesce(v_walk_in_fee, 0), 'pay_first', private.pay_first(p_organization_id, v_walk_in_fee),
                 'already_in', exists (select 1 from public.visits v2 where v2.patient_id = p.id
                                         and v2.status in ('checked_in', 'in_care'))) as j
        from public.walk_in_cards c
        join public.patients p on p.organization_id = c.organization_id and p.id = c.patient_id
        where c.organization_id = p_organization_id and c.facility_id = p_facility_id and c.card_date = v_today
          and c.visit_id is null and c.removed_at is null) x), '[]'::jsonb),
    'visits', coalesce((
      select jsonb_agg(x.j order by x.urgent desc, x.line nulls last, x.checked_in_at, x.ticket) from (
        select v.priority = 'urgent' as urgent, v.line_number as line, v.checked_in_at, v.ticket_number as ticket,
               jsonb_build_object(
                 'visit_id', v.id, 'row_version', v.row_version, 'ticket_number', v.ticket_number,
                 'line_number', v.line_number, 'pay_choice', v.pay_choice,
                 'visit_type', v.visit_type, 'priority', v.priority, 'status', v.status, 'waiting_for', v.waiting_for,
                 'checked_in_at', v.checked_in_at, 'called_at', v.called_at, 'closed_at', v.closed_at,
                 'column', case when v.status = 'checked_in' then 'waiting'
                                when v.status = 'in_care' then 'with_doctor' else 'after' end,
                 'after_lab', v.after_lab, 'after_pharmacy', v.after_pharmacy,
                 'patient_id', p.id, 'patient_number', p.patient_number, 'family_name', p.family_name,
                 'given_names', p.given_names, 'sex', p.sex, 'date_of_birth', p.date_of_birth,
                 'dob_is_estimated', p.dob_is_estimated,
                 'assigned_membership_id', v.assigned_membership_id, 'assigned_name', ap.full_name,
                 'with_name', wp.full_name, 'department_id', v.department_id,
                 'department_name', (select d.name from public.departments d where d.id = v.department_id),
                 'appointment_id', v.appointment_id,
                 'appointment_at', (select a.starts_at from public.appointments a where a.id = v.appointment_id))
               || (private.visit_flow(v) - 'journey' - 'to_pay') as j
        from public.visits v
        join public.patients p on p.organization_id = v.organization_id and p.id = v.patient_id
        left join public.memberships am on am.organization_id = v.organization_id and am.id = v.assigned_membership_id
        left join public.profiles ap on ap.id = am.user_id
        left join public.memberships wm on wm.organization_id = v.organization_id and wm.id = v.with_membership_id
        left join public.profiles wp on wp.id = wm.user_id
        where v.organization_id = p_organization_id and v.facility_id = p_facility_id and v.ticket_date = v_today
          and ((v.status in ('checked_in', 'in_care') and v.waiting_for in ('triage', 'doctor'))
               or (v.status = 'clinically_closed' and v.outcome is distinct from 'left_open'
                   and (v.left_queue_at is null or private.visit_payment(v) ->> 'pay_tag' = 'to_pay')))) x),
      '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------------
-- 6. The lab's worklist (replaced from 20270210000001): its "waiting for tests" rows carry the L-number.
-- ---------------------------------------------------------------------------
create or replace function public.list_lab_worklist(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_tz text;
  v_orders jsonb;
  v_waiting jsonb;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'lab.worklist.read');
  perform private.require_site_member(p_organization_id, p_facility_id);
  select f.timezone into v_tz from public.facilities f where f.id = p_facility_id;
  select coalesce(jsonb_agg(x.j order by x.urgent desc, x.created_at), '[]'::jsonb) into v_orders from (
    select o.urgent, o.created_at, private.lab_order_json(o.id) || private.lab_patient_json(o.patient_id) as j
    from public.lab_orders o
    where o.organization_id = p_organization_id and o.facility_id = p_facility_id
      and (exists (select 1 from public.lab_order_items it where it.order_id = o.id
                   and it.status in ('requested', 'collected', 'resulted'))
           or (private.lab_order_stage(o.id) = 'done'
               and (o.delivered_at is null or (o.delivered_at at time zone v_tz)::date = (now() at time zone v_tz)::date)))
  ) x;
  select coalesce(jsonb_agg(jsonb_build_object('visit_id', v.id, 'ticket_number', v.ticket_number, 'checked_in_at', v.checked_in_at,
           'priority', v.priority, 'service_label', private.service_label(v)) || private.lab_patient_json(v.patient_id) order by v.checked_in_at), '[]'::jsonb) into v_waiting
  from public.visits v
  where v.organization_id = p_organization_id and v.facility_id = p_facility_id and v.visit_type = 'lab_only'
    and v.status in ('checked_in', 'in_care')
    and not exists (select 1 from public.lab_orders o where o.visit_id = v.id);
  perform private.write_audit(p_organization_id, p_facility_id, 'lab.worklist_open', 'facility', p_facility_id,
    jsonb_build_object('orders', jsonb_array_length(v_orders), 'waiting', jsonb_array_length(v_waiting)));
  return jsonb_build_object('orders', v_orders, 'waiting', v_waiting,
    'counts', jsonb_build_object(
      'to_sample', (select count(*) from jsonb_array_elements(v_orders) e where e ->> 'stage' = 'to_sample'),
      'in_progress', (select count(*) from jsonb_array_elements(v_orders) e where e ->> 'stage' = 'in_progress'),
      'to_validate', (select count(*) from jsonb_array_elements(v_orders) e where e ->> 'stage' = 'to_validate'),
      'done', (select count(*) from jsonb_array_elements(v_orders) e where e ->> 'stage' = 'done')));
end $$;

-- ---------------------------------------------------------------------------
-- 7. A walk-in for Lab, Pharmacy or Imaging: the visit at once, with that service's number. Anyone at the desk; the
--    lab (lab.walk_in) for Lab and the pharmacy (pharmacy.dispense) for Pharmacy too. Consultation walk-ins keep their
--    Booked card (the payment choice at Check in).
-- ---------------------------------------------------------------------------
create function public.check_in_service(
  p_organization_id uuid, p_facility_id uuid, p_patient_id uuid, p_service text, p_urgent boolean, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id, 'patient', p_patient_id,
                       'service', p_service, 'urgent', p_urgent);
  v_existing jsonb;
  v_tz text;
  v_date date;
  v_patient public.patients;
  v_visit public.visits;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('check_in_service', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not (private.can_arrive(p_organization_id) or app.has_permission(p_organization_id, 'lab.walk_in')
          or app.has_permission(p_organization_id, 'pharmacy.dispense')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  if p_service is null or p_service not in ('lab', 'pharmacy', 'imaging') then raise exception 'INVALID_REQUEST'; end if;
  if not (private.can_arrive(p_organization_id)
          or (p_service = 'lab' and app.has_permission(p_organization_id, 'lab.walk_in'))
          or (p_service = 'pharmacy' and app.has_permission(p_organization_id, 'pharmacy.dispense'))) then
    raise exception 'PERMISSION_DENIED';
  end if;
  perform private.require_site_member(p_organization_id, p_facility_id);
  if not private.service_enabled(p_organization_id, p_service) then raise exception 'SERVICE_OFF'; end if;
  select f.timezone into v_tz from public.facilities f
    where f.organization_id = p_organization_id and f.id = p_facility_id and f.archived_at is null
    for update;  -- one arrival at a time per site, so numbers follow arrival order
  if not found then raise exception 'NOT_FOUND'; end if;
  select * into v_patient from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_patient.status = 'merged' then raise exception 'PATIENT_MERGED'; end if;
  if exists (select 1 from public.visits v where v.patient_id = p_patient_id and v.status in ('checked_in', 'in_care')) then
    raise exception 'ALREADY_CHECKED_IN';
  end if;
  v_date := (now() at time zone v_tz)::date;
  begin
    insert into public.visits (organization_id, facility_id, patient_id, ticket_number, ticket_date, visit_type, priority,
        waiting_for, service, created_by)
      values (p_organization_id, p_facility_id, p_patient_id,
        private.next_number(p_organization_id, p_facility_id, 'visit_ticket', v_date::text), v_date,
        p_service || '_only', case when coalesce(p_urgent, false) then 'urgent' else 'normal' end, p_service, p_service, v_user)
      returning * into v_visit;
  exception when unique_violation then
    raise exception 'ALREADY_CHECKED_IN';
  end;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (p_organization_id, p_facility_id, v_visit.id, 'checked_in', v_user,
            jsonb_build_object('priority', v_visit.priority, 'waiting_for', p_service));
  perform private.write_audit(p_organization_id, p_facility_id, 'visit.check_in', 'visit', v_visit.id,
    jsonb_build_object('patient_number', v_patient.patient_number, 'ticket', v_visit.ticket_number,
                       'visit_type', v_visit.visit_type, 'priority', v_visit.priority, 'service', p_service,
                       'number', private.service_label(v_visit)));
  v_response := private.visit_json(v_visit) || jsonb_build_object('service', v_visit.service,
    'service_label', private.service_label(v_visit));
  perform private.idempotency_store('check_in_service', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 8. Today's Lab, Pharmacy and Imaging lists at a site: who waits, with their number. The lab's rows say whether tests
--    were asked for (then they are on the lab's worklist too).
-- ---------------------------------------------------------------------------
create function public.service_queue(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_today date;
begin
  perform private.require_user();
  if not private.can_work_board(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  perform private.require_site_member(p_organization_id, p_facility_id);
  v_today := (now() at time zone private.site_timezone(p_organization_id, p_facility_id))::date;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'visit_id', v.id, 'row_version', v.row_version, 'service', v.service,
             'service_label', private.service_label(v), 'ticket_number', v.ticket_number, 'priority', v.priority,
             'checked_in_at', v.checked_in_at,
             'has_tests', exists (select 1 from public.lab_orders o where o.visit_id = v.id),
             'patient_id', p.id, 'patient_number', p.patient_number, 'family_name', p.family_name,
             'given_names', p.given_names, 'sex', p.sex, 'date_of_birth', p.date_of_birth,
             'dob_is_estimated', p.dob_is_estimated)
           order by v.priority = 'urgent' desc, v.checked_in_at, v.id)
    from public.visits v
    join public.patients p on p.organization_id = v.organization_id and p.id = v.patient_id
    where v.organization_id = p_organization_id and v.facility_id = p_facility_id and v.ticket_date = v_today
      and v.status in ('checked_in', 'in_care') and v.waiting_for in ('lab', 'pharmacy', 'imaging')), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------------------
-- 9. Done on the Pharmacy or Imaging list: the visit ends (outcome home) and leaves the list. Lab visits end in the lab.
-- ---------------------------------------------------------------------------
create function public.finish_service_visit(
  p_organization_id uuid, p_visit_id uuid, p_row_version integer, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'version', p_row_version);
  v_existing jsonb;
  v_visit public.visits;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('finish_service_visit', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not (private.can_arrive(p_organization_id) or app.has_permission(p_organization_id, 'pharmacy.dispense')
          or app.has_permission(p_organization_id, 'triage.record')
          or app.has_permission(p_organization_id, 'visit.close_clinical')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if not (private.can_arrive(p_organization_id)
          or (v_visit.service = 'pharmacy' and app.has_permission(p_organization_id, 'pharmacy.dispense'))
          or (v_visit.service = 'imaging' and (app.has_permission(p_organization_id, 'triage.record')
                                               or app.has_permission(p_organization_id, 'visit.close_clinical')))) then
    raise exception 'PERMISSION_DENIED';
  end if;
  perform private.require_site_member(p_organization_id, v_visit.facility_id);
  if v_visit.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_visit.service not in ('pharmacy', 'imaging') or v_visit.status <> 'checked_in' or v_visit.waiting_for <> v_visit.service then
    raise exception 'INVALID_TRANSITION';
  end if;
  update public.visits v set status = 'clinically_closed', outcome = 'home', closed_at = now(), closed_by = v_user,
      left_queue_at = now(), updated_at = now(), row_version = v.row_version + 1
    where v.id = p_visit_id returning * into v_visit;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (p_organization_id, v_visit.facility_id, p_visit_id, 'closed', v_user, jsonb_build_object('service', v_visit.service));
  perform private.write_audit(p_organization_id, v_visit.facility_id, 'visit.service_done', 'visit', p_visit_id,
    jsonb_build_object('ticket', v_visit.ticket_number, 'service', v_visit.service, 'number', private.service_label(v_visit)));
  v_response := private.visit_json(v_visit) || jsonb_build_object('service_label', private.service_label(v_visit));
  perform private.idempotency_store('finish_service_visit', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke execute on function private.service_prefix(uuid, text), private.service_enabled(uuid, text),
  private.visits_service_number(), private.service_label(public.visits) from public, anon, authenticated;
revoke execute on function public.set_queue_services(uuid, integer, jsonb, text),
  public.check_in_service(uuid, uuid, uuid, text, boolean, text), public.service_queue(uuid, uuid),
  public.finish_service_visit(uuid, uuid, integer, text) from public, anon;
grant execute on function public.set_queue_services(uuid, integer, jsonb, text),
  public.check_in_service(uuid, uuid, uuid, text, boolean, text), public.service_queue(uuid, uuid),
  public.finish_service_visit(uuid, uuid, integer, text) to authenticated;
