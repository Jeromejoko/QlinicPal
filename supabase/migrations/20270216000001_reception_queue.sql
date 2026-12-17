-- QlinicPal: the reception queue, one 4-column board (docs/feature-specs/reception-queue.md)
-- Needs human review: billing logic (payment is the arrival), new visit commands, the end-of-day job (missed
-- appointments, visits left open).
--
--   1. After the visit: the doctor tags what is left (Lab, Pharmacy) when ending the visit; each desk clears its own tag.
--      The card leaves the board when no tag is left. A follow-up is created at once, so it never waits on the board.
--   2. Arrival is payment: one command opens the visit (waiting for the doctor) and settles it in the same transaction,
--      paid (cash, Mobile Money), billed to pay later (insurer, invoice) or nothing to settle (no fee, an urgent patient,
--      or a clinic that takes payment after the visit). Emergency care is never held: urgent needs no payment.
--   3. Start: the doctor takes a waiting patient. Payment is checked again; vital signs never hold anyone.
--   4. The board: today's booked appointments, then today's visits waiting, with the doctor, and after the visit.
--   5. The end-of-day job (replaced): at the site's closing time, booked appointments become "did not come" and visits
--      still waiting are closed; visits with the doctor and urgent visits wait for the site's midnight, as before.
-- No applied migration is edited.

-- ---------------------------------------------------------------------------
-- 1. After-visit tags
-- ---------------------------------------------------------------------------
alter table public.visits
  add column after_lab boolean not null default false,
  add column after_pharmacy boolean not null default false;

alter table public.queue_events drop constraint queue_events_event_check;
alter table public.queue_events add constraint queue_events_event_check check (event in ('checked_in', 'called',
  'sent_to_doctor', 'returned_to_queue', 'closed', 'cancelled', 'assignment_changed', 'reopened', 'left_queue',
  'sent_back', 'tag_cleared'));

-- ---------------------------------------------------------------------------
-- 2. Helpers
-- ---------------------------------------------------------------------------
-- The fee of a visit type from the price list, in the clinic currency; null while billing is not in use or no fee is
-- set. The same rule as the bill opened at arrival (private.bill_visit_at_check_in).
create function private.visit_type_fee(p_organization_id uuid, p_visit_type text) returns bigint
language sql stable set search_path = '' as $$
  select pr.amount_minor
  from public.visit_type_services m
  join public.services s on s.organization_id = m.organization_id and s.id = m.service_id and s.archived_at is null
  cross join lateral (select * from private.current_price(s.id)) pr
  where m.organization_id = p_organization_id and m.visit_type = p_visit_type and p_visit_type <> 'lab_only'
    and private.billing_in_use(p_organization_id)
    and pr.id is not null
    and pr.currency = (select o.default_currency from public.organizations o where o.id = p_organization_id)
  limit 1;
$$;

-- Whether a fee must be settled at arrival: the clinic takes payment before the doctor and there is a fee.
create function private.pay_first(p_organization_id uuid, p_fee bigint) returns boolean
language sql stable set search_path = '' as $$
  select coalesce(p_fee, 0) > 0
     and (select o.payment_timing from public.organizations o where o.id = p_organization_id) = 'before_doctor';
$$;

-- A patient record without an address is "Incomplete" (reception-booking.md); asked again at arrival.
create function private.patient_incomplete(p_patient_id uuid) returns boolean
language sql stable set search_path = '' as $$
  select exists (select 1 from public.patients p where p.id = p_patient_id and coalesce(btrim(p.address_text), '') = '');
$$;

-- Who works the board: anyone who checks in, takes payment, bills, calls patients in, or clears an after-visit tag.
create function private.can_work_board(p_organization_id uuid) returns boolean
language sql stable set search_path = '' as $$
  select app.has_permission(p_organization_id, 'queue.manage') or app.has_permission(p_organization_id, 'visit.assign')
      or app.has_permission(p_organization_id, 'visit.checkin') or app.has_permission(p_organization_id, 'payment.record')
      or app.has_permission(p_organization_id, 'invoice.bill_later')
      or app.has_permission(p_organization_id, 'visit.close_clinical')
      or app.has_permission(p_organization_id, 'lab.worklist.read')
      or app.has_permission(p_organization_id, 'pharmacy.dispense');
$$;

