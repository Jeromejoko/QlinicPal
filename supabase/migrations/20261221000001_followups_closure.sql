-- Group 5: follow-ups (03.11), visit closure (03.12) and the patient's visit history (02.11).
-- Spec: docs/feature-specs/03.11-03.12-02.11-followups-closure-history.md.
-- Closing a visit never depends on payment: clinical closure and financial settlement are separate.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
alter table public.visits
  add column outcome text check (outcome in ('home', 'referred', 'transferred', 'other', 'left_open')),
  add column closed_by uuid references public.profiles (id),
  add constraint visits_outcome_when_closed check (outcome is null or status = 'clinically_closed');

alter table public.queue_events drop constraint queue_events_event_check;
alter table public.queue_events add constraint queue_events_event_check check (event in ('checked_in', 'called',
  'sent_to_doctor', 'returned_to_queue', 'closed', 'cancelled', 'assignment_changed', 'reopened'));

-- Asked for when a visit ends. Its state comes from its appointment (see private.follow_up_status).
create table public.follow_ups (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  facility_id uuid not null,
  patient_id uuid not null,
  visit_id uuid not null,
  membership_id uuid,
  due_on date not null,
  -- For reception only: never medical details.
  note text check (char_length(note) between 1 and 200),
  appointment_id uuid,
  created_by uuid references public.profiles (id),
  created_at timestamptz not null default now(),
  closed_at timestamptz,
  closed_by uuid references public.profiles (id),
  close_reason text check (close_reason in ('not_needed', 'patient_declined', 'unreachable', 'visit_reopened', 'other')),
  updated_at timestamptz not null default now(),
  row_version integer not null default 1,
  unique (organization_id, id),
  check ((closed_at is null) = (close_reason is null)),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, patient_id) references public.patients (organization_id, id),
  foreign key (organization_id, visit_id) references public.visits (organization_id, id),
  foreign key (organization_id, membership_id) references public.memberships (organization_id, id),
  foreign key (organization_id, appointment_id) references public.appointments (organization_id, id)
);
create index follow_ups_site_due on public.follow_ups (organization_id, facility_id, due_on) where closed_at is null;
create index follow_ups_patient on public.follow_ups (patient_id);
create index follow_ups_visit on public.follow_ups (visit_id);
alter table public.follow_ups enable row level security;
revoke all on public.follow_ups from anon, authenticated;

-- A merged patient's appointments and follow-ups follow them to the record that is kept (02.10).
create or replace function private.move_merged_appointments() returns trigger
language plpgsql set search_path = '' as $$
begin
  update public.appointments a set patient_id = new.merged_into_patient_id, updated_at = now(), row_version = a.row_version + 1
    where a.organization_id = new.organization_id and a.patient_id = new.id;
  update public.follow_ups f set patient_id = new.merged_into_patient_id, updated_at = now(), row_version = f.row_version + 1
    where f.organization_id = new.organization_id and f.patient_id = new.id;
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
-- to_book, booked, done or closed. A cancelled or missed appointment puts it back to "to book".
create function private.follow_up_status(p_follow_up public.follow_ups) returns text
language sql stable set search_path = '' as $$
  select case
    when p_follow_up.closed_at is not null then 'closed'
    else coalesce((select case a.status when 'booked' then 'booked' when 'checked_in' then 'done' end
                   from public.appointments a where a.id = p_follow_up.appointment_id), 'to_book')
  end;
$$;

create function private.follow_up_json(p_follow_up public.follow_ups) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', p_follow_up.id, 'facility_id', p_follow_up.facility_id, 'patient_id', p_follow_up.patient_id,
    'visit_id', p_follow_up.visit_id, 'membership_id', p_follow_up.membership_id,
    'clinician_name', (select pr.full_name from public.memberships m join public.profiles pr on pr.id = m.user_id
                       where m.id = p_follow_up.membership_id),
    'due_on', p_follow_up.due_on, 'note', p_follow_up.note, 'appointment_id', p_follow_up.appointment_id,
    'appointment_starts_at', (select a.starts_at from public.appointments a where a.id = p_follow_up.appointment_id),
    'status', private.follow_up_status(p_follow_up), 'close_reason', p_follow_up.close_reason,
    'row_version', p_follow_up.row_version);
