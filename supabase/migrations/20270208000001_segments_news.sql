-- Backlog 14 Dec 2026, task 22: patient segments and News messages.
-- Spec: docs/feature-specs/backlog-2026-12-14-task22-segments.md
--
--   * find_segment_patients: the patients matching a filter (new, returning, lapsed, age, sex, town, service, last visit);
--   * patient_segments: a filter saved under a name;
--   * preview_news / send_news: a News message to the matching patients who agreed to News (task 20), with the number
--     of recipients and the estimated cost shown first; sent in the background by the send-reminders server function
--     (claim_news), which checks the consent again just before each message.
-- Owner and clinic admin only (the full reports view: reports.operational.read + clinic.settings.manage).

-- ---------------------------------------------------------------------------
-- Who may use segments: the owner and the clinic admin (the same people as the Patients report).
-- ---------------------------------------------------------------------------
create function private.require_segments(p_organization_id uuid) returns uuid
language plpgsql stable set search_path = '' as $$
declare
  v_user uuid := private.require_user();
begin
  if not (app.has_permission(p_organization_id, 'reports.operational.read')
          and app.has_permission(p_organization_id, 'clinic.settings.manage')
          and app.has_permission(p_organization_id, 'patient.read')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  return v_user;
end $$;
revoke execute on function private.require_segments(uuid) from public;

-- A filter, checked and reduced to the known keys. Unknown keys or bad values: INVALID_REQUEST.
--   visit: seen (a visit in from..to) | new | returning (a visit in from..to; first visit ever in it or not) | lapsed (last visit more than the
--          clinic's "lapsed after" months before today)
--   age_min, age_max (years), sex, town (as typed, without case), service_id (billed in from..to, or ever),
--   last_visit_from, last_visit_to
create function private.segment_filter(p_filter jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  v jsonb := coalesce(p_filter, '{}'::jsonb);
  k text;
begin
  if jsonb_typeof(v) <> 'object' then raise exception 'INVALID_REQUEST'; end if;
  for k in select jsonb_object_keys(v) loop
    if k not in ('visit', 'from', 'to', 'age_min', 'age_max', 'sex', 'town', 'service_id', 'last_visit_from', 'last_visit_to') then
      raise exception 'INVALID_REQUEST';
    end if;
  end loop;
  v := jsonb_strip_nulls(v);
  if v ? 'visit' and v->>'visit' not in ('seen', 'new', 'returning', 'lapsed') then raise exception 'INVALID_REQUEST'; end if;
  if v->>'visit' in ('seen', 'new', 'returning') and not (v ? 'from' and v ? 'to') then raise exception 'INVALID_REQUEST'; end if;
  if (v ? 'from') and (v ? 'to') and ((v->>'to')::date < (v->>'from')::date or (v->>'to')::date - (v->>'from')::date > 366) then
    raise exception 'INVALID_DATES';
  end if;
  if (v ? 'age_min' and (v->>'age_min')::int not between 0 and 130) or (v ? 'age_max' and (v->>'age_max')::int not between 0 and 130)
     or (v ? 'age_min' and v ? 'age_max' and (v->>'age_max')::int < (v->>'age_min')::int) then
    raise exception 'INVALID_REQUEST';
  end if;
  if v ? 'sex' and v->>'sex' not in ('female', 'male', 'other', 'unknown') then raise exception 'INVALID_REQUEST'; end if;
  if v ? 'town' and char_length(btrim(v->>'town')) not between 1 and 80 then raise exception 'INVALID_REQUEST'; end if;
  if v ? 'service_id' then perform (v->>'service_id')::uuid; end if;
  if v ? 'last_visit_from' then perform (v->>'last_visit_from')::date; end if;
  if v ? 'last_visit_to' then perform (v->>'last_visit_to')::date; end if;
  return v;
exception
  when invalid_text_representation or invalid_datetime_format or datetime_field_overflow or numeric_value_out_of_range then
    raise exception 'INVALID_REQUEST';
end $$;
revoke execute on function private.segment_filter(jsonb) from public;

-- The patients (active, not merged) of a clinic that match a checked filter. Visits at every site; cancelled ones do not count.
create function private.segment_patients(p_organization_id uuid, p_filter jsonb)
returns table (patient_id uuid, last_visit date)
language sql stable set search_path = '' as $$
  with f as (select p_filter as v,
                    (p_filter->>'from')::date as d_from, (p_filter->>'to')::date as d_to,
                    (select o.lapsed_after_months from public.organizations o where o.id = p_organization_id) as months),
  visits as (
    select v.patient_id, min(v.ticket_date) as first_day, max(v.ticket_date) as last_day
    from public.visits v
    where v.organization_id = p_organization_id and v.status <> 'cancelled'
    group by v.patient_id)
  select p.id, vs.last_day
  from public.patients p
  cross join f
  left join visits vs on vs.patient_id = p.id
  where p.organization_id = p_organization_id and p.status = 'active'
    and (not f.v ? 'visit'
         or (f.v->>'visit' = 'seen' and exists (
               select 1 from public.visits x where x.organization_id = p_organization_id and x.patient_id = p.id
                 and x.status <> 'cancelled' and x.ticket_date between f.d_from and f.d_to))
         or (f.v->>'visit' = 'new' and vs.first_day between f.d_from and f.d_to)
         or (f.v->>'visit' = 'returning' and vs.first_day < f.d_from and exists (
               select 1 from public.visits x where x.organization_id = p_organization_id and x.patient_id = p.id
                 and x.status <> 'cancelled' and x.ticket_date between f.d_from and f.d_to))
         or (f.v->>'visit' = 'lapsed' and vs.last_day < current_date - make_interval(months => f.months)))
    and (not f.v ? 'age_min' or extract(year from age(current_date, p.date_of_birth)) >= (f.v->>'age_min')::int)
    and (not f.v ? 'age_max' or extract(year from age(current_date, p.date_of_birth)) <= (f.v->>'age_max')::int)
    and (not f.v ? 'sex' or p.sex = f.v->>'sex')
    and (not f.v ? 'town' or lower(btrim(p.city)) = lower(btrim(f.v->>'town')))
    and (not f.v ? 'service_id' or exists (
          select 1 from public.invoice_items ii join public.invoices i on i.id = ii.invoice_id
          where ii.organization_id = p_organization_id and ii.service_id = (f.v->>'service_id')::uuid and i.patient_id = p.id
            and i.status not in ('draft', 'void')
            and (f.d_from is null or (i.issued_at at time zone 'UTC')::date between f.d_from and f.d_to)))
    and (not f.v ? 'last_visit_from' or vs.last_day >= (f.v->>'last_visit_from')::date)
    and (not f.v ? 'last_visit_to' or vs.last_day <= (f.v->>'last_visit_to')::date);
$$;
revoke execute on function private.segment_patients(uuid, jsonb) from public;

-- The channel a News message goes by: WhatsApp when the patient has a WhatsApp number, otherwise SMS.
create function private.news_channel(p public.patients) returns text
language sql stable set search_path = '' as $$
  select case when private.news_phone(p) is null then null when p.whatsapp_phone is not null then 'whatsapp' else 'sms' end;
$$;
revoke execute on function private.news_channel(public.patients) from public;

-- ---------------------------------------------------------------------------
-- find_segment_patients: one page of the matching patients, with how many agreed to News.
-- ---------------------------------------------------------------------------
create function public.find_segment_patients(p_organization_id uuid, p_filter jsonb, p_limit integer, p_offset integer)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_filter jsonb;
  v_result jsonb;
begin
  perform private.require_segments(p_organization_id);
  v_filter := private.segment_filter(p_filter);
  if p_limit is null or p_limit not between 1 and 200 or p_offset is null or p_offset not between 0 and 100000 then
    raise exception 'INVALID_REQUEST';
  end if;
  with m as (select s.patient_id, s.last_visit from private.segment_patients(p_organization_id, v_filter) s),
  rows as (select p.*, m.last_visit, private.news_channel(p) as news_channel
           from m join public.patients p on p.id = m.patient_id)
  select jsonb_build_object(
    'total', (select count(*) from rows),
    'with_news', (select count(*) from rows where news_channel is not null),
    'patients', (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'patient_number', r.patient_number,
        'given_names', r.given_names, 'family_name', r.family_name, 'sex', r.sex, 'date_of_birth', r.date_of_birth,
        'city', r.city, 'last_visit', r.last_visit, 'news', r.news_consent) order by r.last_visit desc nulls last, r.family_name, r.id), '[]'::jsonb)
      from (select * from rows order by last_visit desc nulls last, family_name, id limit p_limit offset p_offset) r))
  into v_result;
  return v_result;
