-- Queue flow: one card, one "Next" button, a gate before the doctor, one payment tag everywhere.
-- Spec: docs/feature-specs/queue-flow.md
-- Needs human review: billing logic (bills at arrival, bill to invoice, payment from the queue), a new permission,
-- new visit commands, a data change (finished visits leave the queue).
--
--   1. Visits already finished with nothing left after the doctor leave the queue (the flow below keeps every visit
--      ended today in "After the doctor" until someone closes it).
--   2. A new permission, invoice.bill_later ("Bill to invoice"), for the owner and the clinic admin.
--   3. Who pays a bill billed for later: payer kind (patient, insurer, employer, family), name, due date.
--   4. Every arrival opens the visit bill: with the fee of the visit type, or empty ("Set consultation fee").
--   5. One payment tag per visit: to_pay (with the amount), paid, invoiced, or none. Insurance comes later: a bill
--      billed to an insurer is tagged "invoiced" for now and carries its payer kind.
--   6. The gate before the doctor: payment (clinic setting "before the doctor", never for urgent patients) and vital
--      signs (may be skipped with "Send anyway"). Checked on the server.
--   7. Commands: advance_visit (Next), step_back_visit (←), take_visit_payment, bill_visit_later.
--   8. The queue, Today and Finance → Unpaid read the same tag.

-- ---------------------------------------------------------------------------
-- 1. Finished visits leave the queue (with the rules of 20270213000001, before they change below)
-- ---------------------------------------------------------------------------
update public.visits v set left_queue_at = coalesce(v.closed_at, now())
  where v.status = 'clinically_closed' and v.left_queue_at is null
    and private.visit_flow(v) ->> 'journey' = 'done';

-- ---------------------------------------------------------------------------
-- 2. Bill to invoice: a new permission
-- ---------------------------------------------------------------------------
insert into public.permissions (key, category) values ('invoice.bill_later', 'billing');
insert into public.role_permissions (role_id, permission_key)
  select r.id, 'invoice.bill_later' from public.roles r
  where r.organization_id is null and r.key in ('owner', 'clinic_admin')
  on conflict do nothing;

-- ---------------------------------------------------------------------------
-- 3. Who pays a bill billed for later
-- ---------------------------------------------------------------------------
alter table public.invoices
  add column payer_kind text check (payer_kind in ('patient', 'insurer', 'employer', 'family')),
  add column payer_name text check (char_length(payer_name) between 2 and 150),
  add column due_on date,
  add column billed_later_at timestamptz,
  add column billed_later_by uuid references public.profiles (id),
  add constraint invoices_billed_later check ((billed_later_at is null) = (payer_kind is null)
    and (billed_later_at is not null or (payer_name is null and due_on is null))),
  add constraint invoices_billed_later_issued check (billed_later_at is null or status <> 'draft');

alter table public.queue_events drop constraint queue_events_event_check;
alter table public.queue_events add constraint queue_events_event_check check (event in ('checked_in', 'called',
  'sent_to_doctor', 'returned_to_queue', 'closed', 'cancelled', 'assignment_changed', 'reopened', 'left_queue',
  'sent_back'));

-- ---------------------------------------------------------------------------
-- 4. Every arrival opens the visit bill
-- ---------------------------------------------------------------------------
-- Replaced from 20270127000001: with no fee for the visit type the bill is opened empty, so the queue can say
-- "Set consultation fee". Only for clinics that use billing (a price list); "lab only" visits are billed by their tests.
create or replace function private.bill_visit_at_check_in() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_service public.services;
  v_price public.service_prices;
  v_currency text;
  v_invoice uuid;
