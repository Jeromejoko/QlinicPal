-- QlinicPal: Appointments v2 (docs/feature-specs/appointments-v2.md).
-- 1. Clinic opening hours per site (facilities.opening_hours). Staff working hours must fall inside them.
--    Existing sites get opening hours worked out from their staff's hours, so nothing that exists stops fitting.
-- 2. One reminder for a short-notice booking: an appointment booked (or moved) less than 24 hours ahead gets the
--    confirmation only, not also a day-before and an hour-before reminder due at the same moment.
-- 3. The calendar range also lists walk-ins (visits that did not come from an appointment) and the opening hours.

-- ---------------------------------------------------------------------------
-- 1. Opening hours
-- ---------------------------------------------------------------------------
-- [{day 1..7 (Monday = 1), start "HH:MM", end "HH:MM" or "24:00"}], at most one entry per day; a missing day is closed.
-- Null: not set yet (no limit on staff hours, the calendar shows its usual hours).
alter table public.facilities add column opening_hours jsonb
  check (opening_hours is null or (jsonb_typeof(opening_hours) = 'array' and jsonb_array_length(opening_hours) <= 7));

-- Checks and tidies a list of opening hours; raises INVALID_OPENING_HOURS.
create function private.clean_opening_hours(p_hours jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  v_x jsonb;
  v_out jsonb := '[]'::jsonb;
begin
  if p_hours is null or jsonb_typeof(p_hours) <> 'array' or jsonb_array_length(p_hours) not between 1 and 7 then
    raise exception 'INVALID_OPENING_HOURS';
  end if;
  for v_x in select * from jsonb_array_elements(p_hours) loop
    if jsonb_typeof(v_x) <> 'object' or coalesce(v_x->>'day', '') !~ '^[1-7]$'
       or coalesce(v_x->>'start', '') !~ '^([01][0-9]|2[0-3]):[0-5][05]$'
       or coalesce(v_x->>'end', '') !~ '^(([01][0-9]|2[0-3]):[0-5][05]|24:00)$'
       or private.minutes(v_x->>'end') <= private.minutes(v_x->>'start') then
      raise exception 'INVALID_OPENING_HOURS';
    end if;
    if exists (select 1 from jsonb_array_elements(v_out) y where (y->>'day')::int = (v_x->>'day')::int) then
      raise exception 'INVALID_OPENING_HOURS';  -- one entry per day
    end if;
    v_out := v_out || jsonb_build_object('day', (v_x->>'day')::int, 'start', v_x->>'start', 'end', v_x->>'end');
  end loop;
  return (select jsonb_agg(x order by (x->>'day')::int) from jsonb_array_elements(v_out) x);
end $$;

-- True when every block of working hours falls inside the opening hours of its day (always true when not set).
create function private.blocks_within_opening(p_blocks jsonb, p_opening jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select p_opening is null or not exists (
    select 1 from jsonb_array_elements(coalesce(p_blocks, '[]'::jsonb)) b
    where not exists (
      select 1 from jsonb_array_elements(p_opening) o
      where (o->>'day')::int = (b->>'day')::int
        and private.minutes(o->>'start') <= private.minutes(b->>'start')
        and private.minutes(b->>'end') <= private.minutes(o->>'end')));
$$;

-- Staff hours are checked against the site's opening hours whatever writes them.
create function private.check_schedule_opening() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not private.blocks_within_opening(new.blocks,
       (select f.opening_hours from public.facilities f where f.id = new.facility_id)) then
    raise exception 'HOURS_OUTSIDE_OPENING';
  end if;
  return new;
end $$;
create trigger clinician_schedules_within_opening before insert or update of blocks, facility_id on public.clinician_schedules
  for each row execute function private.check_schedule_opening();

-- Opening hours that hold all the staff hours of a site: for each weekday, the earliest start and the latest end.
-- Null when nobody has hours there. Used once below for existing sites (and by the database tests).
create function private.opening_hours_from_staff(p_facility_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_agg(jsonb_build_object('day', d.day, 'start', d.s, 'end', d.e) order by d.day)
  from (
    select (b->>'day')::int as day,
           min(b->>'start') as s,
           -- "24:00" sorts after every "HH:MM" as text, so max() is right.
           max(b->>'end') as e
    from public.clinician_schedules cs, jsonb_array_elements(cs.blocks) b
    where cs.facility_id = p_facility_id
    group by 1) d;
$$;

-- Data: every site whose staff already have hours gets opening hours that hold them all. Staff hours are not touched.
update public.facilities f set opening_hours = private.opening_hours_from_staff(f.id)
  where f.opening_hours is null and private.opening_hours_from_staff(f.id) is not null;

-- Settings → site: set the opening hours. Refused if a person's working hours at this site would fall outside.
create function public.set_opening_hours(
  p_organization_id uuid, p_facility_id uuid, p_row_version integer, p_hours jsonb, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id, 'version', p_row_version,
                       'hours', p_hours);
  v_existing jsonb;
  v_f public.facilities;
  v_hours jsonb;
  v_outside text[];
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('set_opening_hours', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'clinic.settings.manage');
  select * into v_f from public.facilities f
    where f.id = p_facility_id and f.organization_id = p_organization_id and f.archived_at is null for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_f.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  v_hours := private.clean_opening_hours(p_hours);

  select array_agg(pr.full_name order by pr.full_name) into v_outside
    from public.clinician_schedules cs
    join public.memberships m on m.id = cs.membership_id
    join public.profiles pr on pr.id = m.user_id
    where cs.facility_id = p_facility_id and not private.blocks_within_opening(cs.blocks, v_hours);
  if v_outside is not null then raise exception 'STAFF_OUTSIDE_OPENING'; end if;

  if v_f.opening_hours is distinct from v_hours then
    update public.facilities f set opening_hours = v_hours, updated_at = now(), row_version = f.row_version + 1
      where f.id = p_facility_id returning * into v_f;
    perform private.write_audit(p_organization_id, p_facility_id, 'facility.opening_hours', 'facility', p_facility_id,
      jsonb_build_object('open_days', jsonb_array_length(v_hours)));
  end if;
  v_response := jsonb_build_object('facility_id', p_facility_id, 'opening_hours', v_f.opening_hours,
                                   'row_version', v_f.row_version);
  perform private.idempotency_store('set_opening_hours', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 2. One reminder for a short-notice booking
-- ---------------------------------------------------------------------------
-- When the appointment was booked or last moved. Null for appointments booked before this change: their reminders
-- follow the old rules and are left alone.
alter table public.appointments add column booked_at timestamptz;

create function private.stamp_booked_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' or new.starts_at is distinct from old.starts_at then
    new.booked_at := now();
  end if;
  return new;
end $$;
create trigger appointments_booked_at before insert or update of starts_at on public.appointments
  for each row execute function private.stamp_booked_at();

-- Same rules as before (20270122000001), plus: booked less than 24 hours ahead and a confirmation is sent → the
-- confirmation is the only message. The rule looks at the booking moment, not "now", so a later re-plan (consent or
-- settings change) gives the same answer. The call channel has no confirmation and keeps its one day-before call.
create function private.appointment_message_plan(
  p_starts_at timestamptz, p_now timestamptz, p_tz text, p_channel text,
  p_confirmation boolean, p_day_before boolean, p_hour_before boolean, p_evening time, p_booked_at timestamptz
) returns table (type text, scheduled_at timestamptz, expires_at timestamptz)
language plpgsql stable set search_path = '' as $$
begin
  if p_channel = 'whatsapp' and p_confirmation and p_booked_at is not null
     and p_starts_at - p_booked_at < interval '24 hours' then
    if p_starts_at > p_now then
      type := 'appointment_confirmation'; scheduled_at := p_now; expires_at := p_starts_at; return next;
    end if;
    return;
  end if;
  return query select x.type, x.scheduled_at, x.expires_at
    from private.appointment_message_plan(p_starts_at, p_now, p_tz, p_channel, p_confirmation, p_day_before,
                                          p_hour_before, p_evening) x;
end $$;
revoke execute on function private.appointment_message_plan(timestamptz, timestamptz, text, text, boolean, boolean, boolean,
  time, timestamptz) from public;

-- Replaced from 20270126000001 unchanged except that the plan is given the booking moment.
create or replace function private.sync_appointment_messages(p_appointment_id uuid, p_with_confirmation boolean)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_a public.appointments;
  v_p public.patients;
  v_o public.organizations;
  v_tz text;
  v_channel text;
  v_sender text;
  v_row public.notifications;
  v_plan record;
  v_reason text;
  v_match boolean;
begin
  select * into v_a from public.appointments a where a.id = p_appointment_id;
  if not found then return; end if;
  select * into v_p from public.patients p where p.organization_id = v_a.organization_id and p.id = v_a.patient_id;
  select * into v_o from public.organizations o where o.id = v_a.organization_id;
  select f.timezone into v_tz from public.facilities f where f.id = v_a.facility_id;
  if v_a.status = 'booked' and v_p.status = 'active' and v_p.message_consent = 'yes' then
    v_channel := case v_p.message_channel when 'whatsapp' then 'whatsapp' else 'call' end;
  end if;
  if v_channel = 'whatsapp' then
    v_sender := case private.pick_sender(v_a.organization_id)->>'kind' when 'own' then 'clinic' else 'platform' end;
  end if;

  create temporary table if not exists pg_temp.message_plan (type text, scheduled_at timestamptz, expires_at timestamptz,
    taken boolean) on commit drop;
  delete from pg_temp.message_plan where true;
  if v_channel is not null then
    insert into pg_temp.message_plan
      select x.type, x.scheduled_at, x.expires_at, false
      from private.appointment_message_plan(v_a.starts_at, now(), v_tz, v_channel, v_o.message_confirmation,
                                            v_o.message_day_before, v_o.message_hour_before, v_o.message_evening_time,
                                            v_a.booked_at) x;
  end if;

  for v_row in
    select * from public.notifications n where n.appointment_id = p_appointment_id and n.status = 'scheduled' for update
  loop
    select * into v_plan from pg_temp.message_plan m
      where m.type = v_row.type and not m.taken and v_row.channel = v_channel and v_row.patient_id = v_a.patient_id
        and v_row.target_at = v_a.starts_at;
    v_match := found;
    if v_match then
      update pg_temp.message_plan m set taken = true where m.type = v_row.type;
    end if;
    if v_channel is not null and v_row.channel = v_channel and v_row.patient_id = v_a.patient_id
       and v_row.target_at = v_a.starts_at and v_row.scheduled_at <= now() and v_row.expires_at > now()
       and (case v_row.type when 'appointment_confirmation' then v_o.message_confirmation
                            when 'appointment_day_before' then v_o.message_day_before
                            else v_o.message_hour_before end) then
      -- Already due and not sent yet: still wanted, kept as it is (the rules may no longer plan it: its moment passed).
      null;
    elsif v_match then
      -- Still wanted. The confirmation keeps its time; the others follow the rules (e.g. a new evening time).
      if v_row.type <> 'appointment_confirmation' and v_row.scheduled_at is distinct from v_plan.scheduled_at then
        update public.notifications n set scheduled_at = v_plan.scheduled_at, expires_at = v_plan.expires_at, updated_at = now()
          where n.id = v_row.id;
      end if;
    else
      v_reason := case
        when v_a.status <> 'booked' then 'appointment_' || v_a.status
        when v_row.patient_id <> v_a.patient_id then 'patient_merged'
        when v_p.status = 'merged' then 'patient_merged'
        when v_p.status <> 'active' then 'patient_inactive'
        when coalesce(v_p.message_consent, 'no') <> 'yes' then 'opted_out'
        when v_row.channel is distinct from v_channel then 'consent_changed'
        when v_row.target_at <> v_a.starts_at then 'appointment_moved'
        else 'settings_changed' end;
      update public.notifications n set status = 'cancelled', cancelled_at = now(), cancel_reason = v_reason, updated_at = now()
        where n.id = v_row.id;
    end if;
  end loop;

  for v_plan in select * from pg_temp.message_plan m where not m.taken loop
    continue when v_plan.type = 'appointment_confirmation' and not p_with_confirmation;
    -- Already sent (or failed, or expired) for this appointment time: never planned twice.
    continue when exists (select 1 from public.notifications n where n.appointment_id = p_appointment_id
      and n.type = v_plan.type and n.target_at = v_a.starts_at and n.status not in ('scheduled', 'cancelled'));
    insert into public.notifications (organization_id, facility_id, patient_id, type, appointment_id, target_at, channel,
        sender, scheduled_at, expires_at)
      values (v_a.organization_id, v_a.facility_id, v_a.patient_id, v_plan.type, v_a.id, v_a.starts_at, v_channel,
        v_sender, v_plan.scheduled_at, v_plan.expires_at);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 3. Calendar range: also the site's opening hours and the walk-ins
-- ---------------------------------------------------------------------------
-- Replaced from 20270202000001. Adds 'opening_hours' and 'walk_ins': visits at the site that did not come from an
-- appointment, by their check-in time (cancelled ones left out). A walk-in belongs to the person it is assigned to,
-- else the person seeing the patient; with p_membership_id only that person's walk-ins are listed.
create or replace function public.list_calendar_range(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date,
  p_membership_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tz text;
begin
  perform private.require_user();
  perform private.require_appointment_view(p_organization_id);
  perform private.require_site_member(p_organization_id, p_facility_id);
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 42 then raise exception 'INVALID_DATES'; end if;
  v_tz := private.site_timezone(p_organization_id, p_facility_id);
  return jsonb_build_object(
    'timezone', v_tz,
    'opening_hours', (select f.opening_hours from public.facilities f where f.id = p_facility_id),
    'appointments', coalesce((
      select jsonb_agg(private.appointment_json(a) || jsonb_build_object(
               'patient_number', p.patient_number, 'family_name', p.family_name, 'given_names', p.given_names,
               'phone', p.phone_primary, 'clinician_name', pr.full_name, 'visit_status', v.status)
             order by a.starts_at, a.id)
      from public.appointments a
      join public.patients p on p.organization_id = a.organization_id and p.id = a.patient_id
      join public.memberships m on m.organization_id = a.organization_id and m.id = a.membership_id
      join public.profiles pr on pr.id = m.user_id
      left join public.visits v on v.organization_id = a.organization_id and v.id = a.visit_id
      where a.organization_id = p_organization_id and a.facility_id = p_facility_id
        and (p_membership_id is null or a.membership_id = p_membership_id)
        and a.starts_at >= (p_from::timestamp at time zone v_tz) and a.starts_at < ((p_to + 1)::timestamp at time zone v_tz)),
      '[]'::jsonb),
    'walk_ins', coalesce((
      select jsonb_agg(jsonb_build_object(
               'visit_id', w.id, 'ticket_number', w.ticket_number, 'checked_in_at', w.checked_in_at, 'status', w.status,
               'patient_number', p.patient_number, 'family_name', p.family_name, 'given_names', p.given_names,
               'membership_id', w.who, 'clinician_name', pr.full_name)
             order by w.checked_in_at, w.id)
      from (select v.*, coalesce(v.assigned_membership_id, v.with_membership_id) as who from public.visits v
            where v.organization_id = p_organization_id and v.facility_id = p_facility_id and v.appointment_id is null
              and v.status <> 'cancelled'
              and v.checked_in_at >= (p_from::timestamp at time zone v_tz)
              and v.checked_in_at < ((p_to + 1)::timestamp at time zone v_tz)) w
      join public.patients p on p.organization_id = w.organization_id and p.id = w.patient_id
      left join public.memberships m on m.organization_id = w.organization_id and m.id = w.who
      left join public.profiles pr on pr.id = m.user_id
      where p_membership_id is null or w.who = p_membership_id),
      '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke execute on function public.set_opening_hours(uuid, uuid, integer, jsonb, text) from public, anon;
grant execute on function public.set_opening_hours(uuid, uuid, integer, jsonb, text) to authenticated;
revoke execute on function public.list_calendar_range(uuid, uuid, date, date, uuid) from public, anon;
grant execute on function public.list_calendar_range(uuid, uuid, date, date, uuid) to authenticated;
revoke execute on function private.clean_opening_hours(jsonb), private.blocks_within_opening(jsonb, jsonb),
  private.check_schedule_opening(), private.opening_hours_from_staff(uuid), private.stamp_booked_at() from public;
