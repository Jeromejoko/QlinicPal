-- Backlog task 19: tell doctors about their appointments.
--   * In the app: a bell for doctors and nurses who take appointments. It shows "your day" (today's appointments at
--     this site) and the same-day changes made by someone else: a booking, a move or a cancellation for today.
--     No message per booking.
--   * Optionally, a short WhatsApp summary each morning (from 07:00 at the site) to the number the doctor gives in
--     My account. Counts and times only: never a patient name or anything medical. Sent by the send-reminders job,
--     only when the clinic has switched on automatic sending (task 18) and within the monthly budget.
-- The bell reads appointment_events (already kept for every booking, move and cancellation); only the "seen up to"
-- marker and the doctor's own choices are new.

create table public.staff_notice_settings (
  membership_id uuid primary key,
  organization_id uuid not null references public.organizations (id),
  morning_summary boolean not null default false,
  whatsapp_phone text check (whatsapp_phone ~ '^\+[1-9][0-9]{7,14}$'),
  seen_up_to bigint not null default 0 check (seen_up_to >= 0),
  updated_at timestamptz not null default now(),
  check (not morning_summary or whatsapp_phone is not null),
  foreign key (organization_id, membership_id) references public.memberships (organization_id, id)
);
alter table public.staff_notice_settings enable row level security;
revoke all on public.staff_notice_settings from public, anon, authenticated;

-- The message log can now hold a message to a member of staff (the morning summary).
alter table public.message_log add column recipient_membership_id uuid,
  add foreign key (organization_id, recipient_membership_id) references public.memberships (organization_id, id);
alter table public.message_log drop constraint message_log_template_check,
  add constraint message_log_template_check check (template in ('test', 'appointment_confirmation', 'appointment_day_before',
    'appointment_hour_before', 'follow_up_recall', 'doctor_day_summary'));
create index message_log_recipient on public.message_log (recipient_membership_id, created_at)
  where recipient_membership_id is not null;
create index appointment_events_site_time on public.appointment_events (facility_id, occurred_at);

-- The caller's membership, if they are a doctor or nurse at this site (else null).
create function private.my_site_clinician(p_organization_id uuid, p_facility_id uuid) returns uuid
language plpgsql stable set search_path = '' as $$
declare
  v_membership uuid;
begin
  v_membership := private.require_site_member(p_organization_id, p_facility_id);
  if v_membership is null or not private.is_site_clinician(p_organization_id, p_facility_id, v_membership) then
    return null;
  end if;
  return v_membership;
end $$;