-- Opens a visit waiting for the doctor, with the same rules as check_in_patient (20261214000001) but without its
-- permission check: the caller decides who may make an arrival. The bill opens by trigger.
create function private.open_visit(p_organization_id uuid, p_facility_id uuid, p_patient_id uuid, p_visit_type text,
  p_priority text, p_assigned_membership_id uuid, p_user uuid) returns public.visits
language plpgsql set search_path = '' as $$
declare
  v_patient public.patients;
  v_timezone text;
  v_date date;
  v_visit public.visits;
begin
  select f.timezone into v_timezone from public.facilities f
    where f.organization_id = p_organization_id and f.id = p_facility_id and f.archived_at is null
    for update;  -- one arrival at a time per site, so tickets are handed out in order
  if not found then raise exception 'NOT_FOUND'; end if;
  select * into v_patient from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_patient.status = 'merged' then raise exception 'PATIENT_MERGED'; end if;
  if p_visit_type is null or p_visit_type not in ('consultation', 'follow_up', 'emergency', 'lab_only', 'procedure') then
    raise exception 'INVALID_VISIT_TYPE';
  end if;
  perform private.check_assignment(p_organization_id, p_facility_id, null, p_assigned_membership_id);
  if exists (select 1 from public.visits v where v.patient_id = p_patient_id and v.status in ('checked_in', 'in_care')) then
    raise exception 'ALREADY_CHECKED_IN';
  end if;
  v_date := (now() at time zone v_timezone)::date;
  begin
  insert into public.visits (organization_id, facility_id, patient_id, ticket_number, ticket_date, visit_type, priority,
      waiting_for, assigned_membership_id, created_by)
    values (p_organization_id, p_facility_id, p_patient_id,
      private.next_number(p_organization_id, p_facility_id, 'visit_ticket', v_date::text), v_date, p_visit_type,
      p_priority, 'doctor', p_assigned_membership_id, p_user)
    returning * into v_visit;
  exception when unique_violation then
    raise exception 'ALREADY_CHECKED_IN';
  end;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (p_organization_id, p_facility_id, v_visit.id, 'checked_in', p_user,
            jsonb_build_object('priority', v_visit.priority, 'waiting_for', v_visit.waiting_for));
  perform private.write_audit(p_organization_id, p_facility_id, 'visit.check_in', 'visit', v_visit.id,
    jsonb_build_object('patient_number', v_patient.patient_number, 'ticket', v_visit.ticket_number,
                       'visit_type', v_visit.visit_type, 'priority', v_visit.priority));
  return v_visit;
end $$;

-- ---------------------------------------------------------------------------
-- 3. Arrival: what is due, then the arrival itself
-- ---------------------------------------------------------------------------
-- What the "Take payment" popup shows before the visit exists: the fee, whether it must be settled now, whether the
-- record is incomplete, and whether the patient is already in the queue.
create function public.arrival_quote(
  p_organization_id uuid, p_facility_id uuid, p_appointment_id uuid, p_patient_id uuid
) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_a public.appointments;
  v_patient uuid := p_patient_id;
  v_type text := 'consultation';
  v_fee bigint;
