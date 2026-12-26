-- UAT batch 5b (UAT-32, UAT-33): one question about messages, a message to one patient, and the messages of a patient.
-- Spec: docs/feature-specs/uat-batch6-patient-record.md
--
--   * set_patient_messaging: one answer to "Can the clinic message you?" sets both consents (appointment reminders and
--     clinic messages, task 20), under one new text (v2) read to the patient. Both are kept in the consent history as
--     before; STOP still ends both (record_stop_reply, unchanged).
--   * Segment filters take patient_id, so "Send message" on a patient record is the same command as for a list
--     (preview_news, send_news): the count and the cost come first, and only a patient who agreed receives it.
--   * list_patient_messages: every message to a patient, newest first (clinic messages, reminders, tests).

-- ---------------------------------------------------------------------------
-- The filter: the earlier keys, and patient_id (one patient of the clinic).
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
                 'patient_id') then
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
  if v ? 'last_visit_from' then perform (v->>'last_visit_from')::date; end if;
  if v ? 'last_visit_to' then perform (v->>'last_visit_to')::date; end if;
  return v;
exception
  when invalid_text_representation or invalid_datetime_format or datetime_field_overflow or numeric_value_out_of_range then
    raise exception 'INVALID_REQUEST';
end $$;
revoke execute on function private.segment_filter(jsonb) from public;

-- The same query as before (20270208000001), plus patient_id. Another clinic's patient never matches (organization_id).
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
    and (not f.v ? 'last_visit_to' or vs.last_day <= (f.v->>'last_visit_to')::date);
$$;
revoke execute on function private.segment_patients(uuid, jsonb) from public;

