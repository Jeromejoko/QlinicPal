-- QlinicPal: patient message scheduling (feature 11.03, part 2 of 5)
-- Spec: docs/feature-specs/11.03-message-scheduling.md
-- Plans, moves and cancels appointment reminders and follow-up recalls. Nothing is sent here (parts 3 and 4).
-- A row never holds message text or medical content: type, times, channel and status only.

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  facility_id uuid not null,
  patient_id uuid not null,
  type text not null check (type in ('appointment_confirmation', 'appointment_day_before', 'appointment_hour_before',
                                     'follow_up_recall')),
  appointment_id uuid,
  follow_up_id uuid,
  -- What the reminder is about: the appointment's start, or the start of the follow-up date at the site.
  target_at timestamptz not null,
  channel text not null check (channel in ('whatsapp', 'call')),
  -- WhatsApp only: the sender planned (QlinicPal number or the clinic's own), or a staff phone ("manual", part 3).
  sender text check (sender in ('platform', 'clinic', 'manual')),
  scheduled_at timestamptz not null,
  expires_at timestamptz not null,
  status text not null default 'scheduled'
    check (status in ('scheduled', 'sent', 'delivered', 'read', 'failed', 'cancelled', 'expired')),
  attempts integer not null default 0 check (attempts between 0 and 20),
  -- A code only (e.g. a Meta error number), never a message.
  error_code text check (char_length(error_code) <= 40),
  provider_message_id text check (char_length(provider_message_id) <= 200),
  sent_at timestamptz,
  delivered_at timestamptz,
  read_at timestamptz,
  cancelled_at timestamptz,
  cancel_reason text check (cancel_reason in ('appointment_moved', 'appointment_cancelled', 'appointment_checked_in',
    'appointment_no_show', 'opted_out', 'consent_changed', 'settings_changed', 'follow_up_booked', 'follow_up_closed',
    'patient_merged', 'patient_inactive')),
  -- Empty: the system. Otherwise the person who sent it by hand (part 3).
  sent_by uuid references public.profiles (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  check ((type = 'follow_up_recall') = (follow_up_id is not null)),
  check ((type = 'follow_up_recall') = (appointment_id is null)),
  check (channel = 'whatsapp' or sender is null),
  check (channel = 'whatsapp' or type in ('appointment_day_before', 'follow_up_recall')),
  check (expires_at > scheduled_at),
  check ((status = 'cancelled') = (cancelled_at is not null and cancel_reason is not null)),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, patient_id) references public.patients (organization_id, id),
  foreign key (organization_id, appointment_id) references public.appointments (organization_id, id),
  foreign key (organization_id, follow_up_id) references public.follow_ups (organization_id, id)
);
-- One planned reminder of a kind per appointment or follow-up.
create unique index notifications_one_planned_appointment on public.notifications (appointment_id, type)
  where status = 'scheduled' and appointment_id is not null;
create unique index notifications_one_planned_follow_up on public.notifications (follow_up_id)
  where status = 'scheduled' and follow_up_id is not null;
create index notifications_due on public.notifications (organization_id, status, scheduled_at);
create index notifications_patient on public.notifications (organization_id, patient_id, target_at desc);

-- Never deleted: a reminder is cancelled, with its reason.
create function private.forbid_delete() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'FORBIDDEN';
end $$;
create trigger notifications_no_delete before delete on public.notifications
  for each row execute function private.forbid_delete();

alter table public.notifications enable row level security;
create policy notifications_select on public.notifications for select to authenticated
  using (app.has_permission(organization_id, 'patient.read'));
revoke all on public.notifications from anon, authenticated;
grant select on public.notifications to authenticated;

-- ---------------------------------------------------------------------------
-- The rules, as pure functions of "now" (so they are tested with fixed times). All local times at the site.
-- ---------------------------------------------------------------------------
create function private.appointment_message_plan(
  p_starts_at timestamptz, p_now timestamptz, p_tz text, p_channel text,
  p_confirmation boolean, p_day_before boolean, p_hour_before boolean, p_evening time
) returns table (type text, scheduled_at timestamptz, expires_at timestamptz)
language plpgsql stable set search_path = '' as $$
declare
  v_start_day date := (p_starts_at at time zone p_tz)::date;
  v_today date := (p_now at time zone p_tz)::date;
  v_at timestamptz;
  v_local time;
