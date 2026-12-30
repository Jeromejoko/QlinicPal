-- Today: payment is a status, checked once, at check-in (docs/feature-specs/03.08e-today-check-in.md, ADR 0019).
-- Needs human review: payment and access to the doctor. No payment, bill or audit record is changed, and nothing is deleted.
--   1. To pay is no longer a step: Expected, Waiting, With doctor, Done. The doctor is never held back by a payment.
--   2. check_in_visit: paid or nothing to pay goes to Waiting; unpaid needs the payment, Free, Billed to invoice or a reason, or
--      it is refused and nothing is kept. The older commands (arrive_visit, check_in_patient) refuse too.
--      pay_visit takes the money at any time. undo_visit_check_in takes back a check-in just made.
--   3. visit_check_ins: every check-in and undo, never changed: who, when, the amount left to pay and why.
--   4. Patients at To pay are in Waiting, still unpaid. All others keep their step.
--   5. Finance > Unpaid says why a visit's bill was left unpaid and who let it.
-- The app works before and after this migration. To go back: supabase/rollbacks/20270329000001_today_check_in_rollback.sql.
-- It can be run again after that, so what it adds is only added once.

-- ── 1. The log ──────────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.visit_check_ins (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  facility_id uuid not null,
  visit_id uuid not null,
  action text not null check (action in ('check_in', 'undo_check_in')),
  -- How the payment stood: settled, or left unpaid with a reason, or Free asked for or given, or billed to invoice.
  how text check (how in ('settled', 'unpaid', 'free', 'invoiced')),
  unpaid_minor bigint not null default 0 check (unpaid_minor >= 0),
  currency text not null,
  reason_code text check (reason_code in ('urgent', 'insurance', 'pay_later', 'other')),
  note text check (char_length(note) between 3 and 300),
  invoice_ids uuid[] not null default '{}',
  actor_user_id uuid not null references public.profiles (id),
  occurred_at timestamptz not null default clock_timestamp(),
  unique (organization_id, id),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, visit_id) references public.visits (organization_id, id),
  check ((action = 'check_in') = (how is not null)),
  check (coalesce(how = 'unpaid', false) = (reason_code is not null)),
  check (reason_code is distinct from 'other' or note is not null)
);
create index if not exists visit_check_ins_visit on public.visit_check_ins (visit_id, occurred_at);
create index if not exists visit_check_ins_unpaid on public.visit_check_ins using gin (invoice_ids) where how in ('unpaid', 'free');
alter table public.visit_check_ins enable row level security;
revoke all on public.visit_check_ins from anon, authenticated;
drop trigger if exists visit_check_ins_append_only on public.visit_check_ins;
create trigger visit_check_ins_append_only before update or delete on public.visit_check_ins
  for each row execute function private.forbid_change();

alter table public.appointment_events drop constraint if exists appointment_events_event_check;
alter table public.appointment_events add constraint appointment_events_event_check
  check (event in ('booked', 'rescheduled', 'cancelled', 'no_show', 'checked_in', 'payment_set', 'confirmed', 'check_in_undone'));

-- Patients at To pay now: their step becomes Waiting by itself (section 2). The move is written in their history.
insert into public.stage_moves (organization_id, facility_id, visit_id, board, from_stage, to_stage, reason, via)
  select v.organization_id, v.facility_id, v.id, private.visit_board(v), 'payment', 'waiting', 'migrated', 'migration'
  from public.visits v where v.status = 'checked_in' and v.left_queue_at is null and v.service = 'consultation'
    and v.gate_outcome is null;

-- ── 2. The steps and their rules ────────────────────────────────────────────────────────────────────────────────
create or replace function private.visit_stage(p_visit public.visits) returns text
language sql immutable set search_path = '' as $$
  select case when p_visit.status in ('cancelled', 'clinically_closed') or p_visit.left_queue_at is not null then 'done'
              when p_visit.status = 'in_care' then 'with_doctor'
              else 'waiting' end;
$$;

-- The decision columns still change only through a decision. The doctor no longer waits for one: check-in asks.
create or replace function private.visits_gate_rules() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.gate_outcome is distinct from old.gate_outcome
     and coalesce(current_setting('app.gate_write', true), '') <> 'on' then
    raise exception 'IMMUTABLE_RECORD';
  end if;
  if tg_op = 'INSERT' and new.gate_outcome is not null and coalesce(current_setting('app.gate_write', true), '') <> 'on' then
    raise exception 'IMMUTABLE_RECORD';
  end if;
  return new;
end $$;

-- Nothing is asked before the doctor any more.
create or replace function private.payment_required(p_visit public.visits) returns boolean
language sql stable set search_path = '' as $$
  select false;
$$;

-- ── 3. What is left to pay ──────────────────────────────────────────────────────────────────────────────────────
-- The visit's own bills, not those of tests or medicines only: these have their own page, label and payment.
create or replace function private.visit_bill_ids(p_visit_id uuid) returns uuid[]
language sql stable set search_path = '' as $$
  select coalesce(array_agg(i.id order by i.created_at, i.id), '{}') from public.invoices i
  where i.visit_id = p_visit_id and i.status <> 'void'
    and exists (select 1 from public.invoice_items it left join public.services s on s.organization_id = it.organization_id and s.id = it.service_id
                where it.invoice_id = i.id and coalesce(s.category, '') not in ('laboratory', 'medication'));
$$;

-- Everything still owed on them, also when it was billed later: Unpaid shows until the money is there.
create or replace function private.visit_unpaid(p_visit_id uuid) returns bigint
language sql stable set search_path = '' as $$
  select coalesce(sum(case when i.status = 'draft' then i.total_minor else i.total_minor - i.paid_minor end), 0)::bigint
  from public.invoices i
  where i.id = any (private.visit_bill_ids(p_visit_id)) and i.status in ('draft', 'issued', 'partially_paid');
$$;

