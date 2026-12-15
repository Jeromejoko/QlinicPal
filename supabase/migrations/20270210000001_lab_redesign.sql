-- Laboratory redesign (15 Dec 2026): the lab works on its own, walk-ins included, without the Patients list.
-- Spec: docs/feature-specs/lab-redesign.md
--
-- Needs human review: new rights and roles, a patient flag, a visit state, a new table (RLS default deny), the
-- pay-first rule on samples, and a refactor of record_payment (same behaviour, shared with the lab's payment).
--
--   1. Rights and roles: lab.walk_in (lab technician), two add-on roles only owners give: Lab payments and Lab prices.
--      The lab technician loses clinical.read: it was never enough on its own to open the clinical file.
--   2. Patients: "registered at lab" flag, cleared when reception completes the record.
--   3. Visits: a walk-in waits for the lab (waiting_for 'lab'), not for the nurse or doctor.
--   4. Deliveries: printed or sent (SMS/WhatsApp sending is a stub, TD-217).
--   5. The lifecycle stage of a request, the pay-first rule on samples, the worklist with stages and counts, history.
--   6. Commands: patient search for the lab, walk-in request, cancel a whole request, delivery, lab prices, lab payment.

-- ---------------------------------------------------------------------------
-- 1. Rights and roles
-- ---------------------------------------------------------------------------
insert into public.permissions (key, category) values
  ('lab.walk_in', 'lab'), ('lab.payment.record', 'billing'), ('lab.price.manage', 'lab');

insert into public.role_permissions (role_id, permission_key)
  select r.id, 'lab.walk_in' from public.roles r where r.organization_id is null and r.key = 'lab_technician'
  on conflict do nothing;
-- The owner sets every price, lab tests included (ADR 0006: every non-clinical action).
insert into public.role_permissions (role_id, permission_key)
  select r.id, 'lab.price.manage' from public.roles r where r.organization_id is null and r.key = 'owner'
  on conflict do nothing;
delete from public.role_permissions rp using public.roles r
  where rp.role_id = r.id and r.organization_id is null and r.key = 'lab_technician' and rp.permission_key = 'clinical.read';

-- Two add-on roles, given on top of a job (like Discount approver). Only owners give or take them away.
--   Lab payments: takes payment for "lab only" visits (every walk-in), with its own cash register.
--   Lab prices:   sets the price of lab tests, nothing else.
insert into public.roles (organization_id, key, name_en, name_fr, is_system) values
  (null, 'lab_payments', 'Lab payments', 'Encaissement labo', true),
  (null, 'lab_prices', 'Lab prices', 'Tarifs du labo', true);
insert into public.role_permissions (role_id, permission_key)
  select r.id, k from public.roles r,
    unnest(array['lab.payment.record', 'cash_session.open', 'cash_session.close', 'receipt.print']) k
  where r.key = 'lab_payments' and r.organization_id is null;
insert into public.role_permissions (role_id, permission_key)
  select r.id, 'lab.price.manage' from public.roles r where r.key = 'lab_prices' and r.organization_id is null;

-- Replaced from 20261219000001: the two lab add-ons are owner-only too.
create or replace function private.check_role_change(
  p_org uuid, p_membership uuid, p_changed_role_keys text[]
) returns void
language plpgsql stable set search_path = '' as $$
declare
  v_actor_is_owner boolean := app.has_role(p_org, 'owner');
  v_target_user uuid;
  v_target_is_owner boolean;
begin
  perform private.require_permission(p_org, 'staff.manage');
  select m.user_id into v_target_user from public.memberships m
    where m.id = p_membership and m.organization_id = p_org;
  select exists (select 1 from public.membership_roles mr join public.roles r on r.id = mr.role_id
                 where mr.membership_id = p_membership and r.key = 'owner' and r.organization_id is null)
    into v_target_is_owner;
  if not v_actor_is_owner then
    if v_target_user = auth.uid() then raise exception 'CANNOT_CHANGE_OWN_ROLES'; end if;
    if v_target_is_owner then raise exception 'OWNER_ONLY'; end if;
    if p_changed_role_keys && private.owner_only_roles() then raise exception 'OWNER_ONLY'; end if;
  end if;
end $$;

create function private.owner_only_roles() returns text[]
language sql immutable set search_path = '' as $$
  select array['owner', 'clinic_admin', 'discount_approver', 'refund_approver', 'lab_payments', 'lab_prices'];
$$;

create or replace function public.add_staff_member(
  p_organization_id uuid,
  p_user_id uuid,
  p_role_keys text[],
  p_idempotency_key text,
  p_job_title text default null,
  p_professional_reg_no text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'user', p_user_id, 'roles', p_role_keys,
                       'job_title', p_job_title, 'reg_no', p_professional_reg_no);
  v_existing jsonb := private.idempotency_lookup('add_staff_member', p_idempotency_key, v_request);
  v_role_ids uuid[];
  v_membership uuid;
  v_response jsonb;
begin
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'staff.manage');
  if not app.has_role(p_organization_id, 'owner') and p_role_keys && private.owner_only_roles() then
    raise exception 'OWNER_ONLY';
  end if;
  if p_user_id = v_user then raise exception 'CANNOT_CHANGE_OWN_ROLES'; end if;
  if not exists (select 1 from public.profiles where id = p_user_id) then raise exception 'USER_NOT_FOUND'; end if;
  if exists (select 1 from public.memberships where organization_id = p_organization_id and user_id = p_user_id) then
    raise exception 'ALREADY_A_MEMBER';
  end if;
  v_role_ids := private.resolve_roles(p_organization_id, p_role_keys);

  insert into public.memberships (organization_id, user_id, status, job_title, professional_reg_no,
                                  invited_by, activated_at)
    values (p_organization_id, p_user_id, 'active', p_job_title, p_professional_reg_no, v_user, now())
    returning id into v_membership;
  insert into public.membership_roles (organization_id, membership_id, role_id, granted_by)
    select p_organization_id, v_membership, unnest(v_role_ids), v_user;

  perform private.write_audit(p_organization_id, null, 'membership.create', 'membership', v_membership,
    jsonb_build_object('user_id', p_user_id, 'roles', to_jsonb(p_role_keys)));

  v_response := jsonb_build_object('membership_id', v_membership);
  perform private.idempotency_store('add_staff_member', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create or replace function private.check_invite(p_org uuid, p_role_keys text[]) returns uuid[]
language plpgsql stable set search_path = '' as $$
begin
  perform private.require_permission(p_org, 'staff.manage');
  if not app.has_role(p_org, 'owner') and p_role_keys && private.owner_only_roles() then
    raise exception 'OWNER_ONLY';
  end if;
  return private.resolve_roles(p_org, p_role_keys);
end $$;
revoke execute on function private.check_role_change, private.check_invite, private.owner_only_roles from public;

-- ---------------------------------------------------------------------------
-- 2. Patients registered at the lab
-- ---------------------------------------------------------------------------
alter table public.patients add column registered_at_lab boolean not null default false;

-- Reception completes the record (address, city, occupation or language): the patient is no longer "lab only".
create function private.clear_registered_at_lab() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.registered_at_lab and new.registered_at_lab
     and (new.address_text is distinct from old.address_text or new.city is distinct from old.city
          or new.occupation is distinct from old.occupation or new.preferred_language is distinct from old.preferred_language)
     and coalesce(new.address_text, new.city, new.occupation, new.preferred_language) is not null then
    new.registered_at_lab := false;
  end if;
  return new;
end $$;
create trigger patients_clear_registered_at_lab before update on public.patients
  for each row execute function private.clear_registered_at_lab();
revoke execute on function private.clear_registered_at_lab from public;

-- Replaced from 20261214000001: the record says if the patient was registered at the lab.
create or replace function public.open_patient_record(p_organization_id uuid, p_patient_id uuid)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_patient public.patients;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'patient.read');
  select * into v_patient from public.patients where organization_id = p_organization_id and id = p_patient_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.write_audit(p_organization_id, v_patient.registered_facility_id, 'patient.open', 'patient',
    v_patient.id, jsonb_build_object('patient_number', v_patient.patient_number));
  return private.patient_record(p_organization_id, p_patient_id) || jsonb_build_object(
    'registered_at_lab', v_patient.registered_at_lab,
    'active_visit', (select private.visit_json(v) || jsonb_build_object('facility_name', f.name)
                     from public.visits v join public.facilities f on f.id = v.facility_id
                     where v.organization_id = p_organization_id and v.patient_id = p_patient_id
                       and v.status in ('checked_in', 'in_care')));
