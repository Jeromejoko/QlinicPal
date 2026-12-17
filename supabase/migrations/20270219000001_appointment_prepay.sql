-- QlinicPal: paying for a future appointment, keeping it, cancelling it (docs/feature-specs/appointment-prepay.md)
-- Needs human review: money logic (a bill paid before the visit, a patient credit, a refund request raised by a cancel),
-- new tables (RLS default deny), replaced readers.
--
--   1. "Take payment" on a booked appointment, before the day: Paid (a real bill and receipt now), Invoiced or Free
--      (the choice is stored and used at Next). The appointment keeps it when it is moved.
--   2. Paid money is a "prepayment": held for that appointment. At Next it pays the visit's fee: the fee line leaves the
--      visit's bill and the prepayment records the use, so nobody pays twice and the money is counted once.
--   3. Cancelling a paid appointment asks: Refund (a refund request for an approver, as in Finance) or Credit (the money
--      stays with the patient and pays their next visit's fee automatically). A refused refund request becomes credit.
--      Money paid for an appointment the patient did not come to is credit too.
-- No applied migration is edited.

-- ---------------------------------------------------------------------------
-- 1. The payment chosen on an appointment
-- ---------------------------------------------------------------------------
alter table public.appointments
  add column pay_choice text check (pay_choice in ('paid', 'invoiced', 'free')),
  add column payer_kind text check (payer_kind in ('patient', 'insurer', 'employer', 'family')),
  add column payer_name text check (char_length(payer_name) between 2 and 120),
  add column payer_due_on date,
  add column pay_set_by uuid references public.profiles (id),
  add column pay_set_at timestamptz,
  add constraint appointments_payer check ((pay_choice = 'invoiced') = (payer_kind is not null));

-- A bill paid in advance names its appointment; it is not the patient's open "New bill" draft.
alter table public.invoices
  add column appointment_id uuid,
  add constraint invoices_appointment_fk foreign key (organization_id, appointment_id)
    references public.appointments (organization_id, id);
drop index public.invoices_one_patient_draft;
create unique index invoices_one_patient_draft on public.invoices (organization_id, facility_id, patient_id)
  where kind = 'patient' and status = 'draft' and appointment_id is null;

-- ---------------------------------------------------------------------------
-- 2. Prepayments and their uses
-- ---------------------------------------------------------------------------
--   held              paid for this appointment, not used yet
--   credit            the patient's, pays their next visit's fee (cancelled with "credit", refused refund, did not come)
--   refund_requested  a refund request is waiting for an approver
--   refunded          given back
--   used              all of it paid visits' fees
create table public.prepayments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  facility_id uuid not null,
  patient_id uuid not null,
  appointment_id uuid not null,
  invoice_id uuid not null,
  currency char(3) not null,
  amount_minor bigint not null check (amount_minor > 0),
  applied_minor bigint not null default 0 check (applied_minor >= 0),
  state text not null default 'held' check (state in ('held', 'credit', 'refund_requested', 'refunded', 'used')),
  adjustment_id uuid,
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  check (applied_minor <= amount_minor),
  check ((state = 'used') = (applied_minor = amount_minor)),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, patient_id) references public.patients (organization_id, id),
  foreign key (organization_id, appointment_id) references public.appointments (organization_id, id),
  foreign key (organization_id, invoice_id) references public.invoices (organization_id, id),
  foreign key (organization_id, adjustment_id) references public.billing_adjustments (organization_id, id)
);
create index prepayments_patient on public.prepayments (organization_id, patient_id, created_at);
create unique index prepayments_one_per_appointment on public.prepayments (appointment_id);
create unique index prepayments_adjustment on public.prepayments (adjustment_id) where adjustment_id is not null;

create table public.prepayment_uses (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  prepayment_id uuid not null,
  visit_id uuid not null,
  service_id uuid not null,
  amount_minor bigint not null check (amount_minor > 0),
  used_by uuid not null references public.profiles (id),
  used_at timestamptz not null default now(),
  foreign key (organization_id, prepayment_id) references public.prepayments (organization_id, id),
  foreign key (organization_id, visit_id) references public.visits (organization_id, id),
  foreign key (organization_id, service_id) references public.services (organization_id, id)
);
create index prepayment_uses_visit on public.prepayment_uses (visit_id);

