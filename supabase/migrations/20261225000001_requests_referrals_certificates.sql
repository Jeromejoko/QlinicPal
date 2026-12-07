-- 05.10 lab and imaging requests, 05.11 referrals, 05.12 certificates, 05.13 consultation summary.
-- Spec: docs/feature-specs/05.10-05.13-requests-referrals-certificates-summary.md
-- No new table: like diagnoses and medicines (group 8), these are part of a consultation's signed content.

-- ---------------------------------------------------------------------------
-- Checking content
-- ---------------------------------------------------------------------------
-- A yes/no field: true, false or missing (false); anything else is p_error.
create function private.json_bool(p_value jsonb, p_error text) returns boolean
language plpgsql immutable set search_path = '' as $$
begin
  if p_value is null or jsonb_typeof(p_value) = 'null' then return false; end if;
  if jsonb_typeof(p_value) <> 'boolean' then raise exception '%', p_error; end if;
  return (p_value #>> '{}')::boolean;
end $$;

-- A whole number between p_min and p_max, or null.
create function private.json_int(p_value jsonb, p_min integer, p_max integer, p_error text) returns integer
language plpgsql immutable set search_path = '' as $$
begin
  if p_value is null or jsonb_typeof(p_value) = 'null' then return null; end if;
  if jsonb_typeof(p_value) <> 'number' or (p_value #>> '{}')::numeric not between p_min and p_max
     or (p_value #>> '{}')::numeric <> trunc((p_value #>> '{}')::numeric) then
    raise exception '%', p_error;
  end if;
  return (p_value #>> '{}')::integer;
end $$;

-- One exam request (05.10).
create function private.exam_request_item(p_item jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  v_out jsonb;
begin
  if jsonb_typeof(p_item) <> 'object'
     or exists (select 1 from jsonb_object_keys(p_item) k where k not in ('category', 'test', 'urgent', 'note')) then
    raise exception 'INVALID_EXAM_REQUEST';
  end if;
  v_out := jsonb_build_object(
    'category', private.json_text(p_item -> 'category', 20, 'INVALID_EXAM_REQUEST'),
    'test', private.json_text(p_item -> 'test', 200, 'INVALID_EXAM_REQUEST'),
    'urgent', private.json_bool(p_item -> 'urgent', 'INVALID_EXAM_REQUEST'),
    'note', private.json_text(p_item -> 'note', 300, 'INVALID_EXAM_REQUEST'));
  if coalesce(v_out ->> 'category', '') not in ('lab', 'imaging') or char_length(coalesce(v_out ->> 'test', '')) < 2 then
    raise exception 'INVALID_EXAM_REQUEST';
  end if;
  return v_out;
end $$;

-- The referral (05.11), or null.
create function private.referral_item(p_item jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  v_out jsonb;
begin
  if p_item is null or jsonb_typeof(p_item) = 'null' then return null; end if;
  if jsonb_typeof(p_item) <> 'object'
     or exists (select 1 from jsonb_object_keys(p_item) k where k not in ('to', 'specialty', 'reason', 'urgent')) then
    raise exception 'INVALID_REFERRAL';
  end if;
  v_out := jsonb_build_object(
    'to', private.json_text(p_item -> 'to', 200, 'INVALID_REFERRAL'),
    'specialty', private.json_text(p_item -> 'specialty', 100, 'INVALID_REFERRAL'),
    'reason', private.json_text(p_item -> 'reason', 1000, 'INVALID_REFERRAL'),
    'urgent', private.json_bool(p_item -> 'urgent', 'INVALID_REFERRAL'));
  if char_length(coalesce(v_out ->> 'to', '')) < 2 or char_length(coalesce(v_out ->> 'reason', '')) < 2 then
    raise exception 'INVALID_REFERRAL';
  end if;
  return v_out;
end $$;

-- One certificate (05.12): sick leave (first day and days), fitness (purpose) or attendance.
create function private.certificate_item(p_item jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  v_kind text;
  v_start text;
  v_days integer;
  v_purpose text;
  v_ok boolean;
begin
  if jsonb_typeof(p_item) <> 'object'
     or exists (select 1 from jsonb_object_keys(p_item) k where k not in ('kind', 'start_on', 'days', 'purpose', 'remarks')) then
    raise exception 'INVALID_CERTIFICATE';
  end if;
  v_kind := private.json_text(p_item -> 'kind', 20, 'INVALID_CERTIFICATE');
  v_start := private.json_text(p_item -> 'start_on', 10, 'INVALID_CERTIFICATE');
  v_days := private.json_int(p_item -> 'days', 1, 365, 'INVALID_CERTIFICATE');
  v_purpose := private.json_text(p_item -> 'purpose', 200, 'INVALID_CERTIFICATE');
  if v_start is not null then
    if v_start !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'INVALID_CERTIFICATE'; end if;
    begin
      perform v_start::date;
    exception when others then
      raise exception 'INVALID_CERTIFICATE';
    end;
  end if;
  v_ok := case v_kind
      when 'sick_leave' then v_start is not null and v_days is not null and v_purpose is null
      when 'fitness' then v_purpose is not null and v_start is null and v_days is null
      when 'attendance' then v_start is null and v_days is null and v_purpose is null
      else false end;
  if not v_ok then raise exception 'INVALID_CERTIFICATE'; end if;
  return jsonb_build_object('kind', v_kind, 'start_on', v_start, 'days', v_days, 'purpose', v_purpose,
    'remarks', private.json_text(p_item -> 'remarks', 300, 'INVALID_CERTIFICATE'));
end $$;

-- A JSON list of at most p_max items (null or missing is empty); else p_error / TOO_MANY_ITEMS.
create function private.json_list(p_value jsonb, p_max integer, p_error text) returns jsonb
language plpgsql immutable set search_path = '' as $$
begin
  if p_value is null or jsonb_typeof(p_value) = 'null' then return '[]'::jsonb; end if;
  if jsonb_typeof(p_value) <> 'array' then raise exception '%', p_error; end if;
  if jsonb_array_length(p_value) > p_max then raise exception 'TOO_MANY_ITEMS'; end if;
  return p_value;
end $$;

-- The content of a note of this kind, cleaned (replaces group 8's version: adds requests, referral, certificates).
create or replace function private.note_content(p_content jsonb, p_kind text) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  v_key text;
  v_value text;
  v_out jsonb := '{}'::jsonb;
  v_limit integer;
  v_items jsonb;
begin
  if p_content is null or jsonb_typeof(p_content) <> 'object' then raise exception 'INVALID_REQUEST'; end if;
  if exists (select 1 from jsonb_object_keys(p_content) k
             where k not in ('complaint', 'history', 'examination', 'assessment', 'plan', 'diagnoses', 'prescriptions', 'advice',
                             'review_in_days', 'requests', 'referral', 'certificates')) then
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
    foreach v_key in array array['diagnoses', 'prescriptions', 'requests', 'certificates'] loop
      if jsonb_typeof(p_content -> v_key) = 'array' and jsonb_array_length(p_content -> v_key) > 0 then
        raise exception 'INVALID_REQUEST';
      end if;
    end loop;
    if nullif(btrim(p_content ->> 'advice'), '') is not null or jsonb_typeof(p_content -> 'review_in_days') = 'number'
       or jsonb_typeof(p_content -> 'referral') = 'object' then
      raise exception 'INVALID_REQUEST';
    end if;
    return v_out;
  end if;

  select coalesce(jsonb_agg(private.diagnosis_item(e.value) order by e.ordinality), '[]'::jsonb) into v_items
    from jsonb_array_elements(private.json_list(p_content -> 'diagnoses', 10, 'INVALID_DIAGNOSIS')) with ordinality e;
  v_out := v_out || jsonb_build_object('diagnoses', v_items);
  select coalesce(jsonb_agg(private.prescription_item(e.value) order by e.ordinality), '[]'::jsonb) into v_items
    from jsonb_array_elements(private.json_list(p_content -> 'prescriptions', 20, 'INVALID_PRESCRIPTION')) with ordinality e;
  v_out := v_out || jsonb_build_object('prescriptions', v_items);
  v_out := v_out || jsonb_build_object('advice', private.json_text(p_content -> 'advice', 1000, 'NOTE_TOO_LONG'),
    'review_in_days', private.json_int(p_content -> 'review_in_days', 1, 365, 'INVALID_REQUEST'));
  select coalesce(jsonb_agg(private.exam_request_item(e.value) order by e.ordinality), '[]'::jsonb) into v_items
    from jsonb_array_elements(private.json_list(p_content -> 'requests', 20, 'INVALID_EXAM_REQUEST')) with ordinality e;
  v_out := v_out || jsonb_build_object('requests', v_items, 'referral', private.referral_item(p_content -> 'referral'));
  select coalesce(jsonb_agg(private.certificate_item(e.value) order by e.ordinality), '[]'::jsonb) into v_items
    from jsonb_array_elements(private.json_list(p_content -> 'certificates', 3, 'INVALID_CERTIFICATE')) with ordinality e;
  return v_out || jsonb_build_object('certificates', v_items);
end $$;

-- Each part of a consultation needs its own permission (replaces group 8's version, which checked medicines only).
create or replace function private.check_prescriber(p_organization_id uuid, p_content jsonb) returns void
language plpgsql stable set search_path = '' as $$
begin
  if jsonb_array_length(coalesce(p_content -> 'prescriptions', '[]'::jsonb)) > 0 then
    perform private.require_permission(p_organization_id, 'prescription.create');
  end if;
  if jsonb_array_length(coalesce(p_content -> 'requests', '[]'::jsonb)) > 0 then
    perform private.require_permission(p_organization_id, 'lab.request');
  end if;
  if jsonb_typeof(p_content -> 'referral') = 'object' then
    perform private.require_permission(p_organization_id, 'referral.create');
  end if;
  if jsonb_array_length(coalesce(p_content -> 'certificates', '[]'::jsonb)) > 0 then
    perform private.require_permission(p_organization_id, 'certificate.issue');
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Printable documents of the latest signed version of a consultation
-- ---------------------------------------------------------------------------
-- p_document: summary, lab, imaging, referral, or certificate (p_index: which one, from 0).
create function public.get_note_document(p_organization_id uuid, p_note_id uuid, p_document text, p_index integer default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_note public.clinical_notes;
  v_content jsonb;
  v_signed public.clinical_note_versions;
  v_visit public.visits;
  v_patient public.patients;
  v_facility public.facilities;
  v_body jsonb;
  v_allergies jsonb;
  v_vitals jsonb;
begin
  perform private.require_user();
  perform private.require_clinical_reader(p_organization_id);
  if p_document is null or p_document not in ('summary', 'lab', 'imaging', 'referral', 'certificate') then
    raise exception 'INVALID_REQUEST';
  end if;
  select * into v_note from public.clinical_notes n where n.organization_id = p_organization_id and n.id = p_note_id;
  if not found or v_note.kind <> 'consultation' or v_note.current_version = 0 then raise exception 'NOT_FOUND'; end if;
  if not app.can_access_facility(p_organization_id, v_note.facility_id) then raise exception 'PERMISSION_DENIED'; end if;
  select * into v_signed from public.clinical_note_versions v where v.note_id = v_note.id and v.version = v_note.current_version;
  v_content := v_signed.content;
  select * into v_visit from public.visits v where v.id = v_note.visit_id;
  select * into v_patient from public.patients p where p.id = v_note.patient_id;
  select * into v_facility from public.facilities f where f.id = v_note.facility_id;

  v_allergies := coalesce((select jsonb_agg(jsonb_build_object('label', b.label, 'severity', b.severity, 'detail', b.detail)
                                            order by b.label)
                           from public.patient_background_items b
                           where b.organization_id = p_organization_id and b.patient_id = v_patient.id and b.kind = 'allergy'
                             and b.removed_at is null), '[]'::jsonb);
  v_vitals := coalesce((select jsonb_agg(jsonb_build_object('recorded_at', s.recorded_at,
                  'temperature', s.temperature_tenths / 10.0, 'pulse', s.pulse, 'respiratory_rate', s.respiratory_rate,
                  'systolic', s.systolic, 'diastolic', s.diastolic, 'spo2', s.spo2, 'weight', s.weight_tenths / 10.0,
                  'height', s.height_cm, 'glucose', s.glucose_tenths / 10.0, 'pain', s.pain) order by s.recorded_at)
                from public.vital_signs s where s.visit_id = v_visit.id and s.struck_at is null), '[]'::jsonb);

  v_body := case p_document
    when 'summary' then jsonb_build_object('content', v_content, 'allergies', v_allergies, 'vitals', v_vitals)
    when 'lab' then jsonb_build_object('requests', (select coalesce(jsonb_agg(r.value order by r.ordinality), '[]'::jsonb)
        from jsonb_array_elements(coalesce(v_content -> 'requests', '[]'::jsonb)) with ordinality r where r.value ->> 'category' = 'lab'),
      'complaint', v_content -> 'complaint', 'diagnoses', v_content -> 'diagnoses', 'allergies', v_allergies)
    when 'imaging' then jsonb_build_object('requests', (select coalesce(jsonb_agg(r.value order by r.ordinality), '[]'::jsonb)
        from jsonb_array_elements(coalesce(v_content -> 'requests', '[]'::jsonb)) with ordinality r where r.value ->> 'category' = 'imaging'),
      'complaint', v_content -> 'complaint', 'diagnoses', v_content -> 'diagnoses', 'allergies', v_allergies)
    when 'referral' then jsonb_build_object('referral', v_content -> 'referral', 'complaint', v_content -> 'complaint',
      'examination', v_content -> 'examination', 'assessment', v_content -> 'assessment', 'diagnoses', v_content -> 'diagnoses',
      'prescriptions', v_content -> 'prescriptions', 'allergies', v_allergies, 'vitals', v_vitals)
    else jsonb_build_object('certificate', case when p_index >= 0 then v_content -> 'certificates' -> p_index end)
  end;
  if (p_document in ('lab', 'imaging') and jsonb_array_length(v_body -> 'requests') = 0)
     or (p_document = 'referral' and jsonb_typeof(v_body -> 'referral') is distinct from 'object')
     or (p_document = 'certificate' and jsonb_typeof(v_body -> 'certificate') is distinct from 'object') then
    raise exception 'NO_DOCUMENT';
  end if;

  perform private.note_audit(v_note, 'patient.document_print',
    jsonb_build_object('document', p_document, 'version', v_signed.version));
  return jsonb_build_object(
    'document', p_document, 'note_id', v_note.id, 'visit_id', v_note.visit_id, 'version', v_signed.version,
    'signed_at', v_signed.signed_at,
    'clinic', jsonb_build_object('name', (select o.name from public.organizations o where o.id = p_organization_id)),
    'site', jsonb_build_object('name', v_facility.name, 'address', v_facility.address, 'phone', v_facility.phone,
      'timezone', v_facility.timezone),
    'doctor', (select jsonb_build_object('name', pr.full_name, 'job_title', m.job_title, 'reg_no', m.professional_reg_no)
               from public.profiles pr
               left join public.memberships m on m.organization_id = p_organization_id and m.user_id = pr.id
               where pr.id = v_signed.signed_by),
    'patient', jsonb_build_object('id', v_patient.id, 'patient_number', v_patient.patient_number, 'family_name', v_patient.family_name,
      'given_names', v_patient.given_names, 'sex', v_patient.sex, 'date_of_birth', v_patient.date_of_birth,
      'dob_is_estimated', v_patient.dob_is_estimated),
    'visit', jsonb_build_object('ticket_number', v_visit.ticket_number, 'visit_type', v_visit.visit_type,
      'checked_in_at', v_visit.checked_in_at)) || v_body;
end $$;

revoke execute on function public.get_note_document from public, anon;
grant execute on function public.get_note_document to authenticated;
revoke execute on function private.json_bool, private.json_int, private.exam_request_item, private.referral_item,
  private.certificate_item, private.json_list from public;
