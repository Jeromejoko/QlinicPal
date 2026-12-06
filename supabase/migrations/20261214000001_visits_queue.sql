-- Group 3 of Epic 03: 03.05 walk-in, 03.06 check-in, 03.07 visit creation, 03.08 queue,
-- 03.09 department and doctor assignment, 03.10 visit status.
--
-- A visit belongs to one site (facility) and one patient. Status follows docs/02 §state machines:
--   checked_in (waiting) → in_care (with a nurse or doctor) → clinically_closed; cancelled before care.
-- While waiting, "waiting_for" says whose queue the patient is in: the nurse (triage) or the doctor.
-- Urgent patients come first; nothing (payment, settings) can stop an urgent check-in or call.
-- Payment is not part of visits yet: billing (Epic 04) adds it, with decision D12 (pay before the
-- doctor by default, each clinic decides). The queue shows no clinical content: reception may see it.

-- Daily waiting-room tickets use the same numbering table as patient numbers.
alter table private.number_sequences drop constraint number_sequences_kind_check;
alter table private.number_sequences add constraint number_sequences_kind_check
  check (kind in ('patient', 'invoice', 'receipt', 'visit_ticket'));

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table public.visits (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  facility_id uuid not null,
  patient_id uuid not null,
  -- Number called out in the waiting room: counts from 1 each day at each site.
  ticket_number integer not null check (ticket_number > 0),
  ticket_date date not null,
  visit_type text not null check (visit_type in ('consultation', 'follow_up', 'emergency', 'lab_only', 'procedure')),
  priority text not null default 'normal' check (priority in ('normal', 'urgent')),
  status text not null default 'checked_in' check (status in ('checked_in', 'in_care', 'clinically_closed', 'cancelled')),
  waiting_for text not null default 'triage' check (waiting_for in ('triage', 'doctor')),
  department_id uuid,
  assigned_membership_id uuid,
  -- Who has the patient now (status in_care).
  with_membership_id uuid,
  checked_in_at timestamptz not null default now(),
  called_at timestamptz,
  closed_at timestamptz,
  cancelled_at timestamptz,
  cancel_reason text check (cancel_reason in ('left_without_being_seen', 'checked_in_by_mistake', 'other')),
  created_by uuid references public.profiles (id),
  updated_at timestamptz not null default now(),
  row_version integer not null default 1,
  unique (organization_id, id),
  unique (facility_id, ticket_date, ticket_number),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, patient_id) references public.patients (organization_id, id),
  foreign key (organization_id, department_id) references public.departments (organization_id, id),
  foreign key (organization_id, assigned_membership_id) references public.memberships (organization_id, id),
  foreign key (organization_id, with_membership_id) references public.memberships (organization_id, id),
  check ((status = 'in_care') = (with_membership_id is not null)),
  check ((status = 'cancelled') = (cancel_reason is not null))
);
-- A patient can only be waiting or in care once at a time, across all sites.
create unique index visits_one_active_per_patient on public.visits (patient_id) where status in ('checked_in', 'in_care');
create index visits_queue on public.visits (organization_id, facility_id, status) where status in ('checked_in', 'in_care');
create index visits_patient on public.visits (organization_id, patient_id, checked_in_at desc);

-- Every step of a visit, for waiting times and the visit's story. Append-only.
create table public.queue_events (
  id bigint generated always as identity primary key,
  organization_id uuid not null,
  facility_id uuid not null,
  visit_id uuid not null,
  event text not null check (event in ('checked_in', 'called', 'sent_to_doctor', 'returned_to_queue', 'closed',
                                       'cancelled', 'assignment_changed')),
  actor_user_id uuid references public.profiles (id),
  occurred_at timestamptz not null default now(),
  details jsonb not null default '{}'::jsonb,
  foreign key (organization_id, visit_id) references public.visits (organization_id, id)
);
create index queue_events_visit on public.queue_events (visit_id, id);
create trigger queue_events_append_only before update or delete on public.queue_events
  for each row execute function private.forbid_change();

alter table public.visits enable row level security;
alter table public.queue_events enable row level security;
-- Backstop only: reads go through list_queue / open_patient_record, no browser grant.
create policy visits_select on public.visits for select to authenticated
  using (app.can_access_facility(organization_id, facility_id)
         and (app.has_permission(organization_id, 'queue.manage') or app.has_permission(organization_id, 'visit.assign')));
create policy queue_events_select on public.queue_events for select to authenticated
  using (app.can_access_facility(organization_id, facility_id) and app.has_permission(organization_id, 'queue.manage'));
revoke all on public.visits, public.queue_events from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
-- The caller's active membership in the clinic, if they may work at this site.
create function private.require_site_member(p_organization_id uuid, p_facility_id uuid) returns uuid
language plpgsql stable set search_path = '' as $$
declare
  v_membership uuid;
