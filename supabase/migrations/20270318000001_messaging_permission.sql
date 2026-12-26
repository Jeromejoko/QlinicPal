-- TD-291, TD-292, TD-293 (docs/feature-specs/td-291-293-messaging.md). Changes to permissions and to who may send
-- messages: human review.
--
-- 1. TD-291: the two older consent commands go. Since UAT-33 the browser asks one question and saves it with
--    set_patient_messaging; the demo seed script and the database tests now use that too.
-- 2. TD-292: the segment filter takes messages = 'ask_again': the patients to ask again, as their record shows them.
-- 3. TD-293: a new permission, patient.message: send a message to one patient from their record (owner, clinic
--    admin, reception). Sending to a group, saved segments and the history of sends stay with the segments rights.
--    The message still reaches only a patient who agreed to clinic messages, within the clinic's monthly budget.

-- ---------------------------------------------------------------------------
-- 1. The older consent commands.
-- ---------------------------------------------------------------------------
drop function public.set_patient_message_consent(uuid, uuid, integer, text, text, text, text, text);
drop function public.set_patient_news_consent(uuid, uuid, integer, text, text);

-- ---------------------------------------------------------------------------
-- 2. The filter: the earlier keys (20270317000001), and messages = 'ask_again'.
-- ---------------------------------------------------------------------------
create or replace function private.segment_filter(p_filter jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  v jsonb := coalesce(p_filter, '{}'::jsonb);
  k text;
begin
  if jsonb_typeof(v) <> 'object' then raise exception 'INVALID_REQUEST'; end if;
  for k in select jsonb_object_keys(v) loop
    if k not in ('visit', 'from', 'to', 'age_min', 'age_max', 'sex', 'town', 'service_id', 'last_visit_from', 'last_visit_to',
                 'patient_id', 'messages') then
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
  if v ? 'patient_id' then perform (v->>'patient_id')::uuid; end if;
  if v ? 'messages' and v->>'messages' <> 'ask_again' then raise exception 'INVALID_REQUEST'; end if;
  if v ? 'last_visit_from' then perform (v->>'last_visit_from')::date; end if;
  if v ? 'last_visit_to' then perform (v->>'last_visit_to')::date; end if;
  return v;
exception
  when invalid_text_representation or invalid_datetime_format or datetime_field_overflow or numeric_value_out_of_range then
    raise exception 'INVALID_REQUEST';
end $$;
revoke execute on function private.segment_filter(jsonb) from public;

-- The same query as before (20270317000001), plus the messages key.
create or replace function private.segment_patients(p_organization_id uuid, p_filter jsonb)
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
    and (not f.v ? 'patient_id' or p.id = (f.v->>'patient_id')::uuid)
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
    and (not f.v ? 'last_visit_to' or vs.last_day <= (f.v->>'last_visit_to')::date)
    -- TD-292: to ask again, as the record shows them (src/features/patients/messaging-status.ts): agreed under the
    -- reminders-only text, or to clinic messages only; never a patient who replied STOP.
    and (not f.v ? 'messages' or (p.news_consent_source is distinct from 'stop_reply'
         and ((p.message_consent = 'yes' and p.news_consent is distinct from 'yes')
              or (p.message_consent is null and p.news_consent = 'yes'))));
$$;
revoke execute on function private.segment_patients(uuid, jsonb) from public;

-- ---------------------------------------------------------------------------
-- 3. Who may send to one patient.
-- ---------------------------------------------------------------------------
insert into public.permissions (key, category) values ('patient.message', 'patients');
insert into public.role_permissions (role_id, permission_key)
  select r.id, 'patient.message' from public.roles r
  where r.organization_id is null and r.key in ('owner', 'clinic_admin', 'receptionist');

-- A send, or its preview, to exactly one patient (the filter is that patient's id alone, no saved segment) needs
-- patient.message and patient.read; any other needs the segments rights, as before.
create function private.require_news_send(p_organization_id uuid, p_filter jsonb, p_segment_id uuid) returns uuid
language plpgsql stable set search_path = '' as $$
declare
  v_user uuid := private.require_user();
begin
  if p_segment_id is null and jsonb_typeof(p_filter) = 'object'
     and (select array_agg(k) from jsonb_object_keys(jsonb_strip_nulls(p_filter)) k) = array['patient_id']
     and app.has_permission(p_organization_id, 'patient.message') and app.has_permission(p_organization_id, 'patient.read') then
    return v_user;
  end if;
  return private.require_segments(p_organization_id);
end $$;
revoke execute on function private.require_news_send(uuid, jsonb, uuid) from public;

create or replace function public.preview_news(p_organization_id uuid, p_filter jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_news_send(p_organization_id, p_filter, null);
  return private.news_estimate(p_organization_id, private.segment_filter(p_filter));
end $$;

-- The same command as before (20270208000001); only the rights check changes.
create or replace function public.send_news(p_organization_id uuid, p_filter jsonb, p_segment_id uuid, p_body text,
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
  perform private.require_news_send(p_organization_id, p_filter, p_segment_id);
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