begin
  if p_starts_at <= p_now then return; end if;
  if p_channel = 'whatsapp' then
    -- Rule 2: the confirmation at once.
    if p_confirmation then
      type := 'appointment_confirmation'; scheduled_at := p_now; expires_at := p_starts_at; return next;
    end if;
    -- Rule 3: the evening before, unless that moment has passed.
    if p_day_before then
      v_at := ((v_start_day - 1) + p_evening) at time zone p_tz;
      if v_at > p_now then
        type := 'appointment_day_before'; scheduled_at := v_at; expires_at := p_starts_at; return next;
      end if;
    end if;
    -- Rule 4: one hour before, unless booked less than 3 hours ahead or in quiet hours (before 07:00, from 21:00).
    if p_hour_before and p_starts_at - p_now >= interval '3 hours' then
      v_at := p_starts_at - interval '1 hour';
      v_local := (v_at at time zone p_tz)::time;
      if v_local >= time '07:00' and v_local < time '21:00' then
        type := 'appointment_hour_before'; scheduled_at := v_at; expires_at := p_starts_at; return next;
      end if;
    end if;
  elsif p_channel = 'call' and p_day_before and v_start_day > v_today then
    -- D3: no WhatsApp, so reception calls; due from 08:00 the day before (or now, if booked later than that).
    type := 'appointment_day_before';
    scheduled_at := greatest(((v_start_day - 1) + time '08:00') at time zone p_tz, p_now);
    expires_at := p_starts_at;
    if scheduled_at < expires_at then return next; end if;
  end if;
end $$;

-- Rule 5 (D9): 09:00 seven days before; else 09:00 tomorrow; none if less than 2 days away. Ends with the follow-up date.
create function private.recall_message_plan(p_due_on date, p_now timestamptz, p_tz text)
returns table (scheduled_at timestamptz, expires_at timestamptz)
language plpgsql stable set search_path = '' as $$
declare
  v_today date := (p_now at time zone p_tz)::date;
begin
  if p_due_on - v_today < 2 then return; end if;
  scheduled_at := ((p_due_on - 7) + time '09:00') at time zone p_tz;
  if scheduled_at <= p_now then scheduled_at := ((v_today + 1) + time '09:00') at time zone p_tz; end if;
  expires_at := (p_due_on + 1)::timestamp at time zone p_tz;
  return next;
end $$;

-- ---------------------------------------------------------------------------
-- Keep an appointment's planned reminders in line with the rules. Planned rows that still fit stay (moved if their
-- time changed); the others are cancelled with a reason; missing ones are added. Sent rows are never touched or
-- planned twice. A confirmation is added only when the appointment is booked or moved (p_with_confirmation).
-- ---------------------------------------------------------------------------
create function private.sync_appointment_messages(p_appointment_id uuid, p_with_confirmation boolean)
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
  delete from pg_temp.message_plan;
  if v_channel is not null then
    insert into pg_temp.message_plan
      select x.type, x.scheduled_at, x.expires_at, false
      from private.appointment_message_plan(v_a.starts_at, now(), v_tz, v_channel, v_o.message_confirmation,
                                            v_o.message_day_before, v_o.message_hour_before, v_o.message_evening_time) x;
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

-- The same for a follow-up's recall: only while it is open and not booked.
create function private.sync_follow_up_messages(p_follow_up_id uuid)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_f public.follow_ups;
  v_p public.patients;
  v_o public.organizations;
  v_tz text;
  v_channel text;
  v_sender text;
  v_target timestamptz;
  v_plan record;
  v_row public.notifications;
  v_reason text;
  v_kept boolean := false;
  v_booked boolean;
  v_planned boolean := false;