begin
  if not app.can_access_facility(p_organization_id, p_facility_id) then raise exception 'PERMISSION_DENIED'; end if;
  select m.id into v_membership from public.memberships m
    where m.organization_id = p_organization_id and m.user_id = auth.uid() and m.status = 'active';
  return v_membership;
end $$;

-- A nurse or doctor of the clinic who works at this site.
create function private.is_site_clinician(p_organization_id uuid, p_facility_id uuid, p_membership_id uuid) returns boolean
language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.memberships m
    join public.membership_roles mr on mr.membership_id = m.id
    join public.roles r on r.id = mr.role_id and r.key in ('doctor', 'nurse')
    where m.organization_id = p_organization_id and m.id = p_membership_id and m.status = 'active'
      and (m.all_facilities or exists (select 1 from public.membership_facilities mf
                                       where mf.membership_id = m.id and mf.facility_id = p_facility_id)));
$$;

create function private.check_assignment(p_organization_id uuid, p_facility_id uuid, p_department_id uuid, p_membership_id uuid)
returns void
language plpgsql stable set search_path = '' as $$
begin
  if p_department_id is not null and not exists (
       select 1 from public.departments d
       where d.organization_id = p_organization_id and d.id = p_department_id and d.facility_id = p_facility_id
         and d.archived_at is null) then
    raise exception 'UNKNOWN_DEPARTMENT';
  end if;
  if p_membership_id is not null and not private.is_site_clinician(p_organization_id, p_facility_id, p_membership_id) then
    raise exception 'UNKNOWN_CLINICIAN';
  end if;
end $$;

create function private.visit_json(p_visit public.visits) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', p_visit.id, 'facility_id', p_visit.facility_id, 'patient_id', p_visit.patient_id,
    'ticket_number', p_visit.ticket_number, 'ticket_date', p_visit.ticket_date, 'visit_type', p_visit.visit_type,
    'priority', p_visit.priority, 'status', p_visit.status, 'waiting_for', p_visit.waiting_for,
    'department_id', p_visit.department_id, 'assigned_membership_id', p_visit.assigned_membership_id,
    'with_membership_id', p_visit.with_membership_id, 'checked_in_at', p_visit.checked_in_at,
    'called_at', p_visit.called_at, 'row_version', p_visit.row_version);
$$;

