-- QlinicPal: arrival controls on the queue board (docs/feature-specs/queue-arrival-controls.md)
-- Needs human review: billing logic (Free waives the fee, Unpaid issues the bill as a debt), new walk-in card table,
-- the start of a visit no longer waits for payment.
--
--   1. A booked or walk-in card on "Booked" has Pay (Pay now / Invoice / Free / Unpaid), optional vital signs, and Next.
--      Next is the arrival: the appointment becomes "arrived" and the patient gets a line number for their doctor today.
--   2. Pay now needs payment.record (a real receipt). Invoice, Free and Unpaid are open to anyone at the desk: the
--      receptionist role gets invoice.bill_later.
--   3. Free waives the visit's fee (a 100 % discount on the visit bill, audited; an issued bill with nothing paid yet is
--      voided). Unpaid issues the bill at once, so it is a debt in Finance → Unpaid from the first minute.
--   4. Unpaid no longer holds the doctor; the card shows "Unpaid" in every column and stays on the board until it is
--      settled (paid, invoiced or free) or the site's day ends (the debt stays in Finance).
--   5. "Check a patient in" puts a walk-in card on "Booked" (walk_in_cards), shared by every desk of the site.
-- No applied migration is edited.

-- ---------------------------------------------------------------------------
-- 1. Visits: line number per doctor and day, the payment chosen at arrival
-- ---------------------------------------------------------------------------
alter table public.visits
  add column line_number integer check (line_number > 0),
  add column pay_choice text check (pay_choice in ('paid', 'invoiced', 'free', 'unpaid'));

-- Anyone at the desk may invoice (bill to pay later).
insert into public.role_permissions (role_id, permission_key)
  select r.id, 'invoice.bill_later' from public.roles r
  where r.organization_id is null and r.key in ('receptionist', 'cashier')
  on conflict do nothing;

-- ---------------------------------------------------------------------------
-- 2. Walk-in cards: a patient at the desk, on "Booked" until Next
-- ---------------------------------------------------------------------------
create table public.walk_in_cards (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  facility_id uuid not null,
  patient_id uuid not null,
  card_date date not null,
  visit_id uuid,
  removed_at timestamptz,
  created_by uuid not null references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  row_version integer not null default 1,
  unique (organization_id, id),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, patient_id) references public.patients (organization_id, id),
  foreign key (organization_id, visit_id) references public.visits (organization_id, id)
);
-- One open card per patient and site.
create unique index walk_in_cards_open on public.walk_in_cards (organization_id, facility_id, patient_id)
  where visit_id is null and removed_at is null;
create index walk_in_cards_day on public.walk_in_cards (organization_id, facility_id, card_date);
alter table public.walk_in_cards enable row level security;
-- No policies: read and written only through the board commands below (default deny).
revoke all on public.walk_in_cards from anon, authenticated;

-- Who may make an arrival: anyone at the desk.
create function private.can_arrive(p_organization_id uuid) returns boolean
language sql stable set search_path = '' as $$
  select app.has_permission(p_organization_id, 'visit.checkin') or app.has_permission(p_organization_id, 'payment.record')
      or app.has_permission(p_organization_id, 'invoice.bill_later');
$$;