begin
  select * into v_f from public.follow_ups f where f.id = p_follow_up_id;
  if not found then return; end if;
  select * into v_p from public.patients p where p.organization_id = v_f.organization_id and p.id = v_f.patient_id;
  select * into v_o from public.organizations o where o.id = v_f.organization_id;
  select f.timezone into v_tz from public.facilities f where f.id = v_f.facility_id;
  v_target := v_f.due_on::timestamp at time zone v_tz;
  -- Booked while its appointment is booked or done; a cancelled or missed appointment puts it back to "to book".
  v_booked := exists (select 1 from public.appointments a where a.id = v_f.appointment_id and a.status in ('booked', 'checked_in'));
  if v_f.closed_at is null and not v_booked and v_o.message_recall
     and v_p.status = 'active' and v_p.message_consent = 'yes' then
    v_channel := case v_p.message_channel when 'whatsapp' then 'whatsapp' else 'call' end;
    select * into v_plan from private.recall_message_plan(v_f.due_on, now(), v_tz);
    v_planned := found;
  end if;
  if v_channel = 'whatsapp' then
    v_sender := case private.pick_sender(v_f.organization_id)->>'kind' when 'own' then 'clinic' else 'platform' end;
  end if;

  for v_row in
    select * from public.notifications n where n.follow_up_id = p_follow_up_id and n.status = 'scheduled' for update
  loop
    if v_channel is not null and v_row.channel = v_channel and v_row.patient_id = v_f.patient_id and v_row.target_at = v_target
       and v_row.scheduled_at <= now() and v_row.expires_at > now() then
      -- Already due and not sent yet: kept as it is (the rules would now plan it for tomorrow, or not at all).
      v_kept := true;
    elsif v_planned and v_row.channel = v_channel and v_row.patient_id = v_f.patient_id and v_row.target_at = v_target then
      v_kept := true;
      if v_row.scheduled_at is distinct from v_plan.scheduled_at then
        update public.notifications n set scheduled_at = v_plan.scheduled_at, expires_at = v_plan.expires_at, updated_at = now()
          where n.id = v_row.id;
      end if;
    else
      v_reason := case
        when v_f.closed_at is not null then 'follow_up_closed'
        when v_booked then 'follow_up_booked'
        when v_row.patient_id <> v_f.patient_id then 'patient_merged'
        when v_p.status = 'merged' then 'patient_merged'
        when v_p.status <> 'active' then 'patient_inactive'
        when coalesce(v_p.message_consent, 'no') <> 'yes' then 'opted_out'
        when v_channel is not null and v_row.channel <> v_channel then 'consent_changed'
        else 'settings_changed' end;
      update public.notifications n set status = 'cancelled', cancelled_at = now(), cancel_reason = v_reason, updated_at = now()
        where n.id = v_row.id;
    end if;
  end loop;

  if v_planned and not v_kept and not exists (select 1 from public.notifications n
      where n.follow_up_id = p_follow_up_id and n.target_at = v_target and n.status not in ('scheduled', 'cancelled')) then
    insert into public.notifications (organization_id, facility_id, patient_id, type, follow_up_id, target_at, channel,
        sender, scheduled_at, expires_at)
      values (v_f.organization_id, v_f.facility_id, v_f.patient_id, 'follow_up_recall', v_f.id, v_target, v_channel,
        v_sender, v_plan.scheduled_at, v_plan.expires_at);
  end if;
end $$;

-- Everything of a patient that may have reminders: their future booked appointments, open follow-ups, and anything
-- still planned for them (e.g. an appointment that has just moved to another record).
create function private.sync_patient_messages(p_organization_id uuid, p_patient_id uuid)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
begin
  for v_id in
    select a.id from public.appointments a
      where a.organization_id = p_organization_id and a.patient_id = p_patient_id and a.status = 'booked' and a.starts_at > now()
    union
    select n.appointment_id from public.notifications n
      where n.organization_id = p_organization_id and n.patient_id = p_patient_id and n.status = 'scheduled'
        and n.appointment_id is not null
  loop
    perform private.sync_appointment_messages(v_id, false);
  end loop;
  for v_id in
    select f.id from public.follow_ups f
      where f.organization_id = p_organization_id and f.patient_id = p_patient_id and f.closed_at is null
    union
    select n.follow_up_id from public.notifications n
      where n.organization_id = p_organization_id and n.patient_id = p_patient_id and n.status = 'scheduled'
        and n.follow_up_id is not null
  loop
    perform private.sync_follow_up_messages(v_id);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Triggers: every change that matters re-plans the reminders, in the same transaction as the change.
-- ---------------------------------------------------------------------------
create function private.appointment_messages_trigger() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.sync_appointment_messages(new.id,
    tg_op = 'INSERT' or (new.starts_at is distinct from old.starts_at and new.status = 'booked'));
  -- A follow-up booked on this appointment: its recall stops, or comes back if the appointment is cancelled or missed.
  if tg_op = 'UPDATE' and new.status is distinct from old.status then
    perform private.sync_follow_up_messages(f.id) from public.follow_ups f
      where f.organization_id = new.organization_id and f.appointment_id = new.id;
  end if;
  return null;