begin
  if new.visit_type = 'lab_only' or not private.billing_in_use(new.organization_id) then return null; end if;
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
-- 5. The payment tag of a visit
-- ---------------------------------------------------------------------------
-- All the visit's bills count (a bill is closed once issued: later lab tests or medicines open a new draft).
--   to_pay   money is due on a bill not billed for later (a draft with lines counts: it is paid at the desk)
--   invoiced everything due is billed for later (Finance → Unpaid)
--   paid     something was billed and nothing is due
--   null     nothing billed yet (with fee_missing when the visit has no line at all)
create function private.visit_payment(p_visit public.visits) returns jsonb
language sql stable set search_path = '' as $$
  with b as (
    select i.status, i.total_minor, i.payer_kind, i.billed_later_at is not null as later,
           case when i.status = 'draft' then i.total_minor
                when i.status in ('issued', 'partially_paid') then i.total_minor - i.paid_minor
                else 0 end as due,
           exists (select 1 from public.invoice_items it where it.invoice_id = i.id) as has_lines
    from public.invoices i
    where i.organization_id = p_visit.organization_id and i.visit_id = p_visit.id and i.status <> 'void')
  select jsonb_build_object(
    'pay_tag', case
      when coalesce(sum(b.due) filter (where not b.later), 0) > 0 then 'to_pay'
      when coalesce(sum(b.due) filter (where b.later), 0) > 0 then 'invoiced'
      when count(*) filter (where b.status = 'paid' and b.total_minor > 0) > 0 then 'paid'
      end,
    'due_minor', coalesce(sum(b.due) filter (where not b.later), 0),
    'invoiced_minor', coalesce(sum(b.due) filter (where b.later), 0),
    'payer_kind', (select b2.payer_kind from b b2 where b2.later and b2.due > 0 limit 1),
    'currency', (select o.default_currency from public.organizations o where o.id = p_visit.organization_id),
    'fee_missing', p_visit.visit_type <> 'lab_only' and p_visit.status <> 'cancelled'
                   and private.billing_in_use(p_visit.organization_id) and not coalesce(bool_or(b.has_lines), false))
  from b;
$$;

-- Replaced from 20261217000001 (D12): before the doctor, money due must be paid or billed for later. Never for urgent
-- patients; nothing to pay (no fee yet) does not hold anyone.
create or replace function private.payment_required(p_visit public.visits) returns boolean
language sql stable set search_path = '' as $$
  select p_visit.priority <> 'urgent'
     and (select o.payment_timing from public.organizations o where o.id = p_visit.organization_id) = 'before_doctor'
     and private.billing_in_use(p_visit.organization_id)
     and coalesce(private.visit_payment(p_visit) ->> 'pay_tag' = 'to_pay', false);
$$;

create function private.has_vitals(p_visit_id uuid) returns boolean
language sql stable set search_path = '' as $$
  select exists (select 1 from public.vital_signs s where s.visit_id = p_visit_id and s.struck_at is null);
$$;

-- ---------------------------------------------------------------------------
-- 6. One status for a visit (replaced from 20270213000001)
-- ---------------------------------------------------------------------------
-- Changes: a visit ended today stays in "After the doctor" until someone closes it (an earlier one only while
-- something is left); the payment tag and "has vital signs" travel with it.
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
    when p_visit.waiting_for = 'lab' and p_visit.status in ('checked_in', 'in_care') then 'after_doctor'
    when p_visit.status = 'checked_in' then case when p_visit.waiting_for = 'doctor' then 'waiting_doctor' else 'waiting_nurse' end
    when p_visit.status = 'in_care' then 'being_seen'
    when p_visit.left_queue_at is null
         and (p_visit.ticket_date >= v_today or v_lab is not null or v_rx is not null or v_due) then 'after_doctor'
    else 'done' end;
  return jsonb_build_object('journey', v_journey, 'lab_order_id', v_lab, 'rx_note_id', v_rx, 'to_pay', v_due,
    'pay_tag', v_pay ->> 'pay_tag', 'due_minor', (v_pay ->> 'due_minor')::bigint,
    'invoiced_minor', (v_pay ->> 'invoiced_minor')::bigint, 'payer_kind', v_pay ->> 'payer_kind',
    'currency', v_pay ->> 'currency', 'fee_missing', (v_pay ->> 'fee_missing')::boolean,
    'has_vitals', private.has_vitals(p_visit.id), 'payment_required', private.payment_required(p_visit));
end $$;

