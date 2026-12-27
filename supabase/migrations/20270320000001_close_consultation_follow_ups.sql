-- 03.08d pull request 2: Close consultation, follow-ups and the backlog lists. Spec:
-- docs/feature-specs/03.08d-payment-gate-and-boards.md; decisions: docs/adr/0011-payment-gate.md. Needs human review.
--
-- 1. Close consultation: the doctor ends the consultation and it goes to Done at once ("After consultation" is gone).
--    The same command can open a lab request (a ticket of its own on the Laboratory board) and a follow-up.
-- 2. A follow-up has a day the doctor picks and an optional time; with no day it waits in the backlog "To schedule".
--    "Lab results needed" links it to the lab request; its card shows Results not ready / ready and never blocks.
-- 3. A follow-up with a day and no time is checked in from a card made for it (add_follow_up_card), then arrive_visit as
--    for any walk-in: it is a follow-up visit with its doctor, and goes through the payment gate.
-- 4. Backlogs: future consultations, follow-ups not due today, lab requests not sent to payment from earlier days.
-- No data is changed: the new columns start empty.

-- ── 1. Follow-ups: optional day, the lab request they wait for, and the visit they became ─────────────────────────
alter table public.follow_ups alter column due_on drop not null;
alter table public.follow_ups
  add column lab_order_id uuid,
  add column lab_results_needed boolean not null default false,
  add column arrived_visit_id uuid,
  add constraint follow_ups_lab_order_fk foreign key (organization_id, lab_order_id)
    references public.lab_orders (organization_id, id),
  add constraint follow_ups_arrived_visit_fk foreign key (organization_id, arrived_visit_id)
    references public.visits (organization_id, id),
  add constraint follow_ups_lab_needed check (not lab_results_needed or lab_order_id is not null);
create index follow_ups_lab_order on public.follow_ups (lab_order_id) where lab_order_id is not null;
create unique index follow_ups_one_arrival on public.follow_ups (arrived_visit_id) where arrived_visit_id is not null;

-- Done once the patient has come (from its appointment, or from its card when it had no time).
create or replace function private.follow_up_status(p_follow_up public.follow_ups) returns text
language sql stable set search_path = '' as $$
  select case
    when p_follow_up.closed_at is not null then 'closed'
    when p_follow_up.arrived_visit_id is not null then 'done'
    else coalesce((select case a.status when 'booked' then 'booked' when 'checked_in' then 'done' end
                   from public.appointments a where a.id = p_follow_up.appointment_id), 'to_book')
  end;
$$;

-- When: to_schedule (no day), day (a day, no time) or time (an appointment). Lab: not_ready / ready, never blocking.
create or replace function private.follow_up_json(p_follow_up public.follow_ups) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', p_follow_up.id, 'facility_id', p_follow_up.facility_id, 'patient_id', p_follow_up.patient_id,
    'visit_id', p_follow_up.visit_id, 'membership_id', p_follow_up.membership_id,
    'clinician_name', (select pr.full_name from public.memberships m join public.profiles pr on pr.id = m.user_id
                       where m.id = p_follow_up.membership_id),
    'due_on', p_follow_up.due_on, 'note', p_follow_up.note, 'appointment_id', p_follow_up.appointment_id,
    'appointment_starts_at', (select a.starts_at from public.appointments a where a.id = p_follow_up.appointment_id
                                and a.status in ('booked', 'checked_in')),
    'when', case when exists (select 1 from public.appointments a where a.id = p_follow_up.appointment_id
                                and a.status in ('booked', 'checked_in')) then 'time'
                 when p_follow_up.due_on is null then 'to_schedule' else 'day' end,
    'status', private.follow_up_status(p_follow_up), 'close_reason', p_follow_up.close_reason,
    'arrived_visit_id', p_follow_up.arrived_visit_id,
    'lab_results_needed', p_follow_up.lab_results_needed, 'lab_order_id', p_follow_up.lab_order_id,
    'lab_results', case when not p_follow_up.lab_results_needed then null
                        when (select o.board_stage from public.lab_orders o where o.id = p_follow_up.lab_order_id)
                             in ('give_result', 'done') then 'ready'
                        else 'not_ready' end,
    'row_version', p_follow_up.row_version);
$$;

