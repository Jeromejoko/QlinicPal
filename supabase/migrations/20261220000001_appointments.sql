-- Group 4: working hours (03.01), appointment calendar (03.02), booking (03.03), moving and cancelling (03.04).
-- Spec: docs/feature-specs/03.01-03.04-appointments.md.
-- Times are stored in UTC; working hours are in the site's local time. Appointments never block a walk-in
-- or an emergency check-in.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
-- One weekly schedule per person per site. Blocks: [{"day": 1..7 (Monday = 1), "start": "08:00", "end": "12:00"}],
-- checked by set_clinician_schedule.
create table public.clinician_schedules (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  facility_id uuid not null,
  membership_id uuid not null,
  slot_minutes smallint not null default 20 check (slot_minutes between 5 and 120 and slot_minutes % 5 = 0),
  blocks jsonb not null default '[]'::jsonb check (jsonb_typeof(blocks) = 'array'),
  updated_by uuid references public.profiles (id),
  updated_at timestamptz not null default now(),
  row_version integer not null default 1,
  unique (organization_id, id),
  unique (facility_id, membership_id),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, membership_id) references public.memberships (organization_id, id)
);

-- Days off, for every site. Removed, never deleted.
create table public.clinician_time_off (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  membership_id uuid not null,
  starts_on date not null,
  ends_on date not null,
  reason text not null check (reason in ('leave', 'training', 'sick', 'other')),
  created_by uuid references public.profiles (id),
  created_at timestamptz not null default now(),
  removed_at timestamptz,
  removed_by uuid references public.profiles (id),
  unique (organization_id, id),
  check (ends_on >= starts_on and ends_on - starts_on <= 366),
  foreign key (organization_id, membership_id) references public.memberships (organization_id, id)
);
create index clinician_time_off_member on public.clinician_time_off (membership_id, ends_on) where removed_at is null;

create table public.appointments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  facility_id uuid not null,
  patient_id uuid not null,
  membership_id uuid not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  appointment_type text not null check (appointment_type in ('consultation', 'follow_up', 'procedure')),
  -- For reception only: never medical details.
  note text check (char_length(note) between 1 and 200),
  status text not null default 'booked' check (status in ('booked', 'checked_in', 'cancelled', 'no_show')),
  cancel_reason text check (cancel_reason in ('patient_request', 'clinic_request', 'other')),
  visit_id uuid,
  reschedule_count integer not null default 0 check (reschedule_count >= 0),
  booked_by uuid references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  row_version integer not null default 1,
  unique (organization_id, id),
  check (ends_at > starts_at),
  check ((status = 'cancelled') = (cancel_reason is not null)),
  check ((status = 'checked_in') = (visit_id is not null)),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, patient_id) references public.patients (organization_id, id),
  foreign key (organization_id, membership_id) references public.memberships (organization_id, id),
  foreign key (organization_id, visit_id) references public.visits (organization_id, id)
);
create index appointments_site_day on public.appointments (organization_id, facility_id, starts_at);
create index appointments_clinician on public.appointments (membership_id, starts_at) where status in ('booked', 'checked_in');
create index appointments_patient on public.appointments (patient_id, starts_at);

alter table public.visits add column appointment_id uuid unique,
  add foreign key (organization_id, appointment_id) references public.appointments (organization_id, id);

create table public.appointment_events (
  id bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations (id),
  facility_id uuid not null,
  appointment_id uuid not null,
  event text not null check (event in ('booked', 'rescheduled', 'cancelled', 'no_show', 'checked_in')),
  actor_user_id uuid references public.profiles (id),
  occurred_at timestamptz not null default now(),
  details jsonb not null default '{}'::jsonb,
  foreign key (organization_id, appointment_id) references public.appointments (organization_id, id)
);
create index appointment_events_appointment on public.appointment_events (appointment_id, id);
create trigger appointment_events_append_only before update or delete on public.appointment_events
  for each row execute function private.forbid_change();

-- Reads and writes only through the commands below.
alter table public.clinician_schedules enable row level security;
alter table public.clinician_time_off enable row level security;
alter table public.appointments enable row level security;
alter table public.appointment_events enable row level security;
revoke all on public.clinician_schedules, public.clinician_time_off, public.appointments, public.appointment_events
  from anon, authenticated;

-- A merged patient's appointments follow them to the record that is kept (02.10).
create function private.move_merged_appointments() returns trigger
language plpgsql set search_path = '' as $$
begin
  update public.appointments a set patient_id = new.merged_into_patient_id, updated_at = now(), row_version = a.row_version + 1
    where a.organization_id = new.organization_id and a.patient_id = new.id;
  return new;
