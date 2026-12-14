-- Backlog task 20: two separate consents on the patient record.
--   * Appointment reminders: the existing message consent (11.03), unchanged.
--   * News and campaigns: new, yes / no / not asked. Broadcasts (task 22) go only to patients who said yes, and every
--     broadcast ends with "STOP to unsubscribe".
--   * A STOP reply (WhatsApp, or SMS where the sender can receive replies) turns News off. The reminder consent text
--     already read to patients (v1) promises that replying STOP stops messages, so STOP turns reminders off too; the
--     reception can turn reminders back on if the patient asks.
-- Every decision, by staff or by a STOP reply, is kept for good in patient_message_consents.

alter table public.patients
  add column news_consent text check (news_consent in ('yes', 'no')),
  add column news_consent_at timestamptz,
  add column news_consent_by uuid references public.profiles (id),
  add column news_consent_source text check (news_consent_source in ('staff', 'stop_reply')),
  add constraint patients_news_consent_complete check ((news_consent is null) = (news_consent_at is null));

alter table public.patient_message_consents
  add column kind text not null default 'reminders' check (kind in ('reminders', 'news')),
  add column source text not null default 'staff' check (source in ('staff', 'stop_reply'));

-- The patient record also says what the patient said about news.
create or replace function private.patient_record(p_organization_id uuid, p_patient_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'id', p.id,
    'patient_number', p.patient_number,
    'family_name', p.family_name,
    'given_names', p.given_names,
    'sex', p.sex,
    'date_of_birth', p.date_of_birth,
    'dob_is_estimated', p.dob_is_estimated,
    'phone_primary', p.phone_primary,
    'phone_secondary', p.phone_secondary,
    'address_text', p.address_text,
    'city', p.city,
    'preferred_language', p.preferred_language,
    'occupation', p.occupation,
    'status', p.status,
    'merged_into_number', (select m.patient_number from public.patients m
                           where m.organization_id = p.organization_id and m.id = p.merged_into_patient_id),
    'row_version', p.row_version,
    'created_at', p.created_at,
    'updated_at', p.updated_at,
    'registered_site', (select jsonb_build_object('id', f.id, 'name', f.name, 'code', f.code, 'timezone', f.timezone)
                        from public.facilities f
                        where f.organization_id = p.organization_id and f.id = p.registered_facility_id),
    'registered_by', (select pr.full_name from public.profiles pr where pr.id = p.created_by),
    'updated_by', (select pr.full_name from public.profiles pr where pr.id = p.updated_by),
    'identifiers', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'type', i.type, 'value', i.value)
                                              order by i.type = 'other', i.type, i.created_at, i.id)
                             from public.patient_identifiers i
                             where i.organization_id = p.organization_id and i.patient_id = p.id), '[]'::jsonb),
    'emergency_contacts', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'full_name', c.full_name,
                                                       'relationship', c.relationship, 'phone', c.phone) order by c.position)
                                    from public.patient_emergency_contacts c
                                    where c.organization_id = p.organization_id and c.patient_id = p.id), '[]'::jsonb),
    'insurance', coalesce((select jsonb_agg(jsonb_build_object('id', n.id, 'insurer_name', n.insurer_name,
                                              'policy_number', n.policy_number, 'policy_holder', n.policy_holder,
                                              'coverage_percent', n.coverage_percent, 'valid_until', n.valid_until)
                                            order by n.position)
                           from public.patient_insurance n
                           where n.organization_id = p.organization_id and n.patient_id = p.id), '[]'::jsonb),
    'messages', jsonb_build_object(
      'consent', p.message_consent,
      'channel', p.message_channel,
      'whatsapp_phone', p.whatsapp_phone,
      'language', p.message_language,
      'recorded_at', p.message_consent_at,
      'recorded_by', (select pr.full_name from public.profiles pr where pr.id = p.message_consent_by),
      'text_version', p.message_consent_version),
    'news', jsonb_build_object(
      'consent', p.news_consent,
      'recorded_at', p.news_consent_at,
      'recorded_by', (select pr.full_name from public.profiles pr where pr.id = p.news_consent_by),
      'source', p.news_consent_source)
  )
  from public.patients p
  where p.organization_id = p_organization_id and p.id = p_patient_id;
$$;