end $$;

-- Replaced from 20261228000001: the lab's view of a patient adds the phone (to reach them) and the flag.
create or replace function private.lab_patient_json(p_patient_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('patient_id', p.id, 'patient_number', p.patient_number, 'family_name', p.family_name,
    'given_names', p.given_names, 'sex', p.sex, 'date_of_birth', p.date_of_birth, 'dob_is_estimated', p.dob_is_estimated,
    'phone_primary', p.phone_primary, 'registered_at_lab', p.registered_at_lab)
  from public.patients p where p.id = p_patient_id;
$$;

-- ---------------------------------------------------------------------------
-- 3. Visits: a walk-in waits for the lab
-- ---------------------------------------------------------------------------
alter table public.visits drop constraint visits_waiting_for_check;
alter table public.visits add constraint visits_waiting_for_check check (waiting_for in ('triage', 'doctor', 'lab'));

-- ---------------------------------------------------------------------------
-- 4. Deliveries: the report printed, or sent by SMS or WhatsApp. Append-only.
-- ---------------------------------------------------------------------------
create table public.lab_deliveries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  facility_id uuid not null,
  order_id uuid not null,
  method text not null check (method in ('print', 'sms', 'whatsapp')),
  -- SMS and WhatsApp are not sent yet (TD-217): they are recorded as "queued".
  status text not null check (status in ('done', 'queued')),
  delivered_by uuid not null references public.profiles (id),
  delivered_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, order_id) references public.lab_orders (organization_id, id)
);
create index lab_deliveries_order on public.lab_deliveries (order_id);
create trigger lab_deliveries_no_change before update or delete on public.lab_deliveries
  for each row execute function private.forbid_change();
alter table public.lab_deliveries enable row level security;
revoke all on public.lab_deliveries from anon, authenticated;

alter table public.lab_orders
  add column delivered_at timestamptz,
  add column cancelled_at timestamptz;

-- ---------------------------------------------------------------------------
-- 5. Stage, payment and JSON
-- ---------------------------------------------------------------------------
-- Where a request stands, from its least advanced test: to_sample, in_progress (sampled), to_validate, done, cancelled.
create function private.lab_order_stage(p_order_id uuid) returns text
language sql stable set search_path = '' as $$
  select case
    when count(*) filter (where it.status <> 'cancelled') = 0 then 'cancelled'
    when count(*) filter (where it.status = 'requested') > 0 then 'to_sample'
    when count(*) filter (where it.status = 'collected') > 0 then 'in_progress'
    when count(*) filter (where it.status = 'resulted') > 0 then 'to_validate'
    else 'done' end
  from public.lab_order_items it where it.order_id = p_order_id;
$$;

-- Must these tests be paid before the sample is taken? Only when the clinic asks patients to pay first, never for an
-- urgent request (emergency care is never blocked by billing), and only for tests with a bill line not yet paid.
create function private.lab_unpaid_before_sample(p_order public.lab_orders, p_item_ids uuid[]) returns boolean
language sql stable set search_path = '' as $$
  select not p_order.urgent
     and (select o.payment_timing from public.organizations o where o.id = p_order.organization_id) = 'before_doctor'
     and private.billing_in_use(p_order.organization_id)
     and exists (select 1 from public.lab_order_items it join public.invoices i on i.id = it.invoice_id
                 where it.order_id = p_order.id and it.id = any (p_item_ids) and it.status <> 'cancelled'
                   and it.invoice_item_id is not null and i.status not in ('paid', 'void'));
$$;

-- The bill of a "lab only" visit, for whoever takes the lab's payments: the open invoices and what is due.
create function private.lab_bill_json(p_visit_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'lab_visit', v.visit_type = 'lab_only',
    'state', private.visit_billing_state(v.id),
    'due_minor', coalesce((select sum(case when i.status = 'draft' then i.total_minor else i.total_minor - i.paid_minor end)
                           from public.invoices i where i.visit_id = v.id and i.status in ('draft', 'issued', 'partially_paid')), 0),
    'currency', (select o.default_currency from public.organizations o where o.id = v.organization_id))
  from public.visits v where v.id = p_visit_id;
$$;

