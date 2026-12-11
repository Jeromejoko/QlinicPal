-- QlinicPal: patient message consent, clinic message settings and the per-clinic sender (feature 11.03, part 1 of 5)
-- Spec: docs/feature-specs/11.03-patient-message-consent.md
-- Nothing is sent yet: this records who agreed to receive appointment reminders on WhatsApp, which reminders a clinic
-- sends, and which WhatsApp sender a clinic uses. No message text and no medical content is stored anywhere.

-- ---------------------------------------------------------------------------
-- Consent on the patient record (decisions D1, D2, D3)
-- ---------------------------------------------------------------------------
alter table public.patients
  add column message_consent text check (message_consent in ('yes', 'no')),
  add column message_channel text check (message_channel in ('whatsapp', 'none')),
  -- D2: WhatsApp messages go to Cameroon mobile numbers only.
  add column whatsapp_phone text check (whatsapp_phone ~ '^\+2376[0-9]{8}$'),
  add column message_language text check (message_language in ('fr', 'en')),
  add column message_consent_at timestamptz,
  add column message_consent_by uuid references public.profiles (id),
  add column message_consent_version text,
  -- Yes needs a channel and a language; WhatsApp needs a number; no (or not asked) has neither channel nor number.
  add constraint patients_message_consent_complete check (
    case message_consent
      when 'yes' then message_channel is not null and message_language is not null
                      and (message_channel = 'none' or whatsapp_phone is not null)
                      and (message_channel = 'whatsapp' or whatsapp_phone is null)
      else message_channel is null and whatsapp_phone is null
    end);

-- Consent changes are kept in the patient's revisions too, under their own section.
alter table public.patient_revisions drop constraint patient_revisions_section_check;
alter table public.patient_revisions add constraint patient_revisions_section_check
  check (section in ('details', 'emergency_contacts', 'insurance', 'merge', 'messages'));

-- D10: every consent decision is kept for good, as proof of what the patient agreed to and when.
create table public.patient_message_consents (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  patient_id uuid not null,
  consent text not null check (consent in ('yes', 'no')),
  channel text check (channel in ('whatsapp', 'none')),
  whatsapp_phone text check (whatsapp_phone ~ '^\+2376[0-9]{8}$'),
  language text check (language in ('fr', 'en')),
  -- The consent text shown (its version) and the sender named in it: QlinicPal for the platform sender, or the clinic alone.
  text_version text not null,
  sender_kind text not null check (sender_kind in ('platform', 'own')),
  recorded_by uuid references public.profiles (id),
  recorded_at timestamptz not null default now(),
  foreign key (organization_id, patient_id) references public.patients (organization_id, id)
);
create index patient_message_consents_patient on public.patient_message_consents (organization_id, patient_id, recorded_at desc);
create trigger patient_message_consents_append_only before update or delete on public.patient_message_consents
  for each row execute function private.forbid_change();
alter table public.patient_message_consents enable row level security;
create policy patient_message_consents_select on public.patient_message_consents for select to authenticated
  using (app.has_permission(organization_id, 'patient.read'));
revoke all on public.patient_message_consents from anon, authenticated;
grant select on public.patient_message_consents to authenticated;

-- ---------------------------------------------------------------------------
-- Clinic message settings: which reminders are sent, and when the evening reminder goes out (clinic time).
-- Quiet hours start at 21:00 (D5), so the evening reminder is at 20:30 at the latest.
-- ---------------------------------------------------------------------------
alter table public.organizations
  add column message_confirmation boolean not null default true,
  add column message_day_before boolean not null default true,
  add column message_hour_before boolean not null default true,
  add column message_recall boolean not null default true,
  add column message_evening_time time not null default '18:00',
  add constraint organizations_message_evening_time check (
    message_evening_time between '12:00' and '20:30' and extract(minute from message_evening_time) in (0, 30)
    and extract(second from message_evening_time) = 0);

-- ---------------------------------------------------------------------------
-- The sender (D8: per clinic). No row = the QlinicPal platform sender, whose settings are Edge Function secrets.
-- A row describes the clinic's own WhatsApp number (premium). Its access key, if the clinic has its own, lives in
-- Supabase Vault: this table keeps only the Vault secret's id. Out of the browser's reach altogether.
-- ---------------------------------------------------------------------------
create table private.message_senders (
  organization_id uuid primary key references public.organizations (id),
  kind text not null check (kind in ('platform', 'own')),
  phone_number_id text check (phone_number_id ~ '^[0-9]{5,30}$'),
  waba_id text check (waba_id ~ '^[0-9]{5,30}$'),
  display_name text check (char_length(btrim(display_name)) between 2 and 60),
  status text not null default 'pending' check (status in ('pending', 'active', 'suspended')),
  token_secret_id uuid,
  updated_at timestamptz not null default now(),
  check (kind = 'platform' or (phone_number_id is not null and waba_id is not null and display_name is not null))
);
revoke all on private.message_senders from public, anon, authenticated;