-- ---------------------------------------------------------------------------
-- set_patient_messaging: one answer for both consents. Needs patient.update (lock_patient_for_change checks it).
-- p_consent 'yes': p_channel 'whatsapp' (with a +2376… number) or 'none' (no WhatsApp: SMS, or a call for reminders),
-- and p_language 'fr' or 'en'. 'no': nothing is sent, and no channel or number is kept.
-- ---------------------------------------------------------------------------
create function public.set_patient_messaging(
  p_organization_id uuid, p_patient_id uuid, p_row_version integer, p_consent text, p_channel text, p_whatsapp_phone text,
  p_language text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  c_text_version constant text := 'v2';
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'patient', p_patient_id, 'version', p_row_version,
                       'consent', p_consent, 'channel', p_channel, 'phone', p_whatsapp_phone, 'language', p_language);
  v_existing jsonb;
  v_patient public.patients;
  v_channel text;
  v_phone text;
  v_language text := p_language;
  v_previous jsonb;
  v_fields text[] := '{}';
  v_version integer;
  v_sender text;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('set_patient_messaging', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  v_patient := private.lock_patient_for_change(p_organization_id, p_patient_id, p_row_version);

  if p_consent is null or p_consent not in ('yes', 'no') then raise exception 'INVALID_REQUEST'; end if;
  if p_consent = 'yes' then
    if p_channel is null or p_channel not in ('whatsapp', 'none') then raise exception 'INVALID_REQUEST'; end if;
    if p_language is null or p_language not in ('fr', 'en') then raise exception 'INVALID_LOCALE'; end if;
    v_channel := p_channel;
    if p_channel = 'whatsapp' then
      if coalesce(p_whatsapp_phone, '') !~ '^\+2376[0-9]{8}$' then raise exception 'INVALID_PHONE'; end if;
      v_phone := p_whatsapp_phone;
    end if;
  else
    if p_language is not null and p_language not in ('fr', 'en') then raise exception 'INVALID_LOCALE'; end if;
    v_language := coalesce(p_language, v_patient.message_language);
  end if;

  v_fields := private.add_if_changed(v_fields, 'message_consent', v_patient.message_consent, p_consent);
  v_fields := private.add_if_changed(v_fields, 'message_channel', v_patient.message_channel, v_channel);
  v_fields := private.add_if_changed(v_fields, 'whatsapp_phone', v_patient.whatsapp_phone, v_phone);
  v_fields := private.add_if_changed(v_fields, 'message_language', v_patient.message_language, v_language);
  v_fields := private.add_if_changed(v_fields, 'news_consent', v_patient.news_consent, p_consent);
  -- The same answer again under the earlier text (v1, reminders only) is recorded again, now under v2.
  if cardinality(v_fields) = 0 and v_patient.message_consent_version is distinct from c_text_version then
    v_fields := array['message_consent'];
  end if;

  v_version := v_patient.row_version;
  if cardinality(v_fields) > 0 then
    v_sender := private.pick_sender(p_organization_id)->>'kind';
    v_previous := private.patient_record(p_organization_id, p_patient_id);
    update public.patients
      set message_consent = p_consent, message_channel = v_channel, whatsapp_phone = v_phone, message_language = v_language,
          message_consent_at = now(), message_consent_by = auth.uid(), message_consent_version = c_text_version,
          news_consent = p_consent, news_consent_at = now(), news_consent_by = auth.uid(), news_consent_source = 'staff'
      where organization_id = p_organization_id and id = p_patient_id;
    insert into public.patient_message_consents (organization_id, patient_id, kind, source, consent, channel, whatsapp_phone,
        language, text_version, sender_kind, recorded_by)
      values (p_organization_id, p_patient_id, 'reminders', 'staff', p_consent, v_channel, v_phone, v_language, c_text_version,
              v_sender, auth.uid()),
             (p_organization_id, p_patient_id, 'news', 'staff', p_consent, null, null, null, c_text_version, v_sender, auth.uid());
    -- Revision, new version and the audit event (section "messages", changed field names only, never the number).
    v_version := private.record_patient_change(v_patient, 'messages', v_fields, v_previous);
  end if;

  v_response := jsonb_build_object('row_version', v_version, 'changed_fields', to_jsonb(v_fields),
                                   'record', private.patient_record(p_organization_id, p_patient_id));
  perform private.idempotency_store('set_patient_messaging', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;
revoke execute on function public.set_patient_messaging(uuid, uuid, integer, text, text, text, text, text) from public, anon;
grant execute on function public.set_patient_messaging(uuid, uuid, integer, text, text, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- list_patient_messages: the messages to one patient, newest first (at most 100). Needs patient.read.
-- Clinic messages come with their text (never medical: the send window says so), and those not handed to the provider
-- yet show as pending; reminders and tests by their kind. The number is masked, as in the clinic's message log.
-- ---------------------------------------------------------------------------
create function public.list_patient_messages(p_organization_id uuid, p_patient_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'patient.read');
  if not exists (select 1 from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id) then
    raise exception 'NOT_FOUND';
  end if;
  return coalesce((select jsonb_agg(x order by (x->>'at')::timestamptz desc) from (
    select x from (
      select jsonb_build_object('kind', 'news', 'body', b.body, 'at', b.created_at,
               'status', coalesce(l.status, r.status), 'channel', l.channel, 'to', l.to_masked,
               'by', (select pr.full_name from public.profiles pr where pr.id = b.created_by)) as x, b.created_at as at
      from public.news_recipients r
      join public.news_broadcasts b on b.id = r.broadcast_id
      left join public.message_log l on l.id = r.message_id
      where r.organization_id = p_organization_id and r.patient_id = p_patient_id
      union all
      select jsonb_build_object('kind', l.template, 'body', null, 'at', l.created_at, 'status', l.status, 'channel', l.channel,
               'to', l.to_masked, 'by', (select pr.full_name from public.profiles pr where pr.id = l.created_by)), l.created_at
      from public.message_log l
      where l.organization_id = p_organization_id and l.patient_id = p_patient_id and l.template <> 'news'
    ) t order by t.at desc limit 100) u), '[]'::jsonb);
end $$;
revoke execute on function public.list_patient_messages(uuid, uuid) from public, anon;
grant execute on function public.list_patient_messages(uuid, uuid) to authenticated;