end $$;
create trigger appointments_messages after insert or update of starts_at, status, patient_id on public.appointments
  for each row execute function private.appointment_messages_trigger();

create function private.follow_up_messages_trigger() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.sync_follow_up_messages(new.id);
  return null;
end $$;
create trigger follow_ups_messages after insert or update of due_on, appointment_id, closed_at, patient_id on public.follow_ups
  for each row execute function private.follow_up_messages_trigger();

create function private.patient_messages_trigger() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.sync_patient_messages(new.organization_id, new.id);
  return null;
end $$;
create trigger patients_messages after update of message_consent, message_channel, status on public.patients
  for each row
  when (new.message_consent is distinct from old.message_consent or new.message_channel is distinct from old.message_channel
        or new.status is distinct from old.status)
  execute function private.patient_messages_trigger();

create function private.organization_messages_trigger() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_patient uuid;
begin
  for v_patient in
    select distinct x.patient_id from (
      select a.patient_id from public.appointments a
        where a.organization_id = new.id and a.status = 'booked' and a.starts_at > now()
      union all
      select f.patient_id from public.follow_ups f
        where f.organization_id = new.id and f.closed_at is null
      union all
      select n.patient_id from public.notifications n where n.organization_id = new.id and n.status = 'scheduled') x
    join public.patients p on p.organization_id = new.id and p.id = x.patient_id and p.message_consent = 'yes'
  loop
    perform private.sync_patient_messages(new.id, v_patient);
  end loop;
  return null;
end $$;
create trigger organizations_messages after update of message_confirmation, message_day_before, message_hour_before,
    message_recall, message_evening_time on public.organizations
  for each row
  when (new.message_day_before is distinct from old.message_day_before
        or new.message_hour_before is distinct from old.message_hour_before
        or new.message_recall is distinct from old.message_recall
        or new.message_evening_time is distinct from old.message_evening_time
        or new.message_confirmation is distinct from old.message_confirmation)
  execute function private.organization_messages_trigger();

-- ---------------------------------------------------------------------------
-- A patient's reminders, newest first (patient file). A planned reminder whose time has passed reads as expired (D4)
-- until the sending parts mark it.
-- ---------------------------------------------------------------------------
create function private.notification_status(p_n public.notifications) returns text
language sql stable set search_path = '' as $$
  select case when p_n.status = 'scheduled' and p_n.expires_at <= now() then 'expired' else p_n.status end;
$$;

create function public.list_patient_notifications(p_organization_id uuid, p_patient_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'patient.read');
  if not exists (select 1 from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id) then
    raise exception 'NOT_FOUND';
  end if;
  return coalesce((
    select jsonb_agg(x.j order by x.target_at desc, x.scheduled_at desc) from (
      select n.target_at, n.scheduled_at, jsonb_build_object(
        'id', n.id, 'type', n.type, 'channel', n.channel, 'sender', n.sender, 'status', private.notification_status(n),
        'target_at', n.target_at, 'scheduled_at', n.scheduled_at, 'sent_at', n.sent_at, 'cancelled_at', n.cancelled_at,
        'cancel_reason', n.cancel_reason, 'timezone', f.timezone,
        'sent_by', (select pr.full_name from public.profiles pr where pr.id = n.sent_by)) as j
      from public.notifications n join public.facilities f on f.id = n.facility_id
      where n.organization_id = p_organization_id and n.patient_id = p_patient_id
      order by n.target_at desc, n.scheduled_at desc
      limit 100) x), '[]'::jsonb);
end $$;

revoke execute on function public.list_patient_notifications(uuid, uuid) from public, anon;
grant execute on function public.list_patient_notifications(uuid, uuid) to authenticated;
revoke execute on function private.appointment_message_plan, private.recall_message_plan, private.sync_appointment_messages,
  private.sync_follow_up_messages, private.sync_patient_messages, private.notification_status, private.forbid_delete
  from public;

-- ---------------------------------------------------------------------------
-- Reminders for what is already booked: future appointments and open follow-ups of patients who already agreed
-- (none in production yet; consent started with part 1). No confirmation for these old bookings.
-- ---------------------------------------------------------------------------
do $$
declare
  v record;
begin
  for v in select p.organization_id, p.id from public.patients p where p.message_consent = 'yes' loop
    perform private.sync_patient_messages(v.organization_id, v.id);
  end loop;
end $$;