-- ---------------------------------------------------------------------------
-- 03.05 / 03.06 / 03.07 / 03.09: check a patient in, which opens a visit with a ticket number.
-- ---------------------------------------------------------------------------
create function public.check_in_patient(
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
  if v_patient.status = 'merged' then raise exception 'PATIENT_MERGED'; end if;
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

  v_response := private.visit_json(v_visit);
  perform private.idempotency_store('check_in_patient', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 03.08: the queue of one site. Patients waiting or in care, urgent first, then by arrival.
-- No clinical content. Not audited (list details only, like the patient directory).
-- ---------------------------------------------------------------------------
create function public.list_queue(p_organization_id uuid, p_facility_id uuid)
returns table (visit_id uuid, ticket_number integer, visit_type text, priority text, status text, waiting_for text,
               checked_in_at timestamptz, called_at timestamptz, row_version integer,
               patient_id uuid, patient_number text, family_name text, given_names text, sex text,
               date_of_birth date, dob_is_estimated boolean,
               department_id uuid, department_name text, assigned_membership_id uuid, assigned_name text,
               with_membership_id uuid, with_name text)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
begin
  perform private.require_user();
  if not (app.has_permission(p_organization_id, 'queue.manage') or app.has_permission(p_organization_id, 'visit.assign')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  perform private.require_site_member(p_organization_id, p_facility_id);
  return query
    select v.id, v.ticket_number, v.visit_type, v.priority, v.status, v.waiting_for, v.checked_in_at, v.called_at,
           v.row_version, p.id, p.patient_number, p.family_name, p.given_names, p.sex, p.date_of_birth, p.dob_is_estimated,
           d.id, d.name, a.id, ap.full_name, w.id, wp.full_name
    from public.visits v
    join public.patients p on p.organization_id = v.organization_id and p.id = v.patient_id
    left join public.departments d on d.organization_id = v.organization_id and d.id = v.department_id
    left join public.memberships a on a.organization_id = v.organization_id and a.id = v.assigned_membership_id
    left join public.profiles ap on ap.id = a.user_id
    left join public.memberships w on w.organization_id = v.organization_id and w.id = v.with_membership_id
    left join public.profiles wp on wp.id = w.user_id
    where v.organization_id = p_organization_id and v.facility_id = p_facility_id
      and v.status in ('checked_in', 'in_care')
    order by (v.priority = 'urgent') desc, v.checked_in_at, v.ticket_number;
end $$;

-- People a visit can be assigned to at this site (nurses and doctors), for the check-in form.
create function public.list_site_clinicians(p_organization_id uuid, p_facility_id uuid)
returns table (membership_id uuid, full_name text, roles text[])
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
begin
  perform private.require_user();
  if not (app.has_permission(p_organization_id, 'visit.checkin') or app.has_permission(p_organization_id, 'visit.assign')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  perform private.require_site_member(p_organization_id, p_facility_id);
  return query
    select m.id, pr.full_name,
           array(select r.key from public.membership_roles mr join public.roles r on r.id = mr.role_id
                 where mr.membership_id = m.id and r.key in ('doctor', 'nurse') order by r.key)
    from public.memberships m
    join public.profiles pr on pr.id = m.user_id
    where m.organization_id = p_organization_id
      and private.is_site_clinician(p_organization_id, p_facility_id, m.id)
    order by pr.full_name;
end $$;

-- ---------------------------------------------------------------------------
-- 03.09: change department, assigned clinician or priority while the patient is waiting or in care.
-- ---------------------------------------------------------------------------
create function public.update_visit_assignment(
  p_organization_id uuid, p_visit_id uuid, p_row_version integer, p_priority text,
  p_department_id uuid, p_assigned_membership_id uuid, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'version', p_row_version,
                       'priority', p_priority, 'department', p_department_id, 'assigned', p_assigned_membership_id);
  v_existing jsonb;
  v_visit public.visits;
  v_changes jsonb := '{}'::jsonb;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('update_visit_assignment', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'visit.assign');
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_visit.facility_id);
  if v_visit.status not in ('checked_in', 'in_care') then raise exception 'VISIT_NOT_ACTIVE'; end if;
  if v_visit.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if p_priority is null or p_priority not in ('normal', 'urgent') then raise exception 'INVALID_REQUEST'; end if;
  perform private.check_assignment(p_organization_id, v_visit.facility_id, p_department_id, p_assigned_membership_id);

  v_changes := private.diff(v_changes, 'priority', v_visit.priority, p_priority);
  v_changes := private.diff(v_changes, 'department_id', v_visit.department_id, p_department_id);
  v_changes := private.diff(v_changes, 'assigned_membership_id', v_visit.assigned_membership_id, p_assigned_membership_id);
  if v_changes <> '{}'::jsonb then
    update public.visits set priority = p_priority, department_id = p_department_id,
        assigned_membership_id = p_assigned_membership_id, updated_at = now(), row_version = row_version + 1
      where id = p_visit_id returning * into v_visit;
    insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
      values (p_organization_id, v_visit.facility_id, p_visit_id, 'assignment_changed', v_user, v_changes);
    perform private.write_audit(p_organization_id, v_visit.facility_id, 'visit.assign', 'visit', p_visit_id,
      jsonb_build_object('ticket', v_visit.ticket_number, 'changes', v_changes));
  end if;

  v_response := private.visit_json(v_visit);
  perform private.idempotency_store('update_visit_assignment', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 03.10: move a visit along. The server decides which steps are allowed, and for whom:
--   call            waiting → in care with the caller. Triage queue: nurse or doctor (triage.record);
--                   doctor queue: doctor (visit.close_clinical).
--   send_to_doctor  in care for triage → waiting for the doctor (triage.record).
--   return          in care → back in the same queue, e.g. the patient did not answer (queue.manage).
--   close           in care with a doctor → clinically closed (visit.close_clinical). Full closure rules: 03.12.
--   cancel          waiting → cancelled, with a reason (queue.manage).
-- ---------------------------------------------------------------------------
create function public.move_visit(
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
      if v_visit.status <> 'in_care' or v_visit.waiting_for <> 'doctor' then raise exception 'INVALID_TRANSITION'; end if;
      perform private.require_permission(p_organization_id, 'visit.close_clinical');
      update public.visits set status = 'clinically_closed', with_membership_id = null, closed_at = now()
        where id = p_visit_id;
      v_event := 'closed';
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

-- ---------------------------------------------------------------------------
-- The patient's record shows the current visit, if any (02.05). Still logged on every opening.
-- ---------------------------------------------------------------------------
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
    'active_visit', (select private.visit_json(v) || jsonb_build_object('facility_name', f.name)
                     from public.visits v join public.facilities f on f.id = v.facility_id
                     where v.organization_id = p_organization_id and v.patient_id = p_patient_id
                       and v.status in ('checked_in', 'in_care')));
end $$;

revoke execute on function public.check_in_patient, public.list_queue, public.list_site_clinicians,
  public.update_visit_assignment, public.move_visit from public, anon;
grant execute on function public.check_in_patient, public.list_queue, public.list_site_clinicians,
  public.update_visit_assignment, public.move_visit to authenticated;
revoke execute on function private.require_site_member, private.is_site_clinician, private.check_assignment,
  private.visit_json from public;