create or replace function private.board_visit_json(p_visit public.visits) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
      'visit_id', p_visit.id, 'row_version', p_visit.row_version, 'ticket_number', p_visit.ticket_number,
      'pay_choice', p_visit.pay_choice, 'visit_type', p_visit.visit_type, 'priority', p_visit.priority,
      'status', p_visit.status, 'waiting_for', p_visit.waiting_for, 'ticket_date', p_visit.ticket_date,
      'checked_in_at', p_visit.checked_in_at, 'called_at', p_visit.called_at, 'closed_at', p_visit.closed_at,
      'left_queue_at', p_visit.left_queue_at, 'left_reason', p_visit.left_reason,
      'column', private.board_column(p_visit),
      'board', private.visit_board(p_visit), 'stage', private.visit_stage(p_visit),
      'gate_outcome', p_visit.gate_outcome, 'gate_at', p_visit.gate_at,
      'unpaid_minor', private.visit_unpaid(p_visit.id),
      'gate_prepaid', private.visit_prepaid(p_visit.id),
      'lab_stage', (select o.board_stage from public.lab_orders o where o.visit_id = p_visit.id
                      and o.board_stage not in ('done', 'cancelled') order by o.created_at desc limit 1),
      'next_stop', case when p_visit.status in ('checked_in', 'in_care') and p_visit.waiting_for in ('lab', 'pharmacy', 'imaging')
                          then p_visit.waiting_for
                        when p_visit.next_stop is not null then p_visit.next_stop
                        when p_visit.after_lab then 'lab' when p_visit.after_pharmacy then 'pharmacy'
                        when p_visit.status = 'clinically_closed' then 'cashier' end,
      'after_lab', p_visit.after_lab, 'after_pharmacy', p_visit.after_pharmacy,
      'settled', private.visit_settled(p_visit),
      'waiver', (select w.status from public.visit_waivers w where w.visit_id = p_visit.id and w.lab_order_id is null
                 order by w.requested_at desc limit 1),
      'stale', private.board_column(p_visit) = 'with_doctor' and p_visit.called_at is not null
               and p_visit.called_at < now() - make_interval(hours => o.queue_stale_hours),
      'to_close', private.board_column(p_visit) <> 'done'
                  and (p_visit.ticket_date < (now() at time zone f.timezone)::date or private.site_day_over(f)),
      'patient_id', p.id, 'patient_number', p.patient_number, 'family_name', p.family_name,
      'given_names', p.given_names, 'sex', p.sex, 'date_of_birth', p.date_of_birth,
      'dob_is_estimated', p.dob_is_estimated,
      'assigned_membership_id', p_visit.assigned_membership_id, 'assigned_name', ap.full_name,
      'with_membership_id', p_visit.with_membership_id, 'with_name', wp.full_name,
      'department_id', p_visit.department_id,
      'department_name', (select d.name from public.departments d where d.id = p_visit.department_id),
      'appointment_id', p_visit.appointment_id)
    || (private.visit_flow(p_visit) - 'journey' - 'to_pay')
    || private.visit_bill_tag(p_visit)
  from public.patients p
  join public.organizations o on o.id = p_visit.organization_id
  join public.facilities f on f.organization_id = p_visit.organization_id and f.id = p_visit.facility_id
  left join public.memberships am on am.organization_id = p_visit.organization_id and am.id = p_visit.assigned_membership_id
  left join public.profiles ap on ap.id = am.user_id
  left join public.memberships wm on wm.organization_id = p_visit.organization_id and wm.id = p_visit.with_membership_id
  left join public.profiles wp on wp.id = wm.user_id
  where p.id = p_visit.patient_id;
$$;