-- Replaced from 20261230000001: adds the stage, the bill, the requester's role and the delivery.
create or replace function private.lab_order_json(p_order_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', o.id, 'order_number', o.order_number, 'visit_id', o.visit_id, 'source', o.source,
    'urgent', o.urgent, 'clinical_info', o.clinical_info, 'created_at', o.created_at, 'row_version', o.row_version,
    'prescriber', coalesce(o.external_prescriber, (select pr.full_name from public.profiles pr where pr.id = o.requested_by)),
    'requested_by_me', o.requested_by = auth.uid(),
    'stage', private.lab_order_stage(o.id),
    'delivered_at', o.delivered_at,
    'pay_first', private.lab_unpaid_before_sample(o, array(select it.id from public.lab_order_items it where it.order_id = o.id)),
    'bill', private.lab_bill_json(o.visit_id),
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', it.id, 'test_id', it.test_id, 'test_name', it.test_name,
                 'note', it.note, 'status', it.status, 'price_minor', it.price_minor, 'cancel_reason', it.cancel_reason,
                 'billing', case
                   when it.price_minor is null then 'no_price'
                   when it.invoice_item_id is null or i.status = 'void' then 'removed'
                   when i.status = 'draft' then 'draft'
                   when i.status = 'paid' then 'paid'
                   else 'to_pay' end,
                 'specimen_id', it.specimen_id, 'specimen_number', s.specimen_number, 'result_flag', it.result_flag,
                 'result_version', it.result_version, 'validated_version', it.validated_version,
                 'row_version', it.row_version) order by it.created_at, it.id)
               from public.lab_order_items it
               left join public.invoices i on i.id = it.invoice_id
               left join public.lab_specimens s on s.id = it.specimen_id
               where it.order_id = o.id), '[]'::jsonb))
  from public.lab_orders o where o.id = p_order_id;
$$;

-- The lab's detail page adds the deliveries.
create or replace function private.lab_order_detail(p_order_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select private.lab_order_json(o.id) || private.lab_patient_json(o.patient_id) || jsonb_build_object(
    'timezone', f.timezone, 'facility_name', f.name,
    'second_validation', (select g.lab_second_validation from public.organizations g where g.id = o.organization_id),
    'specimens', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'specimen_number', s.specimen_number,
        'sample_type', s.sample_type, 'item_ids', to_jsonb(s.item_ids), 'collected_at', s.collected_at,
        'collected_by_name', (select pr.full_name from public.profiles pr where pr.id = s.collected_by),
        'rejected_at', s.rejected_at, 'reject_reason', s.reject_reason, 'row_version', s.row_version)
        order by s.collected_at, s.specimen_number)
      from public.lab_specimens s where s.order_id = o.id), '[]'::jsonb),
    'results', coalesce((select jsonb_agg(jsonb_build_object('item_id', it.id, 'sample_type', t.sample_type,
        'parameters', t.parameters, 'version', r.version, 'values', r."values", 'flag', r.flag, 'comment', r.comment,
        'entered_at', r.entered_at, 'entered_by_name', (select pr.full_name from public.profiles pr where pr.id = r.entered_by),
        'entered_by_me', r.entered_by = auth.uid(), 'correction_reason', r.correction_reason,
        'validated_version', it.validated_version, 'validated_at', it.validated_at,
        'validated_by_name', (select pr.full_name from public.profiles pr where pr.id = it.validated_by))
        order by it.created_at, it.id)
      from public.lab_order_items it
      join public.lab_tests t on t.id = it.test_id
      left join public.lab_results r on r.item_id = it.id and r.version = it.result_version
      where it.order_id = o.id and it.status <> 'cancelled'), '[]'::jsonb),
    'deliveries', coalesce((select jsonb_agg(jsonb_build_object('method', d.method, 'status', d.status,
        'delivered_at', d.delivered_at, 'delivered_by_name', (select pr.full_name from public.profiles pr where pr.id = d.delivered_by))
        order by d.delivered_at, d.id)
      from public.lab_deliveries d where d.order_id = o.id), '[]'::jsonb))
  from public.lab_orders o join public.facilities f on f.id = o.facility_id
  where o.id = p_order_id;
$$;

-- A walk-in's own visit closes by itself once its requests are delivered or cancelled.
create function private.close_lab_visit_if_done(p_visit_id uuid, p_outcome text, p_user uuid) returns void
language plpgsql set search_path = '' as $$
declare
  v_visit public.visits;
begin
  select * into v_visit from public.visits v where v.id = p_visit_id for update;
  if v_visit.visit_type <> 'lab_only' or v_visit.waiting_for <> 'lab' or v_visit.status not in ('checked_in', 'in_care') then
    return;
  end if;
  if exists (select 1 from public.lab_orders o where o.visit_id = p_visit_id and o.delivered_at is null
             and private.lab_order_stage(o.id) <> 'cancelled') then
    return;
  end if;
  update public.visits v set status = 'clinically_closed', with_membership_id = null, closed_at = now(), closed_by = p_user,
      outcome = p_outcome, updated_at = now(), row_version = v.row_version + 1
    where v.id = p_visit_id;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (v_visit.organization_id, v_visit.facility_id, v_visit.id, 'closed', p_user,
            jsonb_build_object('outcome', p_outcome, 'source', 'lab'));
  perform private.write_audit(v_visit.organization_id, v_visit.facility_id, 'visit.closed', 'visit', v_visit.id,
    jsonb_build_object('ticket', v_visit.ticket_number, 'outcome', p_outcome, 'source', 'lab'));
end $$;