begin
  perform private.require_user();
  if not (app.has_permission(p_organization_id, 'visit.checkin') or app.has_permission(p_organization_id, 'payment.record')
          or app.has_permission(p_organization_id, 'invoice.bill_later')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  if p_appointment_id is not null then
    select * into v_a from public.appointments a where a.organization_id = p_organization_id and a.id = p_appointment_id;
    if not found then raise exception 'NOT_FOUND'; end if;
    perform private.require_site_member(p_organization_id, v_a.facility_id);
    v_patient := v_a.patient_id;
    v_type := v_a.appointment_type;
  else
    perform private.require_site_member(p_organization_id, p_facility_id);
    if not exists (select 1 from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id) then
      raise exception 'NOT_FOUND';
    end if;
  end if;
  v_fee := private.visit_type_fee(p_organization_id, v_type);
  return jsonb_build_object(
    'fee_minor', coalesce(v_fee, 0),
    'currency', (select o.default_currency from public.organizations o where o.id = p_organization_id),
    'pay_first', private.pay_first(p_organization_id, v_fee),
    'incomplete', private.patient_incomplete(v_patient),
    'already_in', exists (select 1 from public.visits v where v.patient_id = v_patient and v.status in ('checked_in', 'in_care')));
end $$;

-- "Take payment" on a booked card, or a walk-in from "Check a patient in": the patient arrives and waits for the doctor.
--   p_settle 'pay'  : cash or Mobile Money, the whole amount (payment.record; cash joins the person's open register)
--            'bill' : billed to pay later, to an insurer, the patient, an employer or a family (invoice.bill_later)
--            'none' : nothing to settle now: no fee, an urgent patient, or a clinic that takes payment after the visit
--                     (visit.checkin, payment.record or invoice.bill_later). Refused with PAYMENT_REQUIRED otherwise.
-- An appointment must be today's and still booked; it becomes "arrived" (checked_in) and is linked to the visit.
create function public.arrive_visit(
  p_organization_id uuid, p_facility_id uuid, p_appointment_id uuid, p_appointment_row_version integer, p_patient_id uuid,
  p_urgent boolean, p_settle text, p_method text, p_provider text, p_reference text,
  p_payer_kind text, p_payer_name text, p_due_on date, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id, 'appointment', p_appointment_id,
                       'version', p_appointment_row_version, 'patient', p_patient_id, 'urgent', coalesce(p_urgent, false),
                       'settle', p_settle, 'method', p_method, 'provider', p_provider, 'reference', p_reference,
                       'payer_kind', p_payer_kind, 'payer_name', p_payer_name, 'due_on', p_due_on);
  v_existing jsonb;
  v_a public.appointments;
  v_facility uuid := p_facility_id;
  v_patient uuid := p_patient_id;
  v_type text := 'consultation';
  v_assigned uuid;
  v_visit public.visits;
  v_tz text;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('arrive_visit', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if p_settle is null or p_settle not in ('pay', 'bill', 'none') then raise exception 'INVALID_REQUEST'; end if;
  if p_settle = 'pay' then
    perform private.require_permission(p_organization_id, 'payment.record');
  elsif p_settle = 'bill' then
    perform private.require_permission(p_organization_id, 'invoice.bill_later');
  elsif not (app.has_permission(p_organization_id, 'visit.checkin') or app.has_permission(p_organization_id, 'payment.record')
             or app.has_permission(p_organization_id, 'invoice.bill_later')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  if (p_appointment_id is null) = (p_patient_id is null) then raise exception 'INVALID_REQUEST'; end if;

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
    if p_facility_id is null then raise exception 'INVALID_REQUEST'; end if;
  end if;
  perform private.require_site_member(p_organization_id, v_facility);

  v_visit := private.open_visit(p_organization_id, v_facility, v_patient, v_type,
                                case when coalesce(p_urgent, false) then 'urgent' else 'normal' end, v_assigned, v_user);
  if v_a.id is not null then
    update public.visits v set appointment_id = v_a.id where v.id = v_visit.id returning * into v_visit;
    update public.appointments a set status = 'checked_in', visit_id = v_visit.id, updated_at = now(),
        row_version = a.row_version + 1
      where a.id = v_a.id returning * into v_a;
    insert into public.appointment_events (organization_id, facility_id, appointment_id, event, actor_user_id, details)
      values (p_organization_id, v_a.facility_id, v_a.id, 'checked_in', v_user, jsonb_build_object('visit_id', v_visit.id));
    perform private.write_audit(p_organization_id, v_a.facility_id, 'appointment.check_in', 'appointment', v_a.id,
      private.appointment_audit(v_a, jsonb_build_object('ticket', v_visit.ticket_number, 'settle', p_settle)));
  end if;

  if p_settle = 'pay' then
    perform public.take_visit_payment(p_organization_id, v_visit.id, p_method, p_provider, p_reference,
                                      p_idempotency_key || ':pay');
  elsif p_settle = 'bill' then
    perform public.bill_visit_later(p_organization_id, v_visit.id, p_payer_kind, p_payer_name, p_due_on,
                                    p_idempotency_key || ':bill');
  elsif private.payment_required(v_visit) then
    raise exception 'PAYMENT_REQUIRED';  -- the whole arrival is undone
  end if;

  select * into v_visit from public.visits v where v.id = v_visit.id;
  v_response := private.visit_json(v_visit) || jsonb_build_object('flow', private.visit_flow(v_visit),
    'appointment_id', v_a.id);
  perform private.idempotency_store('arrive_visit', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 4. Start and End visit
-- ---------------------------------------------------------------------------
-- "Start": the doctor takes a waiting patient (waiting for the doctor, or for the nurse from the earlier flow).
-- Payment is checked as before the doctor; vital signs are optional and never hold anyone.
create function public.start_visit(p_organization_id uuid, p_visit_id uuid, p_row_version integer, p_idempotency_key text)
returns jsonb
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
  if private.payment_required(v_visit) then raise exception 'PAYMENT_REQUIRED'; end if;

  update public.visits v set status = 'in_care', waiting_for = 'doctor', with_membership_id = v_me, called_at = now(),
      updated_at = now(), row_version = v.row_version + 1
    where v.id = p_visit_id returning * into v_visit;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (p_organization_id, v_visit.facility_id, p_visit_id, 'called', v_user,
            jsonb_build_object('vitals', private.has_vitals(p_visit_id)));
  perform private.write_audit(p_organization_id, v_visit.facility_id, 'visit.called', 'visit', p_visit_id,
    jsonb_build_object('ticket', v_visit.ticket_number, 'status', v_visit.status, 'waiting_for', v_visit.waiting_for));

  v_response := private.visit_json(v_visit) || jsonb_build_object('flow', private.visit_flow(v_visit));
  perform private.idempotency_store('start_visit', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- "End visit": the visit ends (close_visit, 20261221000001, with the same permission and outcome rules) and the doctor
-- ticks what is left: Lab and Pharmacy stay as tags on the board; a follow-up is created now for the doctor who saw the
-- patient. With no tag left the visit leaves the board at once.
create function public.end_visit(
  p_organization_id uuid, p_visit_id uuid, p_row_version integer, p_outcome text, p_lab boolean, p_pharmacy boolean,
  p_follow_up_on date, p_follow_up_note text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'version', p_row_version,
                       'outcome', p_outcome, 'lab', coalesce(p_lab, false), 'pharmacy', coalesce(p_pharmacy, false),
                       'follow_up_on', p_follow_up_on, 'follow_up_note', p_follow_up_note);
  v_existing jsonb;
  v_visit public.visits;
  v_doctor uuid;
  v_closed jsonb;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('end_visit', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if p_outcome = 'left_open' then raise exception 'INVALID_OUTCOME'; end if;
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  v_doctor := coalesce(v_visit.with_membership_id, v_visit.assigned_membership_id);
  if v_doctor is not null and not private.is_site_clinician(p_organization_id, v_visit.facility_id, v_doctor) then
    v_doctor := null;
  end if;

  v_closed := public.close_visit(p_organization_id, p_visit_id, p_row_version, p_outcome, p_follow_up_on,
                                 case when p_follow_up_on is null then null else v_doctor end, p_follow_up_note,
                                 p_idempotency_key || ':close');
  update public.visits v set after_lab = coalesce(p_lab, false), after_pharmacy = coalesce(p_pharmacy, false),
      left_queue_at = case when coalesce(p_lab, false) or coalesce(p_pharmacy, false) then null else now() end,
      updated_at = now(), row_version = v.row_version + 1
    where v.id = p_visit_id returning * into v_visit;
  perform private.write_audit(p_organization_id, v_visit.facility_id, 'visit.after_tags', 'visit', p_visit_id,
    jsonb_build_object('ticket', v_visit.ticket_number, 'lab', v_visit.after_lab, 'pharmacy', v_visit.after_pharmacy,
                       'follow_up', p_follow_up_on is not null));

  v_response := private.visit_json(v_visit) || jsonb_build_object('outcome', v_visit.outcome,
    'after_lab', v_visit.after_lab, 'after_pharmacy', v_visit.after_pharmacy, 'left_queue_at', v_visit.left_queue_at,
    'follow_up', v_closed -> 'follow_up');
  perform private.idempotency_store('end_visit', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- The lab (lab.worklist.read) or the pharmacy (pharmacy.dispense) clears its own tag; with none left the card leaves.
create function public.clear_visit_tag(p_organization_id uuid, p_visit_id uuid, p_tag text, p_idempotency_key text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'tag', p_tag);
  v_existing jsonb;
  v_visit public.visits;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('clear_visit_tag', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if p_tag = 'lab' then
    perform private.require_permission(p_organization_id, 'lab.worklist.read');
  elsif p_tag = 'pharmacy' then
    perform private.require_permission(p_organization_id, 'pharmacy.dispense');
  else
    raise exception 'INVALID_REQUEST';
  end if;
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_visit.facility_id);
  if v_visit.status <> 'clinically_closed' or v_visit.left_queue_at is not null
     or not (case when p_tag = 'lab' then v_visit.after_lab else v_visit.after_pharmacy end) then
    raise exception 'INVALID_TRANSITION';
  end if;

  update public.visits v set
      after_lab = case when p_tag = 'lab' then false else v.after_lab end,
      after_pharmacy = case when p_tag = 'pharmacy' then false else v.after_pharmacy end,
      updated_at = now(), row_version = v.row_version + 1
    where v.id = p_visit_id returning * into v_visit;
  if not v_visit.after_lab and not v_visit.after_pharmacy then
    update public.visits v set left_queue_at = now() where v.id = p_visit_id returning * into v_visit;
  end if;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (p_organization_id, v_visit.facility_id, p_visit_id, 'tag_cleared', v_user, jsonb_build_object('tag', p_tag));
  perform private.write_audit(p_organization_id, v_visit.facility_id, 'visit.tag_cleared', 'visit', p_visit_id,
    jsonb_build_object('ticket', v_visit.ticket_number, 'tag', p_tag, 'left_board', v_visit.left_queue_at is not null));

  v_response := private.visit_json(v_visit) || jsonb_build_object('after_lab', v_visit.after_lab,
    'after_pharmacy', v_visit.after_pharmacy, 'left_queue_at', v_visit.left_queue_at);
  perform private.idempotency_store('clear_visit_tag', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 5. The board of one site, today only. No clinical content. Not audited (list details, like the queue).
-- ---------------------------------------------------------------------------
--   booked       today's appointments still booked, by time, with the fee to settle at arrival
--   waiting      visits waiting (for the doctor, or the nurse from the earlier flow)
--   with_doctor  visits being seen
--   after        visits ended today and not off the board (the after-visit tags left)
-- Lab walk-ins (waiting for the lab) stay on the lab's own list.
create function public.reception_board(p_organization_id uuid, p_facility_id uuid) returns jsonb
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
      select jsonb_agg(x.j order by x.starts_at, x.id) from (
        select a.starts_at, a.id, jsonb_build_object(
                 'appointment_id', a.id, 'row_version', a.row_version, 'starts_at', a.starts_at,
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
          and (a.starts_at at time zone v_tz)::date = v_today) x), '[]'::jsonb),
    'visits', coalesce((
      select jsonb_agg(x.j order by x.urgent desc, x.checked_in_at, x.ticket) from (
        select v.priority = 'urgent' as urgent, v.checked_in_at, v.ticket_number as ticket,
               jsonb_build_object(
                 'visit_id', v.id, 'row_version', v.row_version, 'ticket_number', v.ticket_number,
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
               or (v.status = 'clinically_closed' and v.left_queue_at is null and v.outcome is distinct from 'left_open'))) x),
      '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------------
-- 6. The end-of-day job (replaced from 20270213000001; same name, so .github/workflows/close-old-visits.yml keeps working)
-- ---------------------------------------------------------------------------
-- A site's day is over at its closing time (the opening hours of that weekday) or, with no hours that day, at midnight.
--   - appointments still booked from a day that is over become "did not come" (no_show)
--   - visits still waiting from a day that is over are closed as "left open"
--   - visits with the doctor, and urgent visits, are closed only once the site's day has changed (care is never cut)
--   - visits ended on a day that is over leave the board, whatever tag is left (the lab and pharmacy keep their lists)
-- Idempotent; bills, lab requests and prescriptions are not touched.
-- Whether a site's day is over: past its closing time today (never with no opening hours that day, or open until 24:00).
create function private.site_day_over(p_facility public.facilities) returns boolean
language sql stable set search_path = '' as $$
  select coalesce((
    select private.minutes(o ->> 'end') < 1440
           and extract(hour from l.local_now) * 60 + extract(minute from l.local_now) >= private.minutes(o ->> 'end')
    from (select now() at time zone p_facility.timezone as local_now) l,
         jsonb_array_elements(coalesce(p_facility.opening_hours, '[]'::jsonb)) o
    where (o ->> 'day')::int = extract(isodow from l.local_now)::int
    limit 1), false);
$$;

create or replace function public.close_stale_visits() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_visit public.visits;
  v_a public.appointments;
  v_closed integer := 0;
  v_left integer := 0;
  v_missed integer := 0;
begin
  for v_a in
    select a.* from public.appointments a
    join public.facilities f on f.organization_id = a.organization_id and f.id = a.facility_id
    where a.status = 'booked'
      and ((a.starts_at at time zone f.timezone)::date < (now() at time zone f.timezone)::date
           or ((a.starts_at at time zone f.timezone)::date = (now() at time zone f.timezone)::date and private.site_day_over(f)))
    order by a.starts_at
    for update of a skip locked
  loop
    update public.appointments a set status = 'no_show', updated_at = now(), row_version = a.row_version + 1
      where a.id = v_a.id returning * into v_a;
    insert into public.appointment_events (organization_id, facility_id, appointment_id, event, actor_user_id, details)
      values (v_a.organization_id, v_a.facility_id, v_a.id, 'no_show', null, jsonb_build_object('by', 'end_of_day'));
    perform private.write_audit(v_a.organization_id, v_a.facility_id, 'appointment.no_show', 'appointment', v_a.id,
      private.appointment_audit(v_a, jsonb_build_object('by', 'end_of_day')));
    v_missed := v_missed + 1;
  end loop;

  for v_visit in
    select v.* from public.visits v
    join public.facilities f on f.organization_id = v.organization_id and f.id = v.facility_id
    where v.status in ('checked_in', 'in_care')
      and (v.ticket_date < (now() at time zone f.timezone)::date
           or (v.ticket_date = (now() at time zone f.timezone)::date and v.status = 'checked_in' and v.priority <> 'urgent'
               and v.waiting_for <> 'lab' and private.site_day_over(f)))
    order by v.checked_in_at
    for update of v skip locked
  loop
    update public.visits v set status = 'clinically_closed', with_membership_id = null, closed_at = now(), closed_by = null,
        outcome = 'left_open', updated_at = now(), row_version = v.row_version + 1
      where v.id = v_visit.id returning * into v_visit;
    insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
      values (v_visit.organization_id, v_visit.facility_id, v_visit.id, 'closed', null,
              jsonb_build_object('outcome', 'left_open', 'by', 'nightly'));
    perform private.write_audit(v_visit.organization_id, v_visit.facility_id, 'visit.closed', 'visit', v_visit.id,
      jsonb_build_object('ticket', v_visit.ticket_number, 'outcome', 'left_open', 'by', 'nightly'));
    v_closed := v_closed + 1;
  end loop;

  with gone as (
    update public.visits v set left_queue_at = now(), updated_at = now(), row_version = v.row_version + 1
      from public.facilities f
      where f.organization_id = v.organization_id and f.id = v.facility_id
        and v.status = 'clinically_closed' and v.left_queue_at is null
        and (v.ticket_date < (now() at time zone f.timezone)::date
             or (v.ticket_date = (now() at time zone f.timezone)::date and private.site_day_over(f)))
      returning v.id)
  select count(*) into v_left from gone;

  return jsonb_build_object('closed', v_closed, 'left_queue', v_left, 'no_show', v_missed);
end $$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke execute on function private.visit_type_fee(uuid, text), private.pay_first(uuid, bigint),
  private.patient_incomplete(uuid), private.can_work_board(uuid),
  private.open_visit(uuid, uuid, uuid, text, text, uuid, uuid), private.site_day_over(public.facilities) from public;
revoke execute on function public.arrival_quote(uuid, uuid, uuid, uuid),
  public.arrive_visit(uuid, uuid, uuid, integer, uuid, boolean, text, text, text, text, text, text, date, text),
  public.start_visit(uuid, uuid, integer, text),
  public.end_visit(uuid, uuid, integer, text, boolean, boolean, date, text, text),
  public.clear_visit_tag(uuid, uuid, text, text), public.reception_board(uuid, uuid) from public, anon;
grant execute on function public.arrival_quote(uuid, uuid, uuid, uuid),
  public.arrive_visit(uuid, uuid, uuid, integer, uuid, boolean, text, text, text, text, text, text, date, text),
  public.start_visit(uuid, uuid, integer, text),
  public.end_visit(uuid, uuid, integer, text, boolean, boolean, date, text, text),
  public.clear_visit_tag(uuid, uuid, text, text), public.reception_board(uuid, uuid) to authenticated;
revoke execute on function public.close_stale_visits() from public, anon, authenticated;
grant execute on function public.close_stale_visits() to service_role;