alter table public.prepayments enable row level security;
alter table public.prepayment_uses enable row level security;
-- No policies: read and written only through the commands below (default deny).
revoke all on public.prepayments, public.prepayment_uses from anon, authenticated;

-- What a prepayment can still pay: held for its appointment, or the patient's credit. Money paid for an appointment the
-- patient did not come to counts as credit.
create function private.prepayment_left(p public.prepayments) returns bigint
language sql stable set search_path = '' as $$
  select case when p.state in ('held', 'credit') then p.amount_minor - p.applied_minor else 0 end;
$$;

-- The patient's credit: money they may use on any next visit.
create function private.patient_credit(p_organization_id uuid, p_patient_id uuid) returns bigint
language sql stable set search_path = '' as $$
  select coalesce(sum(p.amount_minor - p.applied_minor), 0)::bigint
  from public.prepayments p
  join public.appointments a on a.id = p.appointment_id
  where p.organization_id = p_organization_id
    and p.patient_id in (select private.patient_and_merged(p_organization_id, p_patient_id))
    and (p.state = 'credit' or (p.state = 'held' and a.status = 'no_show'));
$$;

-- What is held for one appointment (paid in advance, not used).
create function private.appointment_prepaid(p_appointment_id uuid) returns bigint
language sql stable set search_path = '' as $$
  select coalesce(sum(p.amount_minor - p.applied_minor), 0)::bigint from public.prepayments p
  where p.appointment_id = p_appointment_id and p.state = 'held';
$$;

-- Replaced from 20261220000001: the appointment also says how it is paid.
create or replace function private.appointment_json(p_appointment public.appointments) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', p_appointment.id, 'facility_id', p_appointment.facility_id, 'patient_id', p_appointment.patient_id,
    'membership_id', p_appointment.membership_id, 'starts_at', p_appointment.starts_at, 'ends_at', p_appointment.ends_at,
    'appointment_type', p_appointment.appointment_type, 'note', p_appointment.note, 'status', p_appointment.status,
    'cancel_reason', p_appointment.cancel_reason, 'visit_id', p_appointment.visit_id,
    'reschedule_count', p_appointment.reschedule_count, 'row_version', p_appointment.row_version,
    'fits', p_appointment.status <> 'booked' or private.appointment_fits(p_appointment),
    'pay_choice', p_appointment.pay_choice, 'payer_kind', p_appointment.payer_kind, 'payer_name', p_appointment.payer_name,
    'payer_due_on', p_appointment.payer_due_on, 'prepaid_minor', private.appointment_prepaid(p_appointment.id),
    'fee_minor', coalesce(private.visit_type_fee(p_appointment.organization_id, p_appointment.appointment_type), 0),
    'money', (select p.state from public.prepayments p where p.appointment_id = p_appointment.id));
$$;