-- ---------------------------------------------------------------------------
-- 6. Samples: pay first (replaced from 20261229000001; only the NOT_PAID check is new)
-- ---------------------------------------------------------------------------
create or replace function public.collect_lab_samples(
  p_organization_id uuid, p_order_id uuid, p_item_ids uuid[], p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'order', p_order_id, 'items', p_item_ids);
  v_existing jsonb;
  v_order public.lab_orders;
  v_year text;
  v_code text;
  v_type text;
  v_ids uuid[];
  v_specimen public.lab_specimens;
  v_count integer := 0;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('collect_lab_samples', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'lab.specimen.manage');
  select * into v_order from public.lab_orders o where o.organization_id = p_organization_id and o.id = p_order_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_order.facility_id);
  if p_item_ids is null or cardinality(p_item_ids) not between 1 and 20
     or cardinality(p_item_ids) <> (select count(distinct x) from unnest(p_item_ids) x) then
    raise exception 'INVALID_TESTS';
  end if;
  if (select count(*) from public.lab_order_items it where it.order_id = v_order.id and it.id = any (p_item_ids))
     <> cardinality(p_item_ids) then
    raise exception 'INVALID_TESTS';
  end if;
  perform 1 from public.lab_order_items it where it.id = any (p_item_ids) for update;
  if exists (select 1 from public.lab_order_items it where it.id = any (p_item_ids) and it.status <> 'requested') then
    raise exception 'INVALID_TRANSITION';
  end if;
  if private.lab_unpaid_before_sample(v_order, p_item_ids) then raise exception 'NOT_PAID'; end if;

  select f.code, to_char(now() at time zone f.timezone, 'YYYY') into v_code, v_year
    from public.facilities f where f.id = v_order.facility_id;
  for v_type, v_ids in
    select t.sample_type, array_agg(it.id order by it.created_at, it.id)
    from public.lab_order_items it join public.lab_tests t on t.id = it.test_id
    where it.id = any (p_item_ids)
    group by t.sample_type order by min(it.created_at), t.sample_type
  loop
    insert into public.lab_specimens (organization_id, facility_id, order_id, patient_id, specimen_number, sample_type,
        item_ids, collected_at, collected_by)
      values (p_organization_id, v_order.facility_id, v_order.id, v_order.patient_id,
        v_code || '-S-' || v_year || '-' || lpad(private.next_number(p_organization_id, v_order.facility_id, 'specimen', v_year)::text, 6, '0'),
        v_type, v_ids, clock_timestamp(), v_user)
      returning * into v_specimen;
    update public.lab_order_items it set status = 'collected', specimen_id = v_specimen.id, row_version = it.row_version + 1
      where it.id = any (v_ids);
    v_count := v_count + 1;
  end loop;
  update public.lab_orders o set row_version = o.row_version + 1 where o.id = v_order.id returning * into v_order;
  perform private.lab_order_audit(v_order, 'patient.lab_collect',
    jsonb_build_object('samples', v_count, 'tests', cardinality(p_item_ids)));
  v_response := private.lab_order_detail(v_order.id);
  perform private.idempotency_store('collect_lab_samples', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 7. Worklist (replaced from 20261229000001): every open request with its stage, plus finished ones not yet delivered
-- or finished today; a count per stage. Same fields as before, plus stage, bill and delivery.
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
           'priority', v.priority) || private.lab_patient_json(v.patient_id) order by v.checked_in_at), '[]'::jsonb) into v_waiting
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

