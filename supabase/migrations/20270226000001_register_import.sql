-- 02.12 Paper register import, phase 1 (docs/feature-specs/02.12-register-import.md).
-- 1. The old register number, book and page on the patient; where a record came from (source, who, when).
-- 2. register_imports: one row per import (book, page, first visit, history summary, key diagnoses, the decision).
-- 3. One import service: private.import_check (required fields), private.import_matches (likely duplicates),
--    check_patient_import (before saving) and import_patient (saves). Used by every import route.
-- 4. Photos of register pages: patient documents of category register_page, with book and page. Same private storage
--    and rules as other documents: reception adds, nurses and doctors view, every viewing logged.
-- 5. The register number in the patient search, the duplicate check while registering and "Possible duplicates".
-- 6. Imported history: read by nurses and doctors (logged); key diagnoses waiting for a chronic follow-up.

-- ===========================================================================
-- 1. Patients
-- ===========================================================================
alter table public.patients
  add column legacy_register_number text check (char_length(legacy_register_number) between 1 and 40),
  add column register_book text check (char_length(register_book) between 1 and 60),
  add column register_page text check (char_length(register_page) between 1 and 20),
  -- Upper case without spaces, dots, slashes or dashes: "12/ 345" and "12-345" are the same number.
  add column legacy_register_key text generated always as
    (nullif(upper(regexp_replace(legacy_register_number, '[\s./-]', '', 'g')), '')) stored,
  add column source text not null default 'qlinicpal' check (source in ('qlinicpal', 'register')),
  add column imported_by uuid references public.profiles (id),
  add column imported_at timestamptz,
  add constraint patients_imported check ((imported_at is null) = (imported_by is null)
                                          and (source = 'qlinicpal' or imported_at is not null));
create index patients_org_register on public.patients (organization_id, legacy_register_key)
  where legacy_register_key is not null;

-- ===========================================================================
-- 2. Imports
-- ===========================================================================
create table public.register_imports (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  patient_id uuid not null,
  facility_id uuid not null,
  source text not null default 'register' check (source in ('register')),
  legacy_register_number text check (char_length(legacy_register_number) between 1 and 40),
  register_book text check (char_length(register_book) between 1 and 60),
  register_page text check (char_length(register_page) between 1 and 20),
  first_visit_on date check (first_visit_on between date '1900-01-01' and date '2200-01-01'),
  first_visit_approximate boolean not null default false,
  history_summary text check (char_length(history_summary) between 1 and 2000),
  -- Codes of the chronic follow-up list (chronic_enrolments.programme), without "other".
  key_diagnoses text[] not null default '{}' check (cardinality(key_diagnoses) <= 6 and key_diagnoses <@
    array['hypertension', 'diabetes', 'sickle_cell', 'hiv', 'asthma', 'epilepsy']::text[]),
  -- created: a new record; created_anyway: new although likely matches were shown; linked: added to an existing one.
  decision text not null check (decision in ('created', 'created_anyway', 'linked')),
  override_reason text check (char_length(override_reason) between 3 and 300),
  imported_by uuid not null references public.profiles (id),
  imported_at timestamptz not null default now(),
  updated_by uuid references public.profiles (id),
  updated_at timestamptz,
  row_version integer not null default 1,
  unique (organization_id, id),
  foreign key (organization_id, patient_id) references public.patients (organization_id, id),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  check ((decision = 'created_anyway') = (override_reason is not null)),
  check (first_visit_on is not null or not first_visit_approximate)
);
create index register_imports_patient on public.register_imports (organization_id, patient_id);
alter table public.register_imports enable row level security;
revoke all on public.register_imports from anon, authenticated;

-- A merged patient's imports move to the kept record, which also takes the register number if it has none.
create function private.move_merged_imports() returns trigger
language plpgsql set search_path = '' as $$
begin
  update public.register_imports r set patient_id = new.merged_into_patient_id, row_version = r.row_version + 1
    where r.organization_id = new.organization_id and r.patient_id = new.id;
  update public.patients k set legacy_register_number = new.legacy_register_number, register_book = new.register_book,
      register_page = new.register_page
    where k.organization_id = new.organization_id and k.id = new.merged_into_patient_id
      and k.legacy_register_number is null and new.legacy_register_number is not null;
  return new;
end $$;
create trigger patients_move_imports after update of status on public.patients
  for each row when (new.status = 'merged' and old.status is distinct from 'merged')
  execute function private.move_merged_imports();