create or replace function public.reception_board(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_board jsonb := private.reception_board_uat(p_organization_id, p_facility_id);
  v_fee bigint := private.visit_type_fee(p_organization_id, 'follow_up');
begin
  -- Expected: a follow-up's card or appointment carries its follow-up (and, for a card, its type, doctor and price).
  v_board := jsonb_set(v_board, '{booked}', coalesce((
    select jsonb_agg(case
        when f.id is null then x.e
        when c.id is null then x.e || jsonb_build_object('follow_up_id', f.id, 'lab_results', private.follow_up_json(f) -> 'lab_results')
        else x.e || jsonb_build_object('appointment_type', 'follow_up', 'follow_up_id', f.id, 'membership_id', c.membership_id,
               'doctor_name', (select pr.full_name from public.memberships m
                               join public.profiles pr on pr.id = m.user_id where m.id = c.membership_id),
               'fee_minor', coalesce(v_fee, 0), 'pay_first', private.pay_first(p_organization_id, v_fee),
               'price_missing', private.billing_in_use(p_organization_id) and v_fee is null,
               'lab_results', private.follow_up_json(f) -> 'lab_results') end
      order by x.ord)
    from jsonb_array_elements(coalesce(v_board -> 'booked', '[]'::jsonb)) with ordinality x(e, ord)
    left join public.walk_in_cards c on c.id = nullif(x.e ->> 'walk_in_id', '')::uuid
    left join public.follow_ups f on f.organization_id = p_organization_id
      and (f.id = c.follow_up_id or (c.id is null and f.appointment_id = nullif(x.e ->> 'appointment_id', '')::uuid))),
    '[]'::jsonb));
  -- Today's visits that came from a follow-up: Results not ready / ready (it never blocks).
  v_board := jsonb_set(v_board, '{visits}', coalesce((
    select jsonb_agg(case when f.id is null then x.e
                          else x.e || jsonb_build_object('follow_up_id', f.id,
                                 'lab_results', private.follow_up_json(f) -> 'lab_results') end order by x.ord)
    from jsonb_array_elements(coalesce(v_board -> 'visits', '[]'::jsonb)) with ordinality x(e, ord)
    left join public.follow_ups f on f.organization_id = p_organization_id
      and f.arrived_visit_id = nullif(x.e ->> 'visit_id', '')::uuid), '[]'::jsonb));
  -- Sent for tests today and back in Waiting: "At lab" until every result is checked, then "Results ready".
  v_board := jsonb_set(v_board, '{visits}', coalesce((
    select jsonb_agg(case when v.id is null then x.e
                          else x.e || jsonb_build_object('at_lab_since', v.at_lab_since, 'lab_wait', private.visit_lab_wait(v)) end
                     order by x.ord)
    from jsonb_array_elements(coalesce(v_board -> 'visits', '[]'::jsonb)) with ordinality x(e, ord)
    left join public.visits v on v.organization_id = p_organization_id and v.at_lab_since is not null
      and v.id = nullif(x.e ->> 'visit_id', '')::uuid), '[]'::jsonb));
  -- The Laboratory tab: every request still on the Laboratory board, whoever asked for it and whatever its day.
  -- `check_in`: this database checks the payment at check-in (ADR 0019). The app asks for To pay without it.
  return v_board || jsonb_build_object('check_in', true, 'lab_open', (
    select count(*) from public.lab_orders o
    where o.organization_id = p_organization_id and o.facility_id = p_facility_id
      and o.board_stage not in ('done', 'cancelled')));
end $$;

-- ── 4. Check-in ─────────────────────────────────────────────────────────────────────────────────────────────────
create or replace function private.log_check_in(p_visit public.visits, p_reason_code text, p_note text, p_user uuid) returns void
language plpgsql set search_path = '' as $$
declare
  v_how text := case when p_visit.gate_outcome = 'pay_later' then 'unpaid' when p_visit.gate_outcome = 'invoiced' then 'invoiced'
                     when p_visit.gate_outcome = 'free' or p_visit.gate_outcome is null and exists (
                       select 1 from public.visit_waivers w where w.visit_id = p_visit.id and w.lab_order_id is null and w.status = 'pending')
                       then 'free'
                     else 'settled' end;
begin
  insert into public.visit_check_ins (organization_id, facility_id, visit_id, action, how, unpaid_minor, currency, reason_code, note,
      invoice_ids, actor_user_id)
    values (p_visit.organization_id, p_visit.facility_id, p_visit.id, 'check_in', v_how, private.visit_unpaid(p_visit.id),
      (select o.default_currency from public.organizations o where o.id = p_visit.organization_id),
      case when v_how = 'unpaid' then coalesce(p_reason_code, 'urgent') end, case when v_how in ('unpaid', 'free') then p_note end,
      private.visit_bill_ids(p_visit.id), p_user);
end $$;

-- An older app checks a patient in with nothing about the payment: refused when something is due, except for an urgent patient.
create or replace function private.settle_check_in(p_visit public.visits, p_user uuid) returns void
language plpgsql set search_path = '' as $$
declare
  v_visit public.visits;
  v_unpaid bigint;
begin
  if p_visit.service <> 'consultation' then return; end if;
  v_unpaid := private.visit_unpaid(p_visit.id);
  if v_unpaid > 0 then
    if p_visit.priority <> 'urgent' and p_visit.visit_type <> 'emergency' then
      raise exception 'PAYMENT_NOT_RECEIVED' using detail = jsonb_build_object('due_minor', v_unpaid, 'currency',
        (select o.default_currency from public.organizations o where o.id = p_visit.organization_id))::text;
    end if;
    perform set_config('app.unpaid_reason', 'urgent', true);
    perform private.gate_decide(p_visit, null::public.lab_orders, 'pay_later', null, null, null, null, 'Urgent', null, null, null, null,
                                'check_in', p_user);
    perform set_config('app.unpaid_reason', '', true);
  else
    perform private.gate_auto(p_visit.id, null, 'check_in');
  end if;
  select * into v_visit from public.visits v where v.id = p_visit.id;
  perform private.log_check_in(v_visit, 'urgent', null, p_user);
end $$;

create or replace function private.check_in_result(p_visit public.visits, p_appointment_id uuid, p_receipts uuid[], p_undo boolean)
returns jsonb
language sql stable set search_path = '' as $$
  select private.visit_json(p_visit) || jsonb_build_object('flow', private.visit_flow(p_visit),
    'appointment_id', p_appointment_id, 'service_label', private.service_label(p_visit), 'pay_choice', p_visit.pay_choice,
    'line_number', p_visit.line_number, 'stage', private.visit_stage(p_visit), 'gate_outcome', p_visit.gate_outcome,
    'unpaid_minor', private.visit_unpaid(p_visit.id), 'receipt_ids', to_jsonb(p_receipts),
    'can_undo', p_undo and coalesce(p_visit.gate_outcome in ('pay_later', 'covered'), false));
$$;

create or replace function public.check_in_patient(
  p_organization_id uuid,
  p_facility_id uuid,
  p_patient_id uuid,
  p_visit_type text,
  p_priority text,
  p_waiting_for text,
  p_department_id uuid,
  p_assigned_membership_id uuid,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id, 'patient', p_patient_id,
                       'type', p_visit_type, 'priority', p_priority, 'waiting_for', p_waiting_for,
                       'department', p_department_id, 'assigned', p_assigned_membership_id);
  v_existing jsonb;
  v_patient public.patients;
  v_timezone text;
  v_date date;
  v_visit public.visits;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('check_in_patient', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'visit.checkin');
  perform private.require_site_member(p_organization_id, p_facility_id);

  select f.timezone into v_timezone from public.facilities f
    where f.organization_id = p_organization_id and f.id = p_facility_id and f.archived_at is null
    for update;  -- one check-in at a time per site, so tickets are handed out in order
  if not found then raise exception 'NOT_FOUND'; end if;
  select * into v_patient from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_patient.status = 'merged' then raise exception 'PATIENT_MERGED'; end if; if v_patient.status = 'removed' then raise exception 'PATIENT_REMOVED'; end if;
  if p_visit_type is null or p_visit_type not in ('consultation', 'follow_up', 'emergency', 'lab_only', 'procedure') then
    raise exception 'INVALID_VISIT_TYPE';
  end if;
  if coalesce(p_priority, 'normal') not in ('normal', 'urgent') or coalesce(p_waiting_for, 'triage') not in ('triage', 'doctor') then
    raise exception 'INVALID_REQUEST';
  end if;
  perform private.check_assignment(p_organization_id, p_facility_id, p_department_id, p_assigned_membership_id);
  if exists (select 1 from public.visits v where v.patient_id = p_patient_id and v.status in ('checked_in', 'in_care')) then
    raise exception 'ALREADY_CHECKED_IN';
  end if;

  -- The ticket counts per site and per day in the site's own timezone.
  v_date := (now() at time zone v_timezone)::date;
  begin
  insert into public.visits (organization_id, facility_id, patient_id, ticket_number, ticket_date, visit_type, priority,
      waiting_for, department_id, assigned_membership_id, created_by)
    values (p_organization_id, p_facility_id, p_patient_id,
      private.next_number(p_organization_id, p_facility_id, 'visit_ticket', v_date::text), v_date, p_visit_type,
      coalesce(p_priority, 'normal'), coalesce(p_waiting_for, 'triage'), p_department_id, p_assigned_membership_id, v_user)
    returning * into v_visit;
  exception when unique_violation then
    raise exception 'ALREADY_CHECKED_IN';  -- checked in at the same moment at another site
  end;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (p_organization_id, p_facility_id, v_visit.id, 'checked_in', v_user,
            jsonb_build_object('priority', v_visit.priority, 'waiting_for', v_visit.waiting_for));
  perform private.write_audit(p_organization_id, p_facility_id, 'visit.check_in', 'visit', v_visit.id,
    jsonb_build_object('patient_number', v_patient.patient_number, 'ticket', v_visit.ticket_number,
                       'visit_type', v_visit.visit_type, 'priority', v_visit.priority));

  -- The payment is checked once, here (ADR 0019). check_in_visit does it itself, with the payment or the reason.
  if coalesce(current_setting('app.check_in_asks', true), '') <> 'on' then
    perform private.settle_check_in(v_visit, v_user);
    select * into v_visit from public.visits v where v.id = v_visit.id;
  end if;

  v_response := private.visit_json(v_visit);
  perform private.idempotency_store('check_in_patient', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- The body of arrive_visit (20270320000001), for every command that checks a patient in. p_ask: the app can show the payment
-- sheet, so an unpaid check-in is refused for an urgent patient too, and the sheet already has "Urgent" selected.
create or replace function private.arrive(
  p_organization_id uuid, p_facility_id uuid, p_appointment_id uuid, p_appointment_row_version integer,
  p_walk_in_id uuid, p_patient jsonb, p_urgent boolean, p_settle text, p_amount_minor bigint, p_method text, p_provider text,
  p_reference text, p_payer_kind text, p_payer_name text, p_due_on date, p_reason_code text, p_waive_reason text,
  p_waive_approver uuid, p_ask boolean, p_key text, v_user uuid
) returns jsonb
language plpgsql set search_path = '' as $$
declare
  v_a public.appointments;
  v_card public.walk_in_cards;
  v_facility uuid;
  v_patient uuid;
  v_type text := 'consultation';
  v_assigned uuid;
  v_visit public.visits;
  v_tz text;
  v_used bigint := 0;
  v_unpaid bigint;
  v_code text := case when p_settle = 'emergency' then coalesce(p_reason_code, 'urgent') end;
  v_note text := nullif(btrim(coalesce(p_waive_reason, '')), '');
  v_urgent boolean := coalesce(p_urgent, false) or coalesce(v_code = 'urgent', false);
  v_settle text := p_settle;
  v_no_price boolean;
  v_prepaid boolean;
  v_gate jsonb;
begin
  if p_settle is null or p_settle not in ('pay', 'bill', 'waive', 'emergency', 'none') then raise exception 'INVALID_REQUEST'; end if;
  if p_settle = 'pay' then
    perform private.require_permission(p_organization_id, 'payment.record');
  elsif p_settle = 'bill' then
    perform private.require_permission(p_organization_id, 'invoice.bill_later');
  elsif not private.can_arrive(p_organization_id) then
    raise exception 'PERMISSION_DENIED';
  end if;
  if num_nonnulls(p_appointment_id, p_walk_in_id, p_patient) <> 1 then raise exception 'INVALID_REQUEST'; end if;
  if v_code not in ('urgent', 'insurance', 'pay_later', 'other') then raise exception 'INVALID_REASON'; end if;
  if v_code is not null and (char_length(v_note) not between 3 and 300
     or (v_note is null and (v_code = 'other' or p_reason_code is null))) then
    raise exception 'REASON_REQUIRED';
  end if;

  if p_appointment_id is not null then
    v_a := private.lock_appointment(p_organization_id, p_appointment_id, p_appointment_row_version);
    if v_a.status <> 'booked' then raise exception 'APPOINTMENT_CLOSED'; end if;
    v_tz := private.site_timezone(p_organization_id, v_a.facility_id);
    if (v_a.starts_at at time zone v_tz)::date <> (now() at time zone v_tz)::date then raise exception 'NOT_TODAY'; end if;
    v_facility := v_a.facility_id;
    v_patient := v_a.patient_id;
    v_type := v_a.appointment_type;
    v_assigned := v_a.membership_id;
  elsif p_patient is not null then
    v_facility := p_facility_id;
    v_type := p_patient ->> 'visit_type';
  else
    select * into v_card from public.walk_in_cards c where c.organization_id = p_organization_id and c.id = p_walk_in_id
      for update;
    if not found then raise exception 'NOT_FOUND'; end if;
    if v_card.visit_id is not null or v_card.removed_at is not null then raise exception 'INVALID_TRANSITION'; end if;
    v_facility := v_card.facility_id;
    v_patient := v_card.patient_id;
    -- A follow-up's card (add_follow_up_card): a follow-up visit with its doctor.
    v_type := coalesce(v_card.visit_type, 'consultation');
    v_assigned := v_card.membership_id;
  end if;
  perform private.require_site_member(p_organization_id, v_facility);
  -- Prepaid appointments already hold their money; an emergency never waits for a price.
  v_urgent := v_urgent or coalesce(v_type = 'emergency', false);
  v_prepaid := private.appointment_prepaid(v_a.id) > 0;
  if p_patient is null and not v_prepaid then
    perform private.require_check_in_price(p_organization_id, v_type, v_urgent);
  end if;

  if p_patient is not null then
    -- From the patient's own page: any type of visit, with its room and doctor.
    perform set_config('app.check_in_asks', 'on', true);
    v_visit.id := (public.check_in_patient(p_organization_id, v_facility, (p_patient ->> 'patient_id')::uuid, v_type,
      case when v_urgent then 'urgent' else 'normal' end, p_patient ->> 'waiting_for', (p_patient ->> 'department_id')::uuid,
      (p_patient ->> 'assigned_membership_id')::uuid, p_key || ':visit') ->> 'id')::uuid;
    perform set_config('app.check_in_asks', '', true);
    select * into v_visit from public.visits v where v.id = v_visit.id;
    -- Only consultations are paid at check-in; the laboratory asks for its own requests.
    if v_visit.service <> 'consultation' then
      if p_settle <> 'none' then raise exception 'NOT_A_CONSULTATION'; end if;
      return private.check_in_result(v_visit, null, '{}', false);
    end if;
  else
    v_visit := private.open_visit(p_organization_id, v_facility, v_patient, v_type,
                                  case when v_urgent then 'urgent' else 'normal' end, v_assigned, v_user);
  end if;
  update public.visits v set line_number = private.next_line_number(v_visit),
      appointment_id = v_a.id,
      pay_choice = case p_settle when 'pay' then 'paid' when 'bill' then 'invoiced' when 'emergency' then 'invoiced'
                                 when 'waive' then 'waived' else 'unpaid' end
    where v.id = v_visit.id returning * into v_visit;
  if v_a.id is not null then
    update public.appointments a set status = 'checked_in', visit_id = v_visit.id, updated_at = now(),
        row_version = a.row_version + 1
      where a.id = v_a.id returning * into v_a;
    insert into public.appointment_events (organization_id, facility_id, appointment_id, event, actor_user_id, details)
      values (p_organization_id, v_a.facility_id, v_a.id, 'checked_in', v_user, jsonb_build_object('visit_id', v_visit.id));
    perform private.write_audit(p_organization_id, v_a.facility_id, 'appointment.check_in', 'appointment', v_a.id,
      private.appointment_audit(v_a, jsonb_build_object('ticket', v_visit.ticket_number, 'settle', p_settle)));
  elsif v_card.id is not null then
    update public.walk_in_cards c set visit_id = v_visit.id, updated_at = now(), row_version = c.row_version + 1
      where c.id = v_card.id;
    if v_card.follow_up_id is not null then
      update public.follow_ups f set arrived_visit_id = v_visit.id, updated_at = now(), row_version = f.row_version + 1
        where f.id = v_card.follow_up_id and f.arrived_visit_id is null and f.closed_at is null;
      if not found then raise exception 'FOLLOW_UP_CLOSED'; end if;
    end if;
  end if;

  v_used := private.use_prepayments(v_visit, v_a.id, v_user);
  select * into v_visit from public.visits v where v.id = v_visit.id;
  v_unpaid := private.visit_unpaid(v_visit.id);
  v_no_price := v_used = 0 and private.billing_in_use(p_organization_id) and v_type not in ('lab_only', 'pharmacy_only')
                and private.visit_type_fee(p_organization_id, v_type) is null;
  if v_settle = 'none' and v_urgent and (v_no_price or (v_unpaid > 0 and not p_ask)) then
    -- An urgent patient is never held back: without a price nothing can be asked, and an older app cannot ask.
    v_settle := 'emergency';
    v_code := 'urgent';
  end if;
  if v_settle = 'none' then
    perform private.gate_auto(v_visit.id, null, 'check_in');
    if v_unpaid > 0 then
      -- Nothing is kept: the patient stays in Expected until it is paid or someone says why not.
      raise exception 'PAYMENT_NOT_RECEIVED' using detail = jsonb_build_object('due_minor', v_unpaid, 'currency',
        (select o.default_currency from public.organizations o where o.id = p_organization_id))::text;
    end if;
    perform private.issue_visit_bills(v_visit, v_user);
  else
    if v_settle = 'emergency' then perform set_config('app.unpaid_reason', v_code, true); end if;
    v_gate := private.gate_decide(v_visit, null::public.lab_orders,
      case v_settle when 'pay' then 'paid' when 'bill' then 'invoiced' when 'emergency' then 'pay_later' else 'free' end,
      p_amount_minor, p_method, p_provider, p_reference,
      case when v_settle = 'emergency' then coalesce(v_note, case v_code when 'urgent' then 'Urgent' when 'insurance' then 'Insurance'
                                                                  else 'Pay later' end) else p_waive_reason end,
      p_waive_approver, p_payer_kind, p_payer_name, p_due_on, 'check_in', v_user);
    perform set_config('app.unpaid_reason', '', true);
    -- A Free request: the bill stays a draft until the approver decides (a rejection issues it).
    perform private.gate_auto(v_visit.id, null, 'check_in');
  end if;
  if v_used > 0 and (private.visit_payment(v_visit) ->> 'due_minor')::bigint = 0 and p_settle in ('pay', 'none') then
    update public.visits v set pay_choice = 'paid' where v.id = v_visit.id;
  end if;
  select * into v_visit from public.visits v where v.id = v_visit.id;
  perform private.write_audit(p_organization_id, v_facility, 'visit.arrived', 'visit', v_visit.id,
    jsonb_build_object('ticket', private.service_label(v_visit), 'pay_choice', v_visit.pay_choice,
                       'gate', v_visit.gate_outcome));
  perform private.log_check_in(v_visit, v_code, v_note, v_user);
  return private.check_in_result(v_visit, v_a.id, coalesce((select array_agg(r::uuid) from jsonb_array_elements_text(v_gate -> 'receipt_ids') r), '{}'),
    p_patient is null and v_used = 0 and not v_prepaid);
end $$;

create or replace function public.arrive_visit(
  p_organization_id uuid, p_facility_id uuid, p_appointment_id uuid, p_appointment_row_version integer,
  p_walk_in_id uuid, p_urgent boolean, p_settle text, p_method text, p_provider text, p_reference text,
  p_payer_kind text, p_payer_name text, p_due_on date, p_idempotency_key text,
  p_waive_reason text default null, p_waive_approver uuid default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id, 'appointment', p_appointment_id,
                       'version', p_appointment_row_version, 'walk_in', p_walk_in_id, 'urgent', coalesce(p_urgent, false),
                       'settle', p_settle, 'method', p_method, 'provider', p_provider, 'reference', p_reference,
                       'payer_kind', p_payer_kind, 'payer_name', p_payer_name, 'due_on', p_due_on,
                       'waive_reason', p_waive_reason, 'waive_approver', p_waive_approver);
  v_existing jsonb;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('arrive_visit', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  v_response := private.arrive(p_organization_id, p_facility_id, p_appointment_id, p_appointment_row_version, p_walk_in_id, null,
    p_urgent, p_settle, null, p_method, p_provider, p_reference, p_payer_kind, p_payer_name, p_due_on, null, p_waive_reason,
    p_waive_approver, false, p_idempotency_key, v_user);
  perform private.idempotency_store('arrive_visit', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Checks a patient in. p_target names who, one of: {appointment_id, row_version}, {walk_in_id}, {follow_up_id, row_version} or
-- {patient_id, visit_type, waiting_for, department_id, assigned_membership_id}. p_settle says how the payment stands, or null:
--   {how: 'paid', amount_minor, method, provider, reference} · {how: 'unpaid', reason_code, note} · {how: 'free', note, approver_id}
--   · {how: 'invoiced', payer_kind, payer_name, due_on}
-- With null, an unpaid check-in is refused (PAYMENT_NOT_RECEIVED, the amount in its detail) and nothing is kept.
create or replace function public.check_in_visit(p_organization_id uuid, p_facility_id uuid, p_target jsonb, p_urgent boolean,
  p_settle jsonb, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id, 'target', p_target,
                       'urgent', coalesce(p_urgent, false), 'settle', p_settle);
  v_existing jsonb;
  v_how text := p_settle ->> 'how';
  v_walk_in uuid := (p_target ->> 'walk_in_id')::uuid;
  v_response jsonb;
begin
  if not private.can_arrive(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  v_existing := private.idempotency_lookup('check_in_visit', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if jsonb_typeof(p_target) is distinct from 'object' or jsonb_typeof(coalesce(p_settle, '{"how": "none"}')) <> 'object'
     or num_nonnulls(p_target ->> 'appointment_id', p_target ->> 'walk_in_id', p_target ->> 'follow_up_id', p_target ->> 'patient_id') <> 1
     or (p_settle is not null and (v_how is null or v_how not in ('paid', 'unpaid', 'free', 'invoiced'))) then
    raise exception 'INVALID_REQUEST';
  end if;
  if v_how = 'unpaid' and p_settle ->> 'reason_code' is null then raise exception 'INVALID_REASON'; end if;
  -- The amount the person saw and took; refused when the price changed meanwhile.
  if v_how = 'paid' and (jsonb_typeof(p_settle -> 'amount_minor') is distinct from 'number'
                         or (p_settle ->> 'amount_minor') !~ '^\d{1,13}$') then
    raise exception 'AMOUNT_CHANGED';
  end if;
  if p_target ->> 'follow_up_id' is not null then
    v_walk_in := (public.add_follow_up_card(p_organization_id, (p_target ->> 'follow_up_id')::uuid, (p_target ->> 'row_version')::integer,
                                            p_idempotency_key || ':card') ->> 'walk_in_id')::uuid;
  end if;
  v_response := private.arrive(p_organization_id, p_facility_id, (p_target ->> 'appointment_id')::uuid, (p_target ->> 'row_version')::integer,
    v_walk_in, case when p_target ->> 'patient_id' is not null then p_target end, p_urgent,
    case v_how when 'paid' then 'pay' when 'unpaid' then 'emergency' when 'free' then 'waive' when 'invoiced' then 'bill' else 'none' end,
    case when v_how = 'paid' then (p_settle ->> 'amount_minor')::bigint end, p_settle ->> 'method', p_settle ->> 'provider',
    p_settle ->> 'reference', p_settle ->> 'payer_kind', p_settle ->> 'payer_name', (p_settle ->> 'due_on')::date,
    p_settle ->> 'reason_code', p_settle ->> 'note', (p_settle ->> 'approver_id')::uuid, true, p_idempotency_key, v_user);
  perform private.idempotency_store('check_in_visit', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Takes everything left to pay on the visit's own bills, at any step, without moving the patient. All or nothing.
create or replace function public.pay_visit(p_organization_id uuid, p_visit_id uuid, p_payment jsonb, p_idempotency_key text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'payment', p_payment);
  v_existing jsonb;
  v_visit public.visits;
  v_invoice public.invoices;
  v_receipts uuid[] := '{}';
  v_method text := p_payment ->> 'method';
  v_due bigint;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('pay_visit', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'payment.record');
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_visit.facility_id);
  if v_visit.status = 'cancelled' then raise exception 'INVALID_TRANSITION'; end if;
  perform 1 from public.invoices i where i.visit_id = v_visit.id and i.status in ('draft', 'issued', 'partially_paid')
    order by i.id for update;
  v_due := private.visit_unpaid(v_visit.id);
  if v_due = 0 then raise exception 'NOTHING_TO_PAY'; end if;
  if jsonb_typeof(p_payment -> 'amount_minor') is distinct from 'number' or (p_payment ->> 'amount_minor')::numeric <> v_due then
    raise exception 'AMOUNT_CHANGED';
  end if;
  if exists (select 1 from public.visit_waivers w where w.visit_id = v_visit.id and w.lab_order_id is null and w.status = 'pending') then
    raise exception 'WAIVER_PENDING';
  end if;
  if v_method = 'cash' and not exists (select 1 from public.cash_sessions s where s.organization_id = p_organization_id
       and s.facility_id = v_visit.facility_id and s.cashier_id = v_user and s.status = 'open') then
    raise exception 'NO_OPEN_REGISTER';
  end if;
  for v_invoice in select * from public.invoices i where i.id = any (private.visit_bill_ids(v_visit.id))
      and ((i.status = 'draft' and i.total_minor > 0) or (i.status in ('issued', 'partially_paid') and i.total_minor > i.paid_minor))
    order by i.created_at, i.id
  loop
    if v_invoice.status = 'draft' then v_invoice := private.issue_visit_draft(v_invoice, v_user, 'queue'); end if;
    v_receipts := v_receipts || (private.pay_invoice(p_organization_id, v_invoice, jsonb_build_array(jsonb_build_object('method', v_method,
      'provider', p_payment ->> 'provider', 'reference', p_payment ->> 'reference',
      'amount_minor', v_invoice.total_minor - v_invoice.paid_minor)), v_user) ->> 'receipt_id')::uuid;
  end loop;
  select * into v_visit from public.visits v where v.id = p_visit_id;
  v_response := private.check_in_result(v_visit, v_visit.appointment_id, v_receipts, false);
  perform private.idempotency_store('pay_visit', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Undo a check-in, for two minutes, while nothing else happened: no money taken, no doctor, no vital signs, notes or tests. The
-- visit stays as cancelled (its ticket number is not used again), its bill is void, and the patient is back in Expected. Logged.
create or replace function public.undo_visit_check_in(p_organization_id uuid, p_visit_id uuid, p_row_version integer,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'version', p_row_version);
  v_existing jsonb;
  v_visit public.visits;
  v_a public.appointments;
  v_card public.walk_in_cards;
  v_invoice public.invoices;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('undo_visit_check_in', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not private.can_arrive(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_visit.facility_id);
  if v_visit.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  select * into v_card from public.walk_in_cards c where c.organization_id = p_organization_id and c.visit_id = v_visit.id for update;
  if v_visit.status <> 'checked_in' or v_visit.called_at is not null or v_visit.service <> 'consultation'
     or (v_visit.appointment_id is null and v_card.id is null)
     or coalesce(v_visit.gate_outcome not in ('pay_later', 'covered'), true) or private.visit_prepaid(v_visit.id)
     or exists (select 1 from public.prepayments p where p.appointment_id = v_visit.appointment_id)
     or private.has_vitals(v_visit.id)
     or exists (select 1 from public.clinical_notes n where n.visit_id = v_visit.id)
     or exists (select 1 from public.lab_orders o where o.visit_id = v_visit.id) then
    raise exception 'INVALID_TRANSITION';
  end if;
  if v_visit.checked_in_at < clock_timestamp() - interval '2 minutes' then raise exception 'UNDO_TOO_LATE'; end if;
  perform 1 from public.invoices i where i.visit_id = v_visit.id order by i.id for update;
  if exists (select 1 from public.invoices i where i.visit_id = v_visit.id and i.paid_minor > 0) then
    raise exception 'INVALID_TRANSITION';
  end if;

  perform set_config('app.move_reason', 'Undo', true);
  update public.visits v set status = 'cancelled', cancelled_at = now(), cancel_reason = 'checked_in_by_mistake', appointment_id = null,
      updated_at = now(), row_version = v.row_version + 1
    where v.id = v_visit.id;
  perform set_config('app.move_reason', '', true);
  -- Its unpaid bill is void, never deleted. A draft of a cancelled visit is not owed.
  for v_invoice in select * from public.invoices i where i.visit_id = v_visit.id and i.status = 'issued' order by i.id loop
    update public.invoices i set status = 'void', voided_at = now(), void_reason = 'Undo', updated_at = now(), row_version = i.row_version + 1
      where i.id = v_invoice.id;
    perform private.write_audit(p_organization_id, v_invoice.facility_id, 'invoice.void', 'invoice', v_invoice.id,
      jsonb_build_object('invoice_number', v_invoice.invoice_number, 'total_minor', v_invoice.total_minor,
                         'currency', v_invoice.currency, 'undo_check_in', true));
  end loop;
  if v_visit.appointment_id is not null then
    update public.appointments a set status = 'booked', visit_id = null, updated_at = now(), row_version = a.row_version + 1
      where a.organization_id = p_organization_id and a.id = v_visit.appointment_id returning * into v_a;
    insert into public.appointment_events (organization_id, facility_id, appointment_id, event, actor_user_id, details)
      values (p_organization_id, v_a.facility_id, v_a.id, 'check_in_undone', v_user, jsonb_build_object('visit_id', v_visit.id));
  else
    update public.walk_in_cards c set visit_id = null, updated_at = now(), row_version = c.row_version + 1 where c.id = v_card.id;
  end if;
  update public.follow_ups f set arrived_visit_id = null, updated_at = now(), row_version = f.row_version + 1
    where f.organization_id = p_organization_id and f.arrived_visit_id = v_visit.id;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (p_organization_id, v_visit.facility_id, v_visit.id, 'cancelled', v_user, jsonb_build_object('reason', 'checked_in_by_mistake', 'undo', true));
  insert into public.visit_check_ins (organization_id, facility_id, visit_id, action, currency, actor_user_id)
    values (p_organization_id, v_visit.facility_id, v_visit.id, 'undo_check_in',
      (select o.default_currency from public.organizations o where o.id = p_organization_id), v_user);
  perform private.write_audit(p_organization_id, v_visit.facility_id, 'visit.undo_check_in', 'visit', v_visit.id,
    jsonb_build_object('ticket', private.service_label(v_visit)));
  v_response := jsonb_build_object('visit_id', v_visit.id, 'appointment_id', v_a.id, 'walk_in_id', v_card.id);
  perform private.idempotency_store('undo_visit_check_in', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- An answer to a Free request, or a payment, can now come while the patient is with the doctor: it does not change the version the
-- doctor's page has read, so Finish still works.
create or replace function private.payment_decision_applied() returns trigger
language plpgsql set search_path = '' as $$
begin
  perform set_config('app.gate_write', 'on', true);
  if coalesce(current_setting('app.gate_migrating', true), '') = 'on' then
    -- Data moved by this migration: only the gate is recorded; the tickets are not touched otherwise.
    if new.lab_order_id is null then
      update public.visits v set gate_outcome = new.outcome, gate_at = new.decided_at where v.id = new.visit_id;
    else
      update public.lab_orders o set gate_outcome = new.outcome, gate_at = new.decided_at,
          sent_to_payment_at = coalesce(o.sent_to_payment_at, new.decided_at)
        where o.id = new.lab_order_id;
    end if;
  elsif new.lab_order_id is null then
    -- Payment → Waiting for doctor. A pass recorded by the database itself in the command's own transaction (at
    -- arrival) keeps the version the command returned.
    update public.visits v set gate_outcome = new.outcome, gate_at = new.decided_at,
        pay_choice = case new.outcome when 'paid' then 'paid' when 'covered' then case when v.pay_choice = 'unpaid' then 'paid' else v.pay_choice end
                                      when 'free' then 'waived' when 'invoiced' then 'invoiced' when 'pay_later' then 'invoiced'
                                      else v.pay_choice end,
        updated_at = now(), row_version = v.row_version + case when new.source in ('auto', 'check_in') or v.status = 'in_care' then 0 else 1 end
      where v.id = new.visit_id;
  else
    update public.lab_orders o set gate_outcome = new.outcome, gate_at = new.decided_at,
        sent_to_payment_at = coalesce(o.sent_to_payment_at, new.decided_at), row_version = o.row_version + 1
      where o.id = new.lab_order_id;
  end if;
  perform set_config('app.gate_write', '', true);
  return null;
end $$;

create or replace function public.decide_visit_waiver(p_organization_id uuid, p_waiver_id uuid, p_approve boolean, p_note text,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'waiver', p_waiver_id, 'approve', p_approve, 'note', p_note);
  v_existing jsonb;
  v_waiver public.visit_waivers;
  v_visit public.visits;
  v_order public.lab_orders;
  v_ids uuid[];
  v_receipt uuid;
  v_invoice public.invoices;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('decide_visit_waiver', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'discount.approve');
  if p_approve is null or char_length(coalesce(v_note, '')) > 300 then raise exception 'INVALID_REQUEST'; end if;
  select * into v_waiver from public.visit_waivers w where w.organization_id = p_organization_id and w.id = p_waiver_id
    for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_waiver.facility_id);
  if v_waiver.status <> 'pending' then raise exception 'ALREADY_DECIDED'; end if;
  if v_waiver.requested_by = v_user then raise exception 'SELF_APPROVAL'; end if;
  select * into v_visit from public.visits v where v.id = v_waiver.visit_id for update;
  if v_waiver.lab_order_id is not null then
    select * into v_order from public.lab_orders o where o.id = v_waiver.lab_order_id for update;
  end if;
  perform set_config('app.gate_explicit', 'on', true);
  perform 1 from public.invoices i where i.visit_id = v_visit.id and i.status in ('draft', 'issued', 'partially_paid')
    order by i.id for update;
  v_ids := private.gate_invoice_ids(v_visit.id, v_order.id);

  if p_approve then
    if v_order.id is not null then
      perform private.waive_gate_bills(v_visit, v_ids, v_user, v_waiver.reason);
    else
      perform private.waive_visit_bills(v_visit, v_user, v_waiver.reason);
    end if;
    v_receipt := private.waiver_receipt(v_visit, v_waiver.id, v_user);
    update public.visit_waivers w set status = 'approved', decided_by = v_user, decided_at = now(), decision_note = v_note,
        receipt_id = v_receipt
      where w.id = v_waiver.id;
    if (v_order.id is not null and v_order.gate_outcome is null and v_order.cancelled_at is null)
       or (v_order.id is null and v_visit.service = 'consultation' and v_visit.gate_outcome is null) then
      insert into public.payment_decisions (organization_id, facility_id, visit_id, lab_order_id, outcome, source, reason,
          amount_minor, currency, receipt_ids, invoice_ids, waiver_id, requested_by, decided_by)
        values (p_organization_id, v_visit.facility_id, v_visit.id, v_order.id, 'free', 'board', v_waiver.reason,
          coalesce((select sum(i.total_minor + i.discount_minor) from public.invoices i where i.id = any (v_ids)), 0),
          (select o.default_currency from public.organizations o where o.id = p_organization_id),
          array[v_receipt], v_ids, v_waiver.id, v_waiver.requested_by, v_user);
    end if;
  else
    update public.visit_waivers w set status = 'rejected', decided_by = v_user, decided_at = now(), decision_note = v_note
      where w.id = v_waiver.id;
    if v_order.id is not null then
      for v_invoice in select * from public.invoices i where i.id = any (v_ids) and i.status = 'draft' and i.total_minor > 0
                       order by i.created_at
      loop
        perform private.issue_visit_draft(v_invoice, v_user, 'unpaid_at_arrival');
      end loop;
    else
      perform private.issue_visit_bills(v_visit, v_user);
      update public.visits v set pay_choice = 'unpaid' where v.id = v_visit.id;
    end if;
  end if;
  update public.visits v set updated_at = now(),
      row_version = v.row_version + case when v.status = 'in_care' then 0 else 1 end where v.id = v_visit.id;
  perform set_config('app.gate_explicit', '', true);
  perform private.write_audit(p_organization_id, v_visit.facility_id,
    case when p_approve then 'visit.waiver_approve' else 'visit.waiver_reject' end, 'visit', v_visit.id,
    jsonb_build_object('ticket', private.service_label(v_visit), 'waiver_id', v_waiver.id, 'lab_order_id', v_order.id));

  v_response := jsonb_build_object('waiver_id', v_waiver.id, 'status', case when p_approve then 'approved' else 'rejected' end,
    'receipt_id', v_receipt,
    'receipt_number', (select r.receipt_number from public.receipts r where r.id = v_receipt));
  perform private.idempotency_store('decide_visit_waiver', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ── 5. Finance ──────────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.list_unpaid_invoices(p_organization_id uuid, p_facility_id uuid default null)
returns table (invoice_id uuid, invoice_number text, status text, issued_at timestamptz, visit_id uuid, ticket_date date,
               ticket_number integer, facility_id uuid, facility_name text, patient_id uuid, patient_number text,
               family_name text, given_names text, total_minor bigint, paid_minor bigint, due_minor bigint, currency text,
               invoice_kind text, buyer_name text, payer_kind text, payer_name text, due_on date, bill_open boolean,
               gate_outcome text, gate_reason text, bill_for text[],
               unpaid_reason text, unpaid_note text, approved_by text)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
begin
  perform private.require_user();
  perform private.require_billing_view(p_organization_id);
  if p_facility_id is not null then perform private.require_site_member(p_organization_id, p_facility_id); end if;
  return query
    select i.id, i.invoice_number, i.status, coalesce(i.issued_at, i.created_at), v.id, v.ticket_date, v.ticket_number,
           f.id, f.name, p.id, p.patient_number, p.family_name, p.given_names, i.total_minor,
           case when o.bill_open then 0::bigint else i.paid_minor end, o.due_minor, i.currency::text, i.kind,
           i.buyer_name, i.payer_kind, i.payer_name, i.due_on, o.bill_open,
           d.outcome, d.reason,
           (select array_agg(k.kind order by array_position(array['consultation', 'tests', 'medicines', 'other'], k.kind))
            from (select distinct case s.category when 'consultation' then 'consultation' when 'laboratory' then 'tests'
                                   when 'medication' then 'medicines' else 'other' end as kind
                  from public.invoice_items it
                  join public.services s on s.organization_id = it.organization_id and s.id = it.service_id
                  where it.organization_id = i.organization_id and it.invoice_id = i.id) k),
           coalesce(c.reason_code, d.reason_code), case when c.id is not null then c.note else d.reason end,
           (select nullif(pr.full_name, '') from public.profiles pr where pr.id = coalesce(c.actor_user_id, d.decided_by))
    from private.owed_bills(p_organization_id, p_facility_id) o
    join public.invoices i on i.organization_id = p_organization_id and i.id = o.invoice_id
    left join public.visits v on v.organization_id = i.organization_id and v.id = i.visit_id
    left join public.patients p on p.organization_id = i.organization_id and p.id = i.patient_id
    join public.facilities f on f.organization_id = i.organization_id and f.id = i.facility_id
    left join lateral private.bill_decision(i.id) d on true
    -- The check-in that went on without this bill's money says why, and who let it (ADR 0018, 0019). For a Free asked for and not
    -- given, the words of the request.
    left join lateral (select x.* from (
                         select l.id, l.reason_code, l.note, l.actor_user_id, l.occurred_at from public.lab_check_ins l
                         where l.reason_code is not null and i.id = any (l.invoice_ids)
                         union all
                         select w.id, w.reason_code, w.note, w.actor_user_id, w.occurred_at from public.visit_check_ins w
                         where w.how in ('unpaid', 'free') and i.id = any (w.invoice_ids)) x
                       order by x.occurred_at desc, x.id limit 1) c on true
    where app.can_access_facility(p_organization_id, i.facility_id)
    order by coalesce(i.issued_at, i.created_at), i.invoice_number nulls last, i.id
    limit 501;
end $$;

drop function public.list_unbilled_visits(uuid, uuid);
create function public.list_unbilled_visits(p_organization_id uuid, p_facility_id uuid default null)
returns table (visit_id uuid, ticket_date date, service_label text, facility_id uuid, facility_name text, patient_id uuid,
               patient_number text, family_name text, given_names text, visit_type text, gate_reason text, unpaid_reason text)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
begin
  perform private.require_user();
  perform private.require_billing_view(p_organization_id);
  if p_facility_id is not null then perform private.require_site_member(p_organization_id, p_facility_id); end if;
  return query
    select v.id, v.ticket_date, private.service_label(v), f.id, f.name, p.id, p.patient_number, p.family_name, p.given_names,
           v.visit_type, d.reason, d.reason_code
    from public.payment_decisions d
    join public.visits v on v.organization_id = d.organization_id and v.id = d.visit_id
    join public.patients p on p.organization_id = v.organization_id and p.id = v.patient_id
    join public.facilities f on f.organization_id = v.organization_id and f.id = v.facility_id
    where d.organization_id = p_organization_id and d.lab_order_id is null and d.amount_minor = 0
      and (d.outcome = 'pay_later' or (d.outcome = 'covered' and v.pay_choice = 'invoiced'))
      -- The clinic was billing: a bill was opened at check-in.
      and cardinality(d.invoice_ids) > 0
      and v.status <> 'cancelled'
      and (p_facility_id is null or v.facility_id = p_facility_id)
      and app.can_access_facility(p_organization_id, v.facility_id)
      and not private.visit_prepaid(v.id)
      and not exists (select 1 from public.invoices i
                      join public.invoice_items it on it.organization_id = i.organization_id and it.invoice_id = i.id
                      join public.services s on s.organization_id = it.organization_id and s.id = it.service_id
                      where i.organization_id = v.organization_id and i.visit_id = v.id and i.status <> 'void'
                        and s.category not in ('laboratory', 'medication'))
    union
    -- A lab request checked in (an urgent one) with a test that has no price: no amount is known yet (ADR 0018).
    select v.id, v.ticket_date, private.service_label(v), f.id, f.name, p.id, p.patient_number, p.family_name, p.given_names,
           -- The same reason as above, so that a visit without any price is one row.
           v.visit_type, (select d.reason from public.payment_decisions d where d.visit_id = v.id and d.lab_order_id is null),
           (select d.reason_code from public.payment_decisions d where d.visit_id = v.id and d.lab_order_id is null)
    from public.lab_orders o
    join public.visits v on v.organization_id = o.organization_id and v.id = o.visit_id
    join public.patients p on p.organization_id = v.organization_id and p.id = v.patient_id
    join public.facilities f on f.organization_id = v.organization_id and f.id = v.facility_id
    where o.organization_id = p_organization_id and o.checked_in_at is not null and o.cancelled_at is null
      and private.billing_in_use(p_organization_id)
      and exists (select 1 from public.lab_order_items it where it.order_id = o.id and it.status <> 'cancelled'
                  and it.price_minor is null and it.invoice_item_id is null)
      -- Not the requests from before the check-in existed: nobody continued those unpaid.
      and exists (select 1 from public.lab_check_ins c where c.order_id = o.id)
      and v.status <> 'cancelled'
      and (p_facility_id is null or v.facility_id = p_facility_id)
      and app.can_access_facility(p_organization_id, v.facility_id)
    order by 2, 3, 1
    limit 201;
end $$;
revoke execute on function public.list_unbilled_visits(uuid, uuid) from public, anon;
grant execute on function public.list_unbilled_visits(uuid, uuid) to authenticated;

-- ── Access ──────────────────────────────────────────────────────────────────────────────────────────────────────
revoke execute on function private.visit_bill_ids(uuid), private.visit_unpaid(uuid),
  private.log_check_in(public.visits, text, text, uuid), private.settle_check_in(public.visits, uuid),
  private.check_in_result(public.visits, uuid, uuid[], boolean),
  private.arrive(uuid, uuid, uuid, integer, uuid, jsonb, boolean, text, bigint, text, text, text, text, text, date, text, text, uuid,
                 boolean, text, uuid) from public, anon, authenticated;
revoke execute on function public.check_in_visit(uuid, uuid, jsonb, boolean, jsonb, text), public.pay_visit(uuid, uuid, jsonb, text),
  public.undo_visit_check_in(uuid, uuid, integer, text) from public, anon;
grant execute on function public.check_in_visit(uuid, uuid, jsonb, boolean, jsonb, text), public.pay_visit(uuid, uuid, jsonb, text),
  public.undo_visit_check_in(uuid, uuid, integer, text) to authenticated;