-- History: finished requests of a site (every test validated or cancelled, at least one validated), newest first.
-- Search by patient (name or number), test name, and dates (the site's days).
create function public.list_lab_history(
  p_organization_id uuid, p_facility_id uuid, p_query text default null, p_from date default null, p_to date default null,
  p_limit integer default 50, p_offset integer default 0
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_tz text;
  v_query text := nullif(btrim(coalesce(p_query, '')), '');
  v_patterns text[];
  v_rows jsonb;
  v_total bigint;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'lab.worklist.read');
  perform private.require_site_member(p_organization_id, p_facility_id);
  if char_length(coalesce(v_query, '')) > 100 or p_limit not between 1 and 100 or p_offset not between 0 and 100000
     or p_from > p_to then
    raise exception 'INVALID_REQUEST';
  end if;
  select f.timezone into v_tz from public.facilities f where f.id = p_facility_id;
  if v_query is not null then
    select coalesce(array_agg('%' || replace(replace(replace(w, '\', '\\'), '%', '\%'), '_', '\_') || '%'), '{}')
      into v_patterns from unnest(array_remove(string_to_array(private.normalize_name(v_query), ' '), '')) w;
  end if;
  with found as (
    select o.id, o.created_at
    from public.lab_orders o join public.patients p on p.id = o.patient_id
    where o.organization_id = p_organization_id and o.facility_id = p_facility_id
      and not exists (select 1 from public.lab_order_items it where it.order_id = o.id
                      and it.status in ('requested', 'collected', 'resulted'))
      and exists (select 1 from public.lab_order_items it where it.order_id = o.id and it.status = 'validated')
      and (p_from is null or (o.created_at at time zone v_tz)::date >= p_from)
      and (p_to is null or (o.created_at at time zone v_tz)::date <= p_to)
      and (v_query is null
           or upper(p.patient_number) = upper(v_query) or upper(o.order_number) = upper(v_query)
           or (cardinality(v_patterns) > 0 and p.search_name like all (v_patterns))
           or exists (select 1 from public.lab_order_items it where it.order_id = o.id
                      and it.status <> 'cancelled' and it.test_name ilike '%' || replace(replace(replace(v_query, '\', '\\'), '%', '\%'), '_', '\_') || '%'))
  )
  select (select count(*) from found),
         coalesce((select jsonb_agg(private.lab_order_json(x.id) || private.lab_patient_json(o.patient_id) order by x.created_at desc, x.id)
                   from (select * from found order by created_at desc, id limit p_limit offset p_offset) x
                   join public.lab_orders o on o.id = x.id), '[]'::jsonb)
    into v_total, v_rows;
  return jsonb_build_object('orders', v_rows, 'total', v_total, 'timezone', v_tz);
end $$;

-- ---------------------------------------------------------------------------
-- 8. Patient search for the lab: name, number or phone; sex. Basic details only.
-- ---------------------------------------------------------------------------
create function public.search_lab_patients(p_organization_id uuid, p_query text, p_sex text default null, p_limit integer default 10)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_query text := nullif(btrim(coalesce(p_query, '')), '');
  v_patterns text[];
  v_digits text;
  v_number text;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'lab.walk_in');
  if v_query is null or char_length(v_query) not between 2 and 100 or p_limit not between 1 and 25
     or (p_sex is not null and p_sex not in ('female', 'male', 'other', 'unknown')) then
    raise exception 'INVALID_REQUEST';
  end if;
  select coalesce(array_agg('%' || replace(replace(replace(w, '\', '\\'), '%', '\%'), '_', '\_') || '%'), '{}')
    into v_patterns from unnest(array_remove(string_to_array(private.normalize_name(v_query), ' '), '')) w;
  v_digits := regexp_replace(v_query, '\D', '', 'g');
  v_number := upper(regexp_replace(v_query, '^([A-Za-z0-9]{2,6})-0*([0-9]{1,6})$', '\1-'));
  if v_number <> upper(v_query) then v_number := v_number || lpad(substring(v_query from '([0-9]{1,6})$'), 6, '0'); end if;
  return coalesce((
    select jsonb_agg(private.lab_patient_json(y.id) || jsonb_build_object('match', y.m) order by y.rank, y.search_name, y.created_at desc)
    from (select x.* from (
      select p.id, p.search_name, p.created_at,
        case when p.patient_number = v_number or right(p.patient_number, 7) = '-' || lpad(v_digits, 6, '0') and v_query ~ '^[0-9]{1,6}$' then 'number'
             when char_length(v_digits) >= 6 and char_length(v_digits) = char_length(regexp_replace(v_query, '[\s+().-]', '', 'g'))
                  and (p.phone_primary like '%' || v_digits || '%' or p.phone_secondary like '%' || v_digits || '%') then 'phone'
             when cardinality(v_patterns) > 0 and p.search_name like all (v_patterns) then 'name' end as m,
        case when p.patient_number = v_number then 0 else 1 end as rank
      from public.patients p
      where p.organization_id = p_organization_id and p.status <> 'merged' and (p_sex is null or p.sex = p_sex)
    ) x
    where x.m is not null
    order by x.rank, x.search_name, x.created_at desc
    limit p_limit) y), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------------------
-- 9. Walk-in: a patient (found or new, minimal), a "lab only" visit that waits for the lab, the request and its bill.
-- p_new_patient: {"family_name", "given_names", "sex", "date_of_birth" | "estimated_age_years", "phone"}
-- ---------------------------------------------------------------------------
create function private.register_lab_patient(p_organization_id uuid, p_facility_id uuid, p_patient jsonb, p_confirm boolean,
  p_user uuid) returns uuid
language plpgsql set search_path = '' as $$
declare
  v_org public.organizations;
  v_code text;
  v_family text := regexp_replace(btrim(coalesce(p_patient ->> 'family_name', '')), '\s+', ' ', 'g');
  v_given text := regexp_replace(btrim(coalesce(p_patient ->> 'given_names', '')), '\s+', ' ', 'g');
  v_sex text := p_patient ->> 'sex';
  v_phone text := nullif(btrim(coalesce(p_patient ->> 'phone', '')), '');
  v_dob date;
  v_age integer;
  v_estimated boolean := false;
  v_name text;
  v_number text;
  v_id uuid;
begin
  if jsonb_typeof(p_patient) is distinct from 'object' then raise exception 'INVALID_REQUEST'; end if;
  begin
    v_dob := (p_patient ->> 'date_of_birth')::date;
    v_age := (p_patient ->> 'estimated_age_years')::integer;
  exception when others then
    raise exception 'INVALID_DATE_OF_BIRTH';
  end;
  select * into v_org from public.organizations where id = p_organization_id;
  select code into v_code from public.facilities
    where id = p_facility_id and organization_id = p_organization_id and archived_at is null
    for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if char_length(v_family) not between 1 and 100 or char_length(v_given) not between 1 and 150 then
    raise exception 'INVALID_NAME';
  end if;
  if v_sex is null or v_sex not in ('female', 'male', 'other', 'unknown') then raise exception 'INVALID_SEX'; end if;
  if v_dob is not null and v_age is not null then raise exception 'DOB_OR_AGE'; end if;
  if v_age is not null then
    if v_age not between 0 and 130 then raise exception 'INVALID_DATE_OF_BIRTH'; end if;
    v_dob := (current_date - make_interval(years => v_age))::date;
    v_estimated := true;
  end if;
  if v_dob is not null and (v_dob > current_date or v_dob < current_date - interval '130 years') then
    raise exception 'INVALID_DATE_OF_BIRTH';
  end if;
  if v_dob is null and v_org.require_date_of_birth then raise exception 'DATE_OF_BIRTH_REQUIRED'; end if;
  if v_phone is not null and v_phone !~ '^\+[1-9][0-9]{7,14}$' then raise exception 'INVALID_PHONE'; end if;

  -- The same name (and birth year) or phone as a patient on file: ask the lab to pick them, or confirm a new patient.
  v_name := private.normalize_name(v_family || ' ' || v_given);
  if not coalesce(p_confirm, false) and exists (
      select 1 from public.patients p
      where p.organization_id = p_organization_id and p.status <> 'merged'
        and ((p.search_name = v_name and char_length(v_name) > 2
              and (v_dob is null or p.date_of_birth is null or extract(year from p.date_of_birth) = extract(year from v_dob)))
             or (v_phone is not null and (p.phone_primary = v_phone or p.phone_secondary = v_phone)))) then
    raise exception 'POSSIBLE_DUPLICATE';
  end if;

  loop
    v_number := v_code || '-' || lpad(private.next_number(p_organization_id, p_facility_id, 'patient', 'all')::text, 6, '0');
    exit when not exists (select 1 from public.patients
                          where organization_id = p_organization_id and patient_number = v_number);
  end loop;
  insert into public.patients (organization_id, registered_facility_id, patient_number, family_name, given_names,
      sex, date_of_birth, dob_is_estimated, phone_primary, registered_at_lab, created_by, updated_by)
    values (p_organization_id, p_facility_id, v_number, v_family, v_given, v_sex, v_dob, v_estimated, v_phone, true,
      p_user, p_user)
    returning id into v_id;
  perform private.write_audit(p_organization_id, p_facility_id, 'patient.register', 'patient', v_id,
    jsonb_build_object('patient_number', v_number, 'dob_estimated', v_estimated, 'identifier_count', 0, 'source', 'lab'));
  return v_id;
end $$;

create function public.create_walk_in_lab_request(
  p_organization_id uuid, p_facility_id uuid, p_patient_id uuid, p_new_patient jsonb, p_test_ids uuid[],
  p_prescriber text, p_urgent boolean, p_confirm_new_patient boolean, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id, 'patient', p_patient_id,
                       'new', p_new_patient, 'tests', p_test_ids, 'prescriber', p_prescriber, 'urgent', p_urgent,
                       'confirm', p_confirm_new_patient);
  v_existing jsonb;
  v_tz text;
  v_patient public.patients;
  v_patient_id uuid := p_patient_id;
  v_created boolean := false;
  v_visit public.visits;
  v_date date;
  v_prescriber text := nullif(private.clean_label(p_prescriber), '');
  v_order jsonb;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('create_walk_in_lab_request', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'lab.walk_in');
  perform private.require_site_member(p_organization_id, p_facility_id);
  if (p_patient_id is null) = (p_new_patient is null) or p_urgent is null then raise exception 'INVALID_REQUEST'; end if;
  if v_prescriber is not null and char_length(v_prescriber) not between 2 and 120 then raise exception 'PRESCRIBER_REQUIRED'; end if;
  -- The tests are checked before a patient is created.
  if p_test_ids is null or cardinality(p_test_ids) not between 1 and 20
     or cardinality(p_test_ids) <> (select count(distinct x) from unnest(p_test_ids) x)
     or (select count(*) from public.lab_tests t where t.organization_id = p_organization_id and t.id = any (p_test_ids)
         and t.archived_at is null) <> cardinality(p_test_ids) then
    raise exception 'INVALID_TESTS';
  end if;

  select f.timezone into v_tz from public.facilities f
    where f.organization_id = p_organization_id and f.id = p_facility_id and f.archived_at is null
    for update;  -- one check-in at a time per site, so tickets are handed out in order
  if not found then raise exception 'NOT_FOUND'; end if;

  if v_patient_id is null then
    v_patient_id := private.register_lab_patient(p_organization_id, p_facility_id, p_new_patient, p_confirm_new_patient, v_user);
    v_created := true;
  end if;
  select * into v_patient from public.patients p where p.organization_id = p_organization_id and p.id = v_patient_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_patient.status = 'merged' then raise exception 'PATIENT_MERGED'; end if;

  -- Already here today (any visit at this site): the request joins that visit. At another site: refused.
  select * into v_visit from public.visits v where v.patient_id = v_patient_id and v.status in ('checked_in', 'in_care') for update;
  if found and v_visit.facility_id <> p_facility_id then raise exception 'ALREADY_CHECKED_IN'; end if;
  if not found then
    v_date := (now() at time zone v_tz)::date;
    begin
      insert into public.visits (organization_id, facility_id, patient_id, ticket_number, ticket_date, visit_type, priority,
          waiting_for, created_by)
        values (p_organization_id, p_facility_id, v_patient_id,
          private.next_number(p_organization_id, p_facility_id, 'visit_ticket', v_date::text), v_date, 'lab_only',
          case when p_urgent then 'urgent' else 'normal' end, 'lab', v_user)
        returning * into v_visit;
    exception when unique_violation then
      raise exception 'ALREADY_CHECKED_IN';
    end;
    insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
      values (p_organization_id, p_facility_id, v_visit.id, 'checked_in', v_user,
              jsonb_build_object('priority', v_visit.priority, 'waiting_for', 'lab'));
    perform private.write_audit(p_organization_id, p_facility_id, 'visit.check_in', 'visit', v_visit.id,
      jsonb_build_object('patient_number', v_patient.patient_number, 'ticket', v_visit.ticket_number,
                         'visit_type', 'lab_only', 'priority', v_visit.priority, 'source', 'lab'));
  end if;

  -- The request and its bill lines (create_lab_order checks the tests again and writes the audit).
  v_order := public.create_lab_order(p_organization_id, v_visit.id,
    case when v_prescriber is null then 'walk_in' else 'external' end, v_prescriber, null, p_urgent, p_test_ids,
    'walk_in:' || p_idempotency_key);

  v_response := private.lab_order_detail((v_order ->> 'id')::uuid)
    || jsonb_build_object('patient_created', v_created, 'visit_id', v_visit.id);
  perform private.idempotency_store('create_walk_in_lab_request', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 10. Cancel a whole request (no sample taken yet). The lab, or the doctor who asked. A reason is required.
-- ---------------------------------------------------------------------------
create function public.cancel_lab_order(
  p_organization_id uuid, p_order_id uuid, p_row_version integer, p_reason text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'order', p_order_id, 'version', p_row_version, 'reason', p_reason);
  v_existing jsonb;
  v_order public.lab_orders;
  v_item public.lab_order_items;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_count integer := 0;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('cancel_lab_order', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  select * into v_order from public.lab_orders o where o.organization_id = p_organization_id and o.id = p_order_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if not (app.has_permission(p_organization_id, 'lab.specimen.manage')
          or (app.has_permission(p_organization_id, 'lab.request') and v_order.requested_by = v_user)) then
    raise exception 'PERMISSION_DENIED';
  end if;
  perform private.require_site_member(p_organization_id, v_order.facility_id);
  if v_order.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_reason is null or char_length(v_reason) > 200 then raise exception 'REASON_REQUIRED'; end if;
  perform 1 from public.lab_order_items it where it.order_id = v_order.id for update;
  if exists (select 1 from public.lab_order_items it where it.order_id = v_order.id and it.status not in ('requested', 'cancelled')) then
    raise exception 'INVALID_TRANSITION';
  end if;
  if not exists (select 1 from public.lab_order_items it where it.order_id = v_order.id and it.status = 'requested') then
    raise exception 'INVALID_TRANSITION';
  end if;
  for v_item in select * from public.lab_order_items it where it.order_id = v_order.id and it.status = 'requested'
                order by it.created_at, it.id loop
    perform private.cancel_lab_item_row(v_item, v_reason, v_user);
    v_count := v_count + 1;
  end loop;
  update public.lab_orders o set cancelled_at = now(), row_version = o.row_version + 1 where o.id = v_order.id
    returning * into v_order;
  perform private.lab_order_audit(v_order, 'patient.lab_cancel', jsonb_build_object('cancelled', v_count, 'whole', true));
  perform private.close_lab_visit_if_done(v_order.visit_id, 'other', v_user);
  v_response := private.lab_order_detail(v_order.id);
  perform private.idempotency_store('cancel_lab_order', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 11. Delivery: the validated report printed, or sent (SMS/WhatsApp: recorded as queued, nothing is sent yet).
-- Every test validated or cancelled first. Delivered again is allowed (a reprint); the first one counts.
-- ---------------------------------------------------------------------------
create function public.record_lab_delivery(
  p_organization_id uuid, p_order_id uuid, p_method text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'order', p_order_id, 'method', p_method);
  v_existing jsonb;
  v_order public.lab_orders;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('record_lab_delivery', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'lab.specimen.manage');
  select * into v_order from public.lab_orders o where o.organization_id = p_organization_id and o.id = p_order_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_order.facility_id);
  if p_method is null or p_method not in ('print', 'sms', 'whatsapp') then raise exception 'INVALID_REQUEST'; end if;
  if private.lab_order_stage(v_order.id) <> 'done' then raise exception 'NOT_VALIDATED'; end if;
  if p_method <> 'print' and (select p.phone_primary from public.patients p where p.id = v_order.patient_id) is null then
    raise exception 'NO_PHONE';
  end if;
  insert into public.lab_deliveries (organization_id, facility_id, order_id, method, status, delivered_by)
    values (p_organization_id, v_order.facility_id, v_order.id, p_method,
            case when p_method = 'print' then 'done' else 'queued' end, v_user);
  update public.lab_orders o set delivered_at = coalesce(o.delivered_at, now()), row_version = o.row_version + 1
    where o.id = v_order.id returning * into v_order;
  perform private.lab_order_audit(v_order, 'patient.lab_deliver', jsonb_build_object('method', p_method));
  perform private.close_lab_visit_if_done(v_order.visit_id, 'home', v_user);
  v_response := private.lab_order_detail(v_order.id);
  perform private.idempotency_store('record_lab_delivery', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 12. Lab prices: a test's price is the price of its billing service (category laboratory). A test without one gets a
-- new service named after it. Lab prices role, the owner, or whoever manages all prices.
-- ---------------------------------------------------------------------------
create function public.set_lab_test_price(p_organization_id uuid, p_test_id uuid, p_price_minor bigint, p_idempotency_key text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'test', p_test_id, 'price', p_price_minor);
  v_existing jsonb;
  v_test public.lab_tests;
  v_service uuid;
  v_old public.service_prices;
  v_currency text;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('set_lab_test_price', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not (app.has_permission(p_organization_id, 'lab.price.manage') or app.has_permission(p_organization_id, 'price.manage')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  perform private.check_amount(p_price_minor);
  select * into v_test from public.lab_tests t where t.organization_id = p_organization_id and t.id = p_test_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_test.archived_at is not null then raise exception 'ARCHIVED'; end if;
  select o.default_currency into v_currency from public.organizations o where o.id = p_organization_id;
  v_service := v_test.service_id;
  if v_service is not null and exists (select 1 from public.services s where s.id = v_service and s.archived_at is not null) then
    v_service := null;
  end if;
  if v_service is null then
    -- A lab service of the same name used by no other test is reused; any other service of that name is a clash.
    select s.id into v_service from public.services s
      where s.organization_id = p_organization_id and s.archived_at is null and lower(s.name) = lower(v_test.name)
        and s.category = 'laboratory'
        and not exists (select 1 from public.lab_tests o where o.service_id = s.id and o.id <> v_test.id);
    if v_service is null then
      perform private.check_service_fields(p_organization_id, null, v_test.name, null, 'laboratory');
      insert into public.services (organization_id, name, category, created_by, updated_by)
        values (p_organization_id, v_test.name, 'laboratory', v_user, v_user) returning id into v_service;
      perform private.write_audit(p_organization_id, null, 'service.create', 'service', v_service,
        jsonb_build_object('name', v_test.name, 'category', 'laboratory', 'amount_minor', p_price_minor, 'currency', v_currency,
          'source', 'lab_test'));
    end if;
    update public.lab_tests t set service_id = v_service, updated_at = now(), updated_by = v_user, row_version = t.row_version + 1
      where t.id = v_test.id;
    perform private.write_audit(p_organization_id, null, 'lab.test_update', 'lab_test', v_test.id,
      jsonb_build_object('name', v_test.name, 'changes', jsonb_build_object('service_id',
        jsonb_build_object('from', v_test.service_id, 'to', v_service))));
  end if;
  v_old := private.current_price(v_service);
  if v_old.amount_minor is distinct from p_price_minor or v_old.currency is distinct from v_currency then
    insert into public.service_prices (organization_id, service_id, amount_minor, currency, set_by)
      values (p_organization_id, v_service, p_price_minor, v_currency, v_user);
    update public.services s set updated_at = now(), updated_by = v_user, row_version = s.row_version + 1 where s.id = v_service;
    perform private.write_audit(p_organization_id, null, 'lab.test_price', 'lab_test', v_test.id,
      jsonb_build_object('name', v_test.name, 'service_id', v_service, 'from_minor', v_old.amount_minor,
        'to_minor', p_price_minor, 'currency', v_currency));
  end if;
  v_response := private.lab_test_json(v_test.id);
  perform private.idempotency_store('set_lab_test_price', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 13. Payments. record_payment's body moves to a shared private function (same checks, same rows, same audit) so the
-- lab can take payment for "lab only" visits without the cashier's right.
-- ---------------------------------------------------------------------------
create function private.pay_invoice(p_organization_id uuid, p_invoice public.invoices, p_parts jsonb, p_user uuid)
returns jsonb
language plpgsql set search_path = '' as $$
declare
  v_part jsonb;
  v_amount bigint;
  v_method text;
  v_provider text;
  v_reference text;
  v_total bigint := 0;
  v_receipt_id uuid;
  v_number text;
  v_payment_id uuid;
  v_paid bigint;
  v_position smallint := 0;
begin
  if p_invoice.status not in ('issued', 'partially_paid') then raise exception 'INVOICE_NOT_PAYABLE'; end if;
  if jsonb_typeof(p_parts) is distinct from 'array' or jsonb_array_length(p_parts) not between 1 and 4 then
    raise exception 'INVALID_PAYMENT';
  end if;

  -- Check every part before writing anything.
  for v_part in select * from jsonb_array_elements(p_parts) loop
    v_method := v_part ->> 'method';
    v_amount := case when jsonb_typeof(v_part -> 'amount_minor') = 'number' and (v_part ->> 'amount_minor') ~ '^\d{1,13}$'
                     then (v_part ->> 'amount_minor')::bigint end;
    v_provider := nullif(btrim(coalesce(v_part ->> 'provider', '')), '');
    v_reference := nullif(btrim(coalesce(v_part ->> 'reference', '')), '');
    if v_method is null or v_method not in ('cash', 'mobile_money', 'card', 'bank_transfer') then raise exception 'INVALID_PAYMENT'; end if;
    if v_amount is null or v_amount <= 0 then raise exception 'INVALID_AMOUNT'; end if;
    if v_method = 'mobile_money' and (v_provider is null or v_provider not in ('mtn', 'orange', 'other')) then
      raise exception 'PROVIDER_REQUIRED';
    end if;
    if v_method in ('mobile_money', 'bank_transfer') and v_reference is null then raise exception 'REFERENCE_REQUIRED'; end if;
    if v_reference is not null and char_length(v_reference) not between 3 and 60 then raise exception 'INVALID_REFERENCE'; end if;
    v_total := v_total + v_amount;
  end loop;
  if v_total > p_invoice.total_minor - p_invoice.paid_minor then raise exception 'AMOUNT_TOO_HIGH'; end if;

  v_number := private.next_billing_number(p_organization_id, p_invoice.facility_id, 'receipt');
  insert into public.receipts (organization_id, facility_id, patient_id, receipt_number, currency, total_minor, received_by)
    values (p_organization_id, p_invoice.facility_id, p_invoice.patient_id, v_number, p_invoice.currency, v_total, p_user)
    returning id into v_receipt_id;
  for v_part in select * from jsonb_array_elements(p_parts) loop
    v_method := v_part ->> 'method';
    v_position := v_position + 1;
    insert into public.payments (organization_id, receipt_id, position, method, provider, reference, amount_minor, currency)
      values (p_organization_id, v_receipt_id, v_position, v_method,
              case when v_method = 'mobile_money' then btrim(v_part ->> 'provider') end,
              nullif(btrim(coalesce(v_part ->> 'reference', '')), ''), (v_part ->> 'amount_minor')::bigint, p_invoice.currency)
      returning id into v_payment_id;
    insert into public.payment_allocations (organization_id, payment_id, invoice_id, amount_minor)
      values (p_organization_id, v_payment_id, p_invoice.id, (v_part ->> 'amount_minor')::bigint);
  end loop;

  v_paid := p_invoice.paid_minor + v_total;
  update public.invoices i set paid_minor = v_paid,
      status = case when v_paid = i.total_minor then 'paid' else 'partially_paid' end,
      updated_at = now(), row_version = i.row_version + 1
    where i.id = p_invoice.id;
  perform private.write_audit(p_organization_id, p_invoice.facility_id, 'payment.record', 'receipt', v_receipt_id,
    jsonb_build_object('receipt_number', v_number, 'invoice_number', p_invoice.invoice_number, 'total_minor', v_total,
      'currency', p_invoice.currency,
      'methods', (select jsonb_agg(distinct x ->> 'method') from jsonb_array_elements(p_parts) x)));
  return jsonb_build_object('receipt_id', v_receipt_id, 'receipt_number', v_number);
end $$;

create or replace function public.record_payment(
  p_organization_id uuid, p_invoice_id uuid, p_row_version integer, p_parts jsonb, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'invoice', p_invoice_id, 'version', p_row_version,
                       'parts', p_parts);
  v_existing jsonb;
  v_invoice public.invoices;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('record_payment', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'payment.record');
  select * into v_invoice from public.invoices i where i.organization_id = p_organization_id and i.id = p_invoice_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_invoice.facility_id);
  if v_invoice.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  -- Two statements: the invoice is read after the payment is written.
  v_response := private.pay_invoice(p_organization_id, v_invoice, p_parts, v_user);
  v_response := v_response || jsonb_build_object('invoice', private.invoice_json(p_invoice_id));
  perform private.idempotency_store('record_payment', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- The lab takes payment for a request of a "lab only" visit: the draft bill is issued, then paid (the whole amount
-- due, in one to four parts). Lab payments role (lab.payment.record) or a cashier (payment.record).
create function public.take_lab_payment(
  p_organization_id uuid, p_order_id uuid, p_parts jsonb, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'order', p_order_id, 'parts', p_parts);
  v_existing jsonb;
  v_order public.lab_orders;
  v_visit public.visits;
  v_invoice public.invoices;
  v_number text;
  v_paid jsonb;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('take_lab_payment', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not (app.has_permission(p_organization_id, 'lab.payment.record') or app.has_permission(p_organization_id, 'payment.record')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  select * into v_order from public.lab_orders o where o.organization_id = p_organization_id and o.id = p_order_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_order.facility_id);
  select * into v_visit from public.visits v where v.id = v_order.visit_id;
  -- Lab lines on a consultation bill stay with the main cashier.
  if v_visit.visit_type <> 'lab_only' then raise exception 'NOT_LAB_VISIT'; end if;

  perform 1 from public.invoices i where i.visit_id = v_visit.id and i.status in ('draft', 'issued', 'partially_paid')
    order by i.id for update;
  if (select count(*) from public.invoices i where i.visit_id = v_visit.id
      and (i.status in ('issued', 'partially_paid')
           or (i.status = 'draft' and exists (select 1 from public.invoice_items it where it.invoice_id = i.id)))) <> 1 then
    raise exception 'NOTHING_TO_PAY';
  end if;
  select * into v_invoice from public.invoices i where i.visit_id = v_visit.id
    and (i.status in ('issued', 'partially_paid')
         or (i.status = 'draft' and exists (select 1 from public.invoice_items it where it.invoice_id = i.id)));

  if v_invoice.status = 'draft' then
    if exists (select 1 from public.billing_adjustments a where a.invoice_id = v_invoice.id and a.status = 'pending') then
      raise exception 'ADJUSTMENT_PENDING';
    end if;
    v_number := private.next_billing_number(p_organization_id, v_invoice.facility_id, 'invoice');
    update public.invoices i set invoice_number = v_number, issued_at = now(), issued_by = v_user,
        status = case when i.total_minor = 0 then 'paid' else 'issued' end,
        updated_at = now(), row_version = i.row_version + 1
      where i.id = v_invoice.id returning * into v_invoice;
    perform private.write_audit(p_organization_id, v_invoice.facility_id, 'invoice.issue', 'invoice', v_invoice.id,
      jsonb_build_object('invoice_number', v_number, 'total_minor', v_invoice.total_minor, 'currency', v_invoice.currency,
        'source', 'lab'));
  end if;
  if v_invoice.status = 'paid' then
    v_paid := jsonb_build_object('receipt_id', null, 'receipt_number', null);
  else
    v_paid := private.pay_invoice(p_organization_id, v_invoice, p_parts, v_user);
  end if;

  v_response := private.lab_order_detail(v_order.id) || jsonb_build_object('receipt', v_paid);
  perform private.idempotency_store('take_lab_payment', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke execute on function public.list_lab_history, public.search_lab_patients, public.create_walk_in_lab_request,
  public.cancel_lab_order, public.record_lab_delivery, public.set_lab_test_price, public.take_lab_payment from public, anon;
grant execute on function public.list_lab_history, public.search_lab_patients, public.create_walk_in_lab_request,
  public.cancel_lab_order, public.record_lab_delivery, public.set_lab_test_price, public.take_lab_payment to authenticated;
revoke execute on function private.lab_order_stage, private.lab_unpaid_before_sample, private.lab_bill_json,
  private.close_lab_visit_if_done, private.register_lab_patient, private.pay_invoice from public;
