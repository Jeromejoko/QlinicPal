-- 02.12 Paper register import, phase 2 (docs/feature-specs/02.12-register-import-phase-2.md, ADR 0009).
-- 1. Permission patient.import_bulk (owner, clinic admin); clinic settings for AI reading (off by default).
-- 2. Patients can be "removed" (undo of an import): kept, hidden, refused by every command (PATIENT_REMOVED).
-- 3. Import batches: a spreadsheet or register photos; their pages and their rows (staged, decided, reviewed, imported).
-- 4. The phase-1 import service is shared: private.import_one is the save of import_patient, used by every route.
-- 5. Spreadsheet: stage rows (checked on the server), decide duplicates, import confirmed rows, undo within 24 hours.
-- 6. Photos: pages in private storage, rows read by the AI reader (server only) or typed, every row reviewed by a person.
-- Never names, phones, history or page text in the audit trail.

-- ===========================================================================
-- 1. Permission and settings
-- ===========================================================================
insert into public.permissions (key, category) values ('patient.import_bulk', 'patients');
insert into public.role_permissions (role_id, permission_key)
  select r.id, 'patient.import_bulk' from public.roles r
  where r.organization_id is null and r.key in ('owner', 'clinic_admin');

alter table public.organizations
  add column import_ai_enabled boolean not null default false,
  add column import_ai_enabled_by uuid references public.profiles (id),
  add column import_ai_enabled_at timestamptz,
  -- Fields the reader is less sure of are highlighted (every row is reviewed anyway).
  add column import_ai_threshold numeric(3, 2) not null default 0.80 check (import_ai_threshold between 0.50 and 0.99),
  add constraint organizations_import_ai check (not import_ai_enabled or import_ai_enabled_at is not null);

-- ===========================================================================
-- 2. Removed patients (undo of an import)
-- ===========================================================================
alter table public.patients drop constraint patients_status_check;
alter table public.patients
  add constraint patients_status_check check (status in ('active', 'deceased', 'merged', 'removed')),
  add column removed_at timestamptz,
  add column removed_by uuid references public.profiles (id),
  add column remove_reason text check (char_length(remove_reason) between 3 and 300),
  add constraint patients_removed check ((status = 'removed') = (removed_at is not null));

-- Removed records are not shown to anyone reading the table directly (replaced from 20261210000001).
drop policy patients_select on public.patients;
create policy patients_select on public.patients for select to authenticated
  using (app.has_permission(organization_id, 'patient.read') and status <> 'removed');

-- ===========================================================================
-- 3. Batches, pages, rows
-- ===========================================================================
create table public.import_batches (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  facility_id uuid not null,
  kind text not null check (kind in ('spreadsheet', 'photos')),
  file_name text check (char_length(file_name) between 1 and 200),
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  first_imported_at timestamptz,
  undone_at timestamptz,
  undone_by uuid references public.profiles (id),
  undo_reason text check (char_length(undo_reason) between 3 and 300),
  row_version integer not null default 1,
  unique (organization_id, id),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  check ((undone_at is null) = (undo_reason is null)),
  check (undone_at is null or first_imported_at is not null)
);
create index import_batches_org on public.import_batches (organization_id, created_at desc);

create table public.import_pages (
  id uuid primary key,
  organization_id uuid not null,
  batch_id uuid not null,
  storage_path text not null unique,
  mime_type text not null check (mime_type in ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes integer not null check (size_bytes between 1 and 10485760),
  register_book text check (char_length(register_book) between 1 and 60),
  register_page text check (char_length(register_page) between 1 and 20),
  position integer not null,
  -- uploaded: waiting; reading: the AI reader has it; read: rows extracted; failed: the reader could not (Retry).
  status text not null default 'uploaded' check (status in ('uploaded', 'reading', 'read', 'failed')),
  claimed_by uuid references public.profiles (id),
  claimed_at timestamptz,
  read_at timestamptz,
  model text check (char_length(model) between 1 and 80),
  input_tokens integer check (input_tokens >= 0),
  output_tokens integer check (output_tokens >= 0),
  error_code text check (char_length(error_code) between 1 and 40),
  uploaded_by uuid not null references public.profiles (id),
  uploaded_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (batch_id, position),
  foreign key (organization_id, batch_id) references public.import_batches (organization_id, id)
);

create table public.import_batch_rows (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  batch_id uuid not null,
  page_id uuid,
  line_no integer not null check (line_no between 1 and 100000),
  -- file: a spreadsheet line; ai: read by the AI reader; manual: typed by staff beside the page.
  source text not null check (source in ('file', 'ai', 'manual')),
  record jsonb not null check (jsonb_typeof(record) = 'object'),
  clean jsonb,
  error_code text check (char_length(error_code) between 1 and 40),
  matches jsonb not null default '[]',
  in_file jsonb not null default '[]',
  -- AI only: {field: 0..1} and the fields it could not read.
  confidence jsonb,
  illegible text[] not null default '{}',
  -- error: fails a check; duplicate: likely matches, no decision; ready; imported; skipped (admin); rejected (review).
  state text not null check (state in ('error', 'duplicate', 'ready', 'imported', 'skipped', 'rejected')),
  decision text check (decision in ('create', 'use_existing')),
  decision_patient_id uuid,
  decision_reason text check (char_length(decision_reason) between 3 and 300),
  reviewed_by uuid references public.profiles (id),
  reviewed_at timestamptz,
  review_result text check (review_result in ('as_read', 'corrected', 'typed', 'rejected')),
  reject_reason text check (char_length(reject_reason) between 1 and 300),
  patient_id uuid,
  import_id uuid,
  imported_at timestamptz,
  -- Linked to an existing record: whether this import gave it its register number (taken off again by Undo).
  register_set boolean not null default false,
  patient_row_version integer,
  undo_result text check (undo_result in ('removed', 'kept', 'unlinked')),
  row_version integer not null default 1,
  unique (organization_id, id),
  unique (batch_id, line_no),
  foreign key (organization_id, batch_id) references public.import_batches (organization_id, id),
  foreign key (organization_id, page_id) references public.import_pages (organization_id, id),
  foreign key (organization_id, patient_id) references public.patients (organization_id, id),
  foreign key (organization_id, decision_patient_id) references public.patients (organization_id, id),
  check ((reviewed_at is null) = (reviewed_by is null)),
  check (source = 'file' or page_id is not null),
  check ((state = 'imported') = (imported_at is not null)),
  check ((state = 'error') = (error_code is not null))
);
create index import_batch_rows_batch on public.import_batch_rows (batch_id, line_no);

alter table public.import_batches enable row level security;
alter table public.import_pages enable row level security;
alter table public.import_batch_rows enable row level security;
revoke all on public.import_batches, public.import_pages, public.import_batch_rows from anon, authenticated;

alter table public.register_imports
  add column batch_id uuid,
  add column batch_row_id uuid,
  add column voided_at timestamptz,
  add column voided_by uuid references public.profiles (id),
  add constraint register_imports_batch foreign key (organization_id, batch_id)
    references public.import_batches (organization_id, id),
  add constraint register_imports_voided check ((voided_at is null) = (voided_by is null));

-- A page photo is shared by the patients read from it: the same file, one document per patient.
alter table public.patient_documents drop constraint patient_documents_storage_path_key;
alter table public.patient_documents add column import_page_id uuid,
  add constraint patient_documents_import_page foreign key (organization_id, import_page_id)
    references public.import_pages (organization_id, id);
create index patient_documents_storage_path on public.patient_documents (storage_path);

-- ===========================================================================
-- 4. The shared save (phase 1's import_patient, now used by every route)
-- ===========================================================================
-- Saves one cleaned record (from private.import_check). Checks permissions and duplicates like import_patient; the
-- caller checks the site and the idempotency of its own command. p_key makes the patient registration idempotent.
create function private.import_one(p_organization_id uuid, p_facility_id uuid, p_clean jsonb, p_decision text,
  p_patient_id uuid, p_reason text, p_key text, p_batch_id uuid default null, p_batch_row_id uuid default null)
  returns jsonb
language plpgsql set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_matches jsonb;
  v_reason text := nullif(regexp_replace(btrim(coalesce(p_reason, '')), '\s+', ' ', 'g'), '');
  v_patient public.patients;
  v_created jsonb;
  v_decision text;
  v_register_set boolean := false;
  v_import public.register_imports;
begin
  if p_decision is null or p_decision not in ('create', 'use_existing') then raise exception 'INVALID_REQUEST'; end if;
  if p_decision = 'use_existing' then
    select * into v_patient from public.patients p
      where p.organization_id = p_organization_id and p.id = p_patient_id for update;
    if not found then raise exception 'NOT_FOUND'; end if;
    if v_patient.status = 'merged' then raise exception 'PATIENT_MERGED'; end if;
    if v_patient.status = 'removed' then raise exception 'PATIENT_REMOVED'; end if;
    v_decision := 'linked';
    -- The record keeps its own number if it has one; the import row keeps what the book says.
    if v_patient.legacy_register_number is null and p_clean ->> 'legacy_register_number' is not null then
      update public.patients p set legacy_register_number = p_clean ->> 'legacy_register_number',
          register_book = p_clean ->> 'register_book', register_page = p_clean ->> 'register_page',
          updated_at = now(), updated_by = v_user, row_version = p.row_version + 1
        where p.id = v_patient.id returning * into v_patient;
      v_register_set := true;
    end if;
  else
    v_matches := private.import_matches(p_organization_id, p_clean);
    if jsonb_array_length(v_matches) > 0 and v_reason is null then raise exception 'POSSIBLE_DUPLICATE'; end if;
    if v_reason is not null and char_length(v_reason) not between 3 and 300 then raise exception 'REASON_REQUIRED'; end if;
    v_decision := case when jsonb_array_length(v_matches) > 0 then 'created_anyway' else 'created' end;
    if v_decision = 'created' then v_reason := null; end if;
    v_created := public.register_patient(p_organization_id, p_facility_id, p_clean ->> 'family_name',
      p_clean ->> 'given_names', p_clean ->> 'sex', (p_clean ->> 'date_of_birth')::date,
      (p_clean ->> 'estimated_age_years')::int, p_clean ->> 'phone', null, null, null, null, null, '[]'::jsonb,
      p_key || ':patient');
    update public.patients p set source = 'register', imported_by = v_user, imported_at = now(),
        legacy_register_number = p_clean ->> 'legacy_register_number', register_book = p_clean ->> 'register_book',
        register_page = p_clean ->> 'register_page'
      where p.organization_id = p_organization_id and p.id = (v_created ->> 'patient_id')::uuid
      returning * into v_patient;
  end if;

  insert into public.register_imports (organization_id, patient_id, facility_id, legacy_register_number, register_book,
      register_page, first_visit_on, first_visit_approximate, history_summary, key_diagnoses, decision, override_reason,
      imported_by, batch_id, batch_row_id)
    values (p_organization_id, v_patient.id, p_facility_id, p_clean ->> 'legacy_register_number', p_clean ->> 'register_book',
      p_clean ->> 'register_page', (p_clean ->> 'first_visit_on')::date, (p_clean ->> 'first_visit_approximate')::boolean,
      p_clean ->> 'history_summary', array(select jsonb_array_elements_text(p_clean -> 'key_diagnoses')),
      v_decision, case when v_decision = 'created_anyway' then v_reason end, v_user, p_batch_id, p_batch_row_id)
    returning * into v_import;
  -- No history or diagnoses in the audit trail: what was imported, from where, and the decision.
  perform private.write_audit(p_organization_id, p_facility_id, 'patient.import', 'patient', v_patient.id,
    jsonb_build_object('patient_number', v_patient.patient_number, 'source', 'register', 'import_id', v_import.id,
      'decision', v_decision, 'book', v_import.register_book, 'page', v_import.register_page,
      'has_history', v_import.history_summary is not null, 'diagnosis_count', cardinality(v_import.key_diagnoses),
      'matches', coalesce(jsonb_array_length(v_matches), 0), 'batch_id', p_batch_id));
  return jsonb_build_object('patient_id', v_patient.id, 'patient_number', v_patient.patient_number,
    'import_id', v_import.id, 'decision', v_decision, 'register_set', v_register_set,
    'patient_row_version', v_patient.row_version);
end $$;

-- Replaced from 20270226000001: the same command, its save now shared (private.import_one). Same answer as before.
create or replace function public.import_patient(p_organization_id uuid, p_facility_id uuid, p_record jsonb, p_decision text,
  p_patient_id uuid, p_reason text, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id, 'record', p_record,
                       'decision', p_decision, 'patient', p_patient_id, 'reason', p_reason);
  v_existing jsonb;
  v_clean jsonb;
  v_saved jsonb;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('import_patient', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'patient.create');
  perform private.require_permission(p_organization_id, 'patient.read');
  perform private.require_site_member(p_organization_id, p_facility_id);
  v_clean := private.import_check(p_record);
  v_saved := private.import_one(p_organization_id, p_facility_id, v_clean, p_decision, p_patient_id, p_reason,
    p_idempotency_key);
  v_response := jsonb_build_object('patient_id', v_saved -> 'patient_id', 'patient_number', v_saved -> 'patient_number',
    'import_id', v_saved -> 'import_id', 'decision', v_saved -> 'decision');
  perform private.idempotency_store('import_patient', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Replaced from 20270226000001: removed records are never a likely match.
create or replace function private.import_matches(p_organization_id uuid, p jsonb) returns jsonb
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
    where pt.organization_id = p_organization_id and pt.status not in ('merged', 'removed')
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

-- ===========================================================================
-- 5. Checking and staging rows
-- ===========================================================================
-- The code of a failed check (one of phase 1's), else INVALID_REQUEST.
create function private.import_error_code(p_message text) returns text
language sql immutable set search_path = '' as $$
  select case when p_message in ('INVALID_NAME', 'SEX_REQUIRED', 'DOB_OR_AGE_REQUIRED', 'DOB_OR_AGE',
    'PHONE_OR_REGISTER_REQUIRED', 'INVALID_PHONE', 'INVALID_REGISTER', 'INVALID_DIAGNOSIS') then p_message
    else 'INVALID_REQUEST' end;
$$;

-- Likely matches among the earlier rows of the same batch (same rule as private.import_matches), at most 5.
create function private.import_in_file_matches(p_batch_id uuid, p_row_id uuid, p_line integer, p jsonb) returns jsonb
language sql stable set search_path = '' as $$
  with wanted as (
    select private.normalize_name((p ->> 'family_name') || ' ' || (p ->> 'given_names')) as name,
           coalesce(extract(year from (p ->> 'date_of_birth')::date)::int,
                    extract(year from current_date)::int - (p ->> 'estimated_age_years')::int) as year,
           (p ->> 'estimated_age_years') is not null as estimated,
           p ->> 'phone' as phone,
           nullif(upper(regexp_replace(coalesce(p ->> 'legacy_register_number', ''), '[\s./-]', '', 'g')), '') as reg
  ), others as (
    select r.id, r.line_no,
           private.normalize_name((r.clean ->> 'family_name') || ' ' || (r.clean ->> 'given_names')) as name,
           coalesce(extract(year from (r.clean ->> 'date_of_birth')::date)::int,
                    extract(year from current_date)::int - (r.clean ->> 'estimated_age_years')::int) as year,
           (r.clean ->> 'estimated_age_years') is not null as estimated,
           r.clean ->> 'phone' as phone,
           nullif(upper(regexp_replace(coalesce(r.clean ->> 'legacy_register_number', ''), '[\s./-]', '', 'g')), '') as reg
    from public.import_batch_rows r
    where r.batch_id = p_batch_id and r.id <> p_row_id and r.line_no < p_line and r.clean is not null
      and r.state not in ('skipped', 'rejected') and r.undo_result is null
  ), found as (
    select o.id, o.line_no, array_remove(array[
        case when o.name = w.name and char_length(w.name) > 2
                  and abs(o.year - w.year) <= case when w.estimated or o.estimated then 2 else 0 end then 'name' end,
        case when w.phone is not null and o.phone = w.phone then 'phone' end,
        case when w.reg is not null and o.reg = w.reg then 'register' end], null) as reasons
    from others o, wanted w
  )
  select coalesce(jsonb_agg(jsonb_build_object('row_id', f.id, 'line', f.line_no, 'reasons', to_jsonb(f.reasons))
                            order by f.line_no), '[]'::jsonb)
  from (select * from found where cardinality(reasons) > 0 order by line_no limit 5) f;
$$;

-- Check a row again: its errors, its likely matches (in the clinic and earlier in the batch) and its state.
-- A decision stays only while it still fits: Use existing only with one of the matches.
create function private.stage_import_row(p_row_id uuid) returns public.import_batch_rows
language plpgsql set search_path = '' as $$
declare
  v_row public.import_batch_rows;
  v_clean jsonb;
  v_code text;
  v_matches jsonb := '[]'::jsonb;
  v_in jsonb := '[]'::jsonb;
  v_decision text;
  v_state text;
begin
  select * into v_row from public.import_batch_rows r where r.id = p_row_id for update;
  if v_row.state = 'imported' then return v_row; end if;
  begin
    v_clean := private.import_check(v_row.record);
  exception when others then
    v_clean := null;
    v_code := private.import_error_code(sqlerrm);
  end;
  if v_clean is not null then
    v_matches := private.import_matches(v_row.organization_id, v_clean);
    v_in := private.import_in_file_matches(v_row.batch_id, v_row.id, v_row.line_no, v_clean);
  end if;
  v_decision := v_row.decision;
  if v_decision = 'use_existing' and not exists (select 1 from jsonb_array_elements(v_matches) m
                                                 where (m ->> 'patient_id')::uuid = v_row.decision_patient_id) then
    v_decision := null;
  end if;
  v_state := case
    when v_row.state in ('skipped', 'rejected') then v_row.state
    when v_code is not null then 'error'
    when jsonb_array_length(v_matches) + jsonb_array_length(v_in) = 0 then 'ready'
    when v_decision = 'use_existing' then 'ready'
    when v_decision = 'create' and v_row.decision_reason is not null then 'ready'
    else 'duplicate' end;
  update public.import_batch_rows r set clean = v_clean, error_code = case when v_state = 'error' then v_code end,
      matches = v_matches, in_file = v_in, state = v_state, decision = v_decision,
      decision_patient_id = case when v_decision = 'use_existing' then v_row.decision_patient_id end,
      -- A new version only when the screen's copy is out of date (re-checking after another row changes nothing else).
      row_version = r.row_version + case when (r.clean, r.error_code, r.matches, r.in_file, r.state, r.decision)
        is distinct from (v_clean, case when v_state = 'error' then v_code end, v_matches, v_in, v_state, v_decision)
        then 1 else 0 end
    where r.id = p_row_id returning * into v_row;
  return v_row;
end $$;

-- What a row looks like to the screens. The record only with p_with_record (people allowed to read it).
create function private.import_row_json(r public.import_batch_rows, p_with_record boolean) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', r.id, 'line', r.line_no, 'page_id', r.page_id, 'source', r.source, 'state', r.state,
    'error_code', r.error_code, 'decision', r.decision, 'decision_patient_id', r.decision_patient_id,
    'reviewed', r.reviewed_at is not null, 'review_result', r.review_result,
    'patient_id', r.patient_id,
    'patient_number', (select p.patient_number from public.patients p where p.id = r.patient_id),
    'undo_result', r.undo_result, 'row_version', r.row_version)
  || case when p_with_record then jsonb_build_object('record', r.record, 'matches', r.matches, 'in_file', r.in_file,
       'decision_reason', r.decision_reason, 'confidence', r.confidence, 'illegible', to_jsonb(r.illegible),
       'reject_reason', r.reject_reason,
       'reviewed_by', (select pr.full_name from public.profiles pr where pr.id = r.reviewed_by))
     else '{}'::jsonb end;
$$;

create function private.import_batch_json(b public.import_batches) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', b.id, 'kind', b.kind, 'file_name', b.file_name, 'facility_id', b.facility_id,
    'created_at', b.created_at, 'created_by', (select pr.full_name from public.profiles pr where pr.id = b.created_by),
    'first_imported_at', b.first_imported_at,
    'undo_until', b.first_imported_at + interval '24 hours',
    'undone_at', b.undone_at, 'undo_reason', b.undo_reason, 'row_version', b.row_version,
    'counts', (select jsonb_build_object(
        'rows', count(*), 'error', count(*) filter (where r.state = 'error'),
        'duplicate', count(*) filter (where r.state = 'duplicate'), 'ready', count(*) filter (where r.state = 'ready'),
        'imported', count(*) filter (where r.state = 'imported'), 'skipped', count(*) filter (where r.state = 'skipped'),
        'rejected', count(*) filter (where r.state = 'rejected'),
        'reviewed', count(*) filter (where r.reviewed_at is not null),
        'to_review', count(*) filter (where r.source <> 'file' and r.reviewed_at is null
                                        and r.state not in ('skipped', 'rejected', 'imported')),
        'removed', count(*) filter (where r.undo_result = 'removed'),
        'kept', count(*) filter (where r.undo_result = 'kept'),
        'unlinked', count(*) filter (where r.undo_result = 'unlinked'))
      from public.import_batch_rows r where r.batch_id = b.id),
    'page_counts', (select jsonb_build_object('total', count(*), 'read', count(*) filter (where pg.status = 'read'),
        'failed', count(*) filter (where pg.status = 'failed'), 'reading', count(*) filter (where pg.status = 'reading'),
        'input_tokens', coalesce(sum(pg.input_tokens), 0), 'output_tokens', coalesce(sum(pg.output_tokens), 0))
      from public.import_pages pg where pg.batch_id = b.id));
$$;

create function private.import_page_json(pg public.import_pages) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', pg.id, 'position', pg.position, 'register_book', pg.register_book,
    'register_page', pg.register_page, 'mime_type', pg.mime_type, 'status', pg.status, 'error_code', pg.error_code,
    'read_at', pg.read_at, 'model', pg.model, 'input_tokens', pg.input_tokens, 'output_tokens', pg.output_tokens,
    'rows', (select count(*) from public.import_batch_rows r where r.page_id = pg.id));
$$;

-- The batch for a command: in this clinic, not undone. Locks it.
create function private.lock_import_batch(p_organization_id uuid, p_batch_id uuid) returns public.import_batches
language plpgsql set search_path = '' as $$
declare
  v_batch public.import_batches;
begin
  select * into v_batch from public.import_batches b
    where b.organization_id = p_organization_id and b.id = p_batch_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_batch.facility_id);
  if v_batch.undone_at is not null then raise exception 'BATCH_UNDONE'; end if;
  return v_batch;