-- ---------------------------------------------------------------------------
-- Record the patient's answer about news and campaigns. Needs patient.update, like the other details.
-- ---------------------------------------------------------------------------
create function public.set_patient_news_consent(
  p_organization_id uuid, p_patient_id uuid, p_row_version integer, p_consent text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  c_text_version constant text := 'news-v1';
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'patient', p_patient_id, 'version', p_row_version,
                       'consent', p_consent);
  v_existing jsonb;
  v_patient public.patients;
  v_previous jsonb;
  v_version integer;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('set_patient_news_consent', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  v_patient := private.lock_patient_for_change(p_organization_id, p_patient_id, p_row_version);
  if p_consent is null or p_consent not in ('yes', 'no') then raise exception 'INVALID_REQUEST'; end if;

  v_version := v_patient.row_version;
  if v_patient.news_consent is distinct from p_consent then
    v_previous := private.patient_record(p_organization_id, p_patient_id);
    update public.patients
      set news_consent = p_consent, news_consent_at = now(), news_consent_by = auth.uid(), news_consent_source = 'staff'
      where organization_id = p_organization_id and id = p_patient_id;
    insert into public.patient_message_consents (organization_id, patient_id, kind, source, consent, text_version,
        sender_kind, recorded_by)
      values (p_organization_id, p_patient_id, 'news', 'staff', p_consent, c_text_version,
              private.pick_sender(p_organization_id)->>'kind', auth.uid());
    v_version := private.record_patient_change(v_patient, 'messages', array['news_consent'], v_previous);
  end if;

  v_response := jsonb_build_object('row_version', v_version,
                  'record', private.patient_record(p_organization_id, p_patient_id));
  perform private.idempotency_store('set_patient_news_consent', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;
revoke execute on function public.set_patient_news_consent(uuid, uuid, integer, text, text) from public, anon;
grant execute on function public.set_patient_news_consent(uuid, uuid, integer, text, text) to authenticated;

-- The consent history now says which consent and who changed it (staff, or the patient by replying STOP).
create or replace function public.list_patient_message_consents(p_organization_id uuid, p_patient_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'patient.read');
  if not exists (select 1 from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id) then
    raise exception 'NOT_FOUND';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('kind', c.kind, 'source', c.source, 'consent', c.consent, 'channel', c.channel,
             'whatsapp_phone', c.whatsapp_phone, 'language', c.language, 'text_version', c.text_version,
             'sender_kind', c.sender_kind, 'recorded_at', c.recorded_at,
             'recorded_by', (select pr.full_name from public.profiles pr where pr.id = c.recorded_by))
           order by c.recorded_at desc, c.id)
    from public.patient_message_consents c
    where c.organization_id = p_organization_id and c.patient_id = p_patient_id), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------------------
-- The number a news message goes to, or null when the patient may not receive news (task 22 uses this).
-- ---------------------------------------------------------------------------
create function private.news_phone(p public.patients) returns text
language sql stable set search_path = '' as $$
  select case when p.status = 'active' and p.news_consent = 'yes' then coalesce(p.whatsapp_phone, p.phone_primary) end;
$$;

-- ---------------------------------------------------------------------------
-- record_stop_reply (service key only): the patient replied STOP from p_from to the sender p_to. Every patient with
-- that number, in the clinics that send from p_to (a clinic's own WhatsApp number, or else every clinic on the
-- platform number), stops receiving news and reminders. Unsubscribing too widely is the safe side.
-- ---------------------------------------------------------------------------
create function public.record_stop_reply(p_from text, p_to text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_p public.patients;
  v_count integer := 0;
  v_own boolean;
begin
  if coalesce(p_from, '') !~ '^\+[1-9][0-9]{7,14}$' or (p_to is not null and p_to !~ '^\+[1-9][0-9]{7,14}$') then
    raise exception 'INVALID_REQUEST';
  end if;
  v_own := p_to is not null and exists (select 1 from public.messaging_settings s where s.whatsapp_sender = p_to);
  for v_p in
    select p.* from public.patients p
    where (p.whatsapp_phone = p_from or p.phone_primary = p_from)
      and (p.news_consent = 'yes' or p.message_consent = 'yes')
      and (case when v_own
             then exists (select 1 from public.messaging_settings s where s.organization_id = p.organization_id
                            and s.whatsapp_sender = p_to)
             else not exists (select 1 from public.messaging_settings s where s.organization_id = p.organization_id
                                and s.whatsapp_sender is not null) end)
    for update of p
  loop
    update public.patients p
      set news_consent = 'no', news_consent_at = now(), news_consent_by = null, news_consent_source = 'stop_reply',
          message_consent = 'no', message_channel = null, whatsapp_phone = null,
          message_consent_at = case when v_p.message_consent = 'yes' then now() else p.message_consent_at end,
          message_consent_by = case when v_p.message_consent = 'yes' then null else p.message_consent_by end,
          row_version = p.row_version + 1, updated_at = now()
      where p.id = v_p.id;
    if v_p.news_consent = 'yes' then
      insert into public.patient_message_consents (organization_id, patient_id, kind, source, consent, text_version, sender_kind)
        values (v_p.organization_id, v_p.id, 'news', 'stop_reply', 'no', 'news-v1', case when v_own then 'own' else 'platform' end);
    end if;
    if v_p.message_consent = 'yes' then
      insert into public.patient_message_consents (organization_id, patient_id, kind, source, consent, language,
          text_version, sender_kind)
        values (v_p.organization_id, v_p.id, 'reminders', 'stop_reply', 'no', v_p.message_language,
                coalesce(v_p.message_consent_version, 'v1'), case when v_own then 'own' else 'platform' end);
    end if;
    -- The number is not written in the audit trail.
    perform private.write_audit(v_p.organization_id, v_p.registered_facility_id, 'patient.stop_reply', 'patient', v_p.id,
      jsonb_build_object('news', v_p.news_consent = 'yes', 'reminders', v_p.message_consent = 'yes'));
    v_count := v_count + 1;
  end loop;
  return jsonb_build_object('unsubscribed', v_count);
end $$;
revoke execute on function public.record_stop_reply(text, text) from public, anon, authenticated;
grant execute on function public.record_stop_reply(text, text) to service_role;