-- ---------------------------------------------------------------------------
-- list_my_notices: the bell. Today's appointments for the caller at this site, the same-day changes made by others,
-- and how many of those are new since the caller last opened the bell. A member who takes no appointments gets
-- {"clinician": false} and no bell.
-- ---------------------------------------------------------------------------
create function public.list_my_notices(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid;
  v_me uuid;
  v_tz text;
  v_today date;
  v_start timestamptz;
  v_end timestamptz;
  v_names boolean;
  v_seen bigint;
  v_day jsonb;
  v_notices jsonb;
  v_s public.staff_notice_settings;
begin
  v_user := private.require_user();
  v_me := private.my_site_clinician(p_organization_id, p_facility_id);
  if v_me is null then return jsonb_build_object('clinician', false); end if;
  select f.timezone into v_tz from public.facilities f where f.organization_id = p_organization_id and f.id = p_facility_id;
  v_today := (now() at time zone v_tz)::date;
  v_start := v_today::timestamp at time zone v_tz;
  v_end := (v_today + 1)::timestamp at time zone v_tz;
  v_names := app.has_permission(p_organization_id, 'patient.read');
  select * into v_s from public.staff_notice_settings s where s.membership_id = v_me;
  v_seen := coalesce(v_s.seen_up_to, 0);

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', a.id, 'starts_at', a.starts_at, 'status', a.status, 'appointment_type', a.appointment_type,
      'patient_name', case when v_names then btrim(p.given_names || ' ' || p.family_name) end)
      order by a.starts_at), '[]'::jsonb)
    into v_day
    from public.appointments a
    join public.patients p on p.organization_id = a.organization_id and p.id = a.patient_id
    where a.organization_id = p_organization_id and a.facility_id = p_facility_id and a.membership_id = v_me
      and a.starts_at >= v_start and a.starts_at < v_end and a.status in ('booked', 'checked_in');

  -- Same-day changes by someone else: booked for today, moved to or from today (or to or from me), cancelled today.
  select coalesce(jsonb_agg(x.notice order by x.id desc), '[]'::jsonb) into v_notices
  from (
    select e.id, jsonb_build_object(
        'id', e.id, 'event', e.event, 'occurred_at', e.occurred_at, 'appointment_id', a.id,
        'starts_at', case when e.event = 'rescheduled' then (e.details->>'to')::timestamptz else a.starts_at end,
        'from', case when e.event = 'rescheduled' then (e.details->>'from')::timestamptz end,
        -- Moved away from me (to another doctor or another day): for me it is as good as cancelled.
        'removed', e.event = 'rescheduled' and ((e.details->>'to_membership_id')::uuid is distinct from v_me
                     or (e.details->>'to')::timestamptz < v_start or (e.details->>'to')::timestamptz >= v_end),
        'patient_name', case when v_names then btrim(p.given_names || ' ' || p.family_name) end,
        'by', nullif(btrim(pr.full_name), ''),
        'new', e.id > v_seen) as notice
    from public.appointment_events e
    join public.appointments a on a.organization_id = e.organization_id and a.id = e.appointment_id
    join public.patients p on p.organization_id = a.organization_id and p.id = a.patient_id
    left join public.profiles pr on pr.id = e.actor_user_id
    where e.organization_id = p_organization_id and e.facility_id = p_facility_id
      and e.occurred_at >= v_start and e.occurred_at < v_end
      and e.actor_user_id is distinct from v_user
      and (
        (e.event in ('booked', 'cancelled') and a.membership_id = v_me and a.starts_at >= v_start and a.starts_at < v_end)
        or (e.event = 'rescheduled'
            and ((e.details->>'from_membership_id')::uuid = v_me and (e.details->>'from')::timestamptz >= v_start
                   and (e.details->>'from')::timestamptz < v_end
                 or (e.details->>'to_membership_id')::uuid = v_me and (e.details->>'to')::timestamptz >= v_start
                   and (e.details->>'to')::timestamptz < v_end)))
    order by e.id desc
    limit 50
  ) x;

  return jsonb_build_object(
    'clinician', true, 'today', v_today, 'timezone', v_tz, 'appointments', v_day, 'notices', v_notices,
    'unseen', (select count(*) from jsonb_array_elements(v_notices) n where (n->>'new')::boolean),
    'latest_id', (select max((n->>'id')::bigint) from jsonb_array_elements(v_notices) n),
    'morning_summary', coalesce(v_s.morning_summary, false), 'whatsapp_phone', v_s.whatsapp_phone);
end $$;
revoke execute on function public.list_my_notices(uuid, uuid) from public, anon;
grant execute on function public.list_my_notices(uuid, uuid) to authenticated;