-- ===========================================================================
-- 3. The import service
-- ===========================================================================
-- The record to import, cleaned. Keys: family_name, given_names, sex, date_of_birth, estimated_age_years, phone,
-- legacy_register_number, register_book, register_page, first_visit_on, first_visit_approximate, history_summary,
-- key_diagnoses. Required: name, sex, date of birth or age, and a phone or an old register number.
create function private.import_check(p jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  v_clean jsonb;
  v_family text := nullif(regexp_replace(btrim(coalesce(p ->> 'family_name', '')), '\s+', ' ', 'g'), '');
  v_given text := nullif(regexp_replace(btrim(coalesce(p ->> 'given_names', '')), '\s+', ' ', 'g'), '');
  v_number text := nullif(btrim(coalesce(p ->> 'legacy_register_number', '')), '');
  v_phone text := nullif(btrim(coalesce(p ->> 'phone', '')), '');
  v_diag text[];
begin
  if p is null or jsonb_typeof(p) <> 'object' then raise exception 'INVALID_REQUEST'; end if;
  if v_family is null or v_given is null or char_length(v_family) > 100 or char_length(v_given) > 150 then
    raise exception 'INVALID_NAME';
  end if;
  if coalesce(p ->> 'sex', '') not in ('female', 'male', 'other') then raise exception 'SEX_REQUIRED'; end if;
  if (p ->> 'date_of_birth') is null and (p ->> 'estimated_age_years') is null then raise exception 'DOB_OR_AGE_REQUIRED'; end if;
  if (p ->> 'date_of_birth') is not null and (p ->> 'estimated_age_years') is not null then raise exception 'DOB_OR_AGE'; end if;
  if v_phone is null and v_number is null then raise exception 'PHONE_OR_REGISTER_REQUIRED'; end if;
  if v_phone is not null and v_phone !~ '^\+[1-9][0-9]{7,14}$' then raise exception 'INVALID_PHONE'; end if;
  if char_length(v_number) > 40 or char_length(btrim(p ->> 'register_book')) > 60
     or char_length(btrim(p ->> 'register_page')) > 20 then
    raise exception 'INVALID_REGISTER';
  end if;
  if char_length(btrim(p ->> 'history_summary')) > 2000 then raise exception 'INVALID_REQUEST'; end if;
  if (p -> 'key_diagnoses') is not null and jsonb_typeof(p -> 'key_diagnoses') not in ('array', 'null') then
    raise exception 'INVALID_DIAGNOSIS';
  end if;
  select coalesce(array_agg(distinct x), '{}') into v_diag from jsonb_array_elements_text(coalesce(nullif(p -> 'key_diagnoses', 'null'::jsonb), '[]')) x;
  if cardinality(v_diag) > 6 or not v_diag <@ array['hypertension', 'diabetes', 'sickle_cell', 'hiv', 'asthma', 'epilepsy']::text[] then
    raise exception 'INVALID_DIAGNOSIS';
  end if;
  begin
    v_clean := jsonb_build_object(
      'family_name', v_family, 'given_names', v_given, 'sex', p ->> 'sex',
      'date_of_birth', (p ->> 'date_of_birth')::date, 'estimated_age_years', (p ->> 'estimated_age_years')::int,
      'phone', v_phone, 'legacy_register_number', v_number,
      'register_book', nullif(btrim(coalesce(p ->> 'register_book', '')), ''),
      'register_page', nullif(btrim(coalesce(p ->> 'register_page', '')), ''),
      'first_visit_on', (p ->> 'first_visit_on')::date,
      'first_visit_approximate', coalesce((p ->> 'first_visit_approximate')::boolean, false) and (p ->> 'first_visit_on') is not null,
      'history_summary', nullif(btrim(coalesce(p ->> 'history_summary', '')), ''),
      'key_diagnoses', to_jsonb(v_diag));
  exception when invalid_datetime_format or datetime_field_overflow or invalid_text_representation then
    raise exception 'INVALID_REQUEST';
  end;
  if (v_clean ->> 'first_visit_on')::date > current_date then raise exception 'INVALID_REQUEST'; end if;
  return v_clean;
end $$;

-- Likely matches of a cleaned record (at most 5): the same name with a close birth year, the same phone, or the
-- same old register number. Each comes with its reasons.
create function private.import_matches(p_organization_id uuid, p jsonb) returns jsonb
language sql stable set search_path = '' as $$
  with wanted as (
    select private.normalize_name((p ->> 'family_name') || ' ' || (p ->> 'given_names')) as name,
           coalesce(extract(year from (p ->> 'date_of_birth')::date)::int,
                    extract(year from current_date)::int - (p ->> 'estimated_age_years')::int) as year,
           (p ->> 'estimated_age_years') is not null as estimated,
           p ->> 'phone' as phone,
           nullif(upper(regexp_replace(coalesce(p ->> 'legacy_register_number', ''), '[\s./-]', '', 'g')), '') as reg
  ), found as (
    select pt.*,
      array_remove(array[
        case when pt.search_name = w.name and char_length(w.name) > 2
                  and (pt.date_of_birth is null
                       or abs(extract(year from pt.date_of_birth)::int - w.year)
                          <= case when w.estimated or pt.dob_is_estimated then 2 else 0 end)
             then 'name' end,
        case when w.phone is not null and w.phone in (pt.phone_primary, pt.phone_secondary) then 'phone' end,
        case when w.reg is not null and pt.legacy_register_key = w.reg then 'register' end], null) as reasons
    from public.patients pt, wanted w
    where pt.organization_id = p_organization_id and pt.status <> 'merged'
      and (pt.search_name = w.name
           or (w.phone is not null and w.phone in (pt.phone_primary, pt.phone_secondary))
           or (w.reg is not null and pt.legacy_register_key = w.reg))
  )
  select coalesce(jsonb_agg(jsonb_build_object('patient_id', f.id, 'patient_number', f.patient_number,
           'family_name', f.family_name, 'given_names', f.given_names, 'sex', f.sex, 'date_of_birth', f.date_of_birth,
           'dob_is_estimated', f.dob_is_estimated, 'phone', f.phone_primary,
           'legacy_register_number', f.legacy_register_number, 'register_book', f.register_book, 'reasons', to_jsonb(f.reasons))
         order by cardinality(f.reasons) desc, f.created_at desc), '[]'::jsonb)
  from (select * from found where cardinality(reasons) > 0 order by cardinality(reasons) desc, created_at desc limit 5) f;
$$;

-- Before saving: the checks and the likely matches. Saves nothing, not audited.
create function public.check_patient_import(p_organization_id uuid, p_record jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_clean jsonb;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'patient.create');
  perform private.require_permission(p_organization_id, 'patient.read');
  v_clean := private.import_check(p_record);
  return jsonb_build_object('matches', private.import_matches(p_organization_id, v_clean));
end $$;

-- Save an import. p_decision: 'create' (a new record; with likely matches only with p_reason, "Create new anyway") or
-- 'use_existing' (p_patient_id: the book link and history are added to that record).
create function public.import_patient(p_organization_id uuid, p_facility_id uuid, p_record jsonb, p_decision text,
  p_patient_id uuid, p_reason text, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id, 'record', p_record,
                       'decision', p_decision, 'patient', p_patient_id, 'reason', p_reason);
  v_existing jsonb;
  v_clean jsonb;
  v_matches jsonb;
  v_reason text := nullif(regexp_replace(btrim(coalesce(p_reason, '')), '\s+', ' ', 'g'), '');
  v_patient public.patients;
  v_created jsonb;
  v_decision text;
  v_import public.register_imports;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('import_patient', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'patient.create');
  perform private.require_permission(p_organization_id, 'patient.read');
  perform private.require_site_member(p_organization_id, p_facility_id);
  v_clean := private.import_check(p_record);
  if p_decision is null or p_decision not in ('create', 'use_existing') then raise exception 'INVALID_REQUEST'; end if;

  if p_decision = 'use_existing' then
    select * into v_patient from public.patients p
      where p.organization_id = p_organization_id and p.id = p_patient_id for update;
    if not found then raise exception 'NOT_FOUND'; end if;
    if v_patient.status = 'merged' then raise exception 'PATIENT_MERGED'; end if;
    v_decision := 'linked';
    -- The record keeps its own number if it has one; the import row keeps what the book says.
    if v_patient.legacy_register_number is null and v_clean ->> 'legacy_register_number' is not null then
      update public.patients p set legacy_register_number = v_clean ->> 'legacy_register_number',
          register_book = v_clean ->> 'register_book', register_page = v_clean ->> 'register_page',
          updated_at = now(), updated_by = v_user, row_version = p.row_version + 1
        where p.id = v_patient.id returning * into v_patient;
    end if;
  else
    v_matches := private.import_matches(p_organization_id, v_clean);
    if jsonb_array_length(v_matches) > 0 and v_reason is null then raise exception 'POSSIBLE_DUPLICATE'; end if;
    if v_reason is not null and char_length(v_reason) not between 3 and 300 then raise exception 'REASON_REQUIRED'; end if;
    v_decision := case when jsonb_array_length(v_matches) > 0 then 'created_anyway' else 'created' end;
    if v_decision = 'created' then v_reason := null; end if;
    v_created := public.register_patient(p_organization_id, p_facility_id, v_clean ->> 'family_name',
      v_clean ->> 'given_names', v_clean ->> 'sex', (v_clean ->> 'date_of_birth')::date,
      (v_clean ->> 'estimated_age_years')::int, v_clean ->> 'phone', null, null, null, null, null, '[]'::jsonb,
      p_idempotency_key || ':patient');
    update public.patients p set source = 'register', imported_by = v_user, imported_at = now(),
        legacy_register_number = v_clean ->> 'legacy_register_number', register_book = v_clean ->> 'register_book',
        register_page = v_clean ->> 'register_page'
      where p.organization_id = p_organization_id and p.id = (v_created ->> 'patient_id')::uuid
      returning * into v_patient;
  end if;

  insert into public.register_imports (organization_id, patient_id, facility_id, legacy_register_number, register_book,
      register_page, first_visit_on, first_visit_approximate, history_summary, key_diagnoses, decision, override_reason,
      imported_by)
    values (p_organization_id, v_patient.id, p_facility_id, v_clean ->> 'legacy_register_number', v_clean ->> 'register_book',
      v_clean ->> 'register_page', (v_clean ->> 'first_visit_on')::date, (v_clean ->> 'first_visit_approximate')::boolean,
      v_clean ->> 'history_summary', array(select jsonb_array_elements_text(v_clean -> 'key_diagnoses')),
      v_decision, case when v_decision = 'created_anyway' then v_reason end, v_user)
    returning * into v_import;
  -- No history or diagnoses in the audit trail: what was imported, from where, and the decision.
  perform private.write_audit(p_organization_id, p_facility_id, 'patient.import', 'patient', v_patient.id,
    jsonb_build_object('patient_number', v_patient.patient_number, 'source', 'register', 'import_id', v_import.id,
      'decision', v_decision, 'book', v_import.register_book, 'page', v_import.register_page,
      'has_history', v_import.history_summary is not null, 'diagnosis_count', cardinality(v_import.key_diagnoses),
      'matches', coalesce(jsonb_array_length(v_matches), 0)));
  v_response := jsonb_build_object('patient_id', v_patient.id, 'patient_number', v_patient.patient_number,
    'import_id', v_import.id, 'decision', v_decision);
  perform private.idempotency_store('import_patient', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Change the register number, book or page of a record (patient.update). Audited.
create function public.set_patient_register(p_organization_id uuid, p_patient_id uuid, p_row_version integer,
  p_number text, p_book text, p_page text, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'patient', p_patient_id, 'version', p_row_version,
                       'number', p_number, 'book', p_book, 'page', p_page);
  v_existing jsonb;
  v_patient public.patients;
  v_number text := nullif(btrim(coalesce(p_number, '')), '');
  v_book text := nullif(btrim(coalesce(p_book, '')), '');
  v_page text := nullif(btrim(coalesce(p_page, '')), '');
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('set_patient_register', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'patient.update');
  select * into v_patient from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_patient.status = 'merged' then raise exception 'PATIENT_MERGED'; end if;
  if v_patient.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if char_length(v_number) > 40 or char_length(v_book) > 60 or char_length(v_page) > 20 then raise exception 'INVALID_REGISTER'; end if;
  update public.patients p set legacy_register_number = v_number, register_book = v_book, register_page = v_page,
      updated_at = now(), updated_by = v_user, row_version = p.row_version + 1
    where p.id = v_patient.id returning * into v_patient;
  perform private.write_audit(p_organization_id, v_patient.registered_facility_id, 'patient.register_edit', 'patient',
    v_patient.id, jsonb_build_object('patient_number', v_patient.patient_number, 'book', v_book, 'page', v_page,
      'has_number', v_number is not null));
  v_response := jsonb_build_object('row_version', v_patient.row_version, 'legacy_register_number', v_number,
    'register_book', v_book, 'register_page', v_page);
  perform private.idempotency_store('set_patient_register', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Change an import's first visit, history or key diagnoses (nurses and doctors, who can read them). Audited without the
-- text.
create function public.update_register_import(p_organization_id uuid, p_import_id uuid, p_row_version integer,
  p_first_visit_on date, p_first_visit_approximate boolean, p_history_summary text, p_key_diagnoses text[],
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'import', p_import_id, 'version', p_row_version,
                       'first', p_first_visit_on, 'approx', p_first_visit_approximate, 'history', p_history_summary,
                       'diagnoses', p_key_diagnoses);
  v_existing jsonb;
  v_import public.register_imports;
  v_history text := nullif(btrim(coalesce(p_history_summary, '')), '');
  v_diag text[] := coalesce((select array_agg(distinct x) from unnest(p_key_diagnoses) x), '{}');
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('update_register_import', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_clinical_reader(p_organization_id);
  if char_length(v_history) > 2000 or p_first_visit_on > current_date then raise exception 'INVALID_REQUEST'; end if;
  if cardinality(v_diag) > 6 or not v_diag <@ array['hypertension', 'diabetes', 'sickle_cell', 'hiv', 'asthma', 'epilepsy']::text[] then
    raise exception 'INVALID_DIAGNOSIS';
  end if;
  select * into v_import from public.register_imports r
    where r.organization_id = p_organization_id and r.id = p_import_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_import.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  update public.register_imports r set first_visit_on = p_first_visit_on,
      first_visit_approximate = coalesce(p_first_visit_approximate, false) and p_first_visit_on is not null,
      history_summary = v_history, key_diagnoses = v_diag, updated_by = v_user, updated_at = now(),
      row_version = r.row_version + 1
    where r.id = v_import.id returning * into v_import;
  perform private.write_audit(p_organization_id, v_import.facility_id, 'patient.import_edit', 'patient', v_import.patient_id,
    jsonb_build_object('import_id', v_import.id, 'patient_number',
      (select p.patient_number from public.patients p where p.id = v_import.patient_id),
      'has_history', v_history is not null, 'diagnosis_count', cardinality(v_diag)));
  v_response := private.register_import_json(v_import, true);
  perform private.idempotency_store('update_register_import', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ===========================================================================
-- 4. Register page photos
-- ===========================================================================
alter table public.patient_documents drop constraint patient_documents_category_check;
alter table public.patient_documents add constraint patient_documents_category_check check (category in
  ('identity', 'insurance_card', 'referral', 'external_result', 'imaging', 'consent', 'prescription', 'other', 'register_page'));
alter table public.patient_documents
  add column register_book text check (char_length(register_book) between 1 and 60),
  add column register_page text check (char_length(register_page) between 1 and 20),
  add constraint patient_documents_register check (category = 'register_page' or (register_book is null and register_page is null));

-- Replaced from 20261215000001: with the book and page of register pages.
create or replace function private.document_json(d public.patient_documents) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', d.id, 'category', d.category, 'title', d.title, 'mime_type', d.mime_type,
    'size_bytes', d.size_bytes, 'uploaded_at', d.uploaded_at,
    'uploaded_by', (select pr.full_name from public.profiles pr where pr.id = d.uploaded_by),
    'register_book', d.register_book, 'register_page', d.register_page);
$$;

-- Record a photo of a register page the browser has just uploaded (same checks as add_patient_document; images only).
create function public.add_register_page(p_organization_id uuid, p_patient_id uuid, p_document_id uuid, p_book text,
  p_page text, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'patient', p_patient_id, 'document', p_document_id,
                       'book', p_book, 'page', p_page);
  v_existing jsonb;
  v_patient public.patients;
  v_object record;
  v_book text := nullif(btrim(coalesce(p_book, '')), '');
  v_page text := nullif(btrim(coalesce(p_page, '')), '');
  v_document public.patient_documents;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('add_register_page', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'patient.documents.upload');
  select * into v_patient from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_patient.status = 'merged' then raise exception 'PATIENT_MERGED'; end if;
  if char_length(v_book) > 60 or char_length(v_page) > 20 then raise exception 'INVALID_REGISTER'; end if;
  select o.name, o.metadata ->> 'mimetype' as mime, (o.metadata ->> 'size')::bigint as size
    into v_object
    from storage.objects o
    where o.bucket_id = 'clinic-files'
      and o.name like 'org/' || p_organization_id || '/patients/' || p_patient_id || '/' || p_document_id || '.%'
    limit 1;
  if not found then raise exception 'FILE_NOT_FOUND'; end if;
  if v_object.mime is null or v_object.mime not in ('image/jpeg', 'image/png', 'image/webp') then raise exception 'INVALID_FILE'; end if;
  if coalesce(v_object.size, 0) not between 1 and 10485760 then raise exception 'INVALID_FILE'; end if;
  if exists (select 1 from public.patient_documents d where d.id = p_document_id) then raise exception 'ALREADY_EXISTS'; end if;
  insert into public.patient_documents (id, organization_id, patient_id, storage_path, category, title, mime_type,
      size_bytes, uploaded_by, register_book, register_page)
    values (p_document_id, p_organization_id, p_patient_id, v_object.name, 'register_page',
      left(concat_ws(' · ', 'Register', v_book, v_page), 150), v_object.mime, v_object.size, v_user, v_book, v_page)
    returning * into v_document;
  perform private.write_audit(p_organization_id, v_patient.registered_facility_id, 'patient.document_add', 'patient_document',
    p_document_id, jsonb_build_object('patient_number', v_patient.patient_number, 'category', 'register_page',
      'book', v_book, 'page', v_page));
  v_response := private.document_json(v_document);
  perform private.idempotency_store('add_register_page', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ===========================================================================
-- 5. Search and duplicates with the register number
-- ===========================================================================
create or replace function public.search_patients(
  p_organization_id uuid,
  p_query text default null,
  p_sex text default null,
  p_facility_id uuid default null,
  p_age_min integer default null,
  p_age_max integer default null,
  p_sort text default 'recent',
  p_limit integer default 25,
  p_offset integer default 0
) returns table (patient_id uuid, patient_number text, family_name text, given_names text, sex text,
                 date_of_birth date, dob_is_estimated boolean, phone_primary text, city text,
                 registered_facility_id uuid, created_at timestamptz, match text, total_count bigint)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_query text := nullif(btrim(coalesce(p_query, '')), '');
  v_words text[];
  v_patterns text[];
  v_digits text;
  v_number_suffix text;
  v_number text;
  v_document text;
  v_register text;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'patient.read');

  if char_length(coalesce(v_query, '')) > 100
     or (p_sex is not null and p_sex not in ('female', 'male', 'other', 'unknown'))
     or p_age_min < 0 or p_age_max > 130 or p_age_min > p_age_max
     or p_sort not in ('recent', 'name')
     or p_limit not between 1 and 100 or p_offset not between 0 and 100000 then
    raise exception 'INVALID_REQUEST';
  end if;

  if v_query is not null then
    -- Name: every word must appear in the name, in any order. LIKE wildcards in the input are escaped.
    v_words := array_remove(string_to_array(private.normalize_name(v_query), ' '), '');
    select coalesce(array_agg('%' || replace(replace(replace(w, '\', '\\'), '%', '\%'), '_', '\_') || '%'), '{}')
      into v_patterns from unnest(v_words) as w;
    v_digits := regexp_replace(v_query, '\D', '', 'g');
    -- A short number on its own ("123", "000123") is the number part of a patient number on any site.
    if v_query ~ '^[0-9]{1,6}$' then v_number_suffix := '-' || lpad(v_query, 6, '0'); end if;
    -- A full number may be typed without the zeros: "esp-123" is ESP-000123.
    v_number := upper(regexp_replace(v_query, '^([A-Za-z0-9]{2,6})-0*([0-9]{1,6})$', '\1-'));
    if v_number <> upper(v_query) then
      v_number := v_number || lpad(substring(v_query from '([0-9]{1,6})$'), 6, '0');
    end if;
    v_document := upper(regexp_replace(v_query, '[\s.-]', '', 'g'));
    -- Register import (02.12): the old paper register number, written without spaces, dots, slashes or dashes.
    v_register := upper(regexp_replace(v_query, '[\s./-]', '', 'g'));
  end if;

  return query
    with found as (
      select p.*,
        (case
           when v_query is null then null
           when p.patient_number = v_number or right(p.patient_number, 7) = v_number_suffix then 'number'
           when exists (select 1 from public.patient_identifiers i
                        where i.organization_id = p_organization_id and i.patient_id = p.id
                          and i.normalized_value = v_document) then 'document'
           when p.legacy_register_key is not null and p.legacy_register_key = v_register then 'register'
           when char_length(v_digits) >= 6 and char_length(v_digits) = char_length(regexp_replace(v_query, '[\s+().-]', '', 'g'))
                and (p.phone_primary like '%' || v_digits || '%' or p.phone_secondary like '%' || v_digits || '%') then 'phone'
           when cardinality(v_patterns) > 0 and p.search_name like all (v_patterns) then 'name'
         end) as m
      from public.patients p
      where p.organization_id = p_organization_id
        and p.status <> 'merged'
        and (p_sex is null or p.sex = p_sex)
        and (p_facility_id is null or p.registered_facility_id = p_facility_id)
        and (p_age_min is null or p.date_of_birth <= current_date - make_interval(years => p_age_min))
        and (p_age_max is null or p.date_of_birth > current_date - make_interval(years => p_age_max + 1))
    )
    select f.id, f.patient_number, f.family_name, f.given_names, f.sex, f.date_of_birth, f.dob_is_estimated,
           f.phone_primary, f.city, f.registered_facility_id, f.created_at, f.m, count(*) over ()
    from found f
    where v_query is null or f.m is not null
    order by (case f.m when 'number' then 0 when 'document' then 0 when 'register' then 0 when 'phone' then 1 else 2 end),
             (case when p_sort = 'name' then f.search_name end),
             f.created_at desc, f.id
    limit p_limit offset p_offset;
end $$;

-- Replaced from 20261210000001: also the same old register number (reason "register").
drop function public.find_similar_patients(uuid, text, text, date, text, jsonb);
create function public.find_similar_patients(
  p_organization_id uuid, p_family_name text, p_given_names text, p_date_of_birth date,
  p_phone text, p_identifiers jsonb default '[]'::jsonb, p_legacy_register_number text default null
) returns table (patient_id uuid, patient_number text, family_name text, given_names text, sex text,
                 date_of_birth date, dob_is_estimated boolean, phone_primary text, reason text)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_name text := private.normalize_name(coalesce(p_family_name, '') || ' ' || coalesce(p_given_names, ''));
  v_reg text := nullif(upper(regexp_replace(coalesce(p_legacy_register_number, ''), '[\s./-]', '', 'g')), '');
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'patient.read');
  return query
    select p.id, p.patient_number, p.family_name, p.given_names, p.sex, p.date_of_birth, p.dob_is_estimated,
           p.phone_primary,
           (case
              when exists (select 1 from public.patient_identifiers i
                           cross join lateral jsonb_to_recordset(coalesce(p_identifiers, '[]'::jsonb)) as w(type text, value text)
                           where i.patient_id = p.id and i.type = w.type and i.type <> 'other'
                             and i.normalized_value = upper(regexp_replace(w.value, '[\s.-]', '', 'g')))
                then 'identifier'
              when v_reg is not null and p.legacy_register_key = v_reg then 'register'
              when p_phone is not null and (p.phone_primary = p_phone or p.phone_secondary = p_phone) then 'phone'
              else 'name' end)
    from public.patients p
    where p.organization_id = p_organization_id and p.status <> 'merged'
      and (
        (p.search_name = v_name and char_length(v_name) > 2
           and (p_date_of_birth is null or p.date_of_birth is null
                or extract(year from p.date_of_birth) = extract(year from p_date_of_birth)))
        or (p_phone is not null and (p.phone_primary = p_phone or p.phone_secondary = p_phone))
        or (v_reg is not null and p.legacy_register_key = v_reg)
        or exists (select 1 from public.patient_identifiers i
                   cross join lateral jsonb_to_recordset(coalesce(p_identifiers, '[]'::jsonb)) as w(type text, value text)
                   where i.patient_id = p.id and i.type = w.type and i.type <> 'other'
                     and i.normalized_value = upper(regexp_replace(w.value, '[\s.-]', '', 'g')))
      )
    order by p.created_at desc
    limit 5;
end $$;

-- Replaced from 20261215000001: also the same old register number (reason "register").
create or replace function public.list_possible_duplicates(p_organization_id uuid, p_limit integer default 50)
returns table (patient_a uuid, patient_b uuid, reason text,
               a_number text, a_family_name text, a_given_names text, a_sex text, a_date_of_birth date, a_dob_is_estimated boolean, a_phone text,
               b_number text, b_family_name text, b_given_names text, b_sex text, b_date_of_birth date, b_dob_is_estimated boolean, b_phone text)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'patient.merge');
  if p_limit not between 1 and 200 then raise exception 'INVALID_REQUEST'; end if;
  return query
    select a.id, b.id,
           (case when a.search_name = b.search_name then 'name'
                 when a.legacy_register_key = b.legacy_register_key then 'register' else 'phone' end),
           a.patient_number, a.family_name, a.given_names, a.sex, a.date_of_birth, a.dob_is_estimated, a.phone_primary,
           b.patient_number, b.family_name, b.given_names, b.sex, b.date_of_birth, b.dob_is_estimated, b.phone_primary
    from public.patients a
    join public.patients b on b.organization_id = a.organization_id and a.id < b.id and b.status <> 'merged'
      and ((a.search_name = b.search_name
            and (a.date_of_birth is null or b.date_of_birth is null
                 or extract(year from a.date_of_birth) = extract(year from b.date_of_birth)))
           or (a.legacy_register_key is not null and a.legacy_register_key = b.legacy_register_key)
           or (a.phone_primary is not null and a.phone_primary in (b.phone_primary, b.phone_secondary))
           or (a.phone_secondary is not null and a.phone_secondary in (b.phone_primary, b.phone_secondary)))
    where a.organization_id = p_organization_id and a.status <> 'merged'
      and not exists (select 1 from public.patient_duplicate_dismissals x
                      where x.organization_id = p_organization_id and x.patient_a = a.id and x.patient_b = b.id)
    order by greatest(a.created_at, b.created_at) desc
    limit p_limit;
end $$;

-- ===========================================================================
-- 6. Reading the register information
-- ===========================================================================
create function private.register_import_json(r public.register_imports, p_with_history boolean) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', r.id, 'facility_id', r.facility_id, 'legacy_register_number', r.legacy_register_number,
    'register_book', r.register_book, 'register_page', r.register_page, 'decision', r.decision,
    'imported_at', r.imported_at, 'imported_by', (select pr.full_name from public.profiles pr where pr.id = r.imported_by),
    'row_version', r.row_version)
  || case when p_with_history then jsonb_build_object('first_visit_on', r.first_visit_on,
       'first_visit_approximate', r.first_visit_approximate, 'history_summary', r.history_summary,
       'key_diagnoses', to_jsonb(r.key_diagnoses), 'override_reason', r.override_reason,
       'updated_at', r.updated_at, 'updated_by', (select pr.full_name from public.profiles pr where pr.id = r.updated_by))
     else '{}'::jsonb end;
$$;

-- The register part of a record: number, book, page, where the record came from, how many page photos, and the imports.
-- The history and key diagnoses only for nurses and doctors; showing them is logged.
create function public.get_register_info(p_organization_id uuid, p_patient_id uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_patient public.patients;
  v_clinical boolean;
  v_imports jsonb;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'patient.read');
  select * into v_patient from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  v_clinical := app.has_permission(p_organization_id, 'clinical.read') and app.has_permission(p_organization_id, 'clinical.write');
  select coalesce(jsonb_agg(private.register_import_json(r, v_clinical) order by r.imported_at), '[]'::jsonb) into v_imports
    from public.register_imports r where r.organization_id = p_organization_id and r.patient_id = p_patient_id;
  if v_clinical and jsonb_array_length(v_imports) > 0 then
    perform private.write_audit(p_organization_id, v_patient.registered_facility_id, 'patient.import_open', 'patient',
      v_patient.id, jsonb_build_object('patient_number', v_patient.patient_number));
  end if;
  return jsonb_build_object('row_version', v_patient.row_version, 'legacy_register_number', v_patient.legacy_register_number,
    'register_book', v_patient.register_book, 'register_page', v_patient.register_page, 'source', v_patient.source,
    'imported_at', v_patient.imported_at,
    'imported_by', (select pr.full_name from public.profiles pr where pr.id = v_patient.imported_by),
    'page_count', (select count(*) from public.patient_documents d where d.organization_id = p_organization_id
                     and d.patient_id = p_patient_id and d.category = 'register_page' and d.removed_at is null),
    'with_history', v_clinical, 'imports', v_imports);
end $$;

-- Key diagnoses from the register still waiting for a chronic follow-up (nurses and doctors): no open follow-up of
-- that programme. One patient, or the sites the person works at. At most 200.
create function public.list_register_diagnoses(p_organization_id uuid, p_patient_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_user();
  perform private.require_clinical_reader(p_organization_id);
  return coalesce((
    select jsonb_agg(x.j order by x.imported_at desc) from (
      select distinct on (r.patient_id, d.programme) r.imported_at,
             jsonb_build_object('patient_id', p.id, 'patient_number', p.patient_number, 'family_name', p.family_name,
               'given_names', p.given_names, 'programme', d.programme, 'import_id', r.id, 'imported_at', r.imported_at) as j
      from public.register_imports r
      cross join lateral unnest(r.key_diagnoses) as d(programme)
      join public.patients p on p.organization_id = r.organization_id and p.id = r.patient_id and p.status = 'active'
      where r.organization_id = p_organization_id
        and (p_patient_id is null or r.patient_id = p_patient_id)
        and app.can_access_facility(p_organization_id, r.facility_id)
        and not exists (select 1 from public.chronic_enrolments e where e.organization_id = p_organization_id
                          and e.patient_id = r.patient_id and e.programme = d.programme and e.ended_at is null)
      order by r.patient_id, d.programme, r.imported_at desc
      limit 200) x), '[]'::jsonb);
end $$;

-- ===========================================================================
-- Rights
-- ===========================================================================
revoke execute on function public.check_patient_import(uuid, jsonb), public.import_patient(uuid, uuid, jsonb, text, uuid, text, text),
  public.set_patient_register(uuid, uuid, integer, text, text, text, text),
  public.update_register_import(uuid, uuid, integer, date, boolean, text, text[], text),
  public.add_register_page(uuid, uuid, uuid, text, text, text),
  public.find_similar_patients(uuid, text, text, date, text, jsonb, text),
  public.get_register_info(uuid, uuid), public.list_register_diagnoses(uuid, uuid) from public, anon;
grant execute on function public.check_patient_import(uuid, jsonb), public.import_patient(uuid, uuid, jsonb, text, uuid, text, text),
  public.set_patient_register(uuid, uuid, integer, text, text, text, text),
  public.update_register_import(uuid, uuid, integer, date, boolean, text, text[], text),
  public.add_register_page(uuid, uuid, uuid, text, text, text),
  public.find_similar_patients(uuid, text, text, date, text, jsonb, text),
  public.get_register_info(uuid, uuid), public.list_register_diagnoses(uuid, uuid) to authenticated;
revoke execute on function private.import_check(jsonb), private.import_matches(uuid, jsonb),
  private.register_import_json(public.register_imports, boolean), private.move_merged_imports() from public;