end $$;
revoke execute on function public.find_segment_patients(uuid, jsonb, integer, integer) from public, anon;
grant execute on function public.find_segment_patients(uuid, jsonb, integer, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- Saved segments: a name and a filter. Archived, never deleted.
-- ---------------------------------------------------------------------------
create table public.patient_segments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  name text not null check (char_length(btrim(name)) between 1 and 60),
  filter jsonb not null,
  created_by uuid references public.profiles (id),
  created_at timestamptz not null default now(),
  archived_at timestamptz,
  unique (organization_id, id)
);
create unique index patient_segments_name on public.patient_segments (organization_id, lower(btrim(name))) where archived_at is null;
alter table public.patient_segments enable row level security;
revoke all on public.patient_segments from public, anon, authenticated;

create function public.list_patient_segments(p_organization_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_segments(p_organization_id);
  return (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'filter', s.filter, 'created_at', s.created_at)
            order by lower(s.name)), '[]'::jsonb)
          from public.patient_segments s where s.organization_id = p_organization_id and s.archived_at is null);
end $$;
revoke execute on function public.list_patient_segments(uuid) from public, anon;
grant execute on function public.list_patient_segments(uuid) to authenticated;

create function public.save_patient_segment(p_organization_id uuid, p_name text, p_filter jsonb, p_idempotency_key text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'name', p_name, 'filter', p_filter);
  v_existing jsonb;
  v_filter jsonb;
  v_id uuid;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('save_patient_segment', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_segments(p_organization_id);
  v_filter := private.segment_filter(p_filter);
  if p_name is null or char_length(btrim(p_name)) not between 1 and 60 then raise exception 'INVALID_NAME'; end if;
  if exists (select 1 from public.patient_segments s where s.organization_id = p_organization_id and s.archived_at is null
               and lower(btrim(s.name)) = lower(btrim(p_name))) then
    raise exception 'NAME_TAKEN';
  end if;
  insert into public.patient_segments (organization_id, name, filter, created_by)
    values (p_organization_id, btrim(p_name), v_filter, v_user) returning id into v_id;
  perform private.write_audit(p_organization_id, null, 'segment.save', 'patient_segment', v_id,
    jsonb_build_object('name', btrim(p_name), 'filter', v_filter));
  v_response := jsonb_build_object('id', v_id, 'name', btrim(p_name), 'filter', v_filter);
  perform private.idempotency_store('save_patient_segment', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;
revoke execute on function public.save_patient_segment(uuid, text, jsonb, text) from public, anon;
grant execute on function public.save_patient_segment(uuid, text, jsonb, text) to authenticated;

create function public.archive_patient_segment(p_organization_id uuid, p_segment_id uuid, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'segment', p_segment_id);
  v_existing jsonb;
  v_response jsonb := jsonb_build_object('archived', true);
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('archive_patient_segment', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_segments(p_organization_id);
  update public.patient_segments s set archived_at = now()
    where s.organization_id = p_organization_id and s.id = p_segment_id and s.archived_at is null;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.write_audit(p_organization_id, null, 'segment.archive', 'patient_segment', p_segment_id, '{}'::jsonb);
  perform private.idempotency_store('archive_patient_segment', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;
revoke execute on function public.archive_patient_segment(uuid, uuid, text) from public, anon;
grant execute on function public.archive_patient_segment(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- News messages. One row per send; one row per recipient, claimed by the server function a few at a time.
-- The text is the clinic's own announcement (no patient data); the numbers are never stored here.
-- ---------------------------------------------------------------------------
alter table public.message_log drop constraint message_log_template_check,
  add constraint message_log_template_check check (template in ('test', 'appointment_confirmation', 'appointment_day_before',
    'appointment_hour_before', 'follow_up_recall', 'doctor_day_summary', 'news'));

create table public.news_broadcasts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  segment_id uuid,
  filter jsonb not null,
  body text not null check (char_length(btrim(body)) between 1 and 500),
  recipients integer not null check (recipients >= 0),
  estimated_cost_minor bigint not null check (estimated_cost_minor >= 0),
  currency text not null default 'XAF' check (currency = 'XAF'),
  created_by uuid references public.profiles (id),
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, segment_id) references public.patient_segments (organization_id, id)
);
alter table public.news_broadcasts enable row level security;
revoke all on public.news_broadcasts from public, anon, authenticated;
create trigger news_broadcasts_no_delete before delete on public.news_broadcasts
  for each row execute function private.forbid_delete();

create table public.news_recipients (
  organization_id uuid not null,
  broadcast_id uuid not null,
  patient_id uuid not null,
  -- pending: to send; sent: handed to the provider (see message_id); skipped: consent or number gone before sending.
  status text not null default 'pending' check (status in ('pending', 'sent', 'skipped')),
  message_id uuid,
  updated_at timestamptz not null default now(),
  primary key (broadcast_id, patient_id),
  foreign key (organization_id, broadcast_id) references public.news_broadcasts (organization_id, id),
  foreign key (organization_id, patient_id) references public.patients (organization_id, id),
  foreign key (organization_id, message_id) references public.message_log (organization_id, id)
);
create index news_recipients_pending on public.news_recipients (broadcast_id) where status = 'pending';
alter table public.news_recipients enable row level security;
revoke all on public.news_recipients from public, anon, authenticated;

-- How many of the matching patients would receive it, by which channel, and what it would cost.
create function private.news_estimate(p_organization_id uuid, p_filter jsonb) returns jsonb
language sql stable set search_path = '' as $$
  with r as (
    select private.news_channel(p) as channel
    from private.segment_patients(p_organization_id, p_filter) s join public.patients p on p.id = s.patient_id),
  c as (select channel, count(*) as n from r where channel is not null group by channel)
  select jsonb_build_object(
    'matched', (select count(*) from r),
    'recipients', coalesce((select sum(n) from c), 0),
    'whatsapp', coalesce((select n from c where channel = 'whatsapp'), 0),
    'sms', coalesce((select n from c where channel = 'sms'), 0),
    'cost_minor', coalesce((select sum(c.n * mp.cost_minor) from c join private.message_prices mp on mp.channel = c.channel), 0),
    'currency', 'XAF',
    -- greatest() skips nulls: no budget must stay null (no limit), not 0.
    'budget_left_minor', (select case when s.monthly_budget_minor is not null
                                 then greatest(s.monthly_budget_minor - private.message_month_spent(p_organization_id), 0) end
                          from public.messaging_settings s where s.organization_id = p_organization_id));
$$;
revoke execute on function private.news_estimate(uuid, jsonb) from public;

create function public.preview_news(p_organization_id uuid, p_filter jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_segments(p_organization_id);
  return private.news_estimate(p_organization_id, private.segment_filter(p_filter));
end $$;
revoke execute on function public.preview_news(uuid, jsonb) from public, anon;
grant execute on function public.preview_news(uuid, jsonb) to authenticated;

-- Send: the person saw p_expected_recipients; if the list changed since, CONFLICT (show the new count first).
-- Over the month's budget: BUDGET_EXCEEDED, nothing is queued.
create function public.send_news(p_organization_id uuid, p_filter jsonb, p_segment_id uuid, p_body text,
  p_expected_recipients integer, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'filter', p_filter, 'segment', p_segment_id, 'body', p_body,
                                        'expected', p_expected_recipients);
  v_existing jsonb;
  v_filter jsonb;
  v_estimate jsonb;
  v_id uuid;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('send_news', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_segments(p_organization_id);
  v_filter := private.segment_filter(p_filter);
  if p_body is null or char_length(btrim(p_body)) not between 1 and 500 then raise exception 'INVALID_REQUEST'; end if;
  if p_segment_id is not null and not exists (select 1 from public.patient_segments s
       where s.organization_id = p_organization_id and s.id = p_segment_id) then
    raise exception 'NOT_FOUND';
  end if;
  -- One send at a time per clinic, so two cannot both pass the budget check.
  perform 1 from public.organizations o where o.id = p_organization_id for update;
  v_estimate := private.news_estimate(p_organization_id, v_filter);
  if (v_estimate->>'recipients')::int is distinct from p_expected_recipients then raise exception 'CONFLICT'; end if;
  if (v_estimate->>'recipients')::int = 0 or (v_estimate->>'recipients')::int > 5000 then raise exception 'INVALID_REQUEST'; end if;
  if v_estimate->>'budget_left_minor' is not null
     and (v_estimate->>'cost_minor')::bigint > (v_estimate->>'budget_left_minor')::bigint then
    raise exception 'BUDGET_EXCEEDED';
  end if;
  insert into public.news_broadcasts (organization_id, segment_id, filter, body, recipients, estimated_cost_minor, created_by)
    values (p_organization_id, p_segment_id, v_filter, btrim(p_body), (v_estimate->>'recipients')::int,
            (v_estimate->>'cost_minor')::bigint, v_user)
    returning id into v_id;
  insert into public.news_recipients (organization_id, broadcast_id, patient_id)
    select p_organization_id, v_id, p.id
    from private.segment_patients(p_organization_id, v_filter) s join public.patients p on p.id = s.patient_id
    where private.news_channel(p) is not null;
  -- Counts only: never the text or the patients.
  perform private.write_audit(p_organization_id, null, 'news.send', 'news_broadcast', v_id,
    jsonb_build_object('recipients', (v_estimate->>'recipients')::int, 'cost_minor', (v_estimate->>'cost_minor')::bigint,
                       'segment_id', p_segment_id));
  v_response := jsonb_build_object('id', v_id, 'recipients', (v_estimate->>'recipients')::int,
                                   'cost_minor', (v_estimate->>'cost_minor')::bigint);
  perform private.idempotency_store('send_news', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;
revoke execute on function public.send_news(uuid, jsonb, uuid, text, integer, text) from public, anon;
grant execute on function public.send_news(uuid, jsonb, uuid, text, integer, text) to authenticated;

-- What was sent, newest first, with how far each send got.
create function public.list_news_broadcasts(p_organization_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_segments(p_organization_id);
  return (select coalesce(jsonb_agg(x order by x->>'created_at' desc), '[]'::jsonb) from (
    select jsonb_build_object('id', b.id, 'body', b.body, 'created_at', b.created_at, 'recipients', b.recipients,
      'estimated_cost_minor', b.estimated_cost_minor, 'currency', b.currency,
      'segment_name', (select s.name from public.patient_segments s where s.id = b.segment_id),
      'by', (select pr.full_name from public.profiles pr where pr.id = b.created_by),
      'pending', (select count(*) from public.news_recipients r where r.broadcast_id = b.id and r.status = 'pending'),
      'skipped', (select count(*) from public.news_recipients r where r.broadcast_id = b.id and r.status = 'skipped'),
      'delivered', (select count(*) from public.news_recipients r join public.message_log l on l.id = r.message_id
                    where r.broadcast_id = b.id and l.status in ('sent', 'delivered', 'read')),
      'failed', (select count(*) from public.news_recipients r join public.message_log l on l.id = r.message_id
                 where r.broadcast_id = b.id and l.status in ('failed', 'undelivered'))) as x
    from public.news_broadcasts b where b.organization_id = p_organization_id
    order by b.created_at desc limit 50) t);
end $$;
revoke execute on function public.list_news_broadcasts(uuid) from public, anon;
grant execute on function public.list_news_broadcasts(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- claim_news (service key only): the next News messages to send. Consent and number are read again now: a patient
-- who replied STOP since the send is skipped. Over budget: the message is logged as failed (BUDGET_EXCEEDED).
-- ---------------------------------------------------------------------------
create function public.claim_news(p_limit integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_r record;
  v_channel text;
  v_phone text;
  v_begun jsonb;
  v_jobs jsonb := '[]'::jsonb;
begin
  if p_limit is null or p_limit not between 1 and 200 then raise exception 'INVALID_REQUEST'; end if;
  for v_r in
    select r.broadcast_id, r.patient_id, b.organization_id, b.body, b.created_by,
           private.news_phone(p) as phone, private.news_channel(p) as channel, coalesce(p.message_language, o.default_locale) as language,
           o.name as clinic_name
    from public.news_recipients r
    join public.news_broadcasts b on b.id = r.broadcast_id
    join public.patients p on p.organization_id = r.organization_id and p.id = r.patient_id
    join public.organizations o on o.id = b.organization_id
    where r.status = 'pending'
    order by b.created_at, r.patient_id
    limit p_limit
    for update of r skip locked
  loop
    v_channel := v_r.channel;
    v_phone := case when v_channel = 'whatsapp' then (select p.whatsapp_phone from public.patients p where p.id = v_r.patient_id)
                    else v_r.phone end;
    if v_channel is null or v_phone is null or v_phone !~ '^\+[1-9][0-9]{7,14}$' then
      update public.news_recipients set status = 'skipped', updated_at = now()
        where broadcast_id = v_r.broadcast_id and patient_id = v_r.patient_id;
      continue;
    end if;
    v_begun := private.begin_message(v_r.organization_id, null, v_r.patient_id, null, v_channel, 'news', v_phone, v_r.created_by);
    update public.news_recipients set status = 'sent', message_id = (v_begun->>'id')::uuid, updated_at = now()
      where broadcast_id = v_r.broadcast_id and patient_id = v_r.patient_id;
    continue when v_begun->>'status' <> 'queued';
    v_jobs := v_jobs || jsonb_build_object('message_id', v_begun->>'id', 'channel', v_channel, 'phone', v_phone,
      'language', case when v_r.language = 'en' then 'en' else 'fr' end, 'clinic_name', v_r.clinic_name, 'body', v_r.body,
      'sms_sender_name', v_begun->>'sms_sender_name', 'whatsapp_sender', v_begun->>'whatsapp_sender');
  end loop;
  return v_jobs;
end $$;
revoke execute on function public.claim_news(integer) from public, anon, authenticated;
grant execute on function public.claim_news(integer) to service_role;