-- A follow-up with no day plans no recall message (it has no date to recall).
create or replace function private.recall_message_plan(p_due_on date, p_now timestamptz, p_tz text)
returns table (scheduled_at timestamptz, expires_at timestamptz)
language plpgsql stable set search_path = '' as $$
declare
  v_today date := (p_now at time zone p_tz)::date;
begin
  if p_due_on is null or p_due_on - v_today < 2 then return; end if;
  scheduled_at := ((p_due_on - 7) + time '09:00') at time zone p_tz;
  if scheduled_at <= p_now then scheduled_at := ((v_today + 1) + time '09:00') at time zone p_tz; end if;
  expires_at := (p_due_on + 1)::timestamp at time zone p_tz;
  return next;
end $$;

-- Checks a follow-up's day, time and doctor; books the appointment when a time is given. Used by Close consultation and
-- by Schedule (from the backlog). Returns the follow-up.
create function private.place_follow_up(p_f public.follow_ups, p_on date, p_at timestamptz, p_membership_id uuid,
  p_user uuid) returns public.follow_ups
language plpgsql set search_path = '' as $$
declare
  v_tz text := private.site_timezone(p_f.organization_id, p_f.facility_id);
  v_today date := (now() at time zone v_tz)::date;
  v_on date := p_on;
  v_member uuid := coalesce(p_membership_id, p_f.membership_id);
  v_ends timestamptz;
  v_a public.appointments;
  v_f public.follow_ups := p_f;
begin
  if p_at is not null then
    v_on := (p_at at time zone v_tz)::date;
    if p_on is not null and p_on <> v_on then raise exception 'INVALID_FOLLOW_UP_DATE'; end if;
  end if;
  if v_on is not null and (v_on <= v_today or v_on > v_today + 366) then raise exception 'INVALID_FOLLOW_UP_DATE'; end if;
  if v_member is not null and not private.is_site_clinician(p_f.organization_id, p_f.facility_id, v_member) then
    raise exception 'UNKNOWN_CLINICIAN';
  end if;
  if p_at is not null then
    if v_member is null then raise exception 'UNKNOWN_CLINICIAN'; end if;
    v_ends := private.check_booking(p_f.organization_id, p_f.facility_id, v_member, p_f.patient_id, p_at, null);
    insert into public.appointments (organization_id, facility_id, patient_id, membership_id, starts_at, ends_at,
        appointment_type, note, booked_by)
      values (p_f.organization_id, p_f.facility_id, p_f.patient_id, v_member, p_at, v_ends, 'follow_up', p_f.note, p_user)
      returning * into v_a;
    insert into public.appointment_events (organization_id, facility_id, appointment_id, event, actor_user_id, details)
      values (v_a.organization_id, v_a.facility_id, v_a.id, 'booked', p_user,
              jsonb_build_object('starts_at', v_a.starts_at, 'membership_id', v_a.membership_id, 'from_visit', p_f.visit_id));
    perform private.write_audit(v_a.organization_id, v_a.facility_id, 'appointment.book', 'appointment', v_a.id,
      private.appointment_audit(v_a));
  end if;
  update public.follow_ups f set due_on = v_on, membership_id = v_member,
      appointment_id = coalesce(v_a.id, f.appointment_id), updated_at = now(), row_version = f.row_version + 1
    where f.id = p_f.id returning * into v_f;
  return v_f;
end $$;