-- ---------------------------------------------------------------------------
-- 7. The queue (replaced from 20270213000001: the tag, the gate and today's finished visits)
-- ---------------------------------------------------------------------------
drop function public.list_queue(uuid, uuid);
create function public.list_queue(p_organization_id uuid, p_facility_id uuid)
returns table (visit_id uuid, ticket_number integer, visit_type text, priority text, status text, waiting_for text,
               checked_in_at timestamptz, called_at timestamptz, row_version integer,
               patient_id uuid, patient_number text, family_name text, given_names text, sex text,
               date_of_birth date, dob_is_estimated boolean,
               department_id uuid, department_name text, assigned_membership_id uuid, assigned_name text,
               with_membership_id uuid, with_name text, closed_by uuid, payment_required boolean,
               journey text, ticket_date date, earlier boolean, closed_at timestamptz,
               lab_order_id uuid, rx_note_id uuid, pay_tag text, due_minor bigint, invoiced_minor bigint,
               payer_kind text, currency text, fee_missing boolean, has_vitals boolean)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_today date;
begin
  perform private.require_user();
  if not (app.has_permission(p_organization_id, 'queue.manage') or app.has_permission(p_organization_id, 'visit.assign')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  perform private.require_site_member(p_organization_id, p_facility_id);
  v_today := (now() at time zone private.site_timezone(p_organization_id, p_facility_id))::date;
  return query
    -- Candidates first, with cheap checks, so the full status (visit_flow) is worked out only for them: a visit still
    -- open, one ended today and not closed yet, or an earlier one with something left after the doctor.
    with candidates as materialized (
      select v.id from public.visits v
        where v.organization_id = p_organization_id and v.facility_id = p_facility_id
          and v.status in ('checked_in', 'in_care')
      union all
      select v.id from public.visits v
        where v.organization_id = p_organization_id and v.facility_id = p_facility_id
          and v.status = 'clinically_closed' and v.left_queue_at is null
          and (v.ticket_date >= v_today
               or exists (select 1 from public.lab_orders o join public.lab_order_items it on it.order_id = o.id
                        where o.visit_id = v.id and it.status in ('requested', 'collected', 'resulted'))
               or exists (select 1 from public.clinical_notes n
                        where n.visit_id = v.id and n.kind = 'consultation' and n.current_version > 0)
               or exists (select 1 from public.invoices i
                        where i.organization_id = v.organization_id and i.visit_id = v.id and i.total_minor > i.paid_minor))
    ),
    -- Kept apart so the planner cannot move visit_flow onto a scan of every visit.
    flows as materialized (
      select cand.id, private.visit_flow(v) as flow
      from candidates cand join public.visits v on v.id = cand.id
    )
    select v.id, v.ticket_number, v.visit_type, v.priority, v.status, v.waiting_for, v.checked_in_at, v.called_at,
           v.row_version, p.id, p.patient_number, p.family_name, p.given_names, p.sex, p.date_of_birth, p.dob_is_estimated,
           d.id, d.name, a.id, ap.full_name, w.id, wp.full_name, v.closed_by,
           (x.flow ->> 'payment_required')::boolean,
           x.flow ->> 'journey', v.ticket_date, v.ticket_date < v_today, v.closed_at,
           (x.flow ->> 'lab_order_id')::uuid, (x.flow ->> 'rx_note_id')::uuid,
           x.flow ->> 'pay_tag', (x.flow ->> 'due_minor')::bigint, (x.flow ->> 'invoiced_minor')::bigint,
           x.flow ->> 'payer_kind', x.flow ->> 'currency', (x.flow ->> 'fee_missing')::boolean,
           (x.flow ->> 'has_vitals')::boolean
    from flows x
    join public.visits v on v.id = x.id
    join public.patients p on p.organization_id = v.organization_id and p.id = v.patient_id
    left join public.departments d on d.organization_id = v.organization_id and d.id = v.department_id
    left join public.memberships a on a.organization_id = v.organization_id and a.id = v.assigned_membership_id
    left join public.profiles ap on ap.id = a.user_id
    left join public.memberships w on w.organization_id = v.organization_id and w.id = v.with_membership_id
    left join public.profiles wp on wp.id = w.user_id
    where x.flow ->> 'journey' in ('waiting_nurse', 'waiting_doctor', 'being_seen', 'after_doctor')
    order by (v.priority = 'urgent') desc, v.checked_in_at, v.ticket_number;
end $$;

-- ---------------------------------------------------------------------------
-- 8. Today (replaced from 20270213000001): the same tag on each row, and "To pay" counts the arrived visits tagged so
-- ---------------------------------------------------------------------------
create or replace function public.today_board(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_board jsonb := private.today_board_base(p_organization_id, p_facility_id);
  v_today date;
begin
  if v_board ? 'list' then
    v_board := jsonb_set(v_board, '{list}', coalesce((
      select jsonb_agg(case when e ->> 'kind' = 'visit'
                            then e || (select private.visit_flow(v) || jsonb_build_object('row_version', v.row_version,
                                         'closed_by', v.closed_by, 'priority', v.priority)
                                       from public.visits v where v.id = (e ->> 'visit_id')::uuid)
                            else e || jsonb_build_object('journey', 'expected', 'rx_note_id', null, 'pay_tag', null) end
                       order by x.ord)
      from jsonb_array_elements(v_board -> 'list') with ordinality x(e, ord)), '[]'::jsonb));
  end if;
  if v_board ? 'to_pay' then
    v_today := (now() at time zone private.site_timezone(p_organization_id, p_facility_id))::date;
    v_board := jsonb_set(v_board, '{to_pay}', (
      select jsonb_build_object('count', count(*), 'due_minor', coalesce(sum((x.pay ->> 'due_minor')::bigint), 0),
               'currency', (select o.default_currency from public.organizations o where o.id = p_organization_id))
      from public.visits v cross join lateral (select private.visit_payment(v) as pay) x
      where v.organization_id = p_organization_id and v.facility_id = p_facility_id and v.ticket_date = v_today
        and v.status <> 'cancelled' and x.pay ->> 'pay_tag' = 'to_pay'));
  end if;
  return v_board;
end $$;

-- ---------------------------------------------------------------------------
-- 9. Commands
-- ---------------------------------------------------------------------------
-- The gate before the doctor (Next: Doctor, Call in): payment first, then vital signs unless skipped.
create function private.check_doctor_gate(p_visit public.visits, p_skip_vitals boolean) returns void
language plpgsql stable set search_path = '' as $$
begin
  if private.payment_required(p_visit) then raise exception 'PAYMENT_REQUIRED'; end if;
  if not coalesce(p_skip_vitals, false) and not private.has_vitals(p_visit.id) then raise exception 'VITALS_MISSING'; end if;
end $$;

-- "Next": the one forward step of each column.
--   Waiting for the nurse → Waiting for the doctor (gate), queue.manage
--   Waiting for the doctor → Being seen (gate again, in case someone was moved back), visit.close_clinical
--   Being seen → ended with an outcome through close_visit ("Finish"): refused here
--   After the doctor → closed (leaves the queue), queue.manage or visit.assign; an open "lab only" visit is ended too
create function public.advance_visit(
  p_organization_id uuid, p_visit_id uuid, p_row_version integer, p_skip_vitals boolean, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'version', p_row_version,
                       'skip_vitals', coalesce(p_skip_vitals, false));
  v_existing jsonb;
  v_visit public.visits;
  v_me uuid;
  v_journey text;
  v_skipped boolean := false;
  v_event text;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('advance_visit', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  v_me := private.require_site_member(p_organization_id, v_visit.facility_id);
  if v_visit.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  v_journey := private.visit_journey(v_visit);

  if v_journey = 'waiting_nurse' or (v_journey = 'being_seen' and v_visit.waiting_for = 'triage') then
    -- (A patient called by a nurse before this change counts as waiting for the nurse.)
    perform private.require_permission(p_organization_id, 'queue.manage');
    perform private.check_doctor_gate(v_visit, p_skip_vitals);
    v_skipped := not private.has_vitals(v_visit.id);
    update public.visits v set status = 'checked_in', waiting_for = 'doctor', with_membership_id = null
      where v.id = p_visit_id;
    v_event := 'sent_to_doctor';
  elsif v_journey = 'waiting_doctor' then
    perform private.require_permission(p_organization_id, 'visit.close_clinical');
    perform private.check_doctor_gate(v_visit, p_skip_vitals);
    v_skipped := not private.has_vitals(v_visit.id);
    update public.visits v set status = 'in_care', with_membership_id = v_me, called_at = now() where v.id = p_visit_id;
    v_event := 'called';
  elsif v_journey = 'being_seen' then
    raise exception 'OUTCOME_REQUIRED';  -- "Finish" ends the visit with its outcome (close_visit)
  elsif v_journey = 'after_doctor' then
    if not (app.has_permission(p_organization_id, 'queue.manage') or app.has_permission(p_organization_id, 'visit.assign')) then
      raise exception 'PERMISSION_DENIED';
    end if;
    if v_visit.status = 'clinically_closed' then
      update public.visits v set left_queue_at = now() where v.id = p_visit_id;
    elsif v_visit.visit_type = 'lab_only' then
      update public.visits v set status = 'clinically_closed', outcome = 'home', with_membership_id = null,
          closed_at = now(), closed_by = v_user, left_queue_at = now()
        where v.id = p_visit_id;
      insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
        values (p_organization_id, v_visit.facility_id, p_visit_id, 'closed', v_user, jsonb_build_object('outcome', 'home'));
    else
      raise exception 'INVALID_TRANSITION';
    end if;
    v_event := 'left_queue';
  else
    raise exception 'INVALID_TRANSITION';
  end if;

  update public.visits v set updated_at = now(), row_version = v.row_version + 1 where v.id = p_visit_id returning * into v_visit;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (p_organization_id, v_visit.facility_id, p_visit_id, v_event, v_user,
            case when v_event = 'left_queue' then jsonb_build_object('reason', 'done')
                 when v_skipped then jsonb_build_object('vitals_skipped', true) else '{}'::jsonb end);
  perform private.write_audit(p_organization_id, v_visit.facility_id, 'visit.' || v_event, 'visit', p_visit_id,
    jsonb_build_object('ticket', v_visit.ticket_number, 'status', v_visit.status, 'waiting_for', v_visit.waiting_for,
                       'vitals_skipped', v_skipped));

  v_response := private.visit_json(v_visit) || jsonb_build_object('flow', private.visit_flow(v_visit));
  perform private.idempotency_store('advance_visit', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- "←": one column back.
--   Waiting for the doctor → Waiting for the nurse
--   Being seen → back to waiting (for the doctor, or the nurse for a patient a nurse had called)
--   After the doctor → Being seen: the visit is reopened (same rules as reopen_visit: same day, by whoever ended it)
create function public.step_back_visit(
  p_organization_id uuid, p_visit_id uuid, p_row_version integer, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'version', p_row_version);
  v_existing jsonb;
  v_visit public.visits;
  v_journey text;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('step_back_visit', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_visit.facility_id);
  if v_visit.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  v_journey := private.visit_journey(v_visit);

  if v_journey = 'after_doctor' and v_visit.status = 'clinically_closed' then
    perform public.reopen_visit(p_organization_id, p_visit_id, p_row_version, p_idempotency_key || ':reopen');
    select * into v_visit from public.visits v where v.id = p_visit_id;
  elsif v_journey in ('waiting_doctor', 'being_seen') then
    perform private.require_permission(p_organization_id, 'queue.manage');
    if v_journey = 'waiting_doctor' then
      update public.visits v set waiting_for = 'triage' where v.id = p_visit_id;
    else
      update public.visits v set status = 'checked_in', with_membership_id = null where v.id = p_visit_id;
    end if;
    update public.visits v set updated_at = now(), row_version = v.row_version + 1 where v.id = p_visit_id
      returning * into v_visit;
    insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
      values (p_organization_id, v_visit.facility_id, p_visit_id, 'sent_back', v_user,
              jsonb_build_object('from', v_journey));
    perform private.write_audit(p_organization_id, v_visit.facility_id, 'visit.sent_back', 'visit', p_visit_id,
      jsonb_build_object('ticket', v_visit.ticket_number, 'from', v_journey));
  else
    raise exception 'INVALID_TRANSITION';
  end if;

  v_response := private.visit_json(v_visit) || jsonb_build_object('flow', private.visit_flow(v_visit));
  perform private.idempotency_store('step_back_visit', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Issue a visit's draft bill (with lines) so it can be paid or billed for later. Like take_lab_payment (20270210000001).
create function private.issue_visit_draft(p_invoice public.invoices, p_user uuid, p_source text) returns public.invoices
language plpgsql set search_path = '' as $$
declare
  v_number text;
  v_invoice public.invoices;
begin
  if exists (select 1 from public.billing_adjustments a where a.invoice_id = p_invoice.id and a.status = 'pending') then
    raise exception 'ADJUSTMENT_PENDING';
  end if;
  v_number := private.next_billing_number(p_invoice.organization_id, p_invoice.facility_id, 'invoice');
  update public.invoices i set invoice_number = v_number, issued_at = now(), issued_by = p_user,
      status = case when i.total_minor = 0 then 'paid' else 'issued' end,
      updated_at = now(), row_version = i.row_version + 1
    where i.id = p_invoice.id returning * into v_invoice;
  perform private.write_audit(v_invoice.organization_id, v_invoice.facility_id, 'invoice.issue', 'invoice', v_invoice.id,
    jsonb_build_object('invoice_number', v_number, 'total_minor', v_invoice.total_minor, 'currency', v_invoice.currency,
      'source', p_source));
  return v_invoice;
end $$;

-- "Take payment" from the queue or Today: the whole amount due on the visit (bills not billed for later), in one
-- method. Drafts with lines are issued first. Cash joins the person's open register, as at the desk.
create function public.take_visit_payment(
  p_organization_id uuid, p_visit_id uuid, p_method text, p_provider text, p_reference text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'method', p_method,
                       'provider', p_provider, 'reference', p_reference);
  v_existing jsonb;
  v_visit public.visits;
  v_invoice public.invoices;
  v_receipts jsonb := '[]'::jsonb;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('take_visit_payment', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'payment.record');
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_visit.facility_id);

  perform 1 from public.invoices i where i.visit_id = p_visit_id and i.status in ('draft', 'issued', 'partially_paid')
    order by i.id for update;
  for v_invoice in
    select * from public.invoices i where i.visit_id = p_visit_id and i.billed_later_at is null
      and ((i.status = 'draft' and i.total_minor > 0) or (i.status in ('issued', 'partially_paid') and i.total_minor > i.paid_minor))
    order by i.created_at
  loop
    if v_invoice.status = 'draft' then
      v_invoice := private.issue_visit_draft(v_invoice, v_user, 'queue');
    end if;
    v_receipts := v_receipts || private.pay_invoice(p_organization_id, v_invoice,
      jsonb_build_array(jsonb_build_object('method', p_method, 'provider', p_provider, 'reference', p_reference,
                                           'amount_minor', v_invoice.total_minor - v_invoice.paid_minor)), v_user);
  end loop;
  if jsonb_array_length(v_receipts) = 0 then raise exception 'NOTHING_TO_PAY'; end if;

  select * into v_visit from public.visits v where v.id = p_visit_id;
  v_response := jsonb_build_object('receipts', v_receipts, 'flow', private.visit_flow(v_visit));
  perform private.idempotency_store('take_visit_payment', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- "Bill to invoice": the amount due on the visit is billed for later to a payer; the balance shows in Finance → Unpaid.
create function public.bill_visit_later(
  p_organization_id uuid, p_visit_id uuid, p_payer_kind text, p_payer_name text, p_due_on date, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'payer_kind', p_payer_kind,
                       'payer_name', p_payer_name, 'due_on', p_due_on);
  v_existing jsonb;
  v_visit public.visits;
  v_invoice public.invoices;
  v_name text := nullif(btrim(coalesce(p_payer_name, '')), '');
  v_today date;
  v_count integer := 0;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('bill_visit_later', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'invoice.bill_later');
  if p_payer_kind is null or p_payer_kind not in ('patient', 'insurer', 'employer', 'family') then
    raise exception 'INVALID_PAYER';
  end if;
  if p_payer_kind <> 'patient' and v_name is null then raise exception 'PAYER_NAME_REQUIRED'; end if;
  if v_name is not null and char_length(v_name) not between 2 and 150 then raise exception 'INVALID_PAYER'; end if;
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_visit.facility_id);
  v_today := (now() at time zone private.site_timezone(p_organization_id, v_visit.facility_id))::date;
  if p_due_on is not null and (p_due_on < v_today or p_due_on > v_today + 366) then raise exception 'INVALID_DUE_DATE'; end if;

  perform 1 from public.invoices i where i.visit_id = p_visit_id and i.status in ('draft', 'issued', 'partially_paid')
    order by i.id for update;
  for v_invoice in
    select * from public.invoices i where i.visit_id = p_visit_id and i.billed_later_at is null
      and ((i.status = 'draft' and i.total_minor > 0) or (i.status in ('issued', 'partially_paid') and i.total_minor > i.paid_minor))
    order by i.created_at
  loop
    if v_invoice.status = 'draft' then
      v_invoice := private.issue_visit_draft(v_invoice, v_user, 'bill_later');
    end if;
    update public.invoices i set payer_kind = p_payer_kind, payer_name = v_name, due_on = p_due_on,
        billed_later_at = now(), billed_later_by = v_user, updated_at = now(), row_version = i.row_version + 1
      where i.id = v_invoice.id;
    perform private.write_audit(p_organization_id, v_invoice.facility_id, 'invoice.bill_later', 'invoice', v_invoice.id,
      jsonb_build_object('invoice_number', v_invoice.invoice_number, 'payer_kind', p_payer_kind, 'due_on', p_due_on,
        'due_minor', v_invoice.total_minor - v_invoice.paid_minor, 'currency', v_invoice.currency));
    v_count := v_count + 1;
  end loop;
  if v_count = 0 then raise exception 'NOTHING_TO_PAY'; end if;

  v_response := jsonb_build_object('bills', v_count, 'flow', private.visit_flow(v_visit));
  perform private.idempotency_store('bill_visit_later', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 10. Finance → Unpaid shows who pays a bill billed for later (replaced from 20270120000001)
-- ---------------------------------------------------------------------------
drop function public.list_unpaid_invoices(uuid, uuid);
create function public.list_unpaid_invoices(p_organization_id uuid, p_facility_id uuid default null)
returns table (invoice_id uuid, invoice_number text, status text, issued_at timestamptz, visit_id uuid, ticket_date date,
               ticket_number integer, facility_id uuid, facility_name text, patient_id uuid, patient_number text,
               family_name text, given_names text, total_minor bigint, paid_minor bigint, due_minor bigint, currency text,
               invoice_kind text, buyer_name text, payer_kind text, payer_name text, due_on date)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
begin
  perform private.require_user();
  perform private.require_billing_view(p_organization_id);
  if p_facility_id is not null then perform private.require_site_member(p_organization_id, p_facility_id); end if;
  return query
    select i.id, i.invoice_number, i.status, i.issued_at, v.id, v.ticket_date, v.ticket_number, f.id, f.name,
           p.id, p.patient_number, p.family_name, p.given_names, i.total_minor, i.paid_minor,
           i.total_minor - i.paid_minor, i.currency::text, i.kind, i.buyer_name, i.payer_kind, i.payer_name, i.due_on
    from public.invoices i
    left join public.visits v on v.organization_id = i.organization_id and v.id = i.visit_id
    left join public.patients p on p.organization_id = i.organization_id and p.id = i.patient_id
    join public.facilities f on f.organization_id = i.organization_id and f.id = i.facility_id
    where i.organization_id = p_organization_id
      and i.status in ('issued', 'partially_paid')
      and (p_facility_id is null or i.facility_id = p_facility_id)
      and app.can_access_facility(p_organization_id, i.facility_id)
    order by i.issued_at, i.invoice_number
    limit 501;
end $$;

-- Replaced from 20270128000001: empty bills opened at arrival are not listed in the patient's billing history.
create or replace function public.get_patient_billing(p_organization_id uuid, p_patient_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_patient public.patients;
  v_invoices jsonb;
  v_receipts jsonb;
begin
  perform private.require_user();
  perform private.require_billing_view(p_organization_id);
  select * into v_patient from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id;
  if not found then raise exception 'NOT_FOUND'; end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', i.id, 'kind', i.kind, 'visit_id', v.id, 'invoice_number', i.invoice_number, 'status', i.status,
           'ticket_date', coalesce(v.ticket_date, (i.created_at at time zone f.timezone)::date),
           'facility_name', f.name, 'timezone', f.timezone,
           'created_at', i.created_at, 'issued_at', i.issued_at, 'total_minor', i.total_minor, 'paid_minor', i.paid_minor,
           'refunded_minor', i.refunded_minor,
           'due_minor', case when i.status in ('draft', 'void') then 0 else i.total_minor - i.paid_minor end,
           'item_count', (select count(*) from public.invoice_items it where it.invoice_id = i.id))
         order by coalesce(i.issued_at, i.created_at) desc, i.id), '[]'::jsonb)
    into v_invoices
    from private.patient_invoices(p_organization_id, p_patient_id) i
    left join public.visits v on v.organization_id = i.organization_id and v.id = i.visit_id
    join public.facilities f on f.organization_id = i.organization_id and f.id = i.facility_id
    where app.can_access_facility(p_organization_id, i.facility_id)
      -- An empty bill opened at arrival (no fee yet) is not shown (20270214000001).
      and not (i.status = 'draft' and not exists (select 1 from public.invoice_items it where it.invoice_id = i.id));

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', r.id, 'receipt_number', r.receipt_number, 'received_at', r.received_at, 'total_minor', r.total_minor,
           'facility_name', f.name, 'timezone', f.timezone,
           'reversed', exists (select 1 from public.receipt_reversals rr where rr.receipt_id = r.id),
           'methods', (select jsonb_agg(distinct pm.method) from public.payments pm where pm.receipt_id = r.id))
         order by r.received_at desc, r.id), '[]'::jsonb)
    into v_receipts
    from public.receipts r
    join public.facilities f on f.organization_id = r.organization_id and f.id = r.facility_id
    where r.organization_id = p_organization_id
      and app.can_access_facility(p_organization_id, r.facility_id)
      and exists (select 1 from public.payments pm
                  join public.payment_allocations a on a.payment_id = pm.id
                  join private.patient_invoices(p_organization_id, p_patient_id) i on i.id = a.invoice_id
                  where pm.receipt_id = r.id);

  perform private.write_audit(p_organization_id, v_patient.registered_facility_id, 'patient.billing_open', 'patient',
    p_patient_id, jsonb_build_object('invoices', jsonb_array_length(v_invoices)));

  return jsonb_build_object(
    'patient', jsonb_build_object('id', v_patient.id, 'patient_number', v_patient.patient_number,
                 'family_name', v_patient.family_name, 'given_names', v_patient.given_names, 'status', v_patient.status),
    'currency', (select o.default_currency from public.organizations o where o.id = p_organization_id),
    'due_minor', private.patient_due(p_organization_id, p_patient_id),
    'invoices', v_invoices,
    'receipts', v_receipts);
end $$;

revoke execute on function private.visit_payment(public.visits), private.has_vitals(uuid),
  private.check_doctor_gate(public.visits, boolean), private.issue_visit_draft(public.invoices, uuid, text)
  from public, anon, authenticated;
revoke execute on function public.list_queue(uuid, uuid), public.advance_visit(uuid, uuid, integer, boolean, text),
  public.step_back_visit(uuid, uuid, integer, text),
  public.take_visit_payment(uuid, uuid, text, text, text, text), public.bill_visit_later(uuid, uuid, text, text, date, text),
  public.list_unpaid_invoices(uuid, uuid) from public, anon;
grant execute on function public.list_queue(uuid, uuid), public.advance_visit(uuid, uuid, integer, boolean, text),
  public.step_back_visit(uuid, uuid, integer, text),
  public.take_visit_payment(uuid, uuid, text, text, text, text), public.bill_visit_later(uuid, uuid, text, text, date, text),
  public.list_unpaid_invoices(uuid, uuid) to authenticated;