create function public.add_walk_in_card(p_organization_id uuid, p_facility_id uuid, p_patient_id uuid,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id, 'patient', p_patient_id);
  v_existing jsonb;
  v_card public.walk_in_cards;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('add_walk_in_card', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not private.can_arrive(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  perform private.require_site_member(p_organization_id, p_facility_id);
  if not exists (select 1 from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id
                   and p.status <> 'merged') then
    raise exception 'NOT_FOUND';
  end if;
  if exists (select 1 from public.visits v where v.patient_id = p_patient_id and v.status in ('checked_in', 'in_care')) then
    raise exception 'ALREADY_CHECKED_IN';
  end if;
  -- An open card from an earlier day is closed first; today's is reused.
  update public.walk_in_cards c set removed_at = now(), updated_at = now(), row_version = c.row_version + 1
    where c.organization_id = p_organization_id and c.facility_id = p_facility_id and c.patient_id = p_patient_id
      and c.visit_id is null and c.removed_at is null
      and c.card_date < (now() at time zone private.site_timezone(p_organization_id, p_facility_id))::date;
  select * into v_card from public.walk_in_cards c
    where c.organization_id = p_organization_id and c.facility_id = p_facility_id and c.patient_id = p_patient_id
      and c.visit_id is null and c.removed_at is null;
  if not found then
    insert into public.walk_in_cards (organization_id, facility_id, patient_id, card_date, created_by)
      values (p_organization_id, p_facility_id, p_patient_id,
              (now() at time zone private.site_timezone(p_organization_id, p_facility_id))::date, v_user)
      returning * into v_card;
    perform private.write_audit(p_organization_id, p_facility_id, 'walk_in.add', 'walk_in_card', v_card.id,
      jsonb_build_object('patient_number', (select p.patient_number from public.patients p where p.id = p_patient_id)));
  end if;
  v_response := jsonb_build_object('walk_in_id', v_card.id, 'row_version', v_card.row_version);
  perform private.idempotency_store('add_walk_in_card', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- The patient left before Next: the card is taken off "Booked".
create function public.remove_walk_in_card(p_organization_id uuid, p_walk_in_id uuid, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'card', p_walk_in_id);
  v_existing jsonb;
  v_card public.walk_in_cards;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('remove_walk_in_card', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not private.can_arrive(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  select * into v_card from public.walk_in_cards c where c.organization_id = p_organization_id and c.id = p_walk_in_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_card.facility_id);
  if v_card.visit_id is not null or v_card.removed_at is not null then raise exception 'INVALID_TRANSITION'; end if;
  update public.walk_in_cards c set removed_at = now(), updated_at = now(), row_version = c.row_version + 1
    where c.id = p_walk_in_id;
  perform private.write_audit(p_organization_id, v_card.facility_id, 'walk_in.remove', 'walk_in_card', v_card.id, '{}'::jsonb);
  v_response := jsonb_build_object('walk_in_id', v_card.id, 'removed', true);
  perform private.idempotency_store('remove_walk_in_card', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 3. Free and Unpaid on a visit's bills
-- ---------------------------------------------------------------------------
-- Free: every open bill of the visit is waived. A draft gets a 100 % discount and is issued at 0 (paid); an issued bill
-- with nothing paid is voided. A bill already partly paid cannot be waived here (Finance handles refunds).
create function private.waive_visit_bills(p_visit public.visits, p_user uuid) returns integer
language plpgsql set search_path = '' as $$
declare
  v_invoice public.invoices;
  v_count integer := 0;
  v_subtotal bigint;
begin
  perform 1 from public.invoices i where i.visit_id = p_visit.id and i.status in ('draft', 'issued', 'partially_paid')
    order by i.id for update;
  for v_invoice in
    select * from public.invoices i where i.visit_id = p_visit.id and i.status in ('draft', 'issued', 'partially_paid')
      and i.total_minor > i.paid_minor order by i.created_at
  loop
    if v_invoice.paid_minor > 0 then raise exception 'NOT_WAIVABLE'; end if;
    if exists (select 1 from public.billing_adjustments a where a.invoice_id = v_invoice.id and a.status = 'pending') then
      raise exception 'ADJUSTMENT_PENDING';
    end if;
    if v_invoice.status = 'draft' then
      v_subtotal := v_invoice.total_minor + v_invoice.discount_minor;
      update public.invoices i set discount_minor = v_subtotal, total_minor = 0, discount_reason = 'Free visit',
          updated_at = now(), row_version = i.row_version + 1
        where i.id = v_invoice.id returning * into v_invoice;
      perform private.write_audit(p_visit.organization_id, v_invoice.facility_id, 'invoice.discount', 'invoice', v_invoice.id,
        jsonb_build_object('discount_minor', v_subtotal, 'subtotal_minor', v_subtotal, 'approval', false, 'free_visit', true));
      perform private.issue_visit_draft(v_invoice, p_user, 'free');
    else
      update public.invoices i set status = 'void', voided_at = now(), void_reason = 'Free visit',
          updated_at = now(), row_version = i.row_version + 1
        where i.id = v_invoice.id;
      perform private.write_audit(p_visit.organization_id, v_invoice.facility_id, 'invoice.void', 'invoice', v_invoice.id,
        jsonb_build_object('invoice_number', v_invoice.invoice_number, 'total_minor', v_invoice.total_minor,
                           'currency', v_invoice.currency, 'free_visit', true));
    end if;
    v_count := v_count + 1;
  end loop;
  return v_count;
end $$;

-- Unpaid: the visit's drafts are issued now, so what is owed is a debt in Finance → Unpaid at once.
create function private.issue_visit_bills(p_visit public.visits, p_user uuid) returns void
language plpgsql set search_path = '' as $$
declare
  v_invoice public.invoices;
begin
  for v_invoice in
    select * from public.invoices i where i.visit_id = p_visit.id and i.status = 'draft' and i.total_minor > 0
      and exists (select 1 from public.invoice_items it where it.invoice_id = i.id)
    order by i.created_at for update
  loop
    perform private.issue_visit_draft(v_invoice, p_user, 'unpaid_at_arrival');
  end loop;
end $$;

-- The next line number for this doctor (or for nobody in particular) at this site today.
create function private.next_line_number(p_visit public.visits) returns integer
language sql stable set search_path = '' as $$
  select coalesce(max(v.line_number), 0) + 1 from public.visits v
  where v.organization_id = p_visit.organization_id and v.facility_id = p_visit.facility_id
    and v.ticket_date = p_visit.ticket_date and v.id <> p_visit.id
    and v.assigned_membership_id is not distinct from p_visit.assigned_membership_id;
$$;

-- ---------------------------------------------------------------------------
-- 4. Next: the arrival (replaces arrive_visit from 20270216000001)
-- ---------------------------------------------------------------------------
--   p_settle 'pay'  : Pay now, cash or Mobile Money, the whole amount (payment.record)
--            'bill' : Invoice, billed to pay later (invoice.bill_later, now also reception)
--            'free' : the fee is waived (anyone at the desk)
--            'none' : Unpaid: the bill is issued and the patient goes to the doctor (anyone at the desk)
-- From a booked appointment (today's, still booked) or a walk-in card; one of the two.
drop function public.arrive_visit(uuid, uuid, uuid, integer, uuid, boolean, text, text, text, text, text, text, date, text);
create function public.arrive_visit(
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

  if p_settle = 'pay' then
    perform public.take_visit_payment(p_organization_id, v_visit.id, p_method, p_provider, p_reference,
                                      p_idempotency_key || ':pay');
  elsif p_settle = 'bill' then
    perform public.bill_visit_later(p_organization_id, v_visit.id, p_payer_kind, p_payer_name, p_due_on,
                                    p_idempotency_key || ':bill');
  elsif p_settle = 'free' then
    perform private.waive_visit_bills(v_visit, v_user);
  else
    perform private.issue_visit_bills(v_visit, v_user);
  end if;
  perform private.write_audit(p_organization_id, v_facility, 'visit.arrived', 'visit', v_visit.id,
    jsonb_build_object('ticket', v_visit.ticket_number, 'line', v_visit.line_number, 'pay_choice', v_visit.pay_choice));

  select * into v_visit from public.visits v where v.id = v_visit.id;
  v_response := private.visit_json(v_visit) || jsonb_build_object('flow', private.visit_flow(v_visit),
    'appointment_id', v_a.id, 'line_number', v_visit.line_number, 'pay_choice', v_visit.pay_choice);
  perform private.idempotency_store('arrive_visit', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- An Unpaid card is settled later, from any column: Invoice or Free (Pay now uses take_visit_payment).
create function public.settle_visit(p_organization_id uuid, p_visit_id uuid, p_settle text, p_payer_kind text,
  p_payer_name text, p_due_on date, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'settle', p_settle,
                       'payer_kind', p_payer_kind, 'payer_name', p_payer_name, 'due_on', p_due_on);
  v_existing jsonb;
  v_visit public.visits;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('settle_visit', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not private.can_arrive(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  if p_settle is null or p_settle not in ('bill', 'free') then raise exception 'INVALID_REQUEST'; end if;
  if p_settle = 'bill' then perform private.require_permission(p_organization_id, 'invoice.bill_later'); end if;
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_visit.facility_id);
  if p_settle = 'bill' then
    perform public.bill_visit_later(p_organization_id, p_visit_id, p_payer_kind, p_payer_name, p_due_on,
                                    p_idempotency_key || ':bill');
  elsif private.waive_visit_bills(v_visit, v_user) = 0 then
    raise exception 'NOTHING_TO_PAY';
  end if;
  update public.visits v set pay_choice = case when p_settle = 'bill' then 'invoiced' else 'free' end,
      updated_at = now(), row_version = v.row_version + 1
    where v.id = p_visit_id returning * into v_visit;
  perform private.write_audit(p_organization_id, v_visit.facility_id, 'visit.settled', 'visit', p_visit_id,
    jsonb_build_object('ticket', v_visit.ticket_number, 'pay_choice', v_visit.pay_choice));
  v_response := private.visit_json(v_visit) || jsonb_build_object('flow', private.visit_flow(v_visit),
    'pay_choice', v_visit.pay_choice);
  perform private.idempotency_store('settle_visit', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 5. Start: payment no longer holds the doctor (replaced from 20270216000001); "Unpaid" stays on the card.
-- ---------------------------------------------------------------------------
create or replace function public.start_visit(p_organization_id uuid, p_visit_id uuid, p_row_version integer,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'version', p_row_version);
  v_existing jsonb;
  v_visit public.visits;
  v_me uuid;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('start_visit', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'visit.close_clinical');
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  v_me := private.require_site_member(p_organization_id, v_visit.facility_id);
  if v_visit.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_visit.status <> 'checked_in' or v_visit.waiting_for = 'lab' then raise exception 'INVALID_TRANSITION'; end if;

  update public.visits v set status = 'in_care', waiting_for = 'doctor', with_membership_id = v_me, called_at = now(),
      updated_at = now(), row_version = v.row_version + 1
    where v.id = p_visit_id returning * into v_visit;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (p_organization_id, v_visit.facility_id, p_visit_id, 'called', v_user,
            jsonb_build_object('vitals', private.has_vitals(p_visit_id), 'unpaid', v_visit.pay_choice = 'unpaid'));
  perform private.write_audit(p_organization_id, v_visit.facility_id, 'visit.called', 'visit', p_visit_id,
    jsonb_build_object('ticket', v_visit.ticket_number, 'status', v_visit.status, 'waiting_for', v_visit.waiting_for));

  v_response := private.visit_json(v_visit) || jsonb_build_object('flow', private.visit_flow(v_visit));
  perform private.idempotency_store('start_visit', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 6. The board (replaced from 20270216000001): walk-in cards on "Booked", line numbers, the payment chosen, and
--    ended visits still owing money stay on "After visit" until settled.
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
    'booked', coalesce((
      select jsonb_agg(x.j order by x.at, x.id) from (
        select a.starts_at as at, a.id, jsonb_build_object(
                 'appointment_id', a.id, 'walk_in_id', null, 'row_version', a.row_version, 'starts_at', a.starts_at,
                 'appointment_type', a.appointment_type, 'membership_id', a.membership_id, 'doctor_name', pr.full_name,
                 'patient_id', p.id, 'patient_number', p.patient_number, 'family_name', p.family_name,
                 'given_names', p.given_names, 'sex', p.sex, 'date_of_birth', p.date_of_birth,
                 'dob_is_estimated', p.dob_is_estimated,
                 'incomplete', coalesce(btrim(p.address_text), '') = '',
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
revoke execute on function private.can_arrive(uuid), private.waive_visit_bills(public.visits, uuid),
  private.issue_visit_bills(public.visits, uuid), private.next_line_number(public.visits) from public, anon, authenticated;
revoke execute on function public.add_walk_in_card(uuid, uuid, uuid, text), public.remove_walk_in_card(uuid, uuid, text),
  public.arrive_visit(uuid, uuid, uuid, integer, uuid, boolean, text, text, text, text, text, text, date, text),
  public.settle_visit(uuid, uuid, text, text, text, date, text) from public, anon;
grant execute on function public.add_walk_in_card(uuid, uuid, uuid, text), public.remove_walk_in_card(uuid, uuid, text),
  public.arrive_visit(uuid, uuid, uuid, integer, uuid, boolean, text, text, text, text, text, text, date, text),
  public.settle_visit(uuid, uuid, text, text, text, date, text) to authenticated;