end $$;
create trigger patients_move_appointments after update of status on public.patients
  for each row when (new.status = 'merged' and old.status is distinct from 'merged')
  execute function private.move_merged_appointments();

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create function private.require_appointment_view(p_organization_id uuid) returns void
language plpgsql stable set search_path = '' as $$
begin
  if not (app.has_permission(p_organization_id, 'appointment.manage') or app.has_permission(p_organization_id, 'visit.assign')) then
    raise exception 'PERMISSION_DENIED';
  end if;
end $$;

create function private.minutes(p_time text) returns integer
language sql immutable set search_path = '' as $$
  select split_part(p_time, ':', 1)::int * 60 + split_part(p_time, ':', 2)::int;
$$;

-- Every bookable time of a person at a site on a local date, from the working hours alone.
create function private.schedule_slots(p_organization_id uuid, p_facility_id uuid, p_membership_id uuid, p_date date)
returns table (starts_at timestamptz, ends_at timestamptz)
language sql stable set search_path = '' as $$
  select ((p_date::timestamp + make_interval(mins => private.minutes(x->>'start') + g * cs.slot_minutes)) at time zone f.timezone),
         ((p_date::timestamp + make_interval(mins => private.minutes(x->>'start') + (g + 1) * cs.slot_minutes)) at time zone f.timezone)
  from public.clinician_schedules cs
  join public.facilities f on f.organization_id = cs.organization_id and f.id = cs.facility_id
  cross join lateral jsonb_array_elements(cs.blocks) x
  cross join lateral generate_series(0,
    (private.minutes(x->>'end') - private.minutes(x->>'start')) / cs.slot_minutes - 1) g
  where cs.organization_id = p_organization_id and cs.facility_id = p_facility_id and cs.membership_id = p_membership_id
    and (x->>'day')::int = extract(isodow from p_date)::int
  order by 1;
$$;

create function private.is_off(p_membership_id uuid, p_date date) returns boolean
language sql stable set search_path = '' as $$
  select exists (select 1 from public.clinician_time_off o
                 where o.membership_id = p_membership_id and o.removed_at is null and p_date between o.starts_on and o.ends_on);
$$;

-- Times still free: in the working hours, not past, not on a day off, not taken.
create function private.free_slots(p_organization_id uuid, p_facility_id uuid, p_membership_id uuid, p_date date)
returns setof timestamptz
language sql stable set search_path = '' as $$
  select s.starts_at from private.schedule_slots(p_organization_id, p_facility_id, p_membership_id, p_date) s
  where s.starts_at >= now() and s.starts_at <= now() + interval '180 days'
    and not private.is_off(p_membership_id, p_date)
    and not exists (select 1 from public.appointments a
                    where a.membership_id = p_membership_id and a.status in ('booked', 'checked_in')
                      and tstzrange(a.starts_at, a.ends_at) && tstzrange(s.starts_at, s.ends_at))
  order by 1;
$$;

create function private.site_timezone(p_organization_id uuid, p_facility_id uuid) returns text
language plpgsql stable set search_path = '' as $$
declare
  v_tz text;
begin
  select f.timezone into v_tz from public.facilities f
    where f.organization_id = p_organization_id and f.id = p_facility_id and f.archived_at is null;
  if not found then raise exception 'NOT_FOUND'; end if;
  return v_tz;
end $$;

-- Checks a booking or a move and returns its end time. Locks the person's schedule, so two bookings of the
-- same person cannot pass at the same moment, and the patient, for the same reason.
create function private.check_booking(p_organization_id uuid, p_facility_id uuid, p_membership_id uuid, p_patient_id uuid,
  p_starts_at timestamptz, p_except uuid) returns timestamptz
language plpgsql set search_path = '' as $$
declare
  v_tz text := private.site_timezone(p_organization_id, p_facility_id);
  v_date date;
  v_ends timestamptz;