-- ---------------------------------------------------------------------------
-- 3. "Take payment" before the day
-- ---------------------------------------------------------------------------
--   paid     : the fee of the appointment's type is billed and paid now, cash or Mobile Money (payment.record); a receipt
--   invoiced : stored; at Next the visit is billed for later to this payer (invoice.bill_later)
--   free     : stored; at Next the fee is waived (anyone at the desk)
-- Once paid it cannot be changed here: cancel the appointment (refund or credit).
create function public.set_appointment_payment(
  p_organization_id uuid, p_appointment_id uuid, p_row_version integer, p_choice text, p_method text, p_provider text,
  p_reference text, p_payer_kind text, p_payer_name text, p_due_on date, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'appointment', p_appointment_id, 'version', p_row_version,
                       'choice', p_choice, 'method', p_method, 'provider', p_provider, 'reference', p_reference,
                       'payer_kind', p_payer_kind, 'payer_name', p_payer_name, 'due_on', p_due_on);
  v_existing jsonb;
  v_a public.appointments;
  v_service public.services;
  v_price public.service_prices;
  v_currency text;
  v_invoice public.invoices;
  v_receipt jsonb;
  v_payer_name text := nullif(btrim(coalesce(p_payer_name, '')), '');
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('set_appointment_payment', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not private.can_arrive(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  if p_choice is null or p_choice not in ('paid', 'invoiced', 'free') then raise exception 'INVALID_REQUEST'; end if;
  if p_choice = 'paid' then perform private.require_permission(p_organization_id, 'payment.record'); end if;
  if p_choice = 'invoiced' then perform private.require_permission(p_organization_id, 'invoice.bill_later'); end if;
  v_a := private.lock_appointment(p_organization_id, p_appointment_id, p_row_version);
  if v_a.status <> 'booked' then raise exception 'APPOINTMENT_CLOSED'; end if;
  if v_a.pay_choice = 'paid' then raise exception 'ALREADY_PAID'; end if;

  if p_choice = 'invoiced' then
    if p_payer_kind is null or p_payer_kind not in ('patient', 'insurer', 'employer', 'family') then
      raise exception 'INVALID_PAYER';
    end if;
    if p_payer_kind <> 'patient' and char_length(coalesce(v_payer_name, '')) < 2 then raise exception 'PAYER_NAME_REQUIRED'; end if;
    if char_length(coalesce(v_payer_name, 'ab')) > 120 then raise exception 'INVALID_REQUEST'; end if;
  end if;

  if p_choice = 'paid' then
    -- The fee of the appointment's type, as the bill opened at arrival would have it.
    select s.* into v_service from public.visit_type_services m
      join public.services s on s.organization_id = m.organization_id and s.id = m.service_id
      where m.organization_id = p_organization_id and m.visit_type = v_a.appointment_type and s.archived_at is null;
    select o.default_currency into v_currency from public.organizations o where o.id = p_organization_id;
    if v_service.id is not null then v_price := private.current_price(v_service.id); end if;
    if v_service.id is null or v_price.id is null or v_price.currency <> v_currency or v_price.amount_minor = 0
       or not private.billing_in_use(p_organization_id) then
      raise exception 'NO_VISIT_FEE';
    end if;
    insert into public.invoices (organization_id, facility_id, kind, patient_id, appointment_id, currency, created_by)
      values (p_organization_id, v_a.facility_id, 'patient', v_a.patient_id, v_a.id, v_currency, v_user)
      returning * into v_invoice;
    perform private.write_audit(p_organization_id, v_a.facility_id, 'invoice.create', 'invoice', v_invoice.id,
      jsonb_build_object('source', 'appointment'));
    insert into public.invoice_items (organization_id, invoice_id, service_id, description, unit_price_minor, quantity,
        line_total_minor, added_by)
      values (p_organization_id, v_invoice.id, v_service.id, v_service.name, v_price.amount_minor, 1, v_price.amount_minor, v_user);
    update public.invoices i set total_minor = v_price.amount_minor, updated_at = now(), row_version = i.row_version + 1
      where i.id = v_invoice.id returning * into v_invoice;
    v_invoice := private.issue_visit_draft(v_invoice, v_user, 'appointment');
    v_receipt := private.pay_invoice(p_organization_id, v_invoice,
      jsonb_build_array(jsonb_build_object('method', p_method, 'provider', p_provider, 'reference', p_reference,
                                           'amount_minor', v_invoice.total_minor)), v_user);
    insert into public.prepayments (organization_id, facility_id, patient_id, appointment_id, invoice_id, currency,
        amount_minor, created_by)
      values (p_organization_id, v_a.facility_id, v_a.patient_id, v_a.id, v_invoice.id, v_currency, v_invoice.total_minor, v_user);
  end if;

  update public.appointments a set pay_choice = p_choice,
      payer_kind = case when p_choice = 'invoiced' then p_payer_kind end,
      payer_name = case when p_choice = 'invoiced' then v_payer_name end,
      payer_due_on = case when p_choice = 'invoiced' then p_due_on end,
      pay_set_by = v_user, pay_set_at = now(), updated_at = now(), row_version = a.row_version + 1
    where a.id = v_a.id returning * into v_a;
  insert into public.appointment_events (organization_id, facility_id, appointment_id, event, actor_user_id, details)
    values (p_organization_id, v_a.facility_id, v_a.id, 'payment_set', v_user, jsonb_build_object('choice', p_choice));
  perform private.write_audit(p_organization_id, v_a.facility_id, 'appointment.payment', 'appointment', v_a.id,
    private.appointment_audit(v_a, jsonb_build_object('choice', p_choice, 'invoice_id', v_invoice.id)));

  v_response := private.appointment_json(v_a) || jsonb_build_object('receipt', v_receipt);
  perform private.idempotency_store('set_appointment_payment', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 4. Cancel (replaced from 20261220000001): a paid appointment asks what happens to the money
-- ---------------------------------------------------------------------------
--   p_money 'refund' : a refund request on the paid bill, in the same method, for an approver (Finance → requests)
--           'credit' : the patient keeps it; it pays their next visit's fee
-- Without money held, p_money is ignored.
drop function public.cancel_appointment(uuid, uuid, integer, text, text);
create function public.cancel_appointment(
  p_organization_id uuid, p_appointment_id uuid, p_row_version integer, p_reason text, p_idempotency_key text,
  p_money text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'appointment', p_appointment_id, 'version', p_row_version,
                       'reason', p_reason, 'money', p_money);
  v_existing jsonb;
  v_a public.appointments;
  v_p public.prepayments;
  v_invoice public.invoices;
  v_payment public.payments;
  v_adjustment public.billing_adjustments;
  v_left bigint;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('cancel_appointment', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'appointment.manage');
  v_a := private.lock_appointment(p_organization_id, p_appointment_id, p_row_version);
  if v_a.status <> 'booked' then raise exception 'APPOINTMENT_CLOSED'; end if;
  if p_reason is null or p_reason not in ('patient_request', 'clinic_request', 'other') then raise exception 'INVALID_REQUEST'; end if;

  select * into v_p from public.prepayments p where p.appointment_id = v_a.id and p.state = 'held' for update;
  if found then
    v_left := v_p.amount_minor - v_p.applied_minor;
    if p_money is null or p_money not in ('refund', 'credit') then raise exception 'MONEY_CHOICE_REQUIRED'; end if;
    if p_money = 'credit' then
      update public.prepayments p set state = 'credit', updated_at = now() where p.id = v_p.id;
    else
      select * into v_invoice from public.invoices i where i.id = v_p.invoice_id for update;
      if exists (select 1 from public.billing_adjustments a where a.invoice_id = v_invoice.id and a.status = 'pending') then
        raise exception 'ADJUSTMENT_PENDING';
      end if;
      -- Given back the way it was paid.
      select pm.* into v_payment from public.payment_allocations pa join public.payments pm on pm.id = pa.payment_id
        where pa.invoice_id = v_invoice.id order by pm.position limit 1;
      insert into public.billing_adjustments (organization_id, facility_id, invoice_id, kind, amount_minor, reason, method,
          provider, reference, invoice_version, requested_by)
        values (p_organization_id, v_invoice.facility_id, v_invoice.id, 'refund', v_left, 'Appointment cancelled',
                coalesce(v_payment.method, 'cash'), case when v_payment.method = 'mobile_money' then v_payment.provider end,
                null, v_invoice.row_version, v_user)
        returning * into v_adjustment;
      perform private.write_audit(p_organization_id, v_invoice.facility_id, 'adjustment.request', 'invoice', v_invoice.id,
        jsonb_build_object('kind', 'refund', 'amount_minor', v_left, 'invoice_number', v_invoice.invoice_number,
                           'source', 'appointment_cancel'));
      update public.prepayments p set state = 'refund_requested', adjustment_id = v_adjustment.id, updated_at = now()
        where p.id = v_p.id;
    end if;
  end if;

  update public.appointments a set status = 'cancelled', cancel_reason = p_reason, updated_at = now(),
      row_version = a.row_version + 1
    where a.id = v_a.id returning * into v_a;
  insert into public.appointment_events (organization_id, facility_id, appointment_id, event, actor_user_id, details)
    values (p_organization_id, v_a.facility_id, v_a.id, 'cancelled', v_user,
            jsonb_build_object('reason', p_reason, 'money', case when v_p.id is not null then p_money end));
  perform private.write_audit(p_organization_id, v_a.facility_id, 'appointment.cancel', 'appointment', v_a.id,
    private.appointment_audit(v_a, jsonb_build_object('reason', p_reason,
      'money', case when v_p.id is not null then p_money end, 'amount_minor', v_left)));
  v_response := private.appointment_json(v_a);
  perform private.idempotency_store('cancel_appointment', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- A refund request raised by a cancel: approved → given back; refused or withdrawn → the patient's credit.
create function private.prepayment_after_decision() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_p public.prepayments;
begin
  if new.status = old.status or new.status = 'pending' then return null; end if;
  select * into v_p from public.prepayments p where p.adjustment_id = new.id for update;
  if not found then return null; end if;
  update public.prepayments p set state = case when new.status = 'approved' then 'refunded' else 'credit' end,
      updated_at = now()
    where p.id = v_p.id;
  perform private.write_audit(v_p.organization_id, v_p.facility_id,
    case when new.status = 'approved' then 'prepayment.refunded' else 'prepayment.credit' end, 'invoice', v_p.invoice_id,
    jsonb_build_object('amount_minor', v_p.amount_minor - v_p.applied_minor, 'adjustment', new.status));
  return null;
end $$;
create trigger billing_adjustments_prepayment after update of status on public.billing_adjustments
  for each row execute function private.prepayment_after_decision();

-- ---------------------------------------------------------------------------
-- 5. At Next: money paid in advance pays the visit's fee
-- ---------------------------------------------------------------------------
-- The visit's fee line (opened at arrival from the visit type) leaves its bill when a prepayment can pay all of it:
-- first what was paid for this appointment, then the patient's credit (oldest first). What is left of the appointment's
-- own payment becomes credit. Returns the amount used.
create function private.use_prepayments(p_visit public.visits, p_appointment_id uuid, p_user uuid) returns bigint
language plpgsql set search_path = '' as $$
declare
  v_line public.invoice_items;
  v_invoice public.invoices;
  v_p public.prepayments;
  v_used bigint := 0;
begin
  select it.* into v_line from public.invoice_items it
    join public.invoices i on i.id = it.invoice_id
    join public.visit_type_services m on m.organization_id = i.organization_id and m.visit_type = p_visit.visit_type
      and m.service_id = it.service_id
    where i.visit_id = p_visit.id and i.status = 'draft'
    order by it.added_at limit 1;
  if v_line.id is not null then
    for v_p in
      select p.* from public.prepayments p
      join public.appointments a on a.id = p.appointment_id
      where p.organization_id = p_visit.organization_id
        and p.patient_id in (select private.patient_and_merged(p_visit.organization_id, p_visit.patient_id))
        and ((p.state = 'held' and (p.appointment_id = p_appointment_id or a.status = 'no_show')) or p.state = 'credit')
      order by (p.appointment_id is not distinct from p_appointment_id) desc, p.created_at
      for update of p
    loop
      if v_p.amount_minor - v_p.applied_minor >= v_line.line_total_minor and v_line.line_total_minor > 0 then
        select * into v_invoice from public.invoices i where i.id = v_line.invoice_id for update;
        delete from public.invoice_items it where it.id = v_line.id;
        update public.invoices i set total_minor = i.total_minor - v_line.line_total_minor, updated_at = now(),
            row_version = i.row_version + 1
          where i.id = v_invoice.id;
        insert into public.prepayment_uses (organization_id, prepayment_id, visit_id, service_id, amount_minor, used_by)
          values (p_visit.organization_id, v_p.id, p_visit.id, v_line.service_id, v_line.line_total_minor, p_user);
        update public.prepayments p set applied_minor = p.applied_minor + v_line.line_total_minor,
            state = case when p.applied_minor + v_line.line_total_minor = p.amount_minor then 'used' else p.state end,
            updated_at = now()
          where p.id = v_p.id;
        perform private.write_audit(p_visit.organization_id, p_visit.facility_id, 'prepayment.use', 'invoice', v_p.invoice_id,
          jsonb_build_object('visit_ticket', p_visit.ticket_number, 'amount_minor', v_line.line_total_minor,
                             'from', case when v_p.appointment_id = p_appointment_id then 'appointment' else 'credit' end));
        v_used := v_line.line_total_minor;
        exit;
      end if;
    end loop;
  end if;
  -- What is left of this appointment's own payment is the patient's credit from now on.
  update public.prepayments p set state = 'credit', updated_at = now()
    where p.appointment_id = p_appointment_id and p.state = 'held';
  return v_used;
end $$;

-- Replaced from 20270214000001: a visit paid in advance shows "paid", and a fee taken off by a prepayment is not missing.
create or replace function private.visit_payment(p_visit public.visits) returns jsonb
language sql stable set search_path = '' as $$
  with b as (
    select i.status, i.total_minor, i.payer_kind, i.billed_later_at is not null as later,
           case when i.status = 'draft' then i.total_minor
                when i.status in ('issued', 'partially_paid') then i.total_minor - i.paid_minor
                else 0 end as due,
           exists (select 1 from public.invoice_items it where it.invoice_id = i.id) as has_lines
    from public.invoices i
    where i.organization_id = p_visit.organization_id and i.visit_id = p_visit.id and i.status <> 'void'),
  pre as (select exists (select 1 from public.prepayment_uses u where u.visit_id = p_visit.id) as used)
  select jsonb_build_object(
    'pay_tag', case
      when coalesce(sum(b.due) filter (where not b.later), 0) > 0 then 'to_pay'
      when coalesce(sum(b.due) filter (where b.later), 0) > 0 then 'invoiced'
      when count(*) filter (where b.status = 'paid' and b.total_minor > 0) > 0 or (select used from pre) then 'paid'
      end,
    'due_minor', coalesce(sum(b.due) filter (where not b.later), 0),
    'invoiced_minor', coalesce(sum(b.due) filter (where b.later), 0),
    'payer_kind', (select b2.payer_kind from b b2 where b2.later and b2.due > 0 limit 1),
    'currency', (select o.default_currency from public.organizations o where o.id = p_visit.organization_id),
    'fee_missing', p_visit.visit_type <> 'lab_only' and p_visit.status <> 'cancelled'
                   and private.billing_in_use(p_visit.organization_id) and not coalesce(bool_or(b.has_lines), false)
                   and not (select used from pre))
  from b;
$$;

alter table public.appointment_events drop constraint appointment_events_event_check;
alter table public.appointment_events add constraint appointment_events_event_check
  check (event in ('booked', 'rescheduled', 'cancelled', 'no_show', 'checked_in', 'payment_set'));

-- Replaced from 20270218000001: money paid in advance is used first; with nothing left to pay the visit is "paid".
create or replace function public.arrive_visit(
  p_organization_id uuid, p_facility_id uuid, p_appointment_id uuid, p_appointment_row_version integer,
  p_walk_in_id uuid, p_urgent boolean, p_settle text, p_method text, p_provider text, p_reference text,
  p_payer_kind text, p_payer_name text, p_due_on date, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id, 'appointment', p_appointment_id,
                       'version', p_appointment_row_version, 'walk_in', p_walk_in_id, 'urgent', coalesce(p_urgent, false),
                       'settle', p_settle, 'method', p_method, 'provider', p_provider, 'reference', p_reference,
                       'payer_kind', p_payer_kind, 'payer_name', p_payer_name, 'due_on', p_due_on);
  v_existing jsonb;
  v_a public.appointments;
  v_card public.walk_in_cards;
  v_facility uuid;
  v_patient uuid;
  v_type text := 'consultation';
  v_assigned uuid;
  v_visit public.visits;
  v_tz text;
  v_used bigint := 0;
  v_due bigint;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('arrive_visit', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if p_settle is null or p_settle not in ('pay', 'bill', 'free', 'none') then raise exception 'INVALID_REQUEST'; end if;
  if p_settle = 'pay' then
    perform private.require_permission(p_organization_id, 'payment.record');
  elsif p_settle = 'bill' then
    perform private.require_permission(p_organization_id, 'invoice.bill_later');
  elsif not private.can_arrive(p_organization_id) then
    raise exception 'PERMISSION_DENIED';
  end if;
  if (p_appointment_id is null) = (p_walk_in_id is null) then raise exception 'INVALID_REQUEST'; end if;

  if p_appointment_id is not null then
    v_a := private.lock_appointment(p_organization_id, p_appointment_id, p_appointment_row_version);
    if v_a.status <> 'booked' then raise exception 'APPOINTMENT_CLOSED'; end if;
    v_tz := private.site_timezone(p_organization_id, v_a.facility_id);
    if (v_a.starts_at at time zone v_tz)::date <> (now() at time zone v_tz)::date then raise exception 'NOT_TODAY'; end if;
    v_facility := v_a.facility_id;
    v_patient := v_a.patient_id;
    v_type := v_a.appointment_type;
    v_assigned := v_a.membership_id;
  else
    select * into v_card from public.walk_in_cards c where c.organization_id = p_organization_id and c.id = p_walk_in_id
      for update;
    if not found then raise exception 'NOT_FOUND'; end if;
    if v_card.visit_id is not null or v_card.removed_at is not null then raise exception 'INVALID_TRANSITION'; end if;
    v_facility := v_card.facility_id;
    v_patient := v_card.patient_id;
  end if;
  perform private.require_site_member(p_organization_id, v_facility);

  v_visit := private.open_visit(p_organization_id, v_facility, v_patient, v_type,
                                case when coalesce(p_urgent, false) then 'urgent' else 'normal' end, v_assigned, v_user);
  update public.visits v set line_number = private.next_line_number(v_visit),
      appointment_id = v_a.id,
      pay_choice = case p_settle when 'pay' then 'paid' when 'bill' then 'invoiced' when 'free' then 'free' else 'unpaid' end
    where v.id = v_visit.id returning * into v_visit;
  if v_a.id is not null then
    update public.appointments a set status = 'checked_in', visit_id = v_visit.id, updated_at = now(),
        row_version = a.row_version + 1
      where a.id = v_a.id returning * into v_a;
    insert into public.appointment_events (organization_id, facility_id, appointment_id, event, actor_user_id, details)
      values (p_organization_id, v_a.facility_id, v_a.id, 'checked_in', v_user, jsonb_build_object('visit_id', v_visit.id));
    perform private.write_audit(p_organization_id, v_a.facility_id, 'appointment.check_in', 'appointment', v_a.id,
      private.appointment_audit(v_a, jsonb_build_object('ticket', v_visit.ticket_number, 'settle', p_settle)));
  else
    update public.walk_in_cards c set visit_id = v_visit.id, updated_at = now(), row_version = c.row_version + 1
      where c.id = v_card.id;
  end if;

  -- Money paid in advance (for this appointment, or the patient's credit) pays the fee first.
  v_used := private.use_prepayments(v_visit, v_a.id, v_user);
  v_due := (private.visit_payment(v_visit) ->> 'due_minor')::bigint;
  if p_settle = 'pay' then
    if v_due > 0 then
      perform public.take_visit_payment(p_organization_id, v_visit.id, p_method, p_provider, p_reference,
                                        p_idempotency_key || ':pay');
    end if;
  elsif p_settle = 'bill' then
    if v_due > 0 then
      perform public.bill_visit_later(p_organization_id, v_visit.id, p_payer_kind, p_payer_name, p_due_on,
                                      p_idempotency_key || ':bill');
    end if;
  elsif p_settle = 'free' then
    perform private.waive_visit_bills(v_visit, v_user);
  else
    perform private.issue_visit_bills(v_visit, v_user);
  end if;
  -- Paid in advance with nothing left to pay: "paid", whatever was pressed.
  if v_used > 0 and (private.visit_payment(v_visit) ->> 'due_minor')::bigint = 0 and p_settle in ('pay', 'none') then
    update public.visits v set pay_choice = 'paid' where v.id = v_visit.id returning * into v_visit;
  end if;
  perform private.write_audit(p_organization_id, v_facility, 'visit.arrived', 'visit', v_visit.id,
    jsonb_build_object('ticket', v_visit.ticket_number, 'line', v_visit.line_number, 'pay_choice', v_visit.pay_choice));

  select * into v_visit from public.visits v where v.id = v_visit.id;
  v_response := private.visit_json(v_visit) || jsonb_build_object('flow', private.visit_flow(v_visit),
    'appointment_id', v_a.id, 'line_number', v_visit.line_number, 'pay_choice', v_visit.pay_choice);
  perform private.idempotency_store('arrive_visit', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Replaced from 20270218000001: a booked card says how it was paid in advance, and the patient's credit.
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
          and ((v.status in ('checked_in', 'in_care') and v.waiting_for <> 'lab')
               or (v.status = 'clinically_closed' and v.outcome is distinct from 'left_open'
                   and (v.left_queue_at is null or private.visit_payment(v) ->> 'pay_tag' = 'to_pay')))) x),
      '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke execute on function private.prepayment_left(public.prepayments), private.patient_credit(uuid, uuid),
  private.appointment_prepaid(uuid), private.use_prepayments(public.visits, uuid, uuid),
  private.prepayment_after_decision() from public, anon, authenticated;
revoke execute on function public.set_appointment_payment(uuid, uuid, integer, text, text, text, text, text, text, date, text),
  public.cancel_appointment(uuid, uuid, integer, text, text, text) from public, anon;
grant execute on function public.set_appointment_payment(uuid, uuid, integer, text, text, text, text, text, text, date, text),
  public.cancel_appointment(uuid, uuid, integer, text, text, text) to authenticated;