-- ── 2. Close consultation ───────────────────────────────────────────────────────────────────────────────────────
-- The doctor ends a consultation or follow-up that is With doctor; it goes to Done at once, whatever is still owed (the
-- bills stay in Finance). p_lab {test_ids, urgent, clinical_info} opens a lab request first (a ticket of its own);
-- requests made during the consultation stay open on the Laboratory board too. p_follow_up {on, at, membership_id, note,
-- lab_results_needed} opens a follow-up: a day (optional), a time (optional, books the appointment), the doctor (this one
-- by default). Lab results needed links it to the newest open lab request of this visit (LAB_ORDER_REQUIRED without).
create function public.close_consultation(
  p_organization_id uuid, p_visit_id uuid, p_row_version integer, p_outcome text, p_lab jsonb, p_follow_up jsonb,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'version', p_row_version,
                       'outcome', p_outcome, 'lab', p_lab, 'follow_up', p_follow_up);
  v_existing jsonb;
  v_visit public.visits;
  v_doctor uuid;
  v_version integer := p_row_version;
  v_order jsonb;
  v_link uuid;
  v_note text;
  v_on date;
  v_at timestamptz;
  v_member uuid;
  v_needed boolean;
  v_f public.follow_ups;
  v_tests uuid[];
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('close_consultation', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'visit.close_clinical');
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_visit.facility_id);
  if v_visit.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if private.visit_board(v_visit) not in ('consultation', 'follow_up') then raise exception 'NOT_A_CONSULTATION'; end if;
  if private.visit_stage(v_visit) <> 'with_doctor' then raise exception 'INVALID_TRANSITION'; end if;
  if p_lab is not null and jsonb_typeof(p_lab) <> 'object' then raise exception 'INVALID_REQUEST'; end if;
  if p_follow_up is not null and jsonb_typeof(p_follow_up) <> 'object' then raise exception 'INVALID_REQUEST'; end if;
  v_doctor := coalesce(v_visit.with_membership_id, v_visit.assigned_membership_id);

  -- The lab request, while the visit is still open (create_lab_order checks the person, the tests and their prices).
  if p_lab is not null then
    if jsonb_typeof(p_lab -> 'test_ids') <> 'array' then raise exception 'INVALID_TESTS'; end if;
    select array_agg(x::uuid) into v_tests from jsonb_array_elements_text(p_lab -> 'test_ids') x;
    v_order := public.create_lab_order(p_organization_id, p_visit_id, 'walk_in', null, p_lab ->> 'clinical_info',
                                       coalesce((p_lab ->> 'urgent')::boolean, false), v_tests,
                                       p_idempotency_key || ':lab');
    select v.row_version into v_version from public.visits v where v.id = p_visit_id;
  end if;

  -- Ends the visit (outcome, the doctor's permission and the state are checked there).
  perform public.close_visit(p_organization_id, p_visit_id, v_version, p_outcome, null, null, null,
                             p_idempotency_key || ':close');
  select * into v_visit from public.visits v where v.id = p_visit_id for update;
  update public.visits v set
      after_lab = false, after_pharmacy = false, next_stop = null,
      after_lab_label = case when private.has_lab_order(v.id) then coalesce(v.after_lab_label, private.after_label(v, 'lab')) end,
      after_pharmacy_label = case when private.has_prescription(v.id)
                                  then coalesce(v.after_pharmacy_label, private.after_label(v, 'pharmacy')) end,
      left_queue_at = now(), left_reason = 'finished', updated_at = now(), row_version = v.row_version + 1
    where v.id = p_visit_id returning * into v_visit;

  if p_follow_up is not null then
    v_note := nullif(private.clean_label(p_follow_up ->> 'note'), '');
    if char_length(v_note) > 200 then raise exception 'NOTE_TOO_LONG'; end if;
    begin
      v_on := (p_follow_up ->> 'on')::date;
      v_at := (p_follow_up ->> 'at')::timestamptz;
      v_member := coalesce((p_follow_up ->> 'membership_id')::uuid, v_doctor);
      v_needed := coalesce((p_follow_up ->> 'lab_results_needed')::boolean, false);
    exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then
      raise exception 'INVALID_REQUEST';
    end;
    if v_needed then
      select o.id into v_link from public.lab_orders o
        where o.visit_id = p_visit_id and o.board_stage not in ('done', 'cancelled')
        order by o.created_at desc limit 1;
      if v_link is null then raise exception 'LAB_ORDER_REQUIRED'; end if;
    end if;
    insert into public.follow_ups (organization_id, facility_id, patient_id, visit_id, membership_id, due_on, note,
        lab_order_id, lab_results_needed, created_by)
      values (p_organization_id, v_visit.facility_id, v_visit.patient_id, v_visit.id, null, null, v_note, v_link,
              v_needed, v_user)
      returning * into v_f;
    v_f := private.place_follow_up(v_f, v_on, v_at, v_member, v_user);
    perform private.write_audit(p_organization_id, v_visit.facility_id, 'follow_up.create', 'follow_up', v_f.id,
      jsonb_build_object('due_on', v_f.due_on, 'booked', v_f.appointment_id is not null, 'lab_results_needed', v_needed));
  end if;

  perform private.write_audit(p_organization_id, v_visit.facility_id, 'visit.close_consultation', 'visit', p_visit_id,
    jsonb_build_object('ticket', private.service_label(v_visit), 'outcome', v_visit.outcome,
                       'lab', v_visit.after_lab_label, 'pharmacy', v_visit.after_pharmacy_label,
                       'follow_up', v_f.id is not null));
  v_response := private.visit_json(v_visit) || jsonb_build_object('outcome', v_visit.outcome,
    'stage', private.visit_stage(v_visit), 'left_queue_at', v_visit.left_queue_at,
    'after_lab_label', v_visit.after_lab_label, 'after_pharmacy_label', v_visit.after_pharmacy_label,
    'lab_orders', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'order_number', o.order_number,
                                                                'board_stage', o.board_stage) order by o.created_at)
                            from public.lab_orders o where o.visit_id = p_visit_id
                              and o.board_stage not in ('done', 'cancelled')), '[]'::jsonb),
    'follow_up', case when v_f.id is null then null else private.follow_up_json(v_f) end);
  perform private.idempotency_store('close_consultation', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ── 3. Schedule a follow-up from the backlog: a day, and a time if wanted (books the appointment) ──────────────────
create function public.schedule_follow_up(
  p_organization_id uuid, p_follow_up_id uuid, p_row_version integer, p_on date, p_at timestamptz, p_membership_id uuid,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'follow_up', p_follow_up_id, 'version', p_row_version,
                       'on', p_on, 'at', p_at, 'member', p_membership_id);
  v_existing jsonb;
  v_f public.follow_ups;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('schedule_follow_up', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not (app.has_permission(p_organization_id, 'appointment.manage') or app.has_permission(p_organization_id, 'visit.close_clinical')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  select * into v_f from public.follow_ups f where f.organization_id = p_organization_id and f.id = p_follow_up_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_f.facility_id);
  if v_f.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if private.follow_up_status(v_f) <> 'to_book' then raise exception 'FOLLOW_UP_CLOSED'; end if;
  if p_on is null and p_at is null then raise exception 'INVALID_FOLLOW_UP_DATE'; end if;
  if exists (select 1 from public.walk_in_cards c where c.follow_up_id = v_f.id and c.visit_id is null and c.removed_at is null) then
    raise exception 'ALREADY_ON_BOARD';
  end if;
  v_f := private.place_follow_up(v_f, p_on, p_at, p_membership_id, v_user);
  perform private.write_audit(p_organization_id, v_f.facility_id, 'follow_up.schedule', 'follow_up', v_f.id,
    jsonb_build_object('due_on', v_f.due_on, 'booked', p_at is not null));
  v_response := private.follow_up_json(v_f);
  perform private.idempotency_store('schedule_follow_up', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ── 4. A follow-up with a day and no time, on its day (or later): a card on the Follow-up board's Expected column ─────
alter table public.walk_in_cards
  add column follow_up_id uuid,
  add column visit_type text check (visit_type = 'follow_up'),
  add column membership_id uuid,
  add constraint walk_in_cards_follow_up_fk foreign key (organization_id, follow_up_id)
    references public.follow_ups (organization_id, id),
  add constraint walk_in_cards_membership_fk foreign key (organization_id, membership_id)
    references public.memberships (organization_id, id),
  add constraint walk_in_cards_follow_up_type check ((follow_up_id is null) = (visit_type is null));

create function public.add_follow_up_card(p_organization_id uuid, p_follow_up_id uuid, p_row_version integer,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'follow_up', p_follow_up_id, 'version', p_row_version);
  v_existing jsonb;
  v_f public.follow_ups;
  v_today date;
  v_card public.walk_in_cards;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('add_follow_up_card', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not private.can_arrive(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  select * into v_f from public.follow_ups f where f.organization_id = p_organization_id and f.id = p_follow_up_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_f.facility_id);
  if v_f.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if private.follow_up_status(v_f) <> 'to_book' then raise exception 'FOLLOW_UP_CLOSED'; end if;
  v_today := (now() at time zone private.site_timezone(p_organization_id, v_f.facility_id))::date;
  if v_f.due_on is null or v_f.due_on > v_today then raise exception 'NOT_TODAY'; end if;
  if exists (select 1 from public.walk_in_cards c where c.organization_id = p_organization_id and c.facility_id = v_f.facility_id
               and c.patient_id = v_f.patient_id and c.visit_id is null and c.removed_at is null) then
    raise exception 'ALREADY_ON_BOARD';
  end if;
  insert into public.walk_in_cards (organization_id, facility_id, patient_id, card_date, created_by, follow_up_id,
      visit_type, membership_id)
    values (p_organization_id, v_f.facility_id, v_f.patient_id, v_today, v_user, v_f.id, 'follow_up', v_f.membership_id)
    returning * into v_card;
  perform private.write_audit(p_organization_id, v_f.facility_id, 'follow_up.card', 'follow_up', v_f.id,
    jsonb_build_object('due_on', v_f.due_on));
  v_response := jsonb_build_object('walk_in_id', v_card.id, 'row_version', v_card.row_version, 'follow_up_id', v_f.id,
                                   'card_date', v_card.card_date);
  perform private.idempotency_store('add_follow_up_card', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ── 5. Check in a follow-up's card (arrive_visit replaced from 20270319000001: the card's type and doctor are kept,
--    and the follow-up is marked done) ─────────────────────────────────────────────────────────────────────────────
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
  v_a public.appointments;
  v_card public.walk_in_cards;
  v_facility uuid;
  v_patient uuid;
  v_type text := 'consultation';
  v_assigned uuid;
  v_visit public.visits;
  v_tz text;
  v_used bigint := 0;
  v_gate jsonb;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('arrive_visit', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if p_settle is null or p_settle not in ('pay', 'bill', 'waive', 'emergency', 'none') then raise exception 'INVALID_REQUEST'; end if;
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
    -- A follow-up's card (add_follow_up_card): a follow-up visit with its doctor.
    v_type := coalesce(v_card.visit_type, 'consultation');
    v_assigned := v_card.membership_id;
  end if;
  perform private.require_site_member(p_organization_id, v_facility);
  -- Prepaid appointments already hold their money; an emergency never waits for a price.
  if private.appointment_prepaid(v_a.id) = 0 and p_settle <> 'emergency' then
    perform private.require_check_in_price(p_organization_id, v_type, p_urgent);
  end if;

  v_visit := private.open_visit(p_organization_id, v_facility, v_patient, v_type,
                                case when coalesce(p_urgent, false) or p_settle = 'emergency' then 'urgent' else 'normal' end,
                                v_assigned, v_user);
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
  else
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
  if p_settle = 'none' then
    perform private.issue_visit_bills(v_visit, v_user);
  else
    v_gate := private.gate_decide(v_visit, null::public.lab_orders,
      case p_settle when 'pay' then 'paid' when 'bill' then 'invoiced' when 'emergency' then 'pay_later' else 'free' end,
      null, p_method, p_provider, p_reference, p_waive_reason, p_waive_approver, p_payer_kind, p_payer_name, p_due_on,
      'check_in', v_user);
    if v_gate ->> 'status' = 'pending' then
      -- A Free request: the bill stays a draft until the approver decides (a rejection issues it).
      null;
    end if;
  end if;
  perform private.gate_auto(v_visit.id, null, 'check_in');
  if v_used > 0 and (private.visit_payment(v_visit) ->> 'due_minor')::bigint = 0 and p_settle in ('pay', 'none') then
    update public.visits v set pay_choice = 'paid' where v.id = v_visit.id;
  end if;
  select * into v_visit from public.visits v where v.id = v_visit.id;
  perform private.write_audit(p_organization_id, v_facility, 'visit.arrived', 'visit', v_visit.id,
    jsonb_build_object('ticket', private.service_label(v_visit), 'pay_choice', v_visit.pay_choice,
                       'gate', v_visit.gate_outcome));

  v_response := private.visit_json(v_visit) || jsonb_build_object('flow', private.visit_flow(v_visit),
    'appointment_id', v_a.id, 'service_label', private.service_label(v_visit), 'pay_choice', v_visit.pay_choice,
    'line_number', v_visit.line_number, 'stage', private.visit_stage(v_visit), 'gate_outcome', v_visit.gate_outcome);
  perform private.idempotency_store('arrive_visit', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ── 6. Step back (replaced from 20270319000001): Done → With doctor for a consultation closed today. "After
--    consultation" no longer exists (Close consultation sends to Done). ───────────────────────────────────────────
create or replace function public.step_back(p_organization_id uuid, p_visit_id uuid, p_lab_order_id uuid, p_row_version integer,
  p_reason text, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'order', p_lab_order_id,
                       'version', p_row_version, 'reason', p_reason);
  v_existing jsonb;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_visit public.visits;
  v_order public.lab_orders;
  v_stage text;
  v_specimen public.lab_specimens;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('step_back', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not private.can_work_board(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  if char_length(v_reason) not between 3 and 300 then raise exception 'REASON_REQUIRED'; end if;
  perform set_config('app.move_reason', v_reason, true);
  if p_lab_order_id is null then
    select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id;
    if not found then raise exception 'NOT_FOUND'; end if;
    v_stage := private.visit_stage(v_visit);
    if v_visit.service <> 'consultation' then raise exception 'NOT_A_CONSULTATION'; end if;
    -- move_visit_to checks the person, the site, the version and the doctor.
    if v_stage = 'with_doctor' then
      v_response := public.move_visit_to(p_organization_id, p_visit_id, p_row_version, 'waiting', null, 'menu',
                                         p_idempotency_key || ':move');
    elsif v_stage = 'done' and v_visit.status = 'clinically_closed' and v_visit.left_reason = 'finished'
          and v_visit.outcome is distinct from 'left_open'
          and (v_visit.closed_at at time zone private.site_timezone(p_organization_id, v_visit.facility_id))::date
              = (now() at time zone private.site_timezone(p_organization_id, v_visit.facility_id))::date then
      -- Closed today by mistake: back to the doctor (move_visit_to reopens it and withdraws follow-ups not booked).
      if v_visit.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
      update public.visits v set left_queue_at = null, left_reason = null where v.id = p_visit_id;
      v_response := public.move_visit_to(p_organization_id, p_visit_id, p_row_version, 'with_doctor', null, 'menu',
                                         p_idempotency_key || ':move');
    else
      raise exception 'INVALID_TRANSITION';
    end if;
    select * into v_visit from public.visits v where v.id = p_visit_id;
    v_response := v_response || jsonb_build_object('stage', private.visit_stage(v_visit));
  else
    select * into v_order from public.lab_orders o where o.organization_id = p_organization_id and o.id = p_lab_order_id
      for update;
    if not found then raise exception 'NOT_FOUND'; end if;
    perform private.require_site_member(p_organization_id, v_order.facility_id);
    if v_order.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
    v_stage := private.lab_board_stage(v_order);
    if v_stage = 'payment' then
      if not (app.has_permission(p_organization_id, 'lab.specimen.manage') or app.has_permission(p_organization_id, 'lab.request')
              or app.has_permission(p_organization_id, 'lab.walk_in') or private.can_arrive(p_organization_id)) then
        raise exception 'PERMISSION_DENIED';
      end if;
      if exists (select 1 from public.visit_waivers w where w.lab_order_id = v_order.id and w.status = 'pending') then
        raise exception 'WAIVER_PENDING';
      end if;
      update public.lab_orders o set sent_to_payment_at = null, sent_to_payment_by = null, row_version = o.row_version + 1
        where o.id = v_order.id;
    elsif v_stage = 'enter_result' then
      -- The samples go back with that reason (reject_lab_sample checks the person).
      for v_specimen in
        select s.* from public.lab_specimens s where s.order_id = v_order.id and s.rejected_at is null
          and exists (select 1 from public.lab_order_items it where it.specimen_id = s.id and it.status = 'collected')
          and not exists (select 1 from public.lab_order_items it where it.specimen_id = s.id and it.status <> 'collected')
        order by s.collected_at
      loop
        perform public.reject_lab_sample(p_organization_id, v_specimen.id, v_specimen.row_version, v_reason,
                                         p_idempotency_key || ':' || v_specimen.id);
      end loop;
    else
      raise exception 'INVALID_TRANSITION';
    end if;
    select * into v_order from public.lab_orders o where o.id = v_order.id;
    perform private.lab_order_audit(v_order, 'lab.step_back', jsonb_build_object('from', v_stage, 'to', v_order.board_stage));
    v_response := private.lab_order_json(v_order.id);
  end if;
  perform set_config('app.move_reason', '', true);
  perform private.idempotency_store('step_back', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;
-- ── 7. Backlogs: tickets not on today's board ─────────────────────────────────────────────────────────────────────
-- consultation: booked consultation and procedure appointments after today, by time.
-- follow_up: open follow-ups to schedule (no day), with a later day or time, or overdue (their day passed, the patient
--   never came); and follow-up appointments booked directly for a later day. "due_today" is the follow-ups with today's
--   day and no time, for the board's Expected column (add_follow_up_card checks them in).
-- lab: requests still at Requested from an earlier day (never sent to payment).
-- No clinical content (the note is for reception only); not audited (list details, like the board).
create function public.list_backlog(p_organization_id uuid, p_facility_id uuid, p_board text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_tz text;
  v_today date;
  v_items jsonb;
  v_due jsonb := '[]'::jsonb;
begin
  perform private.require_user();
  if not (app.has_permission(p_organization_id, 'appointment.manage') or app.has_permission(p_organization_id, 'visit.assign')
          or app.has_permission(p_organization_id, 'lab.worklist.read')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  if p_board is null or p_board not in ('consultation', 'follow_up', 'lab') then raise exception 'INVALID_REQUEST'; end if;
  if p_board = 'lab' then
    perform private.require_permission(p_organization_id, 'lab.worklist.read');
  else
    perform private.require_appointment_view(p_organization_id);
  end if;
  perform private.require_site_member(p_organization_id, p_facility_id);
  v_tz := private.site_timezone(p_organization_id, p_facility_id);
  v_today := (now() at time zone v_tz)::date;

  if p_board = 'consultation' then
    select coalesce(jsonb_agg(x.j order by x.starts_at), '[]'::jsonb) into v_items from (
      select a.starts_at, jsonb_build_object('kind', 'appointment', 'board', 'consultation',
               'day', (a.starts_at at time zone v_tz)::date,
               'patient_number', p.patient_number, 'family_name', p.family_name, 'given_names', p.given_names,
               'doctor_name', (select pr.full_name from public.memberships m join public.profiles pr on pr.id = m.user_id
                               where m.id = a.membership_id)) || private.appointment_json(a) as j
      from public.appointments a
      join public.patients p on p.organization_id = a.organization_id and p.id = a.patient_id
      where a.organization_id = p_organization_id and a.facility_id = p_facility_id and a.status = 'booked'
        and a.appointment_type in ('consultation', 'procedure')
        and (a.starts_at at time zone v_tz)::date > v_today
      order by a.starts_at limit 500) x;
  elsif p_board = 'follow_up' then
    select coalesce(jsonb_agg(x.j order by x.sort_day nulls first, x.starts_at nulls last, x.created_at), '[]'::jsonb)
      into v_items from (
      select coalesce((a.starts_at at time zone v_tz)::date, f.due_on) as sort_day, a.starts_at, f.created_at,
             jsonb_build_object('kind', 'follow_up', 'board', 'follow_up',
               'day', coalesce((a.starts_at at time zone v_tz)::date, f.due_on),
               'overdue', coalesce((a.starts_at at time zone v_tz)::date, f.due_on) < v_today,
               'patient_number', p.patient_number, 'family_name', p.family_name, 'given_names', p.given_names,
               'phone', p.phone_primary, 'visit_date', v.ticket_date,
               'asked_by', (select pr.full_name from public.profiles pr where pr.id = f.created_by))
             || private.follow_up_json(f) as j
      from public.follow_ups f
      join public.patients p on p.organization_id = f.organization_id and p.id = f.patient_id
      join public.visits v on v.organization_id = f.organization_id and v.id = f.visit_id
      left join public.appointments a on a.id = f.appointment_id and a.status = 'booked'
      where f.organization_id = p_organization_id and f.facility_id = p_facility_id
        and private.follow_up_status(f) in ('to_book', 'booked')
        and (f.due_on is null or coalesce((a.starts_at at time zone v_tz)::date, f.due_on) <> v_today)
        and not exists (select 1 from public.walk_in_cards c where c.follow_up_id = f.id and c.removed_at is null)
      union all
      select (a.starts_at at time zone v_tz)::date, a.starts_at, a.created_at,
             jsonb_build_object('kind', 'appointment', 'board', 'follow_up', 'day', (a.starts_at at time zone v_tz)::date,
               'overdue', false, 'when', 'time',
               'patient_number', p.patient_number, 'family_name', p.family_name, 'given_names', p.given_names,
               'doctor_name', (select pr.full_name from public.memberships m join public.profiles pr on pr.id = m.user_id
                               where m.id = a.membership_id)) || private.appointment_json(a)
      from public.appointments a
      join public.patients p on p.organization_id = a.organization_id and p.id = a.patient_id
      where a.organization_id = p_organization_id and a.facility_id = p_facility_id and a.status = 'booked'
        and a.appointment_type = 'follow_up' and (a.starts_at at time zone v_tz)::date > v_today
        and not exists (select 1 from public.follow_ups f where f.appointment_id = a.id)
      limit 500) x;
    select coalesce(jsonb_agg(x.j order by x.created_at), '[]'::jsonb) into v_due from (
      select f.created_at, jsonb_build_object('kind', 'follow_up', 'board', 'follow_up', 'day', f.due_on,
               'patient_number', p.patient_number, 'family_name', p.family_name, 'given_names', p.given_names,
               'phone', p.phone_primary)
             || private.follow_up_json(f) as j
      from public.follow_ups f
      join public.patients p on p.organization_id = f.organization_id and p.id = f.patient_id
      where f.organization_id = p_organization_id and f.facility_id = p_facility_id and f.due_on = v_today
        and private.follow_up_status(f) = 'to_book'
        and not exists (select 1 from public.walk_in_cards c where c.follow_up_id = f.id and c.removed_at is null)
      limit 500) x;
  else
    select coalesce(jsonb_agg(x.j order by x.urgent desc, x.created_at), '[]'::jsonb) into v_items from (
      select o.urgent, o.created_at, jsonb_build_object('kind', 'lab_order', 'board', 'lab',
               'day', (o.created_at at time zone v_tz)::date)
             || private.lab_order_json(o.id) || private.lab_patient_json(o.patient_id) as j
      from public.lab_orders o
      where o.organization_id = p_organization_id and o.facility_id = p_facility_id and o.board_stage = 'requested'
        and (o.created_at at time zone v_tz)::date < v_today
      order by o.created_at limit 500) x;
  end if;
  return jsonb_build_object('board', p_board, 'today', v_today, 'items', v_items, 'due_today', v_due,
                            'count', jsonb_array_length(v_items));
end $$;

-- ── 8. The board (wraps the current version): a follow-up's card says it is a follow-up, with its doctor and price,
--    so it shows on the Follow-up board's Expected column and not on Consultations. ──────────────────────────────────
alter function public.reception_board(uuid, uuid) rename to reception_board_uat;
alter function public.reception_board_uat(uuid, uuid) set schema private;
revoke execute on function private.reception_board_uat(uuid, uuid) from public, anon, authenticated;

create function public.reception_board(p_organization_id uuid, p_facility_id uuid) returns jsonb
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
  return v_board;
end $$;
revoke execute on function public.reception_board(uuid, uuid) from public, anon;
grant execute on function public.reception_board(uuid, uuid) to authenticated;

-- ── Access ────────────────────────────────────────────────────────────────────────────────────────────────────────
revoke execute on function private.place_follow_up(public.follow_ups, date, timestamptz, uuid, uuid)
  from public, anon, authenticated;
revoke execute on function public.close_consultation(uuid, uuid, integer, text, jsonb, jsonb, text),
  public.schedule_follow_up(uuid, uuid, integer, date, timestamptz, uuid, text),
  public.add_follow_up_card(uuid, uuid, integer, text),
  public.list_backlog(uuid, uuid, text) from public, anon;
grant execute on function public.close_consultation(uuid, uuid, integer, text, jsonb, jsonb, text),
  public.schedule_follow_up(uuid, uuid, integer, date, timestamptz, uuid, text),
  public.add_follow_up_card(uuid, uuid, integer, text),
  public.list_backlog(uuid, uuid, text) to authenticated;