begin
  if not private.is_site_clinician(p_organization_id, p_facility_id, p_membership_id) then raise exception 'UNKNOWN_CLINICIAN'; end if;
  perform 1 from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id for update;
  perform 1 from public.clinician_schedules cs
    where cs.organization_id = p_organization_id and cs.facility_id = p_facility_id and cs.membership_id = p_membership_id
    for update;
  if not found then raise exception 'OUTSIDE_SCHEDULE'; end if;
  if p_starts_at is null or p_starts_at < now() then raise exception 'IN_THE_PAST'; end if;
  if p_starts_at > now() + interval '180 days' then raise exception 'TOO_FAR_AHEAD'; end if;
  v_date := (p_starts_at at time zone v_tz)::date;
  select s.ends_at into v_ends from private.schedule_slots(p_organization_id, p_facility_id, p_membership_id, v_date) s
    where s.starts_at = p_starts_at;
  if v_ends is null then raise exception 'OUTSIDE_SCHEDULE'; end if;
  if private.is_off(p_membership_id, v_date) then raise exception 'CLINICIAN_OFF'; end if;
  if exists (select 1 from public.appointments a
             where a.membership_id = p_membership_id and a.status in ('booked', 'checked_in') and a.id is distinct from p_except
               and tstzrange(a.starts_at, a.ends_at) && tstzrange(p_starts_at, v_ends)) then
    raise exception 'SLOT_TAKEN';
  end if;
  if exists (select 1 from public.appointments a
             where a.patient_id = p_patient_id and a.status in ('booked', 'checked_in') and a.id is distinct from p_except
               and tstzrange(a.starts_at, a.ends_at) && tstzrange(p_starts_at, v_ends)) then
    raise exception 'PATIENT_BUSY';
  end if;
  return v_ends;
end $$;

-- Does a booked appointment still fit the working hours (they may have changed, or a day off been added)?
create function private.appointment_fits(p_appointment public.appointments) returns boolean
language sql stable set search_path = '' as $$
  select exists (
      select 1 from private.schedule_slots(p_appointment.organization_id, p_appointment.facility_id, p_appointment.membership_id,
                      (p_appointment.starts_at at time zone private.site_timezone(p_appointment.organization_id, p_appointment.facility_id))::date) s
      where s.starts_at = p_appointment.starts_at and s.ends_at = p_appointment.ends_at)
    and not private.is_off(p_appointment.membership_id,
      (p_appointment.starts_at at time zone private.site_timezone(p_appointment.organization_id, p_appointment.facility_id))::date);
$$;

create function private.appointment_json(p_appointment public.appointments) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', p_appointment.id, 'facility_id', p_appointment.facility_id, 'patient_id', p_appointment.patient_id,
    'membership_id', p_appointment.membership_id, 'starts_at', p_appointment.starts_at, 'ends_at', p_appointment.ends_at,
    'appointment_type', p_appointment.appointment_type, 'note', p_appointment.note, 'status', p_appointment.status,
    'cancel_reason', p_appointment.cancel_reason, 'visit_id', p_appointment.visit_id,
    'reschedule_count', p_appointment.reschedule_count, 'row_version', p_appointment.row_version,
    'fits', p_appointment.status <> 'booked' or private.appointment_fits(p_appointment));
$$;

create function private.lock_appointment(p_organization_id uuid, p_appointment_id uuid, p_row_version integer)
returns public.appointments
language plpgsql set search_path = '' as $$
declare
  v_a public.appointments;
begin
  select * into v_a from public.appointments a where a.organization_id = p_organization_id and a.id = p_appointment_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_a.facility_id);
  if v_a.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  return v_a;
end $$;

create function private.appointment_audit(p_a public.appointments, p_extra jsonb default '{}'::jsonb) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('patient_number', (select p.patient_number from public.patients p where p.id = p_a.patient_id),
    'starts_at', p_a.starts_at, 'type', p_a.appointment_type) || p_extra;
$$;

-- ---------------------------------------------------------------------------
-- 03.01: working hours and days off
-- ---------------------------------------------------------------------------
-- The nurses and doctors of a site, their weekly hours there, and their days off still to come.
create function public.list_schedules(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_user();
  perform private.require_appointment_view(p_organization_id);
  perform private.require_site_member(p_organization_id, p_facility_id);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'membership_id', m.id, 'full_name', pr.full_name,
      'roles', array(select r.key from public.membership_roles mr join public.roles r on r.id = mr.role_id
                     where mr.membership_id = m.id and r.key in ('doctor', 'nurse') order by r.key),
      'schedule', (select jsonb_build_object('slot_minutes', cs.slot_minutes, 'blocks', cs.blocks, 'row_version', cs.row_version)
                   from public.clinician_schedules cs where cs.facility_id = p_facility_id and cs.membership_id = m.id),
      'time_off', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'starts_on', o.starts_on, 'ends_on', o.ends_on,
                                     'reason', o.reason) order by o.starts_on)
                            from public.clinician_time_off o
                            where o.membership_id = m.id and o.removed_at is null
                              and o.ends_on >= (now() at time zone private.site_timezone(p_organization_id, p_facility_id))::date),
                           '[]'::jsonb))
      order by pr.full_name)
    from public.memberships m join public.profiles pr on pr.id = m.user_id
    where m.organization_id = p_organization_id and private.is_site_clinician(p_organization_id, p_facility_id, m.id)), '[]'::jsonb);