end $$;

-- People who may import in bulk (and see the batch counts).
create function private.require_bulk_importer(p_organization_id uuid) returns void
language plpgsql stable set search_path = '' as $$
begin
  perform private.require_permission(p_organization_id, 'patient.import_bulk');
  perform private.require_permission(p_organization_id, 'patient.create');
  perform private.require_permission(p_organization_id, 'patient.read');
end $$;

-- People who may review photo rows and open page images: importers who may also read patient documents.
create function private.require_import_reviewer(p_organization_id uuid) returns void
language plpgsql stable set search_path = '' as $$
begin
  perform private.require_bulk_importer(p_organization_id);
  perform private.require_permission(p_organization_id, 'patient.documents.read');
end $$;

-- ===========================================================================
-- 6. Batch commands
-- ===========================================================================
create function public.create_import_batch(p_organization_id uuid, p_facility_id uuid, p_kind text, p_file_name text,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id, 'kind', p_kind,
                       'file', p_file_name);
  v_existing jsonb;
  v_batch public.import_batches;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('create_import_batch', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_bulk_importer(p_organization_id);
  perform private.require_site_member(p_organization_id, p_facility_id);
  if p_kind is null or p_kind not in ('spreadsheet', 'photos') then raise exception 'INVALID_REQUEST'; end if;
  insert into public.import_batches (organization_id, facility_id, kind, file_name, created_by)
    values (p_organization_id, p_facility_id, p_kind, nullif(left(btrim(coalesce(p_file_name, '')), 200), ''), v_user)
    returning * into v_batch;
  perform private.write_audit(p_organization_id, p_facility_id, 'import.batch_create', 'import_batch', v_batch.id,
    jsonb_build_object('kind', p_kind));
  v_response := private.import_batch_json(v_batch);
  perform private.idempotency_store('create_import_batch', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Add spreadsheet lines to a batch, checked on the server. p_rows: [{line, record}], at most 100 a call, 2 000 a batch.
create function public.stage_import_rows(p_organization_id uuid, p_batch_id uuid, p_rows jsonb, p_idempotency_key text)
  returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'batch', p_batch_id, 'rows', p_rows);
  v_existing jsonb;
  v_batch public.import_batches;
  v_item jsonb;
  v_id uuid;
  v_ids uuid[] := '{}';
  v_row public.import_batch_rows;
  v_out jsonb := '[]'::jsonb;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('stage_import_rows', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_bulk_importer(p_organization_id);
  v_batch := private.lock_import_batch(p_organization_id, p_batch_id);
  if v_batch.kind <> 'spreadsheet' then raise exception 'INVALID_REQUEST'; end if;
  if v_batch.first_imported_at is not null then raise exception 'ALREADY_IMPORTED'; end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) not between 1 and 100 then
    raise exception 'INVALID_REQUEST';
  end if;
  if (select count(*) from public.import_batch_rows r where r.batch_id = p_batch_id) + jsonb_array_length(p_rows) > 2000 then
    raise exception 'TOO_MANY_ROWS';
  end if;
  for v_item in select x from jsonb_array_elements(p_rows) x order by (x ->> 'line')::int loop
    if jsonb_typeof(v_item -> 'record') is distinct from 'object' or (v_item ->> 'line') !~ '^[0-9]{1,6}$' then
      raise exception 'INVALID_REQUEST';
    end if;
    begin
      insert into public.import_batch_rows (organization_id, batch_id, line_no, source, record, state, error_code)
        values (p_organization_id, p_batch_id, (v_item ->> 'line')::int, 'file', v_item -> 'record', 'error', 'INVALID_REQUEST')
        returning id into v_id;
    exception when unique_violation then raise exception 'INVALID_REQUEST';
    end;
    v_ids := v_ids || v_id;
  end loop;
  foreach v_id in array v_ids loop
    v_row := private.stage_import_row(v_id);
    v_out := v_out || private.import_row_json(v_row, true);
  end loop;
  perform private.write_audit(p_organization_id, v_batch.facility_id, 'import.rows_stage', 'import_batch', p_batch_id,
    jsonb_build_object('rows', cardinality(v_ids),
      'error', (select count(*) from jsonb_array_elements(v_out) o where o ->> 'state' = 'error'),
      'duplicate', (select count(*) from jsonb_array_elements(v_out) o where o ->> 'state' = 'duplicate')));
  v_response := jsonb_build_object('rows', v_out, 'batch', private.import_batch_json(v_batch));
  perform private.idempotency_store('stage_import_rows', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- A row's duplicate decision: create (with a reason when there are matches), use_existing (one of its matches), skip
-- (not imported) or include (back in after skip).
create function public.decide_import_row(p_organization_id uuid, p_row_id uuid, p_row_version integer, p_decision text,
  p_patient_id uuid, p_reason text, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'row', p_row_id, 'version', p_row_version,
                       'decision', p_decision, 'patient', p_patient_id, 'reason', p_reason);
  v_existing jsonb;
  v_row public.import_batch_rows;
  v_batch public.import_batches;
  v_reason text := nullif(regexp_replace(btrim(coalesce(p_reason, '')), '\s+', ' ', 'g'), '');
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('decide_import_row', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_bulk_importer(p_organization_id);
  select * into v_row from public.import_batch_rows r
    where r.organization_id = p_organization_id and r.id = p_row_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_row.page_id is not null then perform private.require_import_reviewer(p_organization_id); end if;
  v_batch := private.lock_import_batch(p_organization_id, v_row.batch_id);
  if v_row.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_row.state = 'imported' then raise exception 'ALREADY_IMPORTED'; end if;
  if p_decision is null or p_decision not in ('create', 'use_existing', 'skip', 'include') then
    raise exception 'INVALID_REQUEST';
  end if;
  if p_decision = 'skip' then
    update public.import_batch_rows r set state = 'skipped', row_version = r.row_version + 1
      where r.id = p_row_id returning * into v_row;
  elsif p_decision = 'include' then
    if v_row.state <> 'skipped' then raise exception 'INVALID_TRANSITION'; end if;
    update public.import_batch_rows r set state = 'error', error_code = 'INVALID_REQUEST' where r.id = p_row_id;
    v_row := private.stage_import_row(p_row_id);
  else
    if v_row.state in ('skipped', 'rejected') then raise exception 'INVALID_TRANSITION'; end if;
    if v_row.state = 'error' then raise exception 'INVALID_TRANSITION'; end if;
    if p_decision = 'use_existing' and not exists (select 1 from jsonb_array_elements(v_row.matches) m
                                                   where (m ->> 'patient_id')::uuid = p_patient_id) then
      raise exception 'INVALID_REQUEST';
    end if;
    if p_decision = 'create' and (v_reason is null or char_length(v_reason) not between 3 and 300) then
      raise exception 'REASON_REQUIRED';
    end if;
    update public.import_batch_rows r set decision = p_decision,
        decision_patient_id = case when p_decision = 'use_existing' then p_patient_id end,
        decision_reason = case when p_decision = 'create' then v_reason end, row_version = r.row_version + 1
      where r.id = p_row_id;
    v_row := private.stage_import_row(p_row_id);
  end if;
  perform private.write_audit(p_organization_id, v_batch.facility_id, 'import.row_decide', 'import_batch', v_batch.id,
    jsonb_build_object('line', v_row.line_no, 'decision', p_decision));
  v_response := private.import_row_json(v_row, true);
  perform private.idempotency_store('decide_import_row', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ===========================================================================
-- 7. Register photos
-- ===========================================================================
-- Paths of page images: org/<org>/imports/<batch>/<page>.<ext>; null when it is not one.
create function app.import_file(p_name text) returns table (organization_id uuid, batch_id uuid, page_id uuid)
language sql immutable set search_path = '' as $$
  select m[1]::uuid, m[2]::uuid, m[3]::uuid
  from regexp_match(p_name,
    '^org/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/imports/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(jpg|png|webp)$') m;
$$;

-- May the signed-in person upload this page image? An importer of the clinic, into a photo batch not undone.
create function app.can_upload_import_file(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select app.has_permission(f.organization_id, 'patient.import_bulk')
           and exists (select 1 from public.import_batches b where b.organization_id = f.organization_id
                         and b.id = f.batch_id and b.kind = 'photos' and b.undone_at is null)
    from app.import_file(p_name) f), false);
$$;

-- May the signed-in person read this page image now? Only right after opening it: as a reviewer
-- (open_import_page), or as a patient document it became (open_patient_document). For 10 minutes.
create function app.can_read_import_file(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select (app.has_permission(f.organization_id, 'patient.import_bulk')
            and app.has_permission(f.organization_id, 'patient.documents.read')
            and exists (select 1 from public.audit_events a
                        where a.organization_id = f.organization_id and a.entity_type = 'import_page'
                          and a.entity_id = f.page_id and a.action = 'import.page_open'
                          and a.actor_user_id = auth.uid() and a.occurred_at > now() - interval '10 minutes'))
        or (app.has_permission(f.organization_id, 'patient.documents.read')
            and exists (select 1 from public.patient_documents d
                        join public.audit_events a on a.organization_id = d.organization_id
                          and a.entity_type = 'patient_document' and a.entity_id = d.id
                          and a.action = 'patient.document_open' and a.actor_user_id = auth.uid()
                          and a.occurred_at > now() - interval '10 minutes'
                        where d.organization_id = f.organization_id and d.storage_path = p_name and d.removed_at is null))
    from app.import_file(p_name) f), false);
$$;

create policy import_files_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'clinic-files' and app.can_upload_import_file(name));
create policy import_files_select on storage.objects for select to authenticated
  using (bucket_id = 'clinic-files' and app.can_read_import_file(name));

-- Record a page image the browser has just uploaded, with its book and page. At most 50 pages a batch.
create function public.add_import_page(p_organization_id uuid, p_batch_id uuid, p_page_id uuid, p_book text,
  p_page text, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'batch', p_batch_id, 'page', p_page_id,
                       'book', p_book, 'page_no', p_page);
  v_existing jsonb;
  v_batch public.import_batches;
  v_object record;
  v_book text := nullif(btrim(coalesce(p_book, '')), '');
  v_page_no text := nullif(btrim(coalesce(p_page, '')), '');
  v_page public.import_pages;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('add_import_page', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_bulk_importer(p_organization_id);
  v_batch := private.lock_import_batch(p_organization_id, p_batch_id);
  if v_batch.kind <> 'photos' then raise exception 'INVALID_REQUEST'; end if;
  if char_length(v_book) > 60 or char_length(v_page_no) > 20 then raise exception 'INVALID_REGISTER'; end if;
  if (select count(*) from public.import_pages pg where pg.batch_id = p_batch_id) >= 50 then raise exception 'TOO_MANY_PAGES'; end if;
  select o.name, o.metadata ->> 'mimetype' as mime, (o.metadata ->> 'size')::bigint as size into v_object
    from storage.objects o
    where o.bucket_id = 'clinic-files'
      and o.name like 'org/' || p_organization_id || '/imports/' || p_batch_id || '/' || p_page_id || '.%'
    limit 1;
  if not found then raise exception 'FILE_NOT_FOUND'; end if;
  if v_object.mime is null or v_object.mime not in ('image/jpeg', 'image/png', 'image/webp') then raise exception 'INVALID_FILE'; end if;
  if coalesce(v_object.size, 0) not between 1 and 10485760 then raise exception 'INVALID_FILE'; end if;
  if exists (select 1 from public.import_pages pg where pg.id = p_page_id) then raise exception 'ALREADY_EXISTS'; end if;
  insert into public.import_pages (id, organization_id, batch_id, storage_path, mime_type, size_bytes, register_book,
      register_page, position, uploaded_by)
    values (p_page_id, p_organization_id, p_batch_id, v_object.name, v_object.mime, v_object.size, v_book, v_page_no,
      coalesce((select max(pg.position) from public.import_pages pg where pg.batch_id = p_batch_id), 0) + 1, v_user)
    returning * into v_page;
  perform private.write_audit(p_organization_id, v_batch.facility_id, 'import.page_add', 'import_page', p_page_id,
    jsonb_build_object('batch_id', p_batch_id, 'book', v_book, 'page', v_page_no));
  v_response := private.import_page_json(v_page);
  perform private.idempotency_store('add_import_page', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Open a page image for review: logged, then the browser may fetch the file for 10 minutes.
create function public.open_import_page(p_organization_id uuid, p_page_id uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_page public.import_pages;
  v_batch public.import_batches;
begin
  perform private.require_user();
  perform private.require_import_reviewer(p_organization_id);
  select * into v_page from public.import_pages pg where pg.organization_id = p_organization_id and pg.id = p_page_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  select * into v_batch from public.import_batches b where b.id = v_page.batch_id;
  perform private.require_site_member(p_organization_id, v_batch.facility_id);
  perform private.write_audit(p_organization_id, v_batch.facility_id, 'import.page_open', 'import_page', p_page_id,
    jsonb_build_object('batch_id', v_page.batch_id));
  return private.import_page_json(v_page) || jsonb_build_object('storage_path', v_page.storage_path);
end $$;

-- A row typed by staff beside the page (it counts as reviewed by them). At most 60 rows a page.
create function public.add_page_row(p_organization_id uuid, p_page_id uuid, p_record jsonb, p_idempotency_key text)
  returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'page', p_page_id, 'record', p_record);
  v_existing jsonb;
  v_page public.import_pages;
  v_batch public.import_batches;
  v_id uuid;
  v_row public.import_batch_rows;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('add_page_row', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_import_reviewer(p_organization_id);
  select * into v_page from public.import_pages pg where pg.organization_id = p_organization_id and pg.id = p_page_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  v_batch := private.lock_import_batch(p_organization_id, v_page.batch_id);
  if p_record is null or jsonb_typeof(p_record) <> 'object' then raise exception 'INVALID_REQUEST'; end if;
  if (select count(*) from public.import_batch_rows r where r.page_id = p_page_id) >= 60 then raise exception 'TOO_MANY_ROWS'; end if;
  insert into public.import_batch_rows (organization_id, batch_id, page_id, line_no, source, record, state, error_code,
      reviewed_by, reviewed_at, review_result)
    values (p_organization_id, v_batch.id, p_page_id,
      coalesce((select max(r.line_no) from public.import_batch_rows r where r.batch_id = v_batch.id), 0) + 1,
      'manual', p_record, 'error', 'INVALID_REQUEST', v_user, now(), 'typed')
    returning id into v_id;
  v_row := private.stage_import_row(v_id);
  -- A typed row that fails a check is refused: the screen shows the field.
  if v_row.state = 'error' then raise exception '%', v_row.error_code; end if;
  perform private.write_audit(p_organization_id, v_batch.facility_id, 'import.row_review', 'import_batch', v_batch.id,
    jsonb_build_object('line', v_row.line_no, 'result', 'typed'));
  v_response := private.import_row_json(v_row, true);
  perform private.idempotency_store('add_page_row', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Review a row read from a page: confirm (as read, or with the corrected record) or reject (reason). A confirmed row
-- that fails a check is refused with the check's code: nothing changes, the screen shows the field.
create function public.review_import_row(p_organization_id uuid, p_row_id uuid, p_row_version integer, p_action text,
  p_record jsonb, p_reason text, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'row', p_row_id, 'version', p_row_version,
                       'action', p_action, 'record', p_record, 'reason', p_reason);
  v_existing jsonb;
  v_row public.import_batch_rows;
  v_batch public.import_batches;
  v_result text;
  v_later uuid;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('review_import_row', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_import_reviewer(p_organization_id);
  select * into v_row from public.import_batch_rows r
    where r.organization_id = p_organization_id and r.id = p_row_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  v_batch := private.lock_import_batch(p_organization_id, v_row.batch_id);
  if v_row.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_row.source = 'file' then raise exception 'INVALID_REQUEST'; end if;
  if v_row.state = 'imported' then raise exception 'ALREADY_IMPORTED'; end if;
  if p_action is null or p_action not in ('confirm', 'reject') then raise exception 'INVALID_REQUEST'; end if;
  if p_action = 'reject' then
    if char_length(btrim(coalesce(p_reason, ''))) > 300 then raise exception 'INVALID_REQUEST'; end if;
    update public.import_batch_rows r set state = 'rejected', review_result = 'rejected',
        reject_reason = nullif(btrim(coalesce(p_reason, '')), ''), reviewed_by = v_user, reviewed_at = now(),
        row_version = r.row_version + 1
      where r.id = p_row_id returning * into v_row;
    v_result := 'rejected';
  else
    if p_record is not null and jsonb_typeof(p_record) <> 'object' then raise exception 'INVALID_REQUEST'; end if;
    v_result := case when p_record is null or p_record = v_row.record then 'as_read' else 'corrected' end;
    update public.import_batch_rows r set record = coalesce(p_record, r.record), reviewed_by = v_user, reviewed_at = now(),
        review_result = v_result, reject_reason = null,
        state = case when r.state = 'rejected' then 'error' else r.state end,
        error_code = case when r.state = 'rejected' then 'INVALID_REQUEST' else r.error_code end,
        row_version = r.row_version + 1
      where r.id = p_row_id;
    v_row := private.stage_import_row(p_row_id);
    if v_row.state = 'error' then raise exception '%', v_row.error_code; end if;
    -- Later rows of the batch may now match this one (or no longer).
    for v_later in select r.id from public.import_batch_rows r
                   where r.batch_id = v_row.batch_id and r.line_no > v_row.line_no and r.state not in ('imported') loop
      perform private.stage_import_row(v_later);
    end loop;
  end if;
  perform private.write_audit(p_organization_id, v_batch.facility_id, 'import.row_review', 'import_batch', v_batch.id,
    jsonb_build_object('line', v_row.line_no, 'result', v_result));
  v_response := private.import_row_json(v_row, true);
  perform private.idempotency_store('review_import_row', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ===========================================================================
-- 8. AI reading (ADR 0009): the clinic's choice, then the server function claims a page and saves what it read
-- ===========================================================================
-- Turn AI reading on or off, and the highlight threshold. Owner only (clinic.settings.manage and the owner role).
create function public.set_import_ai(p_organization_id uuid, p_enabled boolean, p_threshold numeric,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'enabled', p_enabled, 'threshold', p_threshold);
  v_existing jsonb;
  v_org public.organizations;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('set_import_ai', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'clinic.settings.manage');
  if not app.has_role(p_organization_id, 'owner') then raise exception 'PERMISSION_DENIED'; end if;
  if p_enabled is null or p_threshold is null or p_threshold not between 0.50 and 0.99 then raise exception 'INVALID_REQUEST'; end if;
  update public.organizations o set import_ai_enabled = p_enabled, import_ai_threshold = round(p_threshold, 2),
      import_ai_enabled_by = case when p_enabled and not o.import_ai_enabled then v_user else o.import_ai_enabled_by end,
      import_ai_enabled_at = case when p_enabled and not o.import_ai_enabled then now() else o.import_ai_enabled_at end
    where o.id = p_organization_id returning * into v_org;
  perform private.write_audit(p_organization_id, null, 'import.ai_setting', 'organization', p_organization_id,
    jsonb_build_object('enabled', p_enabled, 'threshold', v_org.import_ai_threshold));
  v_response := jsonb_build_object('ai_enabled', v_org.import_ai_enabled, 'threshold', v_org.import_ai_threshold,
    'enabled_at', v_org.import_ai_enabled_at,
    'enabled_by', (select pr.full_name from public.profiles pr where pr.id = v_org.import_ai_enabled_by));
  perform private.idempotency_store('set_import_ai', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Called by the server function with the person's own session: may they have this page read now? Marks it reading
-- (a page stuck reading for 5 minutes can be claimed again). AI_OFF when the clinic has not turned it on.
create function public.claim_import_page(p_organization_id uuid, p_page_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_page public.import_pages;
  v_batch public.import_batches;
  v_org public.organizations;
begin
  perform private.require_import_reviewer(p_organization_id);
  select * into v_org from public.organizations o where o.id = p_organization_id;
  if not v_org.import_ai_enabled then raise exception 'AI_OFF'; end if;
  select * into v_page from public.import_pages pg
    where pg.organization_id = p_organization_id and pg.id = p_page_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  v_batch := private.lock_import_batch(p_organization_id, v_page.batch_id);
  if v_page.status = 'read' then raise exception 'ALREADY_READ'; end if;
  if v_page.status = 'reading' and v_page.claimed_at > now() - interval '5 minutes' then raise exception 'READING'; end if;
  update public.import_pages pg set status = 'reading', claimed_by = v_user, claimed_at = now(), error_code = null
    where pg.id = p_page_id returning * into v_page;
  return jsonb_build_object('page_id', v_page.id, 'storage_path', v_page.storage_path, 'mime_type', v_page.mime_type,
    'register_book', v_page.register_book, 'register_page', v_page.register_page, 'claimed_at', v_page.claimed_at,
    'country_code', v_org.country_code);
end $$;

-- Server only (service role): save the rows read from a claimed page. p_rows: [{record, confidence, illegible}], at
-- most 60. Only the template fields are kept. Every row waits for a person's review.
create function public.save_page_extraction(p_page_id uuid, p_claimed_at timestamptz, p_rows jsonb, p_model text,
  p_input_tokens integer, p_output_tokens integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_page public.import_pages;
  v_batch public.import_batches;
  v_item jsonb;
  v_id uuid;
  v_line integer;
  v_fields text[] := array['family_name', 'given_names', 'sex', 'date_of_birth', 'estimated_age_years', 'phone',
    'legacy_register_number', 'register_book', 'register_page', 'first_visit_on', 'first_visit_approximate',
    'history_summary', 'key_diagnoses'];
  v_record jsonb;
  v_confidence jsonb;
  v_count integer := 0;
begin
  select * into v_page from public.import_pages pg where pg.id = p_page_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_page.status <> 'reading' or v_page.claimed_at is distinct from p_claimed_at then raise exception 'CONFLICT'; end if;
  select * into v_batch from public.import_batches b where b.id = v_page.batch_id;
  if v_batch.undone_at is not null then raise exception 'BATCH_UNDONE'; end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 60 then raise exception 'INVALID_REQUEST'; end if;
  v_line := coalesce((select max(r.line_no) from public.import_batch_rows r where r.batch_id = v_batch.id), 0);
  for v_item in select x from jsonb_array_elements(p_rows) x loop
    if jsonb_typeof(v_item -> 'record') is distinct from 'object' then raise exception 'INVALID_REQUEST'; end if;
    select coalesce(jsonb_object_agg(k, v), '{}'::jsonb) into v_record
      from jsonb_each(v_item -> 'record') e(k, v) where k = any (v_fields) and v <> 'null'::jsonb;
    -- The page's book and page unless the line says otherwise.
    if v_page.register_book is not null and not v_record ? 'register_book' then
      v_record := v_record || jsonb_build_object('register_book', v_page.register_book);
    end if;
    if v_page.register_page is not null and not v_record ? 'register_page' then
      v_record := v_record || jsonb_build_object('register_page', v_page.register_page);
    end if;
    select coalesce(jsonb_object_agg(k, least(greatest((v #>> '{}')::numeric, 0), 1)), '{}'::jsonb) into v_confidence
      from jsonb_each(coalesce(v_item -> 'confidence', '{}'::jsonb)) e(k, v)
      where k = any (v_fields) and jsonb_typeof(v) = 'number';
    v_line := v_line + 1;
    insert into public.import_batch_rows (organization_id, batch_id, page_id, line_no, source, record, confidence,
        illegible, state, error_code)
      values (v_page.organization_id, v_batch.id, p_page_id, v_line, 'ai', v_record, v_confidence,
        array(select f from jsonb_array_elements_text(coalesce(v_item -> 'illegible', '[]'::jsonb)) f where f = any (v_fields)),
        'error', 'INVALID_REQUEST')
      returning id into v_id;
    perform private.stage_import_row(v_id);
    v_count := v_count + 1;
  end loop;
  update public.import_pages pg set status = 'read', read_at = now(), model = left(p_model, 80),
      input_tokens = greatest(p_input_tokens, 0), output_tokens = greatest(p_output_tokens, 0), error_code = null
    where pg.id = p_page_id;
  perform private.write_audit(v_page.organization_id, v_batch.facility_id, 'import.page_read', 'import_page', p_page_id,
    jsonb_build_object('batch_id', v_batch.id, 'rows', v_count, 'model', left(p_model, 80), 'claimed_by', v_page.claimed_by,
      'input_tokens', p_input_tokens, 'output_tokens', p_output_tokens));
  return jsonb_build_object('page_id', p_page_id, 'rows', v_count);
end $$;

-- Server only (service role): the reader could not read a claimed page (code only, never the provider's text).
create function public.fail_page_extraction(p_page_id uuid, p_claimed_at timestamptz, p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_page public.import_pages;
begin
  select * into v_page from public.import_pages pg where pg.id = p_page_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_page.status <> 'reading' or v_page.claimed_at is distinct from p_claimed_at then raise exception 'CONFLICT'; end if;
  update public.import_pages pg set status = 'failed',
      error_code = coalesce(nullif(left(regexp_replace(coalesce(p_code, ''), '[^A-Z_]', '', 'g'), 40), ''), 'READ_FAILED')
    where pg.id = p_page_id returning * into v_page;
  return jsonb_build_object('page_id', p_page_id, 'status', v_page.status, 'error_code', v_page.error_code);
end $$;

-- ===========================================================================
-- 9. Import and undo
-- ===========================================================================
-- Import the rows that are ready: spreadsheet rows not skipped, photo rows a person reviewed. p_row_ids: only these
-- (each must be importable: NOT_REVIEWED, NOT_READY); null: every importable row. A row that has meanwhile become a
-- duplicate (someone registered the patient) goes back to duplicate; one that fails a check goes to error.
create function public.confirm_import_batch(p_organization_id uuid, p_batch_id uuid, p_row_ids uuid[],
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'batch', p_batch_id, 'rows', to_jsonb(p_row_ids));
  v_existing jsonb;
  v_batch public.import_batches;
  v_row public.import_batch_rows;
  v_page public.import_pages;
  v_saved jsonb;
  v_imported integer := 0;
  v_back integer := 0;
  v_failed integer := 0;
  v_code text;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('confirm_import_batch', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_bulk_importer(p_organization_id);
  v_batch := private.lock_import_batch(p_organization_id, p_batch_id);
  if v_batch.kind = 'photos' then perform private.require_import_reviewer(p_organization_id); end if;
  if p_row_ids is not null then
    if cardinality(p_row_ids) = 0 then raise exception 'INVALID_REQUEST'; end if;
    if exists (select 1 from unnest(p_row_ids) i where not exists (
                 select 1 from public.import_batch_rows r where r.batch_id = p_batch_id and r.id = i)) then
      raise exception 'NOT_FOUND';
    end if;
    if exists (select 1 from public.import_batch_rows r where r.id = any (p_row_ids)
                 and r.source <> 'file' and r.reviewed_at is null) then
      raise exception 'NOT_REVIEWED';
    end if;
    if exists (select 1 from public.import_batch_rows r where r.id = any (p_row_ids) and r.state <> 'ready') then
      raise exception 'NOT_READY';
    end if;
  end if;
  for v_row in select * from public.import_batch_rows r
               where r.batch_id = p_batch_id and r.state = 'ready' and (r.source = 'file' or r.reviewed_at is not null)
                 and (p_row_ids is null or r.id = any (p_row_ids))
               order by r.line_no for update loop
    -- Checked again just before saving: a record registered meanwhile makes the row a duplicate again.
    v_row := private.stage_import_row(v_row.id);
    if v_row.state <> 'ready' then
      v_back := v_back + 1;
      continue;
    end if;
    begin
      v_saved := private.import_one(p_organization_id, v_batch.facility_id, v_row.clean, coalesce(v_row.decision, 'create'),
        v_row.decision_patient_id, v_row.decision_reason, 'import-row:' || v_row.id, p_batch_id, v_row.id);
      update public.import_batch_rows r set state = 'imported', imported_at = now(),
          patient_id = (v_saved ->> 'patient_id')::uuid, import_id = (v_saved ->> 'import_id')::uuid,
          register_set = (v_saved ->> 'register_set')::boolean, patient_row_version = (v_saved ->> 'patient_row_version')::int,
          row_version = r.row_version + 1
        where r.id = v_row.id returning * into v_row;
      -- The page photo becomes a register page document of the patient (once per patient and page).
      if v_row.page_id is not null then
        select * into v_page from public.import_pages pg where pg.id = v_row.page_id;
        if not exists (select 1 from public.patient_documents d where d.patient_id = v_row.patient_id
                         and d.import_page_id = v_page.id and d.removed_at is null) then
          insert into public.patient_documents (id, organization_id, patient_id, storage_path, category, title, mime_type,
              size_bytes, uploaded_by, register_book, register_page, import_page_id)
            values (gen_random_uuid(), p_organization_id, v_row.patient_id, v_page.storage_path, 'register_page',
              left(concat_ws(' · ', 'Register', v_page.register_book, v_page.register_page), 150), v_page.mime_type,
              v_page.size_bytes, v_user, v_page.register_book, v_page.register_page, v_page.id);
        end if;
      end if;
      v_imported := v_imported + 1;
    exception when others then
      v_code := sqlerrm;
      if v_code = 'POSSIBLE_DUPLICATE' then
        perform private.stage_import_row(v_row.id);
        v_back := v_back + 1;
      else
        update public.import_batch_rows r set state = 'error', error_code = left(private.import_error_code(v_code), 40),
            row_version = r.row_version + 1
          where r.id = v_row.id;
        v_failed := v_failed + 1;
      end if;
    end;
  end loop;
  if v_imported > 0 and v_batch.first_imported_at is null then
    update public.import_batches b set first_imported_at = now(), row_version = b.row_version + 1
      where b.id = p_batch_id returning * into v_batch;
  end if;
  perform private.write_audit(p_organization_id, v_batch.facility_id, 'import.batch_confirm', 'import_batch', p_batch_id,
    jsonb_build_object('imported', v_imported, 'duplicate', v_back, 'error', v_failed));
  v_response := jsonb_build_object('imported', v_imported, 'duplicate', v_back, 'error', v_failed,
    'batch', private.import_batch_json(v_batch));
  perform private.idempotency_store('confirm_import_batch', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Has anything happened to this record besides its import? Any row of any other table that points at it (visits,
-- appointments, bills, notes, ...), found through the foreign keys so that tables added later count too, or a
-- document that does not come from an import page.
create function private.patient_has_activity(p_patient_id uuid) returns boolean
language plpgsql stable set search_path = '' as $$
declare
  v_ref record;
  v_found boolean;
begin
  for v_ref in
    select distinct c.conrelid::regclass::text as tbl, a.attname::text as col
    from pg_constraint c
    cross join lateral unnest(c.confkey, c.conkey) as k(ref_attnum, attnum)
    join pg_attribute fa on fa.attrelid = c.confrelid and fa.attnum = k.ref_attnum and fa.attname = 'id'
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum
    where c.contype = 'f' and c.confrelid = 'public.patients'::regclass
      and c.conrelid not in ('public.register_imports'::regclass, 'public.import_batch_rows'::regclass,
                             'public.patient_documents'::regclass)
  loop
    execute format('select exists (select 1 from %s where %I = $1)', v_ref.tbl, v_ref.col) into v_found using p_patient_id;
    if v_found then return true; end if;
  end loop;
  return exists (select 1 from public.patient_documents d where d.patient_id = p_patient_id and d.import_page_id is null);
end $$;

-- Undo a batch within 24 hours of its first import. New records nothing else has touched are removed (kept, hidden);
-- the others are kept and listed. Rows added to an existing record have their import voided, and the register number
-- the import gave it is taken off again.
create function public.undo_import_batch(p_organization_id uuid, p_batch_id uuid, p_reason text, p_idempotency_key text)
  returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'batch', p_batch_id, 'reason', p_reason);
  v_existing jsonb;
  v_batch public.import_batches;
  v_reason text := nullif(regexp_replace(btrim(coalesce(p_reason, '')), '\s+', ' ', 'g'), '');
  v_row public.import_batch_rows;
  v_patient public.patients;
  v_result text;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('undo_import_batch', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_bulk_importer(p_organization_id);
  v_batch := private.lock_import_batch(p_organization_id, p_batch_id);
  if v_batch.first_imported_at is null then raise exception 'NOTHING_TO_UNDO'; end if;
  if now() > v_batch.first_imported_at + interval '24 hours' then raise exception 'UNDO_EXPIRED'; end if;
  if v_reason is null or char_length(v_reason) not between 3 and 300 then raise exception 'REASON_REQUIRED'; end if;
  for v_row in select * from public.import_batch_rows r where r.batch_id = p_batch_id and r.state = 'imported'
               and r.undo_result is null order by r.line_no for update loop
    select * into v_patient from public.patients p where p.id = v_row.patient_id for update;
    if v_row.decision is distinct from 'use_existing' then
      if v_patient.status <> 'active' or v_patient.row_version <> v_row.patient_row_version
         or private.patient_has_activity(v_patient.id)
         or exists (select 1 from public.register_imports ri where ri.patient_id = v_patient.id
                      and ri.id <> v_row.import_id and ri.voided_at is null) then
        v_result := 'kept';
      else
        update public.patients p set status = 'removed', removed_at = now(), removed_by = v_user, remove_reason = v_reason,
            updated_at = now(), updated_by = v_user, row_version = p.row_version + 1
          where p.id = v_patient.id;
        update public.register_imports ri set voided_at = now(), voided_by = v_user where ri.id = v_row.import_id;
        update public.patient_documents d set removed_at = now(), removed_by = v_user, remove_reason = 'other'
          where d.patient_id = v_patient.id and d.import_page_id is not null and d.removed_at is null;
        perform private.write_audit(p_organization_id, v_batch.facility_id, 'patient.remove', 'patient', v_patient.id,
          jsonb_build_object('patient_number', v_patient.patient_number, 'batch_id', p_batch_id));
        v_result := 'removed';
      end if;
    else
      update public.register_imports ri set voided_at = now(), voided_by = v_user where ri.id = v_row.import_id;
      update public.patient_documents d set removed_at = now(), removed_by = v_user, remove_reason = 'other'
        where d.patient_id = v_patient.id and d.removed_at is null
          and d.import_page_id in (select pg.id from public.import_pages pg where pg.batch_id = p_batch_id);
      if v_row.register_set and v_patient.legacy_register_number is not distinct from (v_row.clean ->> 'legacy_register_number') then
        update public.patients p set legacy_register_number = null, register_book = null, register_page = null,
            updated_at = now(), updated_by = v_user, row_version = p.row_version + 1
          where p.id = v_patient.id;
      end if;
      v_result := 'unlinked';
    end if;
    update public.import_batch_rows r set undo_result = v_result, row_version = r.row_version + 1 where r.id = v_row.id;
  end loop;
  update public.import_batches b set undone_at = now(), undone_by = v_user, undo_reason = v_reason,
      row_version = b.row_version + 1
    where b.id = p_batch_id returning * into v_batch;
  v_response := private.import_batch_json(v_batch);
  perform private.write_audit(p_organization_id, v_batch.facility_id, 'import.batch_undo', 'import_batch', p_batch_id,
    jsonb_build_object('removed', v_response #> '{counts,removed}', 'kept', v_response #> '{counts,kept}',
      'unlinked', v_response #> '{counts,unlinked}'));
  perform private.idempotency_store('undo_import_batch', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ===========================================================================
-- 10. Reading batches
-- ===========================================================================
-- The import screen: the clinic's AI setting, what this person may do, and the batches (newest first, at most 100).
create function public.list_import_batches(p_organization_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_org public.organizations;
begin
  perform private.require_user();
  perform private.require_bulk_importer(p_organization_id);
  select * into v_org from public.organizations o where o.id = p_organization_id;
  return jsonb_build_object('ai_enabled', v_org.import_ai_enabled, 'threshold', v_org.import_ai_threshold,
    'ai_enabled_at', v_org.import_ai_enabled_at,
    'ai_enabled_by', (select pr.full_name from public.profiles pr where pr.id = v_org.import_ai_enabled_by),
    'can_review', app.has_permission(p_organization_id, 'patient.documents.read'),
    'can_set_ai', app.has_permission(p_organization_id, 'clinic.settings.manage') and app.has_role(p_organization_id, 'owner'),
    'batches', coalesce((select jsonb_agg(x.j order by x.created_at desc) from (
        select private.import_batch_json(b) as j, b.created_at from public.import_batches b
        where b.organization_id = p_organization_id and app.can_access_facility(p_organization_id, b.facility_id)
        order by b.created_at desc limit 100) x), '[]'::jsonb));
end $$;

-- One batch with its pages and rows. The rows' content: importers for a spreadsheet; reviewers for photos.
create function public.get_import_batch(p_organization_id uuid, p_batch_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_batch public.import_batches;
  v_with boolean;
begin
  perform private.require_user();
  perform private.require_bulk_importer(p_organization_id);
  select * into v_batch from public.import_batches b where b.organization_id = p_organization_id and b.id = p_batch_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_batch.facility_id);
  v_with := v_batch.kind = 'spreadsheet' or app.has_permission(p_organization_id, 'patient.documents.read');
  return private.import_batch_json(v_batch) || jsonb_build_object(
    'with_rows', v_with,
    'ai_enabled', (select o.import_ai_enabled from public.organizations o where o.id = p_organization_id),
    'threshold', (select o.import_ai_threshold from public.organizations o where o.id = p_organization_id),
    'pages', coalesce((select jsonb_agg(private.import_page_json(pg) order by pg.position)
                       from public.import_pages pg where pg.batch_id = p_batch_id), '[]'::jsonb),
    'rows', coalesce((select jsonb_agg(private.import_row_json(r, v_with) order by r.line_no)
                      from public.import_batch_rows r where r.batch_id = p_batch_id), '[]'::jsonb));
end $$;

-- ===========================================================================
-- 11. Register information without voided imports (replaced from 20270226000001)
-- ===========================================================================
create or replace function public.get_register_info(p_organization_id uuid, p_patient_id uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_patient public.patients;
  v_clinical boolean;
  v_imports jsonb;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'patient.read');
  select * into v_patient from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id
    and p.status <> 'removed';
  if not found then raise exception 'NOT_FOUND'; end if;
  v_clinical := app.has_permission(p_organization_id, 'clinical.read') and app.has_permission(p_organization_id, 'clinical.write');
  select coalesce(jsonb_agg(private.register_import_json(r, v_clinical) order by r.imported_at), '[]'::jsonb) into v_imports
    from public.register_imports r where r.organization_id = p_organization_id and r.patient_id = p_patient_id
      and r.voided_at is null;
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

create or replace function public.list_register_diagnoses(p_organization_id uuid, p_patient_id uuid default null) returns jsonb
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
      where r.organization_id = p_organization_id and r.voided_at is null
        and (p_patient_id is null or r.patient_id = p_patient_id)
        and app.can_access_facility(p_organization_id, r.facility_id)
        and not exists (select 1 from public.chronic_enrolments e where e.organization_id = p_organization_id
                          and e.patient_id = r.patient_id and e.programme = d.programme and e.ended_at is null)
      order by r.patient_id, d.programme, r.imported_at desc
      limit 200) x), '[]'::jsonb);
end $$;

-- ===========================================================================
-- 12. Every command that refuses merged patients now refuses removed ones too (PATIENT_REMOVED), and every search
--     or duplicate check that hides merged patients hides removed ones. Each is its latest definition, unchanged
--     otherwise.
-- ===========================================================================
-- public.find_similar_patients: replaced from 20270226000001_ (removed patients refused or hidden).
create or replace function public.find_similar_patients(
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
    where p.organization_id = p_organization_id and p.status not in ('merged', 'removed')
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

-- public.search_patients: replaced from 20270226000001_ (removed patients refused or hidden).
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
        and p.status not in ('merged', 'removed')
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

-- public.list_possible_duplicates: replaced from 20270226000001_ (removed patients refused or hidden).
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
    join public.patients b on b.organization_id = a.organization_id and a.id < b.id and b.status not in ('merged', 'removed')
      and ((a.search_name = b.search_name
            and (a.date_of_birth is null or b.date_of_birth is null
                 or extract(year from a.date_of_birth) = extract(year from b.date_of_birth)))
           or (a.legacy_register_key is not null and a.legacy_register_key = b.legacy_register_key)
           or (a.phone_primary is not null and a.phone_primary in (b.phone_primary, b.phone_secondary))
           or (a.phone_secondary is not null and a.phone_secondary in (b.phone_primary, b.phone_secondary)))
    where a.organization_id = p_organization_id and a.status not in ('merged', 'removed')
      and not exists (select 1 from public.patient_duplicate_dismissals x
                      where x.organization_id = p_organization_id and x.patient_a = a.id and x.patient_b = b.id)
    order by greatest(a.created_at, b.created_at) desc
    limit p_limit;
end $$;

-- public.set_patient_register: replaced from 20270226000001_ (removed patients refused or hidden).
create or replace function public.set_patient_register(p_organization_id uuid, p_patient_id uuid, p_row_version integer,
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
  if v_patient.status = 'merged' then raise exception 'PATIENT_MERGED'; end if; if v_patient.status = 'removed' then raise exception 'PATIENT_REMOVED'; end if;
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

-- public.add_register_page: replaced from 20270226000001_ (removed patients refused or hidden).
create or replace function public.add_register_page(p_organization_id uuid, p_patient_id uuid, p_document_id uuid, p_book text,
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
  if v_patient.status = 'merged' then raise exception 'PATIENT_MERGED'; end if; if v_patient.status = 'removed' then raise exception 'PATIENT_REMOVED'; end if;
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

-- private.lock_patient_for_change: replaced from 20261213000001_ (removed patients refused or hidden).
create or replace function private.lock_patient_for_change(p_organization_id uuid, p_patient_id uuid, p_row_version integer)
returns public.patients
language plpgsql set search_path = '' as $$
declare
  v_patient public.patients;
begin
  perform private.require_permission(p_organization_id, 'patient.update');
  select * into v_patient from public.patients
    where organization_id = p_organization_id and id = p_patient_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_patient.status = 'merged' then raise exception 'PATIENT_MERGED'; end if; if v_patient.status = 'removed' then raise exception 'PATIENT_REMOVED'; end if;
  if v_patient.row_version is distinct from p_row_version then raise exception 'CONFLICT'; end if;
  return v_patient;
end $$;

-- public.check_in_patient: replaced from 20261214000001_ (removed patients refused or hidden).
create or replace function public.check_in_patient(
  p_organization_id uuid,
  p_facility_id uuid,
  p_patient_id uuid,
  p_visit_type text,
  p_priority text,
  p_waiting_for text,
  p_department_id uuid,
  p_assigned_membership_id uuid,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id, 'patient', p_patient_id,
                       'type', p_visit_type, 'priority', p_priority, 'waiting_for', p_waiting_for,
                       'department', p_department_id, 'assigned', p_assigned_membership_id);
  v_existing jsonb;
  v_patient public.patients;
  v_timezone text;
  v_date date;
  v_visit public.visits;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('check_in_patient', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'visit.checkin');
  perform private.require_site_member(p_organization_id, p_facility_id);

  select f.timezone into v_timezone from public.facilities f
    where f.organization_id = p_organization_id and f.id = p_facility_id and f.archived_at is null
    for update;  -- one check-in at a time per site, so tickets are handed out in order
  if not found then raise exception 'NOT_FOUND'; end if;
  select * into v_patient from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_patient.status = 'merged' then raise exception 'PATIENT_MERGED'; end if; if v_patient.status = 'removed' then raise exception 'PATIENT_REMOVED'; end if;
  if p_visit_type is null or p_visit_type not in ('consultation', 'follow_up', 'emergency', 'lab_only', 'procedure') then
    raise exception 'INVALID_VISIT_TYPE';
  end if;
  if coalesce(p_priority, 'normal') not in ('normal', 'urgent') or coalesce(p_waiting_for, 'triage') not in ('triage', 'doctor') then
    raise exception 'INVALID_REQUEST';
  end if;
  perform private.check_assignment(p_organization_id, p_facility_id, p_department_id, p_assigned_membership_id);
  if exists (select 1 from public.visits v where v.patient_id = p_patient_id and v.status in ('checked_in', 'in_care')) then
    raise exception 'ALREADY_CHECKED_IN';
  end if;

  -- The ticket counts per site and per day in the site's own timezone.
  v_date := (now() at time zone v_timezone)::date;
  begin
  insert into public.visits (organization_id, facility_id, patient_id, ticket_number, ticket_date, visit_type, priority,
      waiting_for, department_id, assigned_membership_id, created_by)
    values (p_organization_id, p_facility_id, p_patient_id,
      private.next_number(p_organization_id, p_facility_id, 'visit_ticket', v_date::text), v_date, p_visit_type,
      coalesce(p_priority, 'normal'), coalesce(p_waiting_for, 'triage'), p_department_id, p_assigned_membership_id, v_user)
    returning * into v_visit;
  exception when unique_violation then
    raise exception 'ALREADY_CHECKED_IN';  -- checked in at the same moment at another site
  end;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (p_organization_id, p_facility_id, v_visit.id, 'checked_in', v_user,
            jsonb_build_object('priority', v_visit.priority, 'waiting_for', v_visit.waiting_for));
  perform private.write_audit(p_organization_id, p_facility_id, 'visit.check_in', 'visit', v_visit.id,
    jsonb_build_object('patient_number', v_patient.patient_number, 'ticket', v_visit.ticket_number,
                       'visit_type', v_visit.visit_type, 'priority', v_visit.priority));

  v_response := private.visit_json(v_visit);
  perform private.idempotency_store('check_in_patient', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- app.can_upload_patient_file: replaced from 20261215000001_ (removed patients refused or hidden).
create or replace function app.can_upload_patient_file(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select app.has_permission(f.organization_id, 'patient.documents.upload')
           and exists (select 1 from public.patients p
                       where p.organization_id = f.organization_id and p.id = f.patient_id and p.status not in ('merged', 'removed'))
    from app.patient_file(p_name) f), false);
$$;

-- public.add_patient_document: replaced from 20261215000001_ (removed patients refused or hidden).
create or replace function public.add_patient_document(
  p_organization_id uuid, p_patient_id uuid, p_document_id uuid, p_category text, p_title text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'patient', p_patient_id, 'document', p_document_id,
                       'category', p_category, 'title', p_title);
  v_existing jsonb;
  v_patient public.patients;
  v_object record;
  v_title text := regexp_replace(btrim(coalesce(p_title, '')), '\s+', ' ', 'g');
  v_document public.patient_documents;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('add_patient_document', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'patient.documents.upload');
  select * into v_patient from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_patient.status = 'merged' then raise exception 'PATIENT_MERGED'; end if; if v_patient.status = 'removed' then raise exception 'PATIENT_REMOVED'; end if;
  if p_category is null or p_category not in
     ('identity', 'insurance_card', 'referral', 'external_result', 'imaging', 'consent', 'prescription', 'other') then
    raise exception 'INVALID_CATEGORY';
  end if;
  if char_length(v_title) not between 2 and 150 then raise exception 'INVALID_TITLE'; end if;

  -- The uploaded file must sit exactly where this patient's document belongs.
  select o.name, o.metadata ->> 'mimetype' as mime, (o.metadata ->> 'size')::bigint as size
    into v_object
    from storage.objects o
    where o.bucket_id = 'clinic-files'
      and o.name like 'org/' || p_organization_id || '/patients/' || p_patient_id || '/' || p_document_id || '.%'
    limit 1;
  if not found then raise exception 'FILE_NOT_FOUND'; end if;
  if v_object.mime is null or v_object.mime not in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp') then
    raise exception 'INVALID_FILE';
  end if;
  if coalesce(v_object.size, 0) not between 1 and 10485760 then raise exception 'INVALID_FILE'; end if;
  if exists (select 1 from public.patient_documents d where d.id = p_document_id) then raise exception 'ALREADY_EXISTS'; end if;

  insert into public.patient_documents (id, organization_id, patient_id, storage_path, category, title, mime_type,
      size_bytes, uploaded_by)
    values (p_document_id, p_organization_id, p_patient_id, v_object.name, p_category, v_title, v_object.mime,
      v_object.size, v_user)
    returning * into v_document;
  -- The title may say something clinical: the audit keeps the category only.
  perform private.write_audit(p_organization_id, v_patient.registered_facility_id, 'patient.document_add', 'patient_document',
    p_document_id, jsonb_build_object('patient_number', v_patient.patient_number, 'category', p_category));

  v_response := private.document_json(v_document);
  perform private.idempotency_store('add_patient_document', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- public.merge_patients: replaced from 20261215000001_ (removed patients refused or hidden).
create or replace function public.merge_patients(
  p_organization_id uuid,
  p_keep_id uuid, p_keep_version integer,
  p_merge_id uuid, p_merge_version integer,
  p_reason text,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'keep', p_keep_id, 'keep_version', p_keep_version,
                       'merge', p_merge_id, 'merge_version', p_merge_version, 'reason', p_reason);
  v_existing jsonb;
  v_keep public.patients;
  v_merge public.patients;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_previous jsonb;
  v_merged_record jsonb;
  v_fields text[] := '{}';
  v_moved jsonb;
  v_visits uuid[];
  v_documents uuid[];
  v_identifiers uuid[];
  v_contacts boolean := false;
  v_insurance boolean := false;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('merge_patients', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'patient.merge');
  if p_keep_id = p_merge_id then raise exception 'SAME_PATIENT'; end if;
  if char_length(v_reason) not between 3 and 500 then raise exception 'REASON_REQUIRED'; end if;

  -- Lock both records, always in the same order so two merges cannot block each other.
  perform 1 from public.patients p where p.organization_id = p_organization_id and p.id in (p_keep_id, p_merge_id)
    order by p.id for update;
  select * into v_keep from public.patients p where p.organization_id = p_organization_id and p.id = p_keep_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  select * into v_merge from public.patients p where p.organization_id = p_organization_id and p.id = p_merge_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_keep.status = 'merged' or v_merge.status = 'merged' then raise exception 'PATIENT_MERGED'; end if;
  if v_keep.status = 'removed' or v_merge.status = 'removed' then raise exception 'PATIENT_REMOVED'; end if;
  if v_keep.row_version <> p_keep_version or v_merge.row_version <> p_merge_version then raise exception 'CONFLICT'; end if;
  if exists (select 1 from public.visits v where v.organization_id = p_organization_id and v.patient_id = p_merge_id
             and v.status in ('checked_in', 'in_care')) then
    raise exception 'PATIENT_IN_VISIT';
  end if;

  v_previous := private.patient_record(p_organization_id, p_keep_id);
  v_merged_record := private.patient_record(p_organization_id, p_merge_id);

  -- Details missing on the kept record are taken from the other one.
  v_fields := private.add_if_changed(v_fields, 'date_of_birth', v_keep.date_of_birth, coalesce(v_keep.date_of_birth, v_merge.date_of_birth));
  v_fields := private.add_if_changed(v_fields, 'phone_primary', v_keep.phone_primary, coalesce(v_keep.phone_primary, v_merge.phone_primary));
  v_fields := private.add_if_changed(v_fields, 'phone_secondary', v_keep.phone_secondary,
    coalesce(v_keep.phone_secondary, nullif(v_merge.phone_primary, coalesce(v_keep.phone_primary, v_merge.phone_primary)), v_merge.phone_secondary));
  v_fields := private.add_if_changed(v_fields, 'address_text', v_keep.address_text, coalesce(v_keep.address_text, v_merge.address_text));
  v_fields := private.add_if_changed(v_fields, 'city', v_keep.city, coalesce(v_keep.city, v_merge.city));
  v_fields := private.add_if_changed(v_fields, 'preferred_language', v_keep.preferred_language, coalesce(v_keep.preferred_language, v_merge.preferred_language));
  v_fields := private.add_if_changed(v_fields, 'occupation', v_keep.occupation, coalesce(v_keep.occupation, v_merge.occupation));
  update public.patients k set
      date_of_birth = coalesce(k.date_of_birth, v_merge.date_of_birth),
      dob_is_estimated = case when k.date_of_birth is null then v_merge.dob_is_estimated else k.dob_is_estimated end,
      phone_primary = coalesce(k.phone_primary, v_merge.phone_primary),
      phone_secondary = coalesce(k.phone_secondary,
        nullif(v_merge.phone_primary, coalesce(k.phone_primary, v_merge.phone_primary)), v_merge.phone_secondary),
      address_text = coalesce(k.address_text, v_merge.address_text),
      city = coalesce(k.city, v_merge.city),
      preferred_language = coalesce(k.preferred_language, v_merge.preferred_language),
      occupation = coalesce(k.occupation, v_merge.occupation)
    where k.organization_id = p_organization_id and k.id = p_keep_id;

  -- Move what belongs to the person.
  with moved as (update public.visits v set patient_id = p_keep_id
                 where v.organization_id = p_organization_id and v.patient_id = p_merge_id returning v.id)
    select coalesce(array_agg(id), '{}') into v_visits from moved;
  with moved as (update public.patient_documents d set patient_id = p_keep_id
                 where d.organization_id = p_organization_id and d.patient_id = p_merge_id returning d.id)
    select coalesce(array_agg(id), '{}') into v_documents from moved;
  -- Identity documents: the same document can exist only once per clinic, so no clash is possible;
  -- the kept record may end up with more than one document of a type (old and new card).
  with moved as (update public.patient_identifiers i set patient_id = p_keep_id
                 where i.organization_id = p_organization_id and i.patient_id = p_merge_id returning i.id)
    select coalesce(array_agg(id), '{}') into v_identifiers from moved;
  if cardinality(v_identifiers) > 0 then v_fields := v_fields || 'identifiers'::text; end if;
  if not exists (select 1 from public.patient_emergency_contacts c where c.patient_id = p_keep_id) then
    update public.patient_emergency_contacts c set patient_id = p_keep_id
      where c.organization_id = p_organization_id and c.patient_id = p_merge_id;
    v_contacts := found;
  end if;
  if not exists (select 1 from public.patient_insurance n where n.patient_id = p_keep_id) then
    update public.patient_insurance n set patient_id = p_keep_id
      where n.organization_id = p_organization_id and n.patient_id = p_merge_id;
    v_insurance := found;
  end if;
  if v_contacts then v_fields := v_fields || 'emergency_contacts'::text; end if;
  if v_insurance then v_fields := v_fields || 'insurance'::text; end if;

  update public.patients m set status = 'merged', merged_into_patient_id = p_keep_id, updated_at = now(),
      updated_by = v_user, row_version = row_version + 1
    where m.organization_id = p_organization_id and m.id = p_merge_id;

  v_moved := jsonb_build_object('visits', to_jsonb(v_visits), 'documents', to_jsonb(v_documents),
    'identifiers', to_jsonb(v_identifiers), 'emergency_contacts', v_contacts, 'insurance', v_insurance,
    'fields_filled', to_jsonb(v_fields));
  insert into public.patient_merges (organization_id, kept_patient_id, merged_patient_id, reason, merged_record, moved, merged_by)
    values (p_organization_id, p_keep_id, p_merge_id, v_reason, v_merged_record, v_moved, v_user);
  -- The kept record changes version (its previous state is kept) even when nothing was filled in.
  perform private.record_patient_change(v_keep, 'merge', v_fields, v_previous);
  -- The audit names the numbers, not the people. The reason is free text: kept in patient_merges only.
  perform private.write_audit(p_organization_id, v_merge.registered_facility_id, 'patient.merged_into', 'patient', p_merge_id,
    jsonb_build_object('patient_number', v_merge.patient_number, 'kept_number', v_keep.patient_number));

  v_response := jsonb_build_object('kept_patient_id', p_keep_id, 'merged_patient_id', p_merge_id, 'moved', v_moved);
  perform private.idempotency_store('merge_patients', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- public.book_appointment: replaced from 20261220000001_ (removed patients refused or hidden).
create or replace function public.book_appointment(
  p_organization_id uuid, p_facility_id uuid, p_patient_id uuid, p_membership_id uuid, p_starts_at timestamptz,
  p_appointment_type text, p_note text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id, 'patient', p_patient_id,
                       'member', p_membership_id, 'starts', p_starts_at, 'type', p_appointment_type, 'note', p_note);
  v_existing jsonb;
  v_note text := nullif(private.clean_label(p_note), '');
  v_status text;
  v_ends timestamptz;
  v_a public.appointments;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('book_appointment', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'appointment.manage');
  perform private.require_site_member(p_organization_id, p_facility_id);
  select p.status into v_status from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_status = 'merged' then raise exception 'PATIENT_MERGED'; end if; if v_status = 'removed' then raise exception 'PATIENT_REMOVED'; end if;
  if p_appointment_type is null or p_appointment_type not in ('consultation', 'follow_up', 'procedure') then
    raise exception 'INVALID_VISIT_TYPE';
  end if;
  if char_length(v_note) > 200 then raise exception 'NOTE_TOO_LONG'; end if;
  v_ends := private.check_booking(p_organization_id, p_facility_id, p_membership_id, p_patient_id, p_starts_at, null);

  insert into public.appointments (organization_id, facility_id, patient_id, membership_id, starts_at, ends_at,
      appointment_type, note, booked_by)
    values (p_organization_id, p_facility_id, p_patient_id, p_membership_id, p_starts_at, v_ends, p_appointment_type,
      v_note, v_user)
    returning * into v_a;
  insert into public.appointment_events (organization_id, facility_id, appointment_id, event, actor_user_id, details)
    values (p_organization_id, p_facility_id, v_a.id, 'booked', v_user,
            jsonb_build_object('starts_at', v_a.starts_at, 'membership_id', v_a.membership_id));
  perform private.write_audit(p_organization_id, p_facility_id, 'appointment.book', 'appointment', v_a.id,
    private.appointment_audit(v_a));
  v_response := private.appointment_json(v_a);
  perform private.idempotency_store('book_appointment', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- private.lock_clinical_patient: replaced from 20261222000001_ (removed patients refused or hidden).
create or replace function private.lock_clinical_patient(p_organization_id uuid, p_patient_id uuid) returns public.patients
language plpgsql set search_path = '' as $$
declare
  v_patient public.patients;
begin
  select * into v_patient from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_patient.status = 'merged' then raise exception 'PATIENT_MERGED'; end if; if v_patient.status = 'removed' then raise exception 'PATIENT_REMOVED'; end if;
  return v_patient;
end $$;

-- public.export_patient_record: replaced from 20270113000001_ (removed patients refused or hidden).
create or replace function public.export_patient_record(p_organization_id uuid, p_patient_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_patient public.patients;
  v_visits jsonb;
  v_lab jsonb;
  v_documents jsonb;
  v_notes integer;
  v_letterhead public.facilities;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'patient.record.export');
  -- The permission alone never shows medical content to someone who cannot read it on screen.
  perform private.require_clinical_reader(p_organization_id);
  if p_reason is null or p_reason not in ('patient_request', 'transfer_of_care', 'legal_request', 'other') then
    raise exception 'INVALID_REQUEST';
  end if;
  select * into v_patient from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_patient.status = 'merged' then raise exception 'PATIENT_MERGED'; end if; if v_patient.status = 'removed' then raise exception 'PATIENT_REMOVED'; end if;

  -- Every visit at a site the person may access, oldest first, with its signed notes only (never a draft).
  select coalesce(jsonb_agg(private.visit_outcome_json(v) || jsonb_build_object(
           'facility_name', f.name, 'timezone', f.timezone,
           'assigned_name', (select pr.full_name from public.memberships m join public.profiles pr on pr.id = m.user_id
                             where m.id = v.assigned_membership_id),
           'notes', coalesce((select jsonb_agg((private.note_json(n) - 'draft' - 'amend_reason') order by n.started_at)
                              from public.clinical_notes n where n.visit_id = v.id and n.current_version > 0), '[]'::jsonb))
           order by v.checked_in_at), '[]'::jsonb)
    into v_visits
    from public.visits v join public.facilities f on f.organization_id = v.organization_id and f.id = v.facility_id
    where v.organization_id = p_organization_id and v.patient_id = v_patient.id
      and app.can_access_facility(p_organization_id, v.facility_id);
  select coalesce(sum(jsonb_array_length(x -> 'notes')), 0) into v_notes from jsonb_array_elements(v_visits) x;

  -- Validated lab results, as the record shows them (06.13), oldest first.
  select coalesce(jsonb_agg(private.lab_order_reader_json(o.id) || jsonb_build_object('timezone', f.timezone, 'facility_name', f.name)
           order by o.created_at), '[]'::jsonb) into v_lab
    from public.lab_orders o join public.facilities f on f.id = o.facility_id
    where o.organization_id = p_organization_id and o.patient_id = v_patient.id
      and app.can_access_facility(p_organization_id, o.facility_id)
      and exists (select 1 from public.lab_order_items it where it.order_id = o.id and it.validated_version > 0 and it.status <> 'cancelled');

  -- Uploaded files: titles and dates only; the files are opened one by one from the record.
  select coalesce(jsonb_agg(private.document_json(d) order by d.uploaded_at), '[]'::jsonb) into v_documents
    from public.patient_documents d
    where d.organization_id = p_organization_id and d.patient_id = v_patient.id and d.removed_at is null;

  select * into v_letterhead from public.facilities f
    where f.organization_id = p_organization_id and f.id = v_patient.registered_facility_id;

  perform private.write_audit(p_organization_id, v_patient.registered_facility_id, 'patient.record_export', 'patient', v_patient.id,
    jsonb_build_object('patient_number', v_patient.patient_number, 'section', p_reason,
      'visits', jsonb_array_length(v_visits), 'notes', v_notes, 'lab_orders', jsonb_array_length(v_lab),
      'documents', jsonb_array_length(v_documents)));

  return jsonb_build_object(
    'clinic', jsonb_build_object('name', (select o.name from public.organizations o where o.id = p_organization_id)),
    'site', jsonb_build_object('name', v_letterhead.name, 'address', v_letterhead.address, 'phone', v_letterhead.phone,
      'timezone', v_letterhead.timezone),
    'sites', coalesce((select jsonb_agg(f.name order by f.name) from public.facilities f
                       where f.organization_id = p_organization_id and app.can_access_facility(p_organization_id, f.id)), '[]'::jsonb),
    'printed_at', now(),
    'printed_by', (select pr.full_name from public.profiles pr where pr.id = auth.uid()),
    'reason', p_reason,
    'patient', private.patient_record(p_organization_id, v_patient.id),
    'clinical', private.patient_clinical(p_organization_id, v_patient.id),
    'visits', v_visits,
    'lab', v_lab,
    'documents', v_documents);
end $$;

-- public.start_patient_bill: replaced from 20270128000001_ (removed patients refused or hidden).
create or replace function public.start_patient_bill(
  p_organization_id uuid, p_facility_id uuid, p_patient_id uuid, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id, 'patient', p_patient_id);
  v_existing jsonb;
  v_patient public.patients;
  v_id uuid;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('start_patient_bill', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'invoice.create');
  perform private.require_site_member(p_organization_id, p_facility_id);
  if not exists (select 1 from public.facilities f where f.organization_id = p_organization_id and f.id = p_facility_id
                 and f.archived_at is null) then
    raise exception 'NOT_FOUND';
  end if;
  select * into v_patient from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_patient.status = 'merged' then raise exception 'PATIENT_MERGED'; end if; if v_patient.status = 'removed' then raise exception 'PATIENT_REMOVED'; end if;

  select i.id into v_id from public.invoices i
    where i.organization_id = p_organization_id and i.facility_id = p_facility_id and i.patient_id = p_patient_id
      and i.kind = 'patient' and i.status = 'draft';
  if v_id is null then
    insert into public.invoices (organization_id, facility_id, kind, patient_id, currency, created_by)
      values (p_organization_id, p_facility_id, 'patient', p_patient_id,
              (select o.default_currency from public.organizations o where o.id = p_organization_id), v_user)
      returning id into v_id;
    perform private.write_audit(p_organization_id, p_facility_id, 'invoice.create', 'invoice', v_id,
      jsonb_build_object('patient_number', v_patient.patient_number, 'source', 'patient'));
  end if;
  v_response := private.invoice_json(v_id);
  perform private.idempotency_store('start_patient_bill', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- public.search_lab_patients: replaced from 20270210000001_ (removed patients refused or hidden).
create or replace function public.search_lab_patients(p_organization_id uuid, p_query text, p_sex text default null, p_limit integer default 10)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_query text := nullif(btrim(coalesce(p_query, '')), '');
  v_patterns text[];
  v_digits text;
  v_number text;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'lab.walk_in');
  if v_query is null or char_length(v_query) not between 2 and 100 or p_limit not between 1 and 25
     or (p_sex is not null and p_sex not in ('female', 'male', 'other', 'unknown')) then
    raise exception 'INVALID_REQUEST';
  end if;
  select coalesce(array_agg('%' || replace(replace(replace(w, '\', '\\'), '%', '\%'), '_', '\_') || '%'), '{}')
    into v_patterns from unnest(array_remove(string_to_array(private.normalize_name(v_query), ' '), '')) w;
  v_digits := regexp_replace(v_query, '\D', '', 'g');
  v_number := upper(regexp_replace(v_query, '^([A-Za-z0-9]{2,6})-0*([0-9]{1,6})$', '\1-'));
  if v_number <> upper(v_query) then v_number := v_number || lpad(substring(v_query from '([0-9]{1,6})$'), 6, '0'); end if;
  return coalesce((
    select jsonb_agg(private.lab_patient_json(y.id) || jsonb_build_object('match', y.m) order by y.rank, y.search_name, y.created_at desc)
    from (select x.* from (
      select p.id, p.search_name, p.created_at,
        case when p.patient_number = v_number or right(p.patient_number, 7) = '-' || lpad(v_digits, 6, '0') and v_query ~ '^[0-9]{1,6}$' then 'number'
             when char_length(v_digits) >= 6 and char_length(v_digits) = char_length(regexp_replace(v_query, '[\s+().-]', '', 'g'))
                  and (p.phone_primary like '%' || v_digits || '%' or p.phone_secondary like '%' || v_digits || '%') then 'phone'
             when cardinality(v_patterns) > 0 and p.search_name like all (v_patterns) then 'name' end as m,
        case when p.patient_number = v_number then 0 else 1 end as rank
      from public.patients p
      where p.organization_id = p_organization_id and p.status not in ('merged', 'removed') and (p_sex is null or p.sex = p_sex)
    ) x
    where x.m is not null
    order by x.rank, x.search_name, x.created_at desc
    limit p_limit) y), '[]'::jsonb);
end $$;

-- private.register_lab_patient: replaced from 20270210000001_ (removed patients refused or hidden).
create or replace function private.register_lab_patient(p_organization_id uuid, p_facility_id uuid, p_patient jsonb, p_confirm boolean,
  p_user uuid) returns uuid
language plpgsql set search_path = '' as $$
declare
  v_org public.organizations;
  v_code text;
  v_family text := regexp_replace(btrim(coalesce(p_patient ->> 'family_name', '')), '\s+', ' ', 'g');
  v_given text := regexp_replace(btrim(coalesce(p_patient ->> 'given_names', '')), '\s+', ' ', 'g');
  v_sex text := p_patient ->> 'sex';
  v_phone text := nullif(btrim(coalesce(p_patient ->> 'phone', '')), '');
  v_dob date;
  v_age integer;
  v_estimated boolean := false;
  v_name text;
  v_number text;
  v_id uuid;
begin
  if jsonb_typeof(p_patient) is distinct from 'object' then raise exception 'INVALID_REQUEST'; end if;
  begin
    v_dob := (p_patient ->> 'date_of_birth')::date;
    v_age := (p_patient ->> 'estimated_age_years')::integer;
  exception when others then
    raise exception 'INVALID_DATE_OF_BIRTH';
  end;
  select * into v_org from public.organizations where id = p_organization_id;
  select code into v_code from public.facilities
    where id = p_facility_id and organization_id = p_organization_id and archived_at is null
    for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if char_length(v_family) not between 1 and 100 or char_length(v_given) not between 1 and 150 then
    raise exception 'INVALID_NAME';
  end if;
  if v_sex is null or v_sex not in ('female', 'male', 'other', 'unknown') then raise exception 'INVALID_SEX'; end if;
  if v_dob is not null and v_age is not null then raise exception 'DOB_OR_AGE'; end if;
  if v_age is not null then
    if v_age not between 0 and 130 then raise exception 'INVALID_DATE_OF_BIRTH'; end if;
    v_dob := (current_date - make_interval(years => v_age))::date;
    v_estimated := true;
  end if;
  if v_dob is not null and (v_dob > current_date or v_dob < current_date - interval '130 years') then
    raise exception 'INVALID_DATE_OF_BIRTH';
  end if;
  if v_dob is null and v_org.require_date_of_birth then raise exception 'DATE_OF_BIRTH_REQUIRED'; end if;
  if v_phone is not null and v_phone !~ '^\+[1-9][0-9]{7,14}$' then raise exception 'INVALID_PHONE'; end if;

  -- The same name (and birth year) or phone as a patient on file: ask the lab to pick them, or confirm a new patient.
  v_name := private.normalize_name(v_family || ' ' || v_given);
  if not coalesce(p_confirm, false) and exists (
      select 1 from public.patients p
      where p.organization_id = p_organization_id and p.status not in ('merged', 'removed')
        and ((p.search_name = v_name and char_length(v_name) > 2
              and (v_dob is null or p.date_of_birth is null or extract(year from p.date_of_birth) = extract(year from v_dob)))
             or (v_phone is not null and (p.phone_primary = v_phone or p.phone_secondary = v_phone)))) then
    raise exception 'POSSIBLE_DUPLICATE';
  end if;

  loop
    v_number := v_code || '-' || lpad(private.next_number(p_organization_id, p_facility_id, 'patient', 'all')::text, 6, '0');
    exit when not exists (select 1 from public.patients
                          where organization_id = p_organization_id and patient_number = v_number);
  end loop;
  insert into public.patients (organization_id, registered_facility_id, patient_number, family_name, given_names,
      sex, date_of_birth, dob_is_estimated, phone_primary, registered_at_lab, created_by, updated_by)
    values (p_organization_id, p_facility_id, v_number, v_family, v_given, v_sex, v_dob, v_estimated, v_phone, true,
      p_user, p_user)
    returning id into v_id;
  perform private.write_audit(p_organization_id, p_facility_id, 'patient.register', 'patient', v_id,
    jsonb_build_object('patient_number', v_number, 'dob_estimated', v_estimated, 'identifier_count', 0, 'source', 'lab'));
  return v_id;
end $$;

-- public.create_walk_in_lab_request: replaced from 20270210000001_ (removed patients refused or hidden).
create or replace function public.create_walk_in_lab_request(
  p_organization_id uuid, p_facility_id uuid, p_patient_id uuid, p_new_patient jsonb, p_test_ids uuid[],
  p_prescriber text, p_urgent boolean, p_confirm_new_patient boolean, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id, 'patient', p_patient_id,
                       'new', p_new_patient, 'tests', p_test_ids, 'prescriber', p_prescriber, 'urgent', p_urgent,
                       'confirm', p_confirm_new_patient);
  v_existing jsonb;
  v_tz text;
  v_patient public.patients;
  v_patient_id uuid := p_patient_id;
  v_created boolean := false;
  v_visit public.visits;
  v_date date;
  v_prescriber text := nullif(private.clean_label(p_prescriber), '');
  v_order jsonb;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('create_walk_in_lab_request', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'lab.walk_in');
  perform private.require_site_member(p_organization_id, p_facility_id);
  if (p_patient_id is null) = (p_new_patient is null) or p_urgent is null then raise exception 'INVALID_REQUEST'; end if;
  if v_prescriber is not null and char_length(v_prescriber) not between 2 and 120 then raise exception 'PRESCRIBER_REQUIRED'; end if;
  -- The tests are checked before a patient is created.
  if p_test_ids is null or cardinality(p_test_ids) not between 1 and 20
     or cardinality(p_test_ids) <> (select count(distinct x) from unnest(p_test_ids) x)
     or (select count(*) from public.lab_tests t where t.organization_id = p_organization_id and t.id = any (p_test_ids)
         and t.archived_at is null) <> cardinality(p_test_ids) then
    raise exception 'INVALID_TESTS';
  end if;

  select f.timezone into v_tz from public.facilities f
    where f.organization_id = p_organization_id and f.id = p_facility_id and f.archived_at is null
    for update;  -- one check-in at a time per site, so tickets are handed out in order
  if not found then raise exception 'NOT_FOUND'; end if;

  if v_patient_id is null then
    v_patient_id := private.register_lab_patient(p_organization_id, p_facility_id, p_new_patient, p_confirm_new_patient, v_user);
    v_created := true;
  end if;
  select * into v_patient from public.patients p where p.organization_id = p_organization_id and p.id = v_patient_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_patient.status = 'merged' then raise exception 'PATIENT_MERGED'; end if; if v_patient.status = 'removed' then raise exception 'PATIENT_REMOVED'; end if;

  -- Already here today (any visit at this site): the request joins that visit. At another site: refused.
  select * into v_visit from public.visits v where v.patient_id = v_patient_id and v.status in ('checked_in', 'in_care') for update;
  if found and v_visit.facility_id <> p_facility_id then raise exception 'ALREADY_CHECKED_IN'; end if;
  if not found then
    v_date := (now() at time zone v_tz)::date;
    begin
      insert into public.visits (organization_id, facility_id, patient_id, ticket_number, ticket_date, visit_type, priority,
          waiting_for, created_by)
        values (p_organization_id, p_facility_id, v_patient_id,
          private.next_number(p_organization_id, p_facility_id, 'visit_ticket', v_date::text), v_date, 'lab_only',
          case when p_urgent then 'urgent' else 'normal' end, 'lab', v_user)
        returning * into v_visit;
    exception when unique_violation then
      raise exception 'ALREADY_CHECKED_IN';
    end;
    insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
      values (p_organization_id, p_facility_id, v_visit.id, 'checked_in', v_user,
              jsonb_build_object('priority', v_visit.priority, 'waiting_for', 'lab'));
    perform private.write_audit(p_organization_id, p_facility_id, 'visit.check_in', 'visit', v_visit.id,
      jsonb_build_object('patient_number', v_patient.patient_number, 'ticket', v_visit.ticket_number,
                         'visit_type', 'lab_only', 'priority', v_visit.priority, 'source', 'lab'));
  end if;

  -- The request and its bill lines (create_lab_order checks the tests again and writes the audit).
  v_order := public.create_lab_order(p_organization_id, v_visit.id,
    case when v_prescriber is null then 'walk_in' else 'external' end, v_prescriber, null, p_urgent, p_test_ids,
    'walk_in:' || p_idempotency_key);

  v_response := private.lab_order_detail((v_order ->> 'id')::uuid)
    || jsonb_build_object('patient_created', v_created, 'visit_id', v_visit.id);
  perform private.idempotency_store('create_walk_in_lab_request', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- private.open_visit: replaced from 20270216000001_ (removed patients refused or hidden).
create or replace function private.open_visit(p_organization_id uuid, p_facility_id uuid, p_patient_id uuid, p_visit_type text,
  p_priority text, p_assigned_membership_id uuid, p_user uuid) returns public.visits
language plpgsql set search_path = '' as $$
declare
  v_patient public.patients;
  v_timezone text;
  v_date date;
  v_visit public.visits;
begin
  select f.timezone into v_timezone from public.facilities f
    where f.organization_id = p_organization_id and f.id = p_facility_id and f.archived_at is null
    for update;  -- one arrival at a time per site, so tickets are handed out in order
  if not found then raise exception 'NOT_FOUND'; end if;
  select * into v_patient from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_patient.status = 'merged' then raise exception 'PATIENT_MERGED'; end if; if v_patient.status = 'removed' then raise exception 'PATIENT_REMOVED'; end if;
  if p_visit_type is null or p_visit_type not in ('consultation', 'follow_up', 'emergency', 'lab_only', 'procedure') then
    raise exception 'INVALID_VISIT_TYPE';
  end if;
  perform private.check_assignment(p_organization_id, p_facility_id, null, p_assigned_membership_id);
  if exists (select 1 from public.visits v where v.patient_id = p_patient_id and v.status in ('checked_in', 'in_care')) then
    raise exception 'ALREADY_CHECKED_IN';
  end if;
  v_date := (now() at time zone v_timezone)::date;
  begin
  insert into public.visits (organization_id, facility_id, patient_id, ticket_number, ticket_date, visit_type, priority,
      waiting_for, assigned_membership_id, created_by)
    values (p_organization_id, p_facility_id, p_patient_id,
      private.next_number(p_organization_id, p_facility_id, 'visit_ticket', v_date::text), v_date, p_visit_type,
      p_priority, 'doctor', p_assigned_membership_id, p_user)
    returning * into v_visit;
  exception when unique_violation then
    raise exception 'ALREADY_CHECKED_IN';
  end;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (p_organization_id, p_facility_id, v_visit.id, 'checked_in', p_user,
            jsonb_build_object('priority', v_visit.priority, 'waiting_for', v_visit.waiting_for));
  perform private.write_audit(p_organization_id, p_facility_id, 'visit.check_in', 'visit', v_visit.id,
    jsonb_build_object('patient_number', v_patient.patient_number, 'ticket', v_visit.ticket_number,
                       'visit_type', v_visit.visit_type, 'priority', v_visit.priority));
  return v_visit;
end $$;

-- public.add_walk_in_card: replaced from 20270218000001_ (removed patients refused or hidden).
create or replace function public.add_walk_in_card(p_organization_id uuid, p_facility_id uuid, p_patient_id uuid,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id, 'patient', p_patient_id);
  v_existing jsonb;
  v_card public.walk_in_cards;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('add_walk_in_card', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not private.can_arrive(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  perform private.require_site_member(p_organization_id, p_facility_id);
  if not exists (select 1 from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id
                   and p.status not in ('merged', 'removed')) then
    raise exception 'NOT_FOUND';
  end if;
  if exists (select 1 from public.visits v where v.patient_id = p_patient_id and v.status in ('checked_in', 'in_care')) then
    raise exception 'ALREADY_CHECKED_IN';
  end if;
  -- An open card from an earlier day is closed first; today's is reused.
  update public.walk_in_cards c set removed_at = now(), updated_at = now(), row_version = c.row_version + 1
    where c.organization_id = p_organization_id and c.facility_id = p_facility_id and c.patient_id = p_patient_id
      and c.visit_id is null and c.removed_at is null
      and c.card_date < (now() at time zone private.site_timezone(p_organization_id, p_facility_id))::date;
  select * into v_card from public.walk_in_cards c
    where c.organization_id = p_organization_id and c.facility_id = p_facility_id and c.patient_id = p_patient_id
      and c.visit_id is null and c.removed_at is null;
  if not found then
    insert into public.walk_in_cards (organization_id, facility_id, patient_id, card_date, created_by)
      values (p_organization_id, p_facility_id, p_patient_id,
              (now() at time zone private.site_timezone(p_organization_id, p_facility_id))::date, v_user)
      returning * into v_card;
    perform private.write_audit(p_organization_id, p_facility_id, 'walk_in.add', 'walk_in_card', v_card.id,
      jsonb_build_object('patient_number', (select p.patient_number from public.patients p where p.id = p_patient_id)));
  end if;
  v_response := jsonb_build_object('walk_in_id', v_card.id, 'row_version', v_card.row_version);
  perform private.idempotency_store('add_walk_in_card', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- public.check_in_service: replaced from 20270225000001_ (removed patients refused or hidden).
create or replace function public.check_in_service(
  p_organization_id uuid, p_facility_id uuid, p_patient_id uuid, p_service text, p_urgent boolean, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id, 'patient', p_patient_id,
                       'service', p_service, 'urgent', p_urgent);
  v_existing jsonb;
  v_tz text;
  v_date date;
  v_patient public.patients;
  v_visit public.visits;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('check_in_service', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not (private.can_arrive(p_organization_id) or app.has_permission(p_organization_id, 'lab.walk_in')
          or app.has_permission(p_organization_id, 'pharmacy.dispense')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  if p_service is null or p_service not in ('lab', 'pharmacy', 'imaging') then raise exception 'INVALID_REQUEST'; end if;
  if not (private.can_arrive(p_organization_id)
          or (p_service = 'lab' and app.has_permission(p_organization_id, 'lab.walk_in'))
          or (p_service = 'pharmacy' and app.has_permission(p_organization_id, 'pharmacy.dispense'))) then
    raise exception 'PERMISSION_DENIED';
  end if;
  perform private.require_site_member(p_organization_id, p_facility_id);
  if not private.service_enabled(p_organization_id, p_service) then raise exception 'SERVICE_OFF'; end if;
  perform private.require_check_in_price(p_organization_id, p_service || '_only', p_urgent);
  select f.timezone into v_tz from public.facilities f
    where f.organization_id = p_organization_id and f.id = p_facility_id and f.archived_at is null
    for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  select * into v_patient from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_patient.status = 'merged' then raise exception 'PATIENT_MERGED'; end if; if v_patient.status = 'removed' then raise exception 'PATIENT_REMOVED'; end if;
  if exists (select 1 from public.visits v where v.patient_id = p_patient_id and v.status in ('checked_in', 'in_care')) then
    raise exception 'ALREADY_CHECKED_IN';
  end if;
  v_date := (now() at time zone v_tz)::date;
  begin
    insert into public.visits (organization_id, facility_id, patient_id, ticket_number, ticket_date, visit_type, priority,
        waiting_for, service, created_by)
      values (p_organization_id, p_facility_id, p_patient_id,
        private.next_number(p_organization_id, p_facility_id, 'visit_ticket', v_date::text), v_date,
        p_service || '_only', case when coalesce(p_urgent, false) then 'urgent' else 'normal' end, p_service, p_service, v_user)
      returning * into v_visit;
  exception when unique_violation then
    raise exception 'ALREADY_CHECKED_IN';
  end;
  insert into public.queue_events (organization_id, facility_id, visit_id, event, actor_user_id, details)
    values (p_organization_id, p_facility_id, v_visit.id, 'checked_in', v_user,
            jsonb_build_object('priority', v_visit.priority, 'waiting_for', p_service));
  perform private.write_audit(p_organization_id, p_facility_id, 'visit.check_in', 'visit', v_visit.id,
    jsonb_build_object('patient_number', v_patient.patient_number, 'ticket', v_visit.ticket_number,
                       'visit_type', v_visit.visit_type, 'priority', v_visit.priority, 'service', p_service,
                       'number', private.service_label(v_visit)));
  v_response := private.visit_json(v_visit) || jsonb_build_object('service', v_visit.service,
    'service_label', private.service_label(v_visit));
  perform private.idempotency_store('check_in_service', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ===========================================================================
-- 13. Rights
-- ===========================================================================
revoke execute on function public.create_import_batch(uuid, uuid, text, text, text),
  public.stage_import_rows(uuid, uuid, jsonb, text),
  public.decide_import_row(uuid, uuid, integer, text, uuid, text, text),
  public.add_import_page(uuid, uuid, uuid, text, text, text),
  public.open_import_page(uuid, uuid),
  public.add_page_row(uuid, uuid, jsonb, text),
  public.review_import_row(uuid, uuid, integer, text, jsonb, text, text),
  public.set_import_ai(uuid, boolean, numeric, text),
  public.claim_import_page(uuid, uuid),
  public.save_page_extraction(uuid, timestamptz, jsonb, text, integer, integer),
  public.fail_page_extraction(uuid, timestamptz, text),
  public.confirm_import_batch(uuid, uuid, uuid[], text),
  public.undo_import_batch(uuid, uuid, text, text),
  public.list_import_batches(uuid),
  public.get_import_batch(uuid, uuid) from public, anon;
grant execute on function public.create_import_batch(uuid, uuid, text, text, text),
  public.stage_import_rows(uuid, uuid, jsonb, text),
  public.decide_import_row(uuid, uuid, integer, text, uuid, text, text),
  public.add_import_page(uuid, uuid, uuid, text, text, text),
  public.open_import_page(uuid, uuid),
  public.add_page_row(uuid, uuid, jsonb, text),
  public.review_import_row(uuid, uuid, integer, text, jsonb, text, text),
  public.set_import_ai(uuid, boolean, numeric, text),
  public.claim_import_page(uuid, uuid),
  public.confirm_import_batch(uuid, uuid, uuid[], text),
  public.undo_import_batch(uuid, uuid, text, text),
  public.list_import_batches(uuid),
  public.get_import_batch(uuid, uuid) to authenticated;
-- The AI reader's results are saved by the server function only (service key), never by the browser.
grant execute on function public.save_page_extraction(uuid, timestamptz, jsonb, text, integer, integer),
  public.fail_page_extraction(uuid, timestamptz, text) to service_role;
revoke execute on function private.import_one(uuid, uuid, jsonb, text, uuid, text, text, uuid, uuid),
  private.import_error_code(text), private.import_in_file_matches(uuid, uuid, integer, jsonb),
  private.stage_import_row(uuid), private.import_row_json(public.import_batch_rows, boolean),
  private.import_batch_json(public.import_batches), private.import_page_json(public.import_pages),
  private.lock_import_batch(uuid, uuid), private.require_bulk_importer(uuid), private.require_import_reviewer(uuid),
  private.patient_has_activity(uuid) from public;
grant execute on function app.import_file(text), app.can_upload_import_file(text), app.can_read_import_file(text)
  to authenticated;