-- The sender to use for a clinic: its own when active, otherwise the platform. For the sending function (PR 4).
create function private.pick_sender(p_organization_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(
    (select jsonb_build_object('kind', 'own', 'phone_number_id', s.phone_number_id, 'waba_id', s.waba_id,
                               'display_name', s.display_name, 'token_secret_id', s.token_secret_id)
     from private.message_senders s
     where s.organization_id = p_organization_id and s.kind = 'own' and s.status = 'active'),
    jsonb_build_object('kind', 'platform'));
$$;
revoke execute on function private.pick_sender(uuid) from public;

-- What a clinic member may know about the sender: whose name the messages carry. Never ids or keys.
create function public.get_message_sender(p_organization_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_row private.message_senders;
begin
  perform private.require_user();
  if not app.is_member(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  select * into v_row from private.message_senders s where s.organization_id = p_organization_id;
  return jsonb_build_object(
    'kind', private.pick_sender(p_organization_id)->>'kind',
    'display_name', case when v_row.kind = 'own' then v_row.display_name end,
    'own_status', case when v_row.kind = 'own' then v_row.status end);
end $$;

-- QlinicPal staff set a clinic's own sender (runbook now, Meta Embedded Signup later). Service key only.
create function public.set_message_sender(
  p_organization_id uuid, p_kind text, p_phone_number_id text, p_waba_id text, p_display_name text, p_status text,
  p_token_secret_id uuid
) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.organizations o where o.id = p_organization_id) then raise exception 'NOT_FOUND'; end if;
  if p_kind not in ('platform', 'own') or p_status not in ('pending', 'active', 'suspended') then
    raise exception 'INVALID_REQUEST';
  end if;
  if p_kind = 'platform' then
    delete from private.message_senders s where s.organization_id = p_organization_id;
  else
    insert into private.message_senders as s (organization_id, kind, phone_number_id, waba_id, display_name, status,
        token_secret_id, updated_at)
      values (p_organization_id, 'own', p_phone_number_id, p_waba_id, btrim(p_display_name), p_status, p_token_secret_id, now())
      on conflict (organization_id) do update
        set kind = 'own', phone_number_id = excluded.phone_number_id, waba_id = excluded.waba_id,
            display_name = excluded.display_name, status = excluded.status, token_secret_id = excluded.token_secret_id,
            updated_at = now();
  end if;
  perform private.write_audit(p_organization_id, null, 'clinic.message_sender', 'organization', p_organization_id,
    jsonb_build_object('kind', p_kind, 'status', case when p_kind = 'own' then p_status end,
                       'display_name', case when p_kind = 'own' then btrim(p_display_name) end));
  return private.pick_sender(p_organization_id) - 'token_secret_id';
end $$;
revoke execute on function public.set_message_sender(uuid, text, text, text, text, text, uuid) from public, anon, authenticated;
grant execute on function public.set_message_sender(uuid, text, text, text, text, text, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Owner / clinic admin: which reminders the clinic sends, and the evening reminder time ('HH:MM').
-- ---------------------------------------------------------------------------
create function public.update_message_settings(
  p_organization_id uuid, p_row_version integer, p_confirmation boolean, p_day_before boolean, p_hour_before boolean,
  p_recall boolean, p_evening_time text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'version', p_row_version, 'confirmation', p_confirmation,
                       'day_before', p_day_before, 'hour_before', p_hour_before, 'recall', p_recall, 'evening', p_evening_time);
  v_existing jsonb;
  v_org public.organizations;
  v_evening time;
  v_changes jsonb := '{}'::jsonb;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('update_message_settings', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'clinic.settings.manage');
  if p_confirmation is null or p_day_before is null or p_hour_before is null or p_recall is null
     or coalesce(p_evening_time, '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
    raise exception 'INVALID_REQUEST';
  end if;
  v_evening := p_evening_time::time;
  if v_evening not between '12:00' and '20:30' or extract(minute from v_evening) not in (0, 30) then
    raise exception 'INVALID_REQUEST';
  end if;
  select * into v_org from public.organizations o where o.id = p_organization_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_org.row_version <> p_row_version then raise exception 'CONFLICT'; end if;

  v_changes := private.diff(v_changes, 'confirmation', v_org.message_confirmation, p_confirmation);
  v_changes := private.diff(v_changes, 'day_before', v_org.message_day_before, p_day_before);
  v_changes := private.diff(v_changes, 'hour_before', v_org.message_hour_before, p_hour_before);
  v_changes := private.diff(v_changes, 'recall', v_org.message_recall, p_recall);
  v_changes := private.diff(v_changes, 'evening_time', to_char(v_org.message_evening_time, 'HH24:MI'), to_char(v_evening, 'HH24:MI'));
  if v_changes <> '{}'::jsonb then
    update public.organizations o
      set message_confirmation = p_confirmation, message_day_before = p_day_before, message_hour_before = p_hour_before,
          message_recall = p_recall, message_evening_time = v_evening, updated_at = now(), row_version = o.row_version + 1
      where o.id = p_organization_id returning * into v_org;
    perform private.write_audit(p_organization_id, null, 'clinic.message_settings', 'organization', p_organization_id,
      jsonb_build_object('changes', v_changes));
  end if;

  v_response := jsonb_build_object('row_version', v_org.row_version);
  perform private.idempotency_store('update_message_settings', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- The patient record now shows the message consent (02.05, 02.06).
-- ---------------------------------------------------------------------------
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
      'text_version', p.message_consent_version)
  )
  from public.patients p
  where p.organization_id = p_organization_id and p.id = p_patient_id;
$$;

-- ---------------------------------------------------------------------------
-- Record (or change) the patient's message consent. Needs patient.update, like the other details.
-- p_consent: 'yes' or 'no'. With 'yes': p_channel 'whatsapp' (and a +2376… number) or 'none' (no WhatsApp: the clinic
-- calls instead), and p_language 'fr' or 'en'. The server records the consent text version and the sender named in it.
-- ---------------------------------------------------------------------------
create function public.set_patient_message_consent(
  p_organization_id uuid, p_patient_id uuid, p_row_version integer, p_consent text, p_channel text, p_whatsapp_phone text,
  p_language text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  c_text_version constant text := 'v1';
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
  v_existing := private.idempotency_lookup('set_patient_message_consent', p_idempotency_key, v_request);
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
    -- No: nothing will be sent, so no channel or number is kept. The language stays as it was unless one is given.
    if p_language is not null and p_language not in ('fr', 'en') then raise exception 'INVALID_LOCALE'; end if;
    v_language := coalesce(p_language, v_patient.message_language);
  end if;

  v_fields := private.add_if_changed(v_fields, 'message_consent', v_patient.message_consent, p_consent);
  v_fields := private.add_if_changed(v_fields, 'message_channel', v_patient.message_channel, v_channel);
  v_fields := private.add_if_changed(v_fields, 'whatsapp_phone', v_patient.whatsapp_phone, v_phone);
  v_fields := private.add_if_changed(v_fields, 'message_language', v_patient.message_language, v_language);

  v_version := v_patient.row_version;
  if cardinality(v_fields) > 0 then
    v_sender := private.pick_sender(p_organization_id)->>'kind';
    v_previous := private.patient_record(p_organization_id, p_patient_id);
    update public.patients
      set message_consent = p_consent, message_channel = v_channel, whatsapp_phone = v_phone, message_language = v_language,
          message_consent_at = now(), message_consent_by = auth.uid(), message_consent_version = c_text_version
      where organization_id = p_organization_id and id = p_patient_id;
    insert into public.patient_message_consents (organization_id, patient_id, consent, channel, whatsapp_phone, language,
        text_version, sender_kind, recorded_by)
      values (p_organization_id, p_patient_id, p_consent, v_channel, v_phone, v_language, c_text_version, v_sender, auth.uid());
    -- Revision, new version and the audit event (section "messages", changed field names only, never the number).
    v_version := private.record_patient_change(v_patient, 'messages', v_fields, v_previous);
  end if;

  v_response := jsonb_build_object('row_version', v_version, 'changed_fields', to_jsonb(v_fields),
                                   'record', private.patient_record(p_organization_id, p_patient_id));
  perform private.idempotency_store('set_patient_message_consent', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- The consent history of one patient, newest first (who recorded what, under which text and sender).
create function public.list_patient_message_consents(p_organization_id uuid, p_patient_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'patient.read');
  if not exists (select 1 from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id) then
    raise exception 'NOT_FOUND';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('consent', c.consent, 'channel', c.channel, 'whatsapp_phone', c.whatsapp_phone,
             'language', c.language, 'text_version', c.text_version, 'sender_kind', c.sender_kind,
             'recorded_at', c.recorded_at, 'recorded_by', (select pr.full_name from public.profiles pr where pr.id = c.recorded_by))
           order by c.recorded_at desc, c.id)
    from public.patient_message_consents c
    where c.organization_id = p_organization_id and c.patient_id = p_patient_id), '[]'::jsonb);
end $$;

revoke execute on function public.set_patient_message_consent, public.update_message_settings, public.get_message_sender,
  public.list_patient_message_consents from public, anon;
grant execute on function public.set_patient_message_consent, public.update_message_settings, public.get_message_sender,
  public.list_patient_message_consents to authenticated;