end $$;

-- Replaces a person's whole week at a site. p_row_version is null the first time.
create function public.set_clinician_schedule(
  p_organization_id uuid, p_facility_id uuid, p_membership_id uuid, p_row_version integer,
  p_slot_minutes integer, p_blocks jsonb, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id, 'member', p_membership_id,
                       'version', p_row_version, 'slot', p_slot_minutes, 'blocks', p_blocks);
  v_existing jsonb;
  v_block jsonb;
  v_blocks jsonb := '[]'::jsonb;
  v_s public.clinician_schedules;
  v_outside integer;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('set_clinician_schedule', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'appointment.manage');
  perform private.require_site_member(p_organization_id, p_facility_id);
  perform private.site_timezone(p_organization_id, p_facility_id);
  if not private.is_site_clinician(p_organization_id, p_facility_id, p_membership_id) then raise exception 'UNKNOWN_CLINICIAN'; end if;
  if p_slot_minutes is null or p_slot_minutes not between 5 and 120 or p_slot_minutes % 5 <> 0 then
    raise exception 'INVALID_SLOT_LENGTH';
  end if;
  if p_blocks is null or jsonb_typeof(p_blocks) <> 'array' or jsonb_array_length(p_blocks) > 70 then
    raise exception 'INVALID_SCHEDULE';
  end if;
  for v_block in select * from jsonb_array_elements(p_blocks) loop
    if jsonb_typeof(v_block) <> 'object' or jsonb_typeof(v_block->'day') <> 'number'
       or coalesce(v_block->>'start', '') !~ '^([01][0-9]|2[0-3]):[0-5][05]$'
       or coalesce(v_block->>'end', '') !~ '^(([01][0-9]|2[0-3]):[0-5][05]|24:00)$'
       or (v_block->>'day') !~ '^[1-7]$' then
      raise exception 'INVALID_SCHEDULE';
    end if;
    if private.minutes(v_block->>'end') - private.minutes(v_block->>'start') < p_slot_minutes then
      raise exception 'INVALID_SCHEDULE';  -- also catches start after end
    end if;
    v_blocks := v_blocks || jsonb_build_object('day', (v_block->>'day')::int, 'start', v_block->>'start', 'end', v_block->>'end');
  end loop;
  -- No overlap within the week, nor with the person's hours at another site.
  if exists (
    select 1 from jsonb_array_elements(v_blocks) with ordinality a(x, i)
    join (select x, i from jsonb_array_elements(v_blocks) with ordinality b(x, i)
          union all
          select x, 0 from public.clinician_schedules o, jsonb_array_elements(o.blocks) x
          where o.membership_id = p_membership_id and o.facility_id <> p_facility_id) b
      on (a.x->>'day') = (b.x->>'day') and a.i <> b.i
     and private.minutes(a.x->>'start') < private.minutes(b.x->>'end')
     and private.minutes(b.x->>'start') < private.minutes(a.x->>'end')) then
    raise exception 'SCHEDULE_OVERLAP';
  end if;
  select jsonb_agg(x order by (x->>'day')::int, x->>'start') into v_blocks from jsonb_array_elements(v_blocks) x;
  v_blocks := coalesce(v_blocks, '[]'::jsonb);

  select * into v_s from public.clinician_schedules cs
    where cs.facility_id = p_facility_id and cs.membership_id = p_membership_id for update;
  if found then
    if p_row_version is distinct from v_s.row_version then raise exception 'CONFLICT'; end if;
    update public.clinician_schedules cs set slot_minutes = p_slot_minutes, blocks = v_blocks, updated_by = v_user,
        updated_at = now(), row_version = cs.row_version + 1
      where cs.id = v_s.id returning * into v_s;
  else
    if p_row_version is not null then raise exception 'CONFLICT'; end if;
    insert into public.clinician_schedules (organization_id, facility_id, membership_id, slot_minutes, blocks, updated_by)
      values (p_organization_id, p_facility_id, p_membership_id, p_slot_minutes, v_blocks, v_user) returning * into v_s;
  end if;

  select count(*) into v_outside from public.appointments a
    where a.facility_id = p_facility_id and a.membership_id = p_membership_id and a.status = 'booked' and a.starts_at >= now()
      and not private.appointment_fits(a);
  perform private.write_audit(p_organization_id, p_facility_id, 'schedule.set', 'membership', p_membership_id,
    jsonb_build_object('slot_minutes', p_slot_minutes, 'blocks', jsonb_array_length(v_blocks)));
  v_response := jsonb_build_object('slot_minutes', v_s.slot_minutes, 'blocks', v_s.blocks, 'row_version', v_s.row_version,
                                   'outside_count', v_outside);
  perform private.idempotency_store('set_clinician_schedule', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- A period off (every site). Booked appointments on those days are counted, not cancelled.
create function public.add_time_off(
  p_organization_id uuid, p_facility_id uuid, p_membership_id uuid, p_starts_on date, p_ends_on date, p_reason text,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id, 'member', p_membership_id,
                       'from', p_starts_on, 'to', p_ends_on, 'reason', p_reason);
  v_existing jsonb;
  v_o public.clinician_time_off;
  v_affected integer;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('add_time_off', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'appointment.manage');
  perform private.require_site_member(p_organization_id, p_facility_id);
  if not private.is_site_clinician(p_organization_id, p_facility_id, p_membership_id) then raise exception 'UNKNOWN_CLINICIAN'; end if;
  if p_reason is null or p_reason not in ('leave', 'training', 'sick', 'other') then raise exception 'INVALID_REQUEST'; end if;
  if p_starts_on is null or p_ends_on is null or p_ends_on < p_starts_on or p_ends_on - p_starts_on > 366 then
    raise exception 'INVALID_DATES';
  end if;
  if p_ends_on < (now() at time zone private.site_timezone(p_organization_id, p_facility_id))::date then
    raise exception 'IN_THE_PAST';
  end if;
  insert into public.clinician_time_off (organization_id, membership_id, starts_on, ends_on, reason, created_by)
    values (p_organization_id, p_membership_id, p_starts_on, p_ends_on, p_reason, v_user) returning * into v_o;
  select count(*) into v_affected from public.appointments a
    join public.facilities f on f.id = a.facility_id
    where a.membership_id = p_membership_id and a.status = 'booked'
      and (a.starts_at at time zone f.timezone)::date between p_starts_on and p_ends_on;
  perform private.write_audit(p_organization_id, p_facility_id, 'time_off.add', 'membership', p_membership_id,
    jsonb_build_object('from', p_starts_on, 'to', p_ends_on, 'reason', p_reason, 'affected', v_affected));
  v_response := jsonb_build_object('id', v_o.id, 'starts_on', v_o.starts_on, 'ends_on', v_o.ends_on, 'reason', v_o.reason,
                                   'affected_count', v_affected);
  perform private.idempotency_store('add_time_off', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create function public.remove_time_off(p_organization_id uuid, p_facility_id uuid, p_time_off_id uuid, p_idempotency_key text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id, 'id', p_time_off_id);
  v_existing jsonb;
  v_o public.clinician_time_off;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('remove_time_off', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'appointment.manage');
  perform private.require_site_member(p_organization_id, p_facility_id);
  select * into v_o from public.clinician_time_off o
    where o.organization_id = p_organization_id and o.id = p_time_off_id and o.removed_at is null for update;
  if not found or not private.is_site_clinician(p_organization_id, p_facility_id, v_o.membership_id) then
    raise exception 'NOT_FOUND';
  end if;
  update public.clinician_time_off o set removed_at = now(), removed_by = v_user where o.id = v_o.id;
  perform private.write_audit(p_organization_id, p_facility_id, 'time_off.remove', 'membership', v_o.membership_id,
    jsonb_build_object('from', v_o.starts_on, 'to', v_o.ends_on));
  v_response := jsonb_build_object('id', v_o.id);
  perform private.idempotency_store('remove_time_off', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 03.02: the calendar of a site for one day, and free times
-- ---------------------------------------------------------------------------
create function public.get_day_calendar(p_organization_id uuid, p_facility_id uuid, p_date date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_tz text;
begin
  perform private.require_user();
  perform private.require_appointment_view(p_organization_id);
  perform private.require_site_member(p_organization_id, p_facility_id);
  v_tz := private.site_timezone(p_organization_id, p_facility_id);
  if p_date is null then raise exception 'INVALID_DATES'; end if;
  return jsonb_build_object(
    'date', p_date, 'timezone', v_tz,
    'has_schedules', exists (select 1 from public.clinician_schedules cs
                             where cs.facility_id = p_facility_id and jsonb_array_length(cs.blocks) > 0),
    'clinicians', coalesce((
      select jsonb_agg(c order by c->>'full_name') from (
        select jsonb_build_object(
          'membership_id', m.id, 'full_name', pr.full_name,
          'roles', array(select r.key from public.membership_roles mr join public.roles r on r.id = mr.role_id
                         where mr.membership_id = m.id and r.key in ('doctor', 'nurse') order by r.key),
          'slot_minutes', cs.slot_minutes,
          'blocks', coalesce((select jsonb_agg(jsonb_build_object('start', x->>'start', 'end', x->>'end') order by x->>'start')
                              from jsonb_array_elements(cs.blocks) x where (x->>'day')::int = extract(isodow from p_date)::int),
                             '[]'::jsonb),
          'off', (select o.reason from public.clinician_time_off o
                  where o.membership_id = m.id and o.removed_at is null and p_date between o.starts_on and o.ends_on limit 1),
          'free', coalesce((select jsonb_agg(f) from private.free_slots(p_organization_id, p_facility_id, m.id, p_date) f), '[]'::jsonb)
        ) c
        from public.memberships m
        join public.profiles pr on pr.id = m.user_id
        left join public.clinician_schedules cs on cs.facility_id = p_facility_id and cs.membership_id = m.id
        where m.organization_id = p_organization_id and private.is_site_clinician(p_organization_id, p_facility_id, m.id)
          and (exists (select 1 from jsonb_array_elements(cs.blocks) x where (x->>'day')::int = extract(isodow from p_date)::int)
               or exists (select 1 from public.appointments a
                          where a.facility_id = p_facility_id and a.membership_id = m.id and a.status <> 'cancelled'
                            and (a.starts_at at time zone v_tz)::date = p_date))
      ) s), '[]'::jsonb),
    'appointments', coalesce((
      select jsonb_agg(private.appointment_json(a) || jsonb_build_object(
               'patient_number', p.patient_number, 'family_name', p.family_name, 'given_names', p.given_names,
               'phone', p.phone_primary, 'clinician_name', pr.full_name)
             order by a.starts_at)
      from public.appointments a
      join public.patients p on p.organization_id = a.organization_id and p.id = a.patient_id
      join public.memberships m on m.organization_id = a.organization_id and m.id = a.membership_id
      join public.profiles pr on pr.id = m.user_id
      where a.organization_id = p_organization_id and a.facility_id = p_facility_id and a.status <> 'cancelled'
        and a.starts_at >= (p_date::timestamp at time zone v_tz) and a.starts_at < ((p_date + 1)::timestamp at time zone v_tz)),
      '[]'::jsonb));
end $$;

-- Free times of one person on one day (for booking from a patient's record, or moving an appointment).
create function public.list_free_slots(p_organization_id uuid, p_facility_id uuid, p_membership_id uuid, p_date date)
returns setof timestamptz
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'appointment.manage');
  perform private.require_site_member(p_organization_id, p_facility_id);
  if not private.is_site_clinician(p_organization_id, p_facility_id, p_membership_id) then raise exception 'UNKNOWN_CLINICIAN'; end if;
  return query select * from private.free_slots(p_organization_id, p_facility_id, p_membership_id, p_date);
end $$;

-- ---------------------------------------------------------------------------
-- 03.03 / 03.04: book, move, cancel, did not come, arrived
-- ---------------------------------------------------------------------------
create function public.book_appointment(
  p_organization_id uuid, p_facility_id uuid, p_patient_id uuid, p_membership_id uuid, p_starts_at timestamptz,
  p_appointment_type text, p_note text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id, 'patient', p_patient_id,
                       'member', p_membership_id, 'starts', p_starts_at, 'type', p_appointment_type, 'note', p_note);
  v_existing jsonb;
  v_note text := nullif(private.clean_label(p_note), '');
  v_status text;
  v_ends timestamptz;
  v_a public.appointments;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('book_appointment', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'appointment.manage');
  perform private.require_site_member(p_organization_id, p_facility_id);
  select p.status into v_status from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_status = 'merged' then raise exception 'PATIENT_MERGED'; end if;
  if p_appointment_type is null or p_appointment_type not in ('consultation', 'follow_up', 'procedure') then
    raise exception 'INVALID_VISIT_TYPE';
  end if;
  if char_length(v_note) > 200 then raise exception 'NOTE_TOO_LONG'; end if;
  v_ends := private.check_booking(p_organization_id, p_facility_id, p_membership_id, p_patient_id, p_starts_at, null);

  insert into public.appointments (organization_id, facility_id, patient_id, membership_id, starts_at, ends_at,
      appointment_type, note, booked_by)
    values (p_organization_id, p_facility_id, p_patient_id, p_membership_id, p_starts_at, v_ends, p_appointment_type,
      v_note, v_user)
    returning * into v_a;
  insert into public.appointment_events (organization_id, facility_id, appointment_id, event, actor_user_id, details)
    values (p_organization_id, p_facility_id, v_a.id, 'booked', v_user,
            jsonb_build_object('starts_at', v_a.starts_at, 'membership_id', v_a.membership_id));
  perform private.write_audit(p_organization_id, p_facility_id, 'appointment.book', 'appointment', v_a.id,
    private.appointment_audit(v_a));
  v_response := private.appointment_json(v_a);
  perform private.idempotency_store('book_appointment', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Move to another free time at the same site, with the same or another person.
create function public.reschedule_appointment(
  p_organization_id uuid, p_appointment_id uuid, p_row_version integer, p_membership_id uuid, p_starts_at timestamptz,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'appointment', p_appointment_id, 'version', p_row_version,
                       'member', p_membership_id, 'starts', p_starts_at);
  v_existing jsonb;
  v_a public.appointments;
  v_old public.appointments;
  v_ends timestamptz;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('reschedule_appointment', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'appointment.manage');
  v_old := private.lock_appointment(p_organization_id, p_appointment_id, p_row_version);
  if v_old.status <> 'booked' then raise exception 'APPOINTMENT_CLOSED'; end if;
  if v_old.membership_id = p_membership_id and v_old.starts_at = p_starts_at then raise exception 'NOTHING_TO_CHANGE'; end if;
  v_ends := private.check_booking(p_organization_id, v_old.facility_id, p_membership_id, v_old.patient_id, p_starts_at, v_old.id);
  update public.appointments a set membership_id = p_membership_id, starts_at = p_starts_at, ends_at = v_ends,
      reschedule_count = a.reschedule_count + 1, updated_at = now(), row_version = a.row_version + 1
    where a.id = v_old.id returning * into v_a;
  insert into public.appointment_events (organization_id, facility_id, appointment_id, event, actor_user_id, details)
    values (p_organization_id, v_a.facility_id, v_a.id, 'rescheduled', v_user,
            jsonb_build_object('from', v_old.starts_at, 'to', v_a.starts_at,
                               'from_membership_id', v_old.membership_id, 'to_membership_id', v_a.membership_id));
  perform private.write_audit(p_organization_id, v_a.facility_id, 'appointment.reschedule', 'appointment', v_a.id,
    private.appointment_audit(v_a, jsonb_build_object('from', v_old.starts_at)));
  v_response := private.appointment_json(v_a);
  perform private.idempotency_store('reschedule_appointment', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create function public.cancel_appointment(
  p_organization_id uuid, p_appointment_id uuid, p_row_version integer, p_reason text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'appointment', p_appointment_id, 'version', p_row_version,
                       'reason', p_reason);
  v_existing jsonb;
  v_a public.appointments;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('cancel_appointment', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'appointment.manage');
  v_a := private.lock_appointment(p_organization_id, p_appointment_id, p_row_version);
  if v_a.status <> 'booked' then raise exception 'APPOINTMENT_CLOSED'; end if;
  if p_reason is null or p_reason not in ('patient_request', 'clinic_request', 'other') then raise exception 'INVALID_REQUEST'; end if;
  update public.appointments a set status = 'cancelled', cancel_reason = p_reason, updated_at = now(),
      row_version = a.row_version + 1
    where a.id = v_a.id returning * into v_a;
  insert into public.appointment_events (organization_id, facility_id, appointment_id, event, actor_user_id, details)
    values (p_organization_id, v_a.facility_id, v_a.id, 'cancelled', v_user, jsonb_build_object('reason', p_reason));
  perform private.write_audit(p_organization_id, v_a.facility_id, 'appointment.cancel', 'appointment', v_a.id,
    private.appointment_audit(v_a, jsonb_build_object('reason', p_reason)));
  v_response := private.appointment_json(v_a);
  perform private.idempotency_store('cancel_appointment', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create function public.mark_no_show(p_organization_id uuid, p_appointment_id uuid, p_row_version integer, p_idempotency_key text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'appointment', p_appointment_id, 'version', p_row_version);
  v_existing jsonb;
  v_a public.appointments;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('mark_no_show', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'appointment.manage');
  v_a := private.lock_appointment(p_organization_id, p_appointment_id, p_row_version);
  if v_a.status <> 'booked' then raise exception 'APPOINTMENT_CLOSED'; end if;
  if v_a.starts_at > now() then raise exception 'TOO_EARLY'; end if;
  update public.appointments a set status = 'no_show', updated_at = now(), row_version = a.row_version + 1
    where a.id = v_a.id returning * into v_a;
  insert into public.appointment_events (organization_id, facility_id, appointment_id, event, actor_user_id)
    values (p_organization_id, v_a.facility_id, v_a.id, 'no_show', v_user);
  perform private.write_audit(p_organization_id, v_a.facility_id, 'appointment.no_show', 'appointment', v_a.id,
    private.appointment_audit(v_a));
  v_response := private.appointment_json(v_a);
  perform private.idempotency_store('mark_no_show', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- The patient arrived: open the visit (same rules as a walk-in check-in), assigned to the booked person.
create function public.check_in_appointment(
  p_organization_id uuid, p_appointment_id uuid, p_row_version integer, p_priority text, p_waiting_for text,
  p_department_id uuid, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'appointment', p_appointment_id, 'version', p_row_version,
                       'priority', p_priority, 'waiting_for', p_waiting_for, 'department', p_department_id);
  v_existing jsonb;
  v_a public.appointments;
  v_visit jsonb;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('check_in_appointment', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'visit.checkin');
  v_a := private.lock_appointment(p_organization_id, p_appointment_id, p_row_version);
  if v_a.status <> 'booked' then raise exception 'APPOINTMENT_CLOSED'; end if;
  if (v_a.starts_at at time zone private.site_timezone(p_organization_id, v_a.facility_id))::date
     <> (now() at time zone private.site_timezone(p_organization_id, v_a.facility_id))::date then
    raise exception 'NOT_TODAY';
  end if;
  v_visit := public.check_in_patient(p_organization_id, v_a.facility_id, v_a.patient_id, v_a.appointment_type, p_priority,
                                     p_waiting_for, p_department_id, v_a.membership_id, p_idempotency_key || ':visit');
  update public.visits v set appointment_id = v_a.id where v.id = (v_visit->>'id')::uuid;
  update public.appointments a set status = 'checked_in', visit_id = (v_visit->>'id')::uuid, updated_at = now(),
      row_version = a.row_version + 1
    where a.id = v_a.id returning * into v_a;
  insert into public.appointment_events (organization_id, facility_id, appointment_id, event, actor_user_id, details)
    values (p_organization_id, v_a.facility_id, v_a.id, 'checked_in', v_user, jsonb_build_object('visit_id', v_a.visit_id));
  perform private.write_audit(p_organization_id, v_a.facility_id, 'appointment.check_in', 'appointment', v_a.id,
    private.appointment_audit(v_a, jsonb_build_object('ticket', (v_visit->>'ticket_number')::int)));
  v_response := private.appointment_json(v_a) || jsonb_build_object('visit', v_visit);
  perform private.idempotency_store('check_in_appointment', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- A patient's appointments from 30 days ago on (for their record). Not audited, like the calendar.
create function public.list_patient_appointments(p_organization_id uuid, p_patient_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_user();
  perform private.require_appointment_view(p_organization_id);
  return coalesce((
    select jsonb_agg(x.j order by x.starts_at) from (
      select a.starts_at, private.appointment_json(a) || jsonb_build_object('facility_name', f.name, 'timezone', f.timezone,
               'clinician_name', pr.full_name) as j
      from public.appointments a
      join public.facilities f on f.organization_id = a.organization_id and f.id = a.facility_id
      join public.memberships m on m.organization_id = a.organization_id and m.id = a.membership_id
      join public.profiles pr on pr.id = m.user_id
      where a.organization_id = p_organization_id and a.patient_id = p_patient_id
        and a.starts_at >= now() - interval '30 days' and app.can_access_facility(p_organization_id, a.facility_id)
      order by a.starts_at limit 50) x), '[]'::jsonb);
end $$;

revoke execute on function public.list_schedules, public.set_clinician_schedule, public.add_time_off, public.remove_time_off,
  public.get_day_calendar, public.list_free_slots, public.book_appointment, public.reschedule_appointment,
  public.cancel_appointment, public.mark_no_show, public.check_in_appointment, public.list_patient_appointments
  from public, anon;
grant execute on function public.list_schedules, public.set_clinician_schedule, public.add_time_off, public.remove_time_off,
  public.get_day_calendar, public.list_free_slots, public.book_appointment, public.reschedule_appointment,
  public.cancel_appointment, public.mark_no_show, public.check_in_appointment, public.list_patient_appointments
  to authenticated;
revoke execute on function private.move_merged_appointments, private.require_appointment_view, private.minutes,
  private.schedule_slots, private.is_off, private.free_slots, private.site_timezone, private.check_booking,
  private.appointment_fits, private.appointment_json, private.lock_appointment, private.appointment_audit from public;