$$;

create function private.visit_outcome_json(p_visit public.visits) returns jsonb
language sql stable set search_path = '' as $$
  select private.visit_json(p_visit) || jsonb_build_object('outcome', p_visit.outcome, 'closed_at', p_visit.closed_at);
$$;

-- ---------------------------------------------------------------------------
-- 03.12: end a visit, with its outcome and maybe a follow-up; close a visit left open; reopen
-- ---------------------------------------------------------------------------
create function public.close_visit(
  p_organization_id uuid, p_visit_id uuid, p_row_version integer, p_outcome text,
  p_follow_up_on date, p_follow_up_membership_id uuid, p_follow_up_note text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'version', p_row_version,
                       'outcome', p_outcome, 'follow_up_on', p_follow_up_on, 'follow_up_member', p_follow_up_membership_id,
                       'follow_up_note', p_follow_up_note);
  v_existing jsonb;
  v_visit public.visits;
  v_today date;
  v_note text := nullif(private.clean_label(p_follow_up_note), '');
  v_follow_up public.follow_ups;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('close_visit', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_visit.facility_id);
  if v_visit.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  v_today := (now() at time zone private.site_timezone(p_organization_id, v_visit.facility_id))::date;

  if p_outcome = 'left_open' then
    -- A visit still open from an earlier day, closed by reception or the owner. No follow-up.
    if not (app.has_permission(p_organization_id, 'queue.manage') or app.has_permission(p_organization_id, 'visit.assign')) then
      raise exception 'PERMISSION_DENIED';
    end if;
    if v_visit.status not in ('checked_in', 'in_care') then raise exception 'INVALID_TRANSITION'; end if;
    if v_visit.ticket_date >= v_today then raise exception 'NOT_LEFT_OPEN'; end if;
    if p_follow_up_on is not null then raise exception 'INVALID_REQUEST'; end if;
  else
    if p_outcome is null or p_outcome not in ('home', 'referred', 'transferred', 'other') then raise exception 'INVALID_OUTCOME'; end if;
    if v_visit.status <> 'in_care' then raise exception 'INVALID_TRANSITION'; end if;
    if v_visit.waiting_for = 'doctor' then
      perform private.require_permission(p_organization_id, 'visit.close_clinical');
    elsif v_visit.visit_type in ('procedure', 'lab_only') then
      perform private.require_permission(p_organization_id, 'triage.record');
    else
      raise exception 'INVALID_TRANSITION';  -- a consultation is ended by the doctor
    end if;
    if p_follow_up_on is not null then
      if p_follow_up_on <= v_today or p_follow_up_on > v_today + 366 then raise exception 'INVALID_FOLLOW_UP_DATE'; end if;
      if p_follow_up_membership_id is not null
         and not private.is_site_clinician(p_organization_id, v_visit.facility_id, p_follow_up_membership_id) then
        raise exception 'UNKNOWN_CLINICIAN';
      end if;
      if char_length(v_note) > 200 then raise exception 'NOTE_TOO_LONG'; end if;
    end if;
  end if;

  update public.visits v set status = 'clinically_closed', with_membership_id = null, closed_at = now(), closed_by = v_user,
      outcome = p_outcome, updated_at = now(), row_version = v.row_version + 1
    where v.id = p_visit_id returning * into v_visit;
  if p_follow_up_on is not null then
    insert into public.follow_ups (organization_id, facility_id, patient_id, visit_id, membership_id, due_on, note, created_by)
      values (p_organization_id, v_visit.facility_id, v_visit.patient_id, v_visit.id, p_follow_up_membership_id, p_follow_up_on,
              v_note, v_user)
      returning * into v_follow_up;
  end if;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (p_organization_id, v_visit.facility_id, v_visit.id, 'closed', v_user,
            jsonb_build_object('outcome', p_outcome, 'follow_up_on', p_follow_up_on));
  perform private.write_audit(p_organization_id, v_visit.facility_id, 'visit.closed', 'visit', v_visit.id,
    jsonb_build_object('ticket', v_visit.ticket_number, 'outcome', p_outcome, 'follow_up_on', p_follow_up_on));

  v_response := private.visit_outcome_json(v_visit)
    || jsonb_build_object('follow_up', case when v_follow_up.id is null then null else private.follow_up_json(v_follow_up) end);
  perform private.idempotency_store('close_visit', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- The person who ended a visit by mistake takes it back, the same day.
create function public.reopen_visit(p_organization_id uuid, p_visit_id uuid, p_row_version integer, p_idempotency_key text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'version', p_row_version);
  v_existing jsonb;
  v_visit public.visits;
  v_me uuid;
  v_tz text;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('reopen_visit', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not (app.has_permission(p_organization_id, 'visit.close_clinical') or app.has_permission(p_organization_id, 'triage.record')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  v_me := private.require_site_member(p_organization_id, v_visit.facility_id);
  if v_visit.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_visit.status <> 'clinically_closed' or v_visit.outcome is null or v_visit.outcome = 'left_open' then
    raise exception 'INVALID_TRANSITION';
  end if;
  if v_visit.closed_by is distinct from v_user then raise exception 'PERMISSION_DENIED'; end if;
  v_tz := private.site_timezone(p_organization_id, v_visit.facility_id);
  if (v_visit.closed_at at time zone v_tz)::date <> (now() at time zone v_tz)::date then raise exception 'REOPEN_TOO_LATE'; end if;
  if exists (select 1 from public.visits v where v.patient_id = v_visit.patient_id and v.status in ('checked_in', 'in_care')) then
    raise exception 'ALREADY_CHECKED_IN';
  end if;

  update public.visits v set status = 'in_care', with_membership_id = v_me, closed_at = null, closed_by = null, outcome = null,
      updated_at = now(), row_version = v.row_version + 1
    where v.id = p_visit_id returning * into v_visit;
  -- Follow-ups asked for at that closure and not booked yet are withdrawn; the doctor asks again when ending.
  update public.follow_ups f set closed_at = now(), closed_by = v_user, close_reason = 'visit_reopened', updated_at = now(),
      row_version = f.row_version + 1
    where f.visit_id = p_visit_id and f.closed_at is null and private.follow_up_status(f) = 'to_book';
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id)
    values (p_organization_id, v_visit.facility_id, v_visit.id, 'reopened', v_user);
  perform private.write_audit(p_organization_id, v_visit.facility_id, 'visit.reopened', 'visit', v_visit.id,
    jsonb_build_object('ticket', v_visit.ticket_number));
  v_response := private.visit_outcome_json(v_visit);
  perform private.idempotency_store('reopen_visit', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 03.11: follow-ups to book
-- ---------------------------------------------------------------------------
create function public.list_follow_ups(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_user();
  perform private.require_appointment_view(p_organization_id);
  perform private.require_site_member(p_organization_id, p_facility_id);
  return coalesce((
    select jsonb_agg(x.j order by x.due_on, x.created_at) from (
      select f.due_on, f.created_at, private.follow_up_json(f) || jsonb_build_object(
               'patient_number', p.patient_number, 'family_name', p.family_name, 'given_names', p.given_names,
               'phone', p.phone_primary, 'visit_date', v.ticket_date,
               'asked_by', (select pr.full_name from public.profiles pr where pr.id = f.created_by)) as j
      from public.follow_ups f
      join public.patients p on p.organization_id = f.organization_id and p.id = f.patient_id
      join public.visits v on v.organization_id = f.organization_id and v.id = f.visit_id
      where f.organization_id = p_organization_id and f.facility_id = p_facility_id and f.closed_at is null
        and private.follow_up_status(f) = 'to_book'
      order by f.due_on limit 500) x), '[]'::jsonb);
end $$;

create function public.book_follow_up(
  p_organization_id uuid, p_follow_up_id uuid, p_row_version integer, p_membership_id uuid, p_starts_at timestamptz,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'follow_up', p_follow_up_id, 'version', p_row_version,
                       'member', p_membership_id, 'starts', p_starts_at);
  v_existing jsonb;
  v_f public.follow_ups;
  v_appointment jsonb;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('book_follow_up', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'appointment.manage');
  select * into v_f from public.follow_ups f where f.organization_id = p_organization_id and f.id = p_follow_up_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_f.facility_id);
  if v_f.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if private.follow_up_status(v_f) <> 'to_book' then raise exception 'FOLLOW_UP_CLOSED'; end if;
  v_appointment := public.book_appointment(p_organization_id, v_f.facility_id, v_f.patient_id, p_membership_id, p_starts_at,
                                           'follow_up', v_f.note, p_idempotency_key || ':appointment');
  update public.follow_ups f set appointment_id = (v_appointment->>'id')::uuid, updated_at = now(), row_version = f.row_version + 1
    where f.id = v_f.id returning * into v_f;
  perform private.write_audit(p_organization_id, v_f.facility_id, 'follow_up.book', 'follow_up', v_f.id,
    jsonb_build_object('patient_number', (select p.patient_number from public.patients p where p.id = v_f.patient_id),
                       'due_on', v_f.due_on, 'starts_at', p_starts_at));
  v_response := private.follow_up_json(v_f) || jsonb_build_object('appointment', v_appointment);
  perform private.idempotency_store('book_follow_up', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create function public.close_follow_up(
  p_organization_id uuid, p_follow_up_id uuid, p_row_version integer, p_reason text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'follow_up', p_follow_up_id, 'version', p_row_version,
                       'reason', p_reason);
  v_existing jsonb;
  v_f public.follow_ups;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('close_follow_up', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not (app.has_permission(p_organization_id, 'appointment.manage') or app.has_permission(p_organization_id, 'visit.close_clinical')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  select * into v_f from public.follow_ups f where f.organization_id = p_organization_id and f.id = p_follow_up_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_f.facility_id);
  if v_f.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if private.follow_up_status(v_f) <> 'to_book' then raise exception 'FOLLOW_UP_CLOSED'; end if;
  if p_reason is null or p_reason not in ('not_needed', 'patient_declined', 'unreachable', 'other') then
    raise exception 'INVALID_REQUEST';
  end if;
  update public.follow_ups f set closed_at = now(), closed_by = v_user, close_reason = p_reason, updated_at = now(),
      row_version = f.row_version + 1
    where f.id = v_f.id returning * into v_f;
  perform private.write_audit(p_organization_id, v_f.facility_id, 'follow_up.close', 'follow_up', v_f.id,
    jsonb_build_object('patient_number', (select p.patient_number from public.patients p where p.id = v_f.patient_id),
                       'due_on', v_f.due_on, 'reason', p_reason));
  v_response := private.follow_up_json(v_f);
  perform private.idempotency_store('close_follow_up', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 02.11: the patient's visits, newest first (no clinical content), at the sites the person can access
-- ---------------------------------------------------------------------------
create function public.list_patient_visits(p_organization_id uuid, p_patient_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'patient.read');
  return coalesce((
    select jsonb_agg(x.j order by x.checked_in_at desc) from (
      select v.checked_in_at, private.visit_outcome_json(v) || jsonb_build_object(
               'facility_name', f.name, 'timezone', f.timezone, 'cancel_reason', v.cancel_reason,
               'assigned_name', (select pr.full_name from public.memberships m join public.profiles pr on pr.id = m.user_id
                                 where m.id = v.assigned_membership_id),
               'closed_by_name', (select pr.full_name from public.profiles pr where pr.id = v.closed_by),
               'from_appointment', v.appointment_id is not null,
               'can_reopen', v.status = 'clinically_closed' and v.outcome is not null and v.outcome <> 'left_open'
                             and v.closed_by = auth.uid()
                             and (v.closed_at at time zone f.timezone)::date = (now() at time zone f.timezone)::date
                             and (app.has_permission(p_organization_id, 'visit.close_clinical')
                                  or app.has_permission(p_organization_id, 'triage.record')),
               'follow_ups', coalesce((select jsonb_agg(private.follow_up_json(fu) order by fu.created_at)
                                       from public.follow_ups fu where fu.visit_id = v.id), '[]'::jsonb)) as j
      from public.visits v
      join public.facilities f on f.organization_id = v.organization_id and f.id = v.facility_id
      where v.organization_id = p_organization_id and v.patient_id = p_patient_id
        and app.can_access_facility(p_organization_id, v.facility_id)
      order by v.checked_in_at desc limit 100) x), '[]'::jsonb);
end $$;

revoke execute on function public.close_visit, public.reopen_visit, public.list_follow_ups, public.book_follow_up,
  public.close_follow_up, public.list_patient_visits from public, anon;
grant execute on function public.close_visit, public.reopen_visit, public.list_follow_ups, public.book_follow_up,
  public.close_follow_up, public.list_patient_visits to authenticated;
revoke execute on function private.follow_up_status, private.follow_up_json, private.visit_outcome_json,
  private.move_merged_appointments from public;

-- ---------------------------------------------------------------------------
-- move_visit: unchanged, except that "close" now goes through close_visit (an outcome is required).
-- ---------------------------------------------------------------------------
create or replace function public.move_visit(
  p_organization_id uuid, p_visit_id uuid, p_row_version integer, p_action text, p_cancel_reason text,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'version', p_row_version,
                       'action', p_action, 'reason', p_cancel_reason);
  v_existing jsonb;
  v_visit public.visits;
  v_me uuid;
  v_event text;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('move_visit', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'queue.manage');
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  v_me := private.require_site_member(p_organization_id, v_visit.facility_id);
  if v_visit.row_version <> p_row_version then raise exception 'CONFLICT'; end if;

  case p_action
    when 'call' then
      if v_visit.status <> 'checked_in' then raise exception 'INVALID_TRANSITION'; end if;
      perform private.require_permission(p_organization_id,
        case v_visit.waiting_for when 'triage' then 'triage.record' else 'visit.close_clinical' end);
      -- D12: never for urgent patients (see private.payment_required).
      if v_visit.waiting_for = 'doctor' and private.payment_required(v_visit) then raise exception 'PAYMENT_REQUIRED'; end if;
      update public.visits set status = 'in_care', with_membership_id = v_me, called_at = now()
        where id = p_visit_id;
      v_event := 'called';
    when 'send_to_doctor' then
      if v_visit.status <> 'in_care' or v_visit.waiting_for <> 'triage' then raise exception 'INVALID_TRANSITION'; end if;
      perform private.require_permission(p_organization_id, 'triage.record');
      update public.visits set status = 'checked_in', waiting_for = 'doctor', with_membership_id = null
        where id = p_visit_id;
      v_event := 'sent_to_doctor';
    when 'return' then
      if v_visit.status <> 'in_care' then raise exception 'INVALID_TRANSITION'; end if;
      update public.visits set status = 'checked_in', with_membership_id = null where id = p_visit_id;
      v_event := 'returned_to_queue';
    when 'close' then
      raise exception 'OUTCOME_REQUIRED';  -- 03.12: ending a visit goes through close_visit, with its outcome
    when 'cancel' then
      if v_visit.status <> 'checked_in' then raise exception 'INVALID_TRANSITION'; end if;
      if p_cancel_reason is null or p_cancel_reason not in ('left_without_being_seen', 'checked_in_by_mistake', 'other') then
        raise exception 'INVALID_REQUEST';
      end if;
      update public.visits set status = 'cancelled', cancelled_at = now(), cancel_reason = p_cancel_reason
        where id = p_visit_id;
      v_event := 'cancelled';
    else
      raise exception 'INVALID_REQUEST';
  end case;

  update public.visits set updated_at = now(), row_version = row_version + 1 where id = p_visit_id returning * into v_visit;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (p_organization_id, v_visit.facility_id, p_visit_id, v_event, v_user,
            case when p_action = 'cancel' then jsonb_build_object('reason', p_cancel_reason) else '{}'::jsonb end);
  perform private.write_audit(p_organization_id, v_visit.facility_id, 'visit.' || v_event, 'visit', p_visit_id,
    jsonb_build_object('ticket', v_visit.ticket_number, 'status', v_visit.status, 'waiting_for', v_visit.waiting_for));

  v_response := private.visit_json(v_visit);
  perform private.idempotency_store('move_visit', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;
