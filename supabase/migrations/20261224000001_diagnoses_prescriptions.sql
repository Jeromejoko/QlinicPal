-- 05.07 diagnoses (ICD-10), 05.08 treatment plans, 05.09 prescriptions.
-- Spec: docs/feature-specs/05.07-05.09-diagnoses-plans-prescriptions.md
-- No new table: diagnoses, medicines, advice and review are part of a consultation note's content, so they are
-- saved with the draft, signed with the note and never changed afterwards (clinical_note_versions is append-only).

-- ---------------------------------------------------------------------------
-- Checking content
-- ---------------------------------------------------------------------------
-- A text field: a string or null, trimmed, empty is null, at most p_max characters (else p_error).
create function private.json_text(p_value jsonb, p_max integer, p_error text) returns text
language plpgsql immutable set search_path = '' as $$
declare
  v_text text;
begin
  if p_value is null or jsonb_typeof(p_value) = 'null' then return null; end if;
  if jsonb_typeof(p_value) <> 'string' then raise exception '%', p_error; end if;
  v_text := nullif(btrim(p_value #>> '{}'), '');
  if char_length(v_text) > p_max then raise exception '%', p_error; end if;
  return v_text;
end $$;

-- One diagnosis: optional ICD-10 code, a label, provisional or confirmed.
create function private.diagnosis_item(p_item jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  v_code text;
  v_label text;
  v_certainty text;
begin
  if jsonb_typeof(p_item) <> 'object'
     or exists (select 1 from jsonb_object_keys(p_item) k where k not in ('code', 'label', 'certainty')) then
    raise exception 'INVALID_DIAGNOSIS';
  end if;
  v_code := upper(private.json_text(p_item -> 'code', 10, 'INVALID_DIAGNOSIS'));
  if v_code is not null and v_code !~ '^[A-Z][0-9]{2}(\.[0-9A-Z]{1,4})?$' then raise exception 'INVALID_DIAGNOSIS'; end if;
  v_label := private.json_text(p_item -> 'label', 200, 'INVALID_DIAGNOSIS');
  if v_label is null or char_length(v_label) < 2 then raise exception 'INVALID_DIAGNOSIS'; end if;
  v_certainty := private.json_text(p_item -> 'certainty', 20, 'INVALID_DIAGNOSIS');
  if v_certainty is null or v_certainty not in ('provisional', 'confirmed') then raise exception 'INVALID_DIAGNOSIS'; end if;
  return jsonb_build_object('code', v_code, 'label', v_label, 'certainty', v_certainty);
end $$;

-- One medicine of a prescription.
create function private.prescription_item(p_item jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  v_out jsonb;
  v_days jsonb := p_item -> 'duration_days';
begin
  if jsonb_typeof(p_item) <> 'object'
     or exists (select 1 from jsonb_object_keys(p_item) k
                where k not in ('medicine', 'strength', 'form', 'dose', 'route', 'frequency', 'duration_days', 'quantity',
                                'instructions')) then
    raise exception 'INVALID_PRESCRIPTION';
  end if;
  v_out := jsonb_build_object(
    'medicine', private.json_text(p_item -> 'medicine', 200, 'INVALID_PRESCRIPTION'),
    'strength', private.json_text(p_item -> 'strength', 50, 'INVALID_PRESCRIPTION'),
    'form', private.json_text(p_item -> 'form', 20, 'INVALID_PRESCRIPTION'),
    'dose', private.json_text(p_item -> 'dose', 100, 'INVALID_PRESCRIPTION'),
    'route', private.json_text(p_item -> 'route', 20, 'INVALID_PRESCRIPTION'),
    'frequency', private.json_text(p_item -> 'frequency', 100, 'INVALID_PRESCRIPTION'),
    'quantity', private.json_text(p_item -> 'quantity', 50, 'INVALID_PRESCRIPTION'),
    'instructions', private.json_text(p_item -> 'instructions', 300, 'INVALID_PRESCRIPTION'));
  if v_out ->> 'medicine' is null or char_length(v_out ->> 'medicine') < 2 or v_out ->> 'dose' is null
     or v_out ->> 'frequency' is null then
    raise exception 'PRESCRIPTION_INCOMPLETE';
  end if;
  if v_out ->> 'form' is not null and v_out ->> 'form' not in ('tablet', 'capsule', 'syrup', 'suspension', 'injection', 'infusion',
       'cream', 'ointment', 'drops', 'inhaler', 'suppository', 'sachet', 'other') then
    raise exception 'INVALID_PRESCRIPTION';
  end if;
  if v_out ->> 'route' is not null and v_out ->> 'route' not in ('oral', 'iv', 'im', 'sc', 'topical', 'rectal', 'vaginal', 'inhaled',
       'eye', 'ear', 'nasal', 'sublingual', 'other') then
    raise exception 'INVALID_PRESCRIPTION';
  end if;
  if v_days is not null and jsonb_typeof(v_days) <> 'null' then
    if jsonb_typeof(v_days) <> 'number' or (v_days #>> '{}')::numeric not between 1 and 365
       or (v_days #>> '{}')::numeric <> trunc((v_days #>> '{}')::numeric) then
      raise exception 'INVALID_PRESCRIPTION';
    end if;
  end if;
  return v_out || jsonb_build_object('duration_days', case when jsonb_typeof(v_days) = 'number' then (v_days #>> '{}')::integer end);
end $$;

-- The content of a note of this kind, cleaned. Replaces the one-argument version of group 7.
create function private.note_content(p_content jsonb, p_kind text) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  v_key text;
  v_value text;
  v_out jsonb := '{}'::jsonb;
  v_limit integer;
  v_list jsonb;
  v_items jsonb;
  v_review jsonb;
begin
  if p_content is null or jsonb_typeof(p_content) <> 'object' then raise exception 'INVALID_REQUEST'; end if;
  if exists (select 1 from jsonb_object_keys(p_content) k
             where k not in ('complaint', 'history', 'examination', 'assessment', 'plan', 'diagnoses', 'prescriptions', 'advice',
                             'review_in_days')) then
    raise exception 'INVALID_REQUEST';
  end if;
  foreach v_key in array array['complaint', 'history', 'examination', 'assessment', 'plan'] loop
    if p_content ? v_key and jsonb_typeof(p_content -> v_key) not in ('string', 'null') then raise exception 'INVALID_REQUEST'; end if;
    v_value := nullif(btrim(p_content ->> v_key), '');
    v_limit := case v_key when 'complaint' then 500 else 5000 end;
    if char_length(v_value) > v_limit then raise exception 'NOTE_TOO_LONG'; end if;
    v_out := v_out || jsonb_build_object(v_key, v_value);
  end loop;

  if p_kind <> 'consultation' then
    -- A nursing note has only the five parts; empty extras are tolerated.
    if coalesce(jsonb_array_length(case when jsonb_typeof(p_content -> 'diagnoses') = 'array' then p_content -> 'diagnoses' end), 0) > 0
       or coalesce(jsonb_array_length(case when jsonb_typeof(p_content -> 'prescriptions') = 'array' then p_content -> 'prescriptions' end), 0) > 0
       or nullif(btrim(p_content ->> 'advice'), '') is not null
       or jsonb_typeof(p_content -> 'review_in_days') = 'number' then
      raise exception 'INVALID_REQUEST';
    end if;
    return v_out;
  end if;

  -- Diagnoses, the first is the main one.
  v_list := coalesce(p_content -> 'diagnoses', '[]'::jsonb);
  if jsonb_typeof(v_list) = 'null' then v_list := '[]'::jsonb; end if;
  if jsonb_typeof(v_list) <> 'array' then raise exception 'INVALID_DIAGNOSIS'; end if;
  if jsonb_array_length(v_list) > 10 then raise exception 'TOO_MANY_ITEMS'; end if;
  select coalesce(jsonb_agg(private.diagnosis_item(e.value) order by e.ordinality), '[]'::jsonb) into v_items
    from jsonb_array_elements(v_list) with ordinality e;
  v_out := v_out || jsonb_build_object('diagnoses', v_items);

  -- Medicines.
  v_list := coalesce(p_content -> 'prescriptions', '[]'::jsonb);
  if jsonb_typeof(v_list) = 'null' then v_list := '[]'::jsonb; end if;
  if jsonb_typeof(v_list) <> 'array' then raise exception 'INVALID_PRESCRIPTION'; end if;
  if jsonb_array_length(v_list) > 20 then raise exception 'TOO_MANY_ITEMS'; end if;
  select coalesce(jsonb_agg(private.prescription_item(e.value) order by e.ordinality), '[]'::jsonb) into v_items
    from jsonb_array_elements(v_list) with ordinality e;
  v_out := v_out || jsonb_build_object('prescriptions', v_items);

  -- Advice to the patient and review.
  v_out := v_out || jsonb_build_object('advice', private.json_text(p_content -> 'advice', 1000, 'NOTE_TOO_LONG'));
  v_review := p_content -> 'review_in_days';
  if v_review is not null and jsonb_typeof(v_review) <> 'null' then
    if jsonb_typeof(v_review) <> 'number' or (v_review #>> '{}')::numeric not between 1 and 365
       or (v_review #>> '{}')::numeric <> trunc((v_review #>> '{}')::numeric) then
      raise exception 'INVALID_REQUEST';
    end if;
    v_out := v_out || jsonb_build_object('review_in_days', (v_review #>> '{}')::integer);
  else
    v_out := v_out || jsonb_build_object('review_in_days', null);
  end if;
  return v_out;
end $$;

-- Medicines need prescription.create.
create function private.check_prescriber(p_organization_id uuid, p_content jsonb) returns void
language plpgsql stable set search_path = '' as $$
begin
  if jsonb_array_length(coalesce(p_content -> 'prescriptions', '[]'::jsonb)) > 0 then
    perform private.require_permission(p_organization_id, 'prescription.create');
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Saving and signing (replace group 7 versions)
-- ---------------------------------------------------------------------------
create or replace function public.save_note_draft(p_organization_id uuid, p_note_id uuid, p_row_version integer, p_content jsonb,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'note', p_note_id, 'version', p_row_version, 'content', p_content);
  v_existing jsonb;
  v_note public.clinical_notes;
  v_content jsonb;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('save_note_draft', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  v_note := private.lock_my_note(p_organization_id, p_note_id, p_row_version);
  if v_note.status = 'signed' then raise exception 'INVALID_TRANSITION'; end if;
  v_content := private.note_content(p_content, v_note.kind);
  perform private.check_prescriber(p_organization_id, v_content);
  update public.clinical_notes n set draft = v_content, updated_at = now(), row_version = n.row_version + 1
    where n.id = v_note.id returning * into v_note;
  v_response := private.note_json(v_note);
  perform private.idempotency_store('save_note_draft', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create or replace function public.sign_note(p_organization_id uuid, p_note_id uuid, p_row_version integer, p_content jsonb,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'note', p_note_id, 'version', p_row_version, 'content', p_content);
  v_existing jsonb;
  v_note public.clinical_notes;
  v_content jsonb;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('sign_note', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  v_note := private.lock_my_note(p_organization_id, p_note_id, p_row_version);
  perform private.require_permission(p_organization_id, 'clinical.sign');
  if v_note.status = 'signed' then raise exception 'INVALID_TRANSITION'; end if;
  v_content := private.note_content(p_content, v_note.kind);
  perform private.check_prescriber(p_organization_id, v_content);
  if v_content ->> 'complaint' is null then raise exception 'COMPLAINT_REQUIRED'; end if;
  if v_note.kind = 'consultation' and jsonb_array_length(v_content -> 'diagnoses') = 0 then
    raise exception 'DIAGNOSIS_REQUIRED';
  end if;
  if v_note.status = 'amending' and v_content = (select v.content from public.clinical_note_versions v
                                                 where v.note_id = v_note.id and v.version = v_note.current_version) then
    raise exception 'NOTHING_TO_CHANGE';
  end if;
  insert into public.clinical_note_versions (organization_id, note_id, version, content, signed_by, amendment_reason)
    values (p_organization_id, v_note.id, v_note.current_version + 1, v_content, v_user, v_note.amend_reason);
  update public.clinical_notes n set status = 'signed', draft = null, amend_reason = null, current_version = n.current_version + 1,
      updated_at = now(), row_version = n.row_version + 1
    where n.id = v_note.id returning * into v_note;
  perform private.note_audit(v_note, 'patient.note_sign', jsonb_build_object('version', v_note.current_version));
  v_response := private.note_json(v_note);
  perform private.idempotency_store('sign_note', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

drop function private.note_content(jsonb);

-- ---------------------------------------------------------------------------
-- Reading: the page also gets the patient's allergies, for the prescribing warning
-- ---------------------------------------------------------------------------
create or replace function public.open_visit_notes(p_organization_id uuid, p_visit_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_visit public.visits;
  v_patient public.patients;
begin
  perform private.require_user();
  perform private.require_clinical_reader(p_organization_id);
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if not app.can_access_facility(p_organization_id, v_visit.facility_id) then raise exception 'PERMISSION_DENIED'; end if;
  select * into v_patient from public.patients p where p.id = v_visit.patient_id;
  perform private.write_audit(p_organization_id, v_visit.facility_id, 'patient.notes_open', 'patient', v_patient.id,
    jsonb_build_object('patient_number', v_patient.patient_number, 'section', 'notes', 'ticket', v_visit.ticket_number));
  return jsonb_build_object(
    'visit', private.visit_json(v_visit) || jsonb_build_object('closed_at', v_visit.closed_at, 'outcome', v_visit.outcome,
      'facility_name', (select f.name from public.facilities f where f.id = v_visit.facility_id),
      'timezone', (select f.timezone from public.facilities f where f.id = v_visit.facility_id)),
    'patient', jsonb_build_object('id', v_patient.id, 'patient_number', v_patient.patient_number, 'family_name', v_patient.family_name,
      'given_names', v_patient.given_names, 'sex', v_patient.sex, 'date_of_birth', v_patient.date_of_birth,
      'dob_is_estimated', v_patient.dob_is_estimated),
    'allergies', coalesce((select jsonb_agg(jsonb_build_object('label', b.label, 'severity', b.severity) order by b.label)
                           from public.patient_background_items b
                           where b.organization_id = p_organization_id and b.patient_id = v_patient.id and b.kind = 'allergy'
                             and b.removed_at is null), '[]'::jsonb),
    'notes', coalesce((select jsonb_agg(private.note_json(n) order by n.started_at)
                       from public.clinical_notes n
                       where n.visit_id = v_visit.id and (n.current_version > 0 or n.author_user_id = auth.uid())), '[]'::jsonb),
    'can_write_consultation', app.has_permission(p_organization_id, 'visit.close_clinical')
                              and app.has_permission(p_organization_id, 'clinical.write'),
    'can_write_nursing', app.has_permission(p_organization_id, 'triage.record')
                         and app.has_permission(p_organization_id, 'clinical.write'),
    'can_prescribe', app.has_permission(p_organization_id, 'prescription.create'));
end $$;

-- ---------------------------------------------------------------------------
-- The printable prescription of a signed consultation (latest version unless one is named)
-- ---------------------------------------------------------------------------
create function public.get_prescription(p_organization_id uuid, p_note_id uuid, p_version integer default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_note public.clinical_notes;
  v_version public.clinical_note_versions;
  v_patient public.patients;
  v_facility public.facilities;
begin
  perform private.require_user();
  perform private.require_clinical_reader(p_organization_id);
  select * into v_note from public.clinical_notes n where n.organization_id = p_organization_id and n.id = p_note_id;
  if not found or v_note.kind <> 'consultation' then raise exception 'NOT_FOUND'; end if;
  if not app.can_access_facility(p_organization_id, v_note.facility_id) then raise exception 'PERMISSION_DENIED'; end if;
  select * into v_version from public.clinical_note_versions v
    where v.note_id = v_note.id and v.version = coalesce(p_version, v_note.current_version);
  if not found then raise exception 'NOT_FOUND'; end if;
  if jsonb_array_length(coalesce(v_version.content -> 'prescriptions', '[]'::jsonb)) = 0 then raise exception 'NO_PRESCRIPTION'; end if;
  select * into v_patient from public.patients p where p.id = v_note.patient_id;
  select * into v_facility from public.facilities f where f.id = v_note.facility_id;
  perform private.note_audit(v_note, 'patient.prescription_print', jsonb_build_object('version', v_version.version));
  return jsonb_build_object(
    'note_id', v_note.id, 'visit_id', v_note.visit_id, 'version', v_version.version, 'latest_version', v_note.current_version,
    'signed_at', v_version.signed_at,
    'clinic', jsonb_build_object('name', (select o.name from public.organizations o where o.id = p_organization_id)),
    'site', jsonb_build_object('name', v_facility.name, 'address', v_facility.address, 'phone', v_facility.phone,
      'timezone', v_facility.timezone),
    'doctor', (select jsonb_build_object('name', pr.full_name, 'job_title', m.job_title, 'reg_no', m.professional_reg_no)
               from public.profiles pr
               left join public.memberships m on m.organization_id = p_organization_id and m.user_id = pr.id
               where pr.id = v_version.signed_by),
    'patient', jsonb_build_object('id', v_patient.id, 'patient_number', v_patient.patient_number, 'family_name', v_patient.family_name,
      'given_names', v_patient.given_names, 'sex', v_patient.sex, 'date_of_birth', v_patient.date_of_birth,
      'dob_is_estimated', v_patient.dob_is_estimated),
    'prescriptions', v_version.content -> 'prescriptions',
    'advice', v_version.content -> 'advice',
    'review_in_days', v_version.content -> 'review_in_days');
end $$;

revoke execute on function public.get_prescription from public, anon;
grant execute on function public.get_prescription to authenticated;
revoke execute on function private.json_text, private.diagnosis_item, private.prescription_item, private.note_content(jsonb, text),
  private.check_prescriber from public;
