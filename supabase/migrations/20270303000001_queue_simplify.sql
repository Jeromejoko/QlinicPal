-- A simpler queue board (docs/feature-specs/03.08c-queue-simplify.md): a Checked in column for arrived patients (before
-- the doctor's line), cards that reach Done by themselves once their orders are fulfilled and the bill is settled,
-- today's board without earlier days' visits (listed apart, closed by someone), one card per patient, and ticket
-- numbers unique per site, day and prefix.

-- ---------------------------------------------------------------------------
-- 1. Columns (replaced from 20270228000001): Checked in (arrived, waiting for the nurse) and Waiting for doctor are
--    two columns. One rule for the board, the history and the moves: a visit is in exactly one column.
-- ---------------------------------------------------------------------------
create or replace function private.board_column(p_visit public.visits) returns text
language sql immutable set search_path = '' as $$
  select case when p_visit.left_queue_at is not null or p_visit.status = 'cancelled' then 'done'
              when p_visit.status = 'checked_in' and p_visit.waiting_for = 'triage' then 'checked_in'
              when p_visit.status = 'checked_in' and p_visit.waiting_for = 'doctor' then 'waiting'
              when p_visit.status = 'in_care' and p_visit.waiting_for in ('triage', 'doctor') then 'with_doctor'
              else 'after' end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Every arrival lands in Checked in (replaced from 20270227000001): the nurse takes vital signs there, then the
--    patient is put in the doctor's line (or called in at once). Urgent patients go straight to the doctor's line
--    (emergency care is never held); lab-only visits made here keep their old path.
-- ---------------------------------------------------------------------------
create or replace function private.open_visit(p_organization_id uuid, p_facility_id uuid, p_patient_id uuid, p_visit_type text,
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
  if v_patient.status = 'merged' then raise exception 'PATIENT_MERGED'; end if; if v_patient.status = 'removed' then raise exception 'PATIENT_REMOVED'; end if;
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
      p_priority, case when p_visit_type = 'lab_only' or p_priority = 'urgent' then 'doctor' else 'triage' end,
      p_assigned_membership_id, p_user)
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
-- 3. Move to… (replaced from 20270228000001): Checked in is a target too. Checked in → Waiting puts the patient in the
--    doctor's line; Waiting (or With doctor) → Checked in sends them back to the nurse.
-- ---------------------------------------------------------------------------
create or replace function public.move_visit_to(
  p_organization_id uuid, p_visit_id uuid, p_row_version integer, p_to text, p_doctor_membership_id uuid, p_via text,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'version', p_row_version,
                       'to', p_to, 'doctor', p_doctor_membership_id, 'via', p_via);
  v_existing jsonb;
  v_visit public.visits;
  v_me uuid;
  v_doctor boolean;
  v_from text;
  v_target uuid;
  v_closer uuid;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('move_visit_to', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not private.can_work_board(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  if p_via is null or p_via not in ('menu', 'drag') then raise exception 'INVALID_REQUEST'; end if;
  if p_to = 'booked' then raise exception 'ALREADY_CHECKED_IN_VISIT'; end if;
  if p_to is null or p_to not in ('checked_in', 'waiting', 'with_doctor') then raise exception 'INVALID_TRANSITION'; end if;
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  v_me := private.require_site_member(p_organization_id, v_visit.facility_id);
  if v_visit.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  v_from := private.board_column(v_visit);
  if v_from = 'done' then raise exception 'VISIT_DONE'; end if;
  if v_visit.service <> 'consultation' or (v_from = 'after' and v_visit.status <> 'clinically_closed') then
    raise exception 'NOT_A_CONSULTATION';
  end if;
  v_doctor := app.has_permission(p_organization_id, 'visit.close_clinical');

  if v_from = p_to then
    return private.visit_json(v_visit) || jsonb_build_object('column', v_from);
  end if;

  if v_from = 'after' then
    -- Taking a consultation up again: a clinician, or someone who manages the queue.
    if not (v_doctor or app.has_permission(p_organization_id, 'triage.record')
            or app.has_permission(p_organization_id, 'queue.manage') or app.has_permission(p_organization_id, 'visit.assign')) then
      raise exception 'PERMISSION_DENIED';
    end if;
    if exists (select 1 from public.visits v where v.patient_id = v_visit.patient_id and v.id <> v_visit.id
                 and v.status in ('checked_in', 'in_care')) then
      raise exception 'ALREADY_CHECKED_IN';
    end if;
    select m.id into v_closer from public.memberships m
      where m.organization_id = p_organization_id and m.user_id = v_visit.closed_by and m.status = 'active';
  elsif not (v_doctor or app.has_permission(p_organization_id, 'triage.record') or private.can_arrive(p_organization_id)) then
    raise exception 'PERMISSION_DENIED';
  end if;

  if p_to = 'with_doctor' then
    v_target := coalesce(p_doctor_membership_id, v_closer, case when v_doctor then v_me end, v_visit.assigned_membership_id);
    if v_target is null then raise exception 'DOCTOR_REQUIRED'; end if;
    if not private.is_site_clinician(p_organization_id, v_visit.facility_id, v_target) then raise exception 'UNKNOWN_CLINICIAN'; end if;
    perform private.require_doctor_free(v_target, p_visit_id, v_visit.facility_id);
  end if;

  perform set_config('app.move_via', p_via, true);
  update public.visits v set
      status = case p_to when 'with_doctor' then 'in_care' else 'checked_in' end,
      waiting_for = case when p_to = 'checked_in' then 'triage' else 'doctor' end,
      with_membership_id = case p_to when 'with_doctor' then v_target end,
      assigned_membership_id = coalesce(v.assigned_membership_id, v.with_membership_id, v_closer),
      called_at = case p_to when 'with_doctor' then now() else v.called_at end,
      closed_at = null, closed_by = null, outcome = null,
      next_stop = case when v_from = 'after' then null else v.next_stop end,
      updated_at = now(), row_version = v.row_version + 1
    where v.id = p_visit_id returning * into v_visit;
  perform set_config('app.move_via', '', true);

  if v_from = 'after' then
    -- Follow-ups asked for at that closure and not booked yet are withdrawn; the doctor asks again when ending.
    update public.follow_ups f set closed_at = now(), closed_by = v_user, close_reason = 'visit_reopened', updated_at = now(),
        row_version = f.row_version + 1
      where f.visit_id = p_visit_id and f.closed_at is null and private.follow_up_status(f) = 'to_book';
  end if;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (p_organization_id, v_visit.facility_id, p_visit_id,
            case when v_from = 'after' then 'reopened' when p_to = 'with_doctor' then 'called'
                 when v_from = 'checked_in' and p_to = 'waiting' then 'sent_to_doctor' else 'returned_to_queue' end,
            v_user, jsonb_build_object('via', p_via));
  perform private.write_audit(p_organization_id, v_visit.facility_id, 'visit.moved', 'visit', p_visit_id,
    jsonb_build_object('ticket', private.service_label(v_visit), 'from', v_from, 'to', p_to, 'via', p_via));

  v_response := private.visit_json(v_visit) || jsonb_build_object('column', p_to, 'flow', private.visit_flow(v_visit));
  perform private.idempotency_store('move_visit_to', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 4. Tickets unique per site, day and prefix: an atomic counter per prefix (a prefix changed during the day can no
--    longer hand out a number already used by another service), and a unique index. Numbers used twice before (only
--    possible after a prefix swap) are moved past the day's highest number, in arrival order.
-- ---------------------------------------------------------------------------
with dup as (
  select v.id, v.facility_id, v.ticket_date, v.service_prefix,
         row_number() over (partition by v.facility_id, v.ticket_date, v.service_prefix, v.service_number
                            order by v.checked_in_at, v.id) as nth
  from public.visits v),
todo as (
  select d.id,
         (select max(x.service_number) from public.visits x where x.facility_id = d.facility_id
            and x.ticket_date = d.ticket_date and x.service_prefix = d.service_prefix)
           + row_number() over (partition by d.facility_id, d.ticket_date, d.service_prefix order by d.id) as n
  from dup d where d.nth > 1)
update public.visits v set service_number = t.n from todo t where v.id = t.id;

drop index public.visits_service_number;  -- per service: replaced by the index per prefix
create unique index visits_service_prefix_number on public.visits (facility_id, ticket_date, service_prefix, service_number);

insert into private.number_sequences (organization_id, facility_id, kind, period, next_value)
  select v.organization_id, v.facility_id, 'service_ticket', v.ticket_date::text || ':prefix:' || v.service_prefix,
         max(v.service_number) + 1
  from public.visits v
  group by v.organization_id, v.facility_id, v.ticket_date, v.service_prefix
on conflict (organization_id, facility_id, kind, period)
  do update set next_value = greatest(private.number_sequences.next_value, excluded.next_value);

-- Replaced from 20270222000001: the number is the prefix's next of the day at the site.
create or replace function private.visits_service_number() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.service := coalesce(new.service, case new.visit_type when 'lab_only' then 'lab' when 'pharmacy_only' then 'pharmacy'
                                                           when 'imaging_only' then 'imaging' else 'consultation' end);
  new.service_prefix := private.service_prefix(new.organization_id, new.service);
  new.service_number := private.next_number(new.organization_id, new.facility_id, 'service_ticket',
                                            new.ticket_date::text || ':prefix:' || new.service_prefix);
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- 5. Done by itself: a visit in After consultation leaves the board when nothing ordered is still open (lab request,
--    medicine to give), its stop is not Imaging (nothing to track there) and its bill is settled (03.08 rule 9 kept).
--    A consultation ended with no prescription and no lab request therefore goes to Done once paid. Lab walk-ins
--    finish when their tests are released and paid; Pharmacy and Imaging walk-ins are finished by hand.
--    Run at the end of the transaction (deferred), so a command's own later updates are seen first; never fails the
--    payment, dispensing or result that set it off.
-- ---------------------------------------------------------------------------
create function private.on_board_today(p_patient_id uuid, p_today date) returns boolean
language sql stable set search_path = '' as $$
  select exists (select 1 from public.visits v where v.patient_id = p_patient_id and v.ticket_date = p_today
                   and private.board_column(v) <> 'done' and v.outcome is distinct from 'left_open');
$$;

create function private.auto_finish_visit(p_visit_id uuid) returns void
language plpgsql set search_path = '' as $$
declare
  v_visit public.visits;
  v_flow jsonb;
begin
  select * into v_visit from public.visits v where v.id = p_visit_id for update;
  if not found or private.board_column(v_visit) <> 'after' then return; end if;
  if v_visit.status = 'clinically_closed' then
    if v_visit.next_stop is not distinct from 'imaging' or v_visit.outcome is not distinct from 'left_open' then return; end if;
  elsif not (v_visit.status = 'checked_in' and v_visit.service = 'lab' and v_visit.waiting_for = 'lab'
             and private.has_lab_order(v_visit.id)) then
    return;
  end if;
  v_flow := private.visit_flow(v_visit);
  if v_flow ->> 'lab_order_id' is not null or v_flow ->> 'rx_note_id' is not null then return; end if;
  if not private.visit_settled(v_visit) then return; end if;

  update public.visits v set
      status = 'clinically_closed',
      outcome = coalesce(v.outcome, 'home'),
      closed_at = coalesce(v.closed_at, now()),
      closed_by = coalesce(v.closed_by, auth.uid()),
      after_lab = false, after_pharmacy = false, next_stop = null,
      left_queue_at = now(), left_reason = 'finished', updated_at = now(), row_version = v.row_version + 1
    where v.id = p_visit_id returning * into v_visit;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (v_visit.organization_id, v_visit.facility_id, v_visit.id, 'closed', auth.uid(), jsonb_build_object('auto', true));
  perform private.write_audit(v_visit.organization_id, v_visit.facility_id, 'visit.auto_done', 'visit', v_visit.id,
    jsonb_build_object('ticket', private.service_label(v_visit)));
end $$;

create function private.auto_finish_trigger() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_visit uuid;
begin
  -- Each table names its visit its own way (a record field is checked only in the branch that reads it).
  if tg_table_name = 'visits' then
    v_visit := new.id;
  elsif tg_table_name = 'lab_order_items' then
    select o.visit_id into v_visit from public.lab_orders o where o.id = new.order_id;
  else
    v_visit := new.visit_id;  -- invoices, visit_waivers, dispensations
  end if;
  if v_visit is not null then
    begin
      perform private.auto_finish_visit(v_visit);
    exception when others then
      raise warning 'auto_finish_visit(%) skipped: %', v_visit, sqlerrm;
    end;
  end if;
  return null;
end $$;

create constraint trigger visits_auto_finish after update on public.visits
  deferrable initially deferred for each row execute function private.auto_finish_trigger();
create constraint trigger invoices_auto_finish after insert or update on public.invoices
  deferrable initially deferred for each row execute function private.auto_finish_trigger();
create constraint trigger visit_waivers_auto_finish after update on public.visit_waivers
  deferrable initially deferred for each row execute function private.auto_finish_trigger();
create constraint trigger dispensations_auto_finish after insert or update on public.dispensations
  deferrable initially deferred for each row execute function private.auto_finish_trigger();
create constraint trigger lab_order_items_auto_finish after insert or update on public.lab_order_items
  deferrable initially deferred for each row execute function private.auto_finish_trigger();

-- ---------------------------------------------------------------------------
-- 6. Close a visit left open on an earlier day (from "Open from earlier days"). Not yet seen: cancelled, left before
--    being seen. Seen: closed, finished ("left open" when the doctor never ended it). Bills are issued and stay due in
--    Finance. Today's visits are refused (NOT_EARLIER): they move on the board.
-- ---------------------------------------------------------------------------
create function public.close_earlier_visit(p_organization_id uuid, p_visit_id uuid, p_row_version integer,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'version', p_row_version);
  v_existing jsonb;
  v_visit public.visits;
  v_column text;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('close_earlier_visit', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not (app.has_permission(p_organization_id, 'queue.manage') or app.has_permission(p_organization_id, 'visit.assign')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_visit.facility_id);
  if v_visit.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  v_column := private.board_column(v_visit);
  if v_column = 'done' then raise exception 'VISIT_DONE'; end if;
  if v_visit.ticket_date >= (now() at time zone private.site_timezone(p_organization_id, v_visit.facility_id))::date then
    raise exception 'NOT_EARLIER';
  end if;

  if v_column in ('checked_in', 'waiting') then
    update public.visits v set status = 'cancelled', cancelled_at = now(), cancel_reason = 'left_without_being_seen',
        left_reason = 'left_before_seen', left_queue_at = now(), next_stop = null, updated_at = now(),
        row_version = v.row_version + 1
      where v.id = p_visit_id returning * into v_visit;
  else
    perform private.issue_visit_bills(v_visit, v_user);
    update public.visits v set
        status = 'clinically_closed', with_membership_id = null,
        outcome = case when v.status = 'clinically_closed' then v.outcome else 'left_open' end,
        closed_at = coalesce(v.closed_at, now()), closed_by = coalesce(v.closed_by, v_user),
        left_reason = 'finished', left_queue_at = now(), next_stop = null, after_lab = false, after_pharmacy = false,
        updated_at = now(), row_version = v.row_version + 1
      where v.id = p_visit_id returning * into v_visit;
  end if;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (p_organization_id, v_visit.facility_id, v_visit.id, 'left_queue', v_user,
            jsonb_build_object('reason', v_visit.left_reason, 'earlier', true));
  perform private.write_audit(p_organization_id, v_visit.facility_id, 'visit.close_earlier', 'visit', v_visit.id,
    jsonb_build_object('ticket', private.service_label(v_visit), 'from', v_column, 'day', v_visit.ticket_date));
  v_response := private.visit_json(v_visit) || jsonb_build_object('column', 'done', 'left_reason', v_visit.left_reason);
  perform private.idempotency_store('close_earlier_visit', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 7. The board (replaced from 20270228000001): today's visits only; open visits of earlier days in "earlier";
--    Expected (appointments and walk-in cards not yet arrived) without patients already on today's board.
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
    'stale_hours', (select o.queue_stale_hours from public.organizations o where o.id = p_organization_id),
    'walk_in_pay_first', private.pay_first(p_organization_id, v_walk_in_fee),
    'billing_in_use', private.billing_in_use(p_organization_id),
    'services', (select coalesce(jsonb_agg(e || jsonb_build_object(
                   'price_minor', case e ->> 'service' when 'consultation' then v_walk_in_fee
                                    when 'imaging' then private.visit_type_fee(p_organization_id, 'imaging_only') end)), '[]'::jsonb)
                 from public.organizations o, jsonb_array_elements(o.queue_services) e
                 where o.id = p_organization_id and (e ->> 'enabled')::boolean),
    -- Doctors with a patient in the room (any site of the clinic): Call in is not offered for them.
    'in_room', coalesce((select jsonb_agg(jsonb_build_object('membership_id', v.with_membership_id, 'name', pr.full_name,
                   'ticket', private.service_label(v), 'visit_id', v.id,
                   'patient', case when v.facility_id = p_facility_id then
                                btrim(pa.family_name || ' ' || coalesce(pa.given_names, '')) end))
                 from public.visits v
                 join public.memberships m on m.organization_id = v.organization_id and m.id = v.with_membership_id
                 join public.profiles pr on pr.id = m.user_id
                 join public.patients pa on pa.id = v.patient_id
                 where v.organization_id = p_organization_id and v.status = 'in_care' and v.waiting_for = 'doctor'
                   and v.with_membership_id is not null), '[]'::jsonb),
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
                 'price_missing', private.billing_in_use(p_organization_id) and fee.minor is null,
                 'already_in', exists (select 1 from public.visits v2 where v2.patient_id = p.id
                                         and v2.status in ('checked_in', 'in_care'))) as j
        from public.appointments a
        join public.patients p on p.organization_id = a.organization_id and p.id = a.patient_id
        left join public.memberships m on m.organization_id = a.organization_id and m.id = a.membership_id
        left join public.profiles pr on pr.id = m.user_id
        cross join lateral (select private.visit_type_fee(p_organization_id, a.appointment_type) as minor) fee
        where a.organization_id = p_organization_id and a.facility_id = p_facility_id and a.status = 'booked'
          and (a.starts_at at time zone v_tz)::date = v_today
          and not private.on_board_today(p.id, v_today)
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
                 'price_missing', private.billing_in_use(p_organization_id) and v_walk_in_fee is null,
                 'already_in', exists (select 1 from public.visits v2 where v2.patient_id = p.id
                                         and v2.status in ('checked_in', 'in_care'))) as j
        from public.walk_in_cards c
        join public.patients p on p.organization_id = c.organization_id and p.id = c.patient_id
        where c.organization_id = p_organization_id and c.facility_id = p_facility_id and c.card_date = v_today
          and c.visit_id is null and c.removed_at is null and not private.on_board_today(p.id, v_today)) x), '[]'::jsonb),
    -- Today's open visits only (03.08c); open visits of earlier days are listed apart, to be closed by someone.
    'visits', coalesce((
      select jsonb_agg(x.j order by x.urgent desc, x.checked_in_at, x.ticket) from (
        select v.priority = 'urgent' as urgent, v.checked_in_at, v.service_number as ticket,
               private.board_visit_json(v) as j
        from public.visits v
        where v.organization_id = p_organization_id and v.facility_id = p_facility_id and v.ticket_date = v_today
          and private.board_column(v) <> 'done' and v.outcome is distinct from 'left_open') x),
      '[]'::jsonb),
    'earlier', coalesce((
      select jsonb_agg(jsonb_build_object('visit_id', v.id, 'row_version', v.row_version, 'ticket_date', v.ticket_date,
               'service_label', private.service_label(v), 'column', private.board_column(v),
               'family_name', p.family_name, 'given_names', p.given_names) order by v.ticket_date, v.checked_in_at)
      from public.visits v
      join public.patients p on p.id = v.patient_id
      where v.organization_id = p_organization_id and v.facility_id = p_facility_id and v.ticket_date < v_today
        and private.board_column(v) <> 'done' and v.outcome is distinct from 'left_open'), '[]'::jsonb),
    'done', coalesce((
      select jsonb_agg(private.board_visit_json(v) order by coalesce(v.left_queue_at, v.cancelled_at) desc)
      from public.visits v
      where v.organization_id = p_organization_id and v.facility_id = p_facility_id and v.ticket_date = v_today
        and ((v.status = 'clinically_closed' and v.left_queue_at is not null)
             or (v.status = 'cancelled' and v.left_reason is not null))), '[]'::jsonb));
end $$;


-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke execute on function private.on_board_today(uuid, date), private.auto_finish_visit(uuid),
  private.auto_finish_trigger() from public, anon, authenticated;
revoke execute on function public.close_earlier_visit(uuid, uuid, integer, text) from public, anon;
grant execute on function public.close_earlier_visit(uuid, uuid, integer, text) to authenticated;