-- mark_notices_seen: the caller opened the bell. Only moves forward; not audited (it changes nothing for anyone else).
create function public.mark_notices_seen(p_organization_id uuid, p_facility_id uuid, p_up_to bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid;
begin
  perform private.require_user();
  if p_up_to is null or p_up_to < 0 then raise exception 'INVALID_REQUEST'; end if;
  v_me := private.my_site_clinician(p_organization_id, p_facility_id);
  if v_me is null then raise exception 'PERMISSION_DENIED'; end if;
  -- Never past the last event there is.
  p_up_to := least(p_up_to, coalesce((select max(e.id) from public.appointment_events e), 0));
  insert into public.staff_notice_settings as s (membership_id, organization_id, seen_up_to)
    values (v_me, p_organization_id, p_up_to)
    on conflict (membership_id) do update set seen_up_to = greatest(s.seen_up_to, excluded.seen_up_to), updated_at = now();
  return jsonb_build_object('seen_up_to', (select s.seen_up_to from public.staff_notice_settings s where s.membership_id = v_me));
end $$;
revoke execute on function public.mark_notices_seen(uuid, uuid, bigint) from public, anon;
grant execute on function public.mark_notices_seen(uuid, uuid, bigint) to authenticated;

-- save_my_day_summary: a doctor or nurse turns the morning WhatsApp summary on or off, with their own number.
create function public.save_my_day_summary(p_organization_id uuid, p_on boolean, p_whatsapp_phone text,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid;
  v_me uuid;
  v_phone text := nullif(btrim(coalesce(p_whatsapp_phone, '')), '');
  v_request jsonb := jsonb_build_object('organization_id', p_organization_id, 'on', p_on, 'phone', p_whatsapp_phone);
  v_existing jsonb;
  v_response jsonb;
begin
  v_user := private.require_user();
  v_existing := private.idempotency_lookup('save_my_day_summary', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if p_on is null then raise exception 'INVALID_REQUEST'; end if;
  if v_phone is not null and v_phone !~ '^\+[1-9][0-9]{7,14}$' then raise exception 'INVALID_PHONE'; end if;
  if p_on and v_phone is null then raise exception 'INVALID_PHONE'; end if;
  -- Any doctor or nurse of the clinic, at any of their sites.
  select m.id into v_me from public.memberships m
    where m.organization_id = p_organization_id and m.user_id = v_user and m.status = 'active'
      and exists (select 1 from public.membership_roles mr join public.roles r on r.id = mr.role_id
                    where mr.membership_id = m.id and r.key in ('doctor', 'nurse'));
  if v_me is null then raise exception 'PERMISSION_DENIED'; end if;
  insert into public.staff_notice_settings as s (membership_id, organization_id, morning_summary, whatsapp_phone)
    values (v_me, p_organization_id, p_on, v_phone)
    on conflict (membership_id) do update
      set morning_summary = excluded.morning_summary, whatsapp_phone = excluded.whatsapp_phone, updated_at = now();
  -- The number is kept masked in the audit trail.
  perform private.write_audit(p_organization_id, null, 'staff.day_summary', 'membership', v_me,
    jsonb_build_object('on', p_on, 'phone', case when v_phone is not null then private.mask_phone(v_phone) end));
  v_response := jsonb_build_object('morning_summary', p_on, 'whatsapp_phone', v_phone);
  perform private.idempotency_store('save_my_day_summary', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;
revoke execute on function public.save_my_day_summary(uuid, boolean, text, text) from public, anon;
grant execute on function public.save_my_day_summary(uuid, boolean, text, text) to authenticated;

-- get_my_day_summary: what My account shows (null when the caller takes no appointments in this clinic).
create function public.get_my_day_summary(p_organization_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid;
  v_me uuid;
  v_s public.staff_notice_settings;
begin
  v_user := private.require_user();
  -- Outsiders are refused, as everywhere; a member who takes no appointments gets null (nothing to show).
  if not exists (select 1 from public.memberships m where m.organization_id = p_organization_id and m.user_id = v_user
                   and m.status = 'active') then
    raise exception 'PERMISSION_DENIED';
  end if;
  select m.id into v_me from public.memberships m
    where m.organization_id = p_organization_id and m.user_id = v_user and m.status = 'active'
      and exists (select 1 from public.membership_roles mr join public.roles r on r.id = mr.role_id
                    where mr.membership_id = m.id and r.key in ('doctor', 'nurse'));
  if v_me is null then return null; end if;
  select * into v_s from public.staff_notice_settings s where s.membership_id = v_me;
  return jsonb_build_object('morning_summary', coalesce(v_s.morning_summary, false), 'whatsapp_phone', v_s.whatsapp_phone,
    'auto_send', coalesce((select ms.auto_send from public.messaging_settings ms where ms.organization_id = p_organization_id), false));
end $$;
revoke execute on function public.get_my_day_summary(uuid) from public, anon;
grant execute on function public.get_my_day_summary(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- claim_day_summaries (service key only): from 07:00 at each site, one WhatsApp summary per doctor, site and day,
-- when they have at least one appointment there today. One try a day: it is also in the bell.
-- ---------------------------------------------------------------------------
create function public.claim_day_summaries(p_limit integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_r record;
  v_price bigint;
  v_begun jsonb;
  v_jobs jsonb := '[]'::jsonb;
begin
  if p_limit is null or p_limit not between 1 and 200 then raise exception 'INVALID_REQUEST'; end if;
  -- An attempt left "queued" for 15 minutes was interrupted: failed, no cost, tried again.
  update public.message_log l set status = 'failed', error_code = 'TIMEOUT', cost_minor = 0, updated_at = now()
    where l.status = 'queued' and l.recipient_membership_id is not null and l.created_at < now() - interval '15 minutes';
  select p.cost_minor into v_price from private.message_prices p where p.channel = 'whatsapp';
  for v_r in
    select s.membership_id, s.organization_id, s.whatsapp_phone, f.id as facility_id, f.timezone, f.name as site_name,
           o.name as clinic_name, ms.monthly_budget_minor, coalesce(pr.preferred_locale, 'fr-CM') as locale,
           nullif(btrim(pr.full_name), '') as full_name, d.day_start, d.day_end
    from public.staff_notice_settings s
    join public.messaging_settings ms on ms.organization_id = s.organization_id and ms.auto_send
    join public.memberships m on m.id = s.membership_id and m.status = 'active'
    join public.profiles pr on pr.id = m.user_id
    join public.organizations o on o.id = s.organization_id
    join public.facilities f on f.organization_id = s.organization_id
    cross join lateral (select ((now() at time zone f.timezone)::date)::timestamp at time zone f.timezone as day_start,
                               ((now() at time zone f.timezone)::date + 1)::timestamp at time zone f.timezone as day_end) d
    where s.morning_summary and s.whatsapp_phone is not null
      and (now() at time zone f.timezone)::time >= time '07:00'
      and private.is_site_clinician(s.organization_id, f.id, s.membership_id)
      and exists (select 1 from public.appointments a where a.facility_id = f.id and a.membership_id = s.membership_id
                    and a.status in ('booked', 'checked_in') and a.starts_at >= d.day_start and a.starts_at < d.day_end)
      and not exists (select 1 from public.message_log l where l.recipient_membership_id = s.membership_id
                        and l.facility_id = f.id and l.template = 'doctor_day_summary' and l.created_at >= d.day_start
                        and l.error_code is distinct from 'TIMEOUT')
    order by s.membership_id
    limit p_limit
    for update of s skip locked
  loop
    continue when v_r.monthly_budget_minor is not null
      and private.message_month_spent(v_r.organization_id) + v_price > v_r.monthly_budget_minor;
    v_begun := private.begin_message(v_r.organization_id, v_r.facility_id, null, null, 'whatsapp', 'doctor_day_summary',
      v_r.whatsapp_phone, null);
    continue when v_begun->>'status' <> 'queued';
    update public.message_log l set recipient_membership_id = v_r.membership_id where l.id = (v_begun->>'id')::uuid;
    v_jobs := v_jobs || (
      select jsonb_build_object(
        'message_id', v_begun->>'id', 'phone', v_r.whatsapp_phone,
        'language', case when v_r.locale = 'en-CM' then 'en' else 'fr' end,
        'name', v_r.full_name, 'clinic_name', v_r.clinic_name, 'site_name', v_r.site_name, 'timezone', v_r.timezone,
        'count', count(*), 'first_at', min(a.starts_at), 'last_at', max(a.starts_at),
        'whatsapp_sender', v_begun->>'whatsapp_sender')
      from public.appointments a
      where a.facility_id = v_r.facility_id and a.membership_id = v_r.membership_id
        and a.status in ('booked', 'checked_in') and a.starts_at >= v_r.day_start and a.starts_at < v_r.day_end);
  end loop;
  return v_jobs;
end $$;
revoke execute on function public.claim_day_summaries(integer) from public, anon, authenticated;
grant execute on function public.claim_day_summaries(integer) to service_role;
