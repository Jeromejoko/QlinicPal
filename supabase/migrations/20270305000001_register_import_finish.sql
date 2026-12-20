-- 02.12 Register import: finishing work (docs/feature-specs/02.12-import-finish.md).
-- 1. TD-244: discard a batch with nothing imported (lines and pages deleted; the batch stays, marked discarded).
-- 2. TD-245: a reviewer stops a stuck reading; a late answer from the reader is refused.
-- 3. TD-241: other conditions from the register, as free text to confirm (nurses and doctors only).
-- 4. TD-262: DHIS2 "new patients" counts a patient at their first visit at the site; the report shows imports.
-- Never names, phones, history or condition text in the audit trail.

-- ===========================================================================
-- 1. Discarded batches
-- ===========================================================================
alter table public.import_batches
  add column discarded_at timestamptz,
  add column discarded_by uuid references public.profiles (id),
  add constraint import_batches_discarded check ((discarded_at is null) = (discarded_by is null)),
  add constraint import_batches_discard_before_import check (discarded_at is null or first_imported_at is null);
-- Replaced from 20270227000001: a discarded batch is refused by every command.
create or replace function private.lock_import_batch(p_organization_id uuid, p_batch_id uuid) returns public.import_batches
language plpgsql set search_path = '' as $$
declare
  v_batch public.import_batches;
begin
  select * into v_batch from public.import_batches b
    where b.organization_id = p_organization_id and b.id = p_batch_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_batch.facility_id);
  if v_batch.discarded_at is not null then raise exception 'BATCH_DISCARDED'; end if;
  if v_batch.undone_at is not null then raise exception 'BATCH_UNDONE'; end if;
  return v_batch;
end $$;

-- Discard a batch nothing was imported from: its lines and pages go (they hold patient details nobody needs any more),
-- the batch stays, marked. Returns the page photo paths, which the browser then deletes (import_files_delete).
create function public.discard_import_batch(p_organization_id uuid, p_batch_id uuid, p_idempotency_key text)
  returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'batch', p_batch_id);
  v_existing jsonb := private.idempotency_lookup('discard_import_batch', p_idempotency_key, v_request);
  v_batch public.import_batches;
  v_paths jsonb;
  v_rows integer;
  v_pages integer;
  v_response jsonb;
begin
  if v_existing is not null then return v_existing; end if;
  perform private.require_bulk_importer(p_organization_id);
  v_batch := private.lock_import_batch(p_organization_id, p_batch_id);
  if v_batch.first_imported_at is not null then raise exception 'ALREADY_IMPORTED'; end if;
  -- Page photos are the reviewers' work: only they discard a photos batch (and may then delete its photos).
  if v_batch.kind = 'photos' then perform private.require_import_reviewer(p_organization_id); end if;
  select coalesce(jsonb_agg(pg.storage_path order by pg.position), '[]'::jsonb), count(*) into v_paths, v_pages
    from public.import_pages pg where pg.batch_id = v_batch.id;
  delete from public.import_batch_rows r where r.batch_id = v_batch.id;
  get diagnostics v_rows = row_count;
  delete from public.import_pages pg where pg.batch_id = v_batch.id;
  update public.import_batches b set discarded_at = now(), discarded_by = v_user, row_version = b.row_version + 1
    where b.id = v_batch.id;
  perform private.write_audit(p_organization_id, v_batch.facility_id, 'import.batch_discard', 'import_batch', v_batch.id,
    jsonb_build_object('kind', v_batch.kind, 'rows', v_rows, 'pages', v_pages));
  v_response := jsonb_build_object('batch_id', v_batch.id, 'rows', v_rows, 'pages', v_pages, 'paths', v_paths);
  perform private.idempotency_store('discard_import_batch', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- May the signed-in person delete this page image? The person who discarded its batch, for 10 minutes (deleting
-- needs reading too, so app.can_read_import_file allows the same).
create function app.can_delete_import_file(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select app.has_permission(f.organization_id, 'patient.import_review')
           and exists (select 1 from public.import_batches b where b.organization_id = f.organization_id
                         and b.id = f.batch_id and b.discarded_at is not null and b.discarded_by = auth.uid()
                         and b.discarded_at > now() - interval '10 minutes')
    from app.import_file(p_name) f), false);
$$;
-- Replaced from 20270304000001: also the person deleting a discarded batch's photos (see above).
create or replace function app.can_read_import_file(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select (app.has_permission(f.organization_id, 'patient.import_bulk')
            and app.has_permission(f.organization_id, 'patient.import_review')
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
        or app.can_delete_import_file(p_name)
    from app.import_file(p_name) f), false);
$$;
create policy import_files_delete on storage.objects for delete to authenticated
  using (bucket_id = 'clinic-files' and app.can_delete_import_file(name));
-- Replaced from 20270304000001: discarded batches leave the list.
create or replace function public.list_import_batches(p_organization_id uuid) returns jsonb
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
    'can_review', app.has_permission(p_organization_id, 'patient.import_review'),
    'can_set_ai', app.has_permission(p_organization_id, 'clinic.settings.manage') and app.has_role(p_organization_id, 'owner'),
    'batches', coalesce((select jsonb_agg(x.j order by x.created_at desc) from (
        select private.import_batch_json(b) as j, b.created_at from public.import_batches b
        where b.organization_id = p_organization_id and b.discarded_at is null
          and app.can_access_facility(p_organization_id, b.facility_id)
        order by b.created_at desc limit 100) x), '[]'::jsonb));
end $$;

-- Replaced from 20270304000001: a discarded batch cannot be opened.
create or replace function public.get_import_batch(p_organization_id uuid, p_batch_id uuid) returns jsonb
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
  if v_batch.discarded_at is not null then raise exception 'BATCH_DISCARDED'; end if;
  v_with := v_batch.kind = 'spreadsheet' or app.has_permission(p_organization_id, 'patient.import_review');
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
-- 2. Stop a stuck reading (TD-245)
-- ===========================================================================
-- A reviewer stops a page the reader has: it becomes failed (stopped) and can be read again; the claim is cleared, so
-- a late answer from the reader is refused (CONFLICT) and saves nothing.
create function public.stop_import_page(p_organization_id uuid, p_page_id uuid, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'page', p_page_id);
  v_existing jsonb := private.idempotency_lookup('stop_import_page', p_idempotency_key, v_request);
  v_page public.import_pages;
  v_batch public.import_batches;
  v_response jsonb;
begin
  if v_existing is not null then return v_existing; end if;
  perform private.require_import_reviewer(p_organization_id);
  select * into v_page from public.import_pages pg
    where pg.organization_id = p_organization_id and pg.id = p_page_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  v_batch := private.lock_import_batch(p_organization_id, v_page.batch_id);
  if v_page.status <> 'reading' then raise exception 'NOT_READING'; end if;
  update public.import_pages pg set status = 'failed', error_code = 'stopped', claimed_at = null
    where pg.id = v_page.id returning * into v_page;
  perform private.write_audit(p_organization_id, v_batch.facility_id, 'import.page_stop', 'import_page', v_page.id,
    jsonb_build_object('batch_id', v_batch.id, 'claimed_by', v_page.claimed_by));
  v_response := private.import_page_json(v_page);
  perform private.idempotency_store('stop_import_page', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ===========================================================================
-- 3. Other conditions (TD-241)
-- ===========================================================================
-- Conditions from the register outside the six chronic programmes: free text, to confirm. Nurses and doctors only.
alter table public.register_imports
  add column other_conditions text[] not null default '{}' check (cardinality(other_conditions) <= 5);

-- Up to 5 texts of 2 to 80 characters, spaces tidied, each kept once (case ignored). INVALID_CONDITION otherwise.
create function private.import_conditions(p jsonb) returns text[]
language plpgsql immutable set search_path = '' as $$
declare
  v_list text[];
begin
  if p is null or p = 'null'::jsonb then return '{}'; end if;
  if jsonb_typeof(p) <> 'array' or exists (select 1 from jsonb_array_elements(p) x where jsonb_typeof(x) <> 'string') then
    raise exception 'INVALID_CONDITION';
  end if;
  select coalesce(array_agg(t order by n), '{}') into v_list from (
    select distinct on (lower(t)) t, n from (
      select regexp_replace(btrim(x), '\s+', ' ', 'g') as t, n
      from jsonb_array_elements_text(p) with ordinality as e(x, n)) a
    where t <> '' order by lower(t), n) d;
  if cardinality(v_list) > 5 or exists (select 1 from unnest(v_list) t where char_length(t) not between 2 and 80) then
    raise exception 'INVALID_CONDITION';
  end if;
  return v_list;
end $$;
-- Replaced from 20270226000001: other_conditions too.
create or replace function private.import_check(p jsonb) returns jsonb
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
      'key_diagnoses', to_jsonb(v_diag),
      'other_conditions', to_jsonb(private.import_conditions(p -> 'other_conditions')));
  exception when invalid_datetime_format or datetime_field_overflow or invalid_text_representation then
    raise exception 'INVALID_REQUEST';
  end;
  if (v_clean ->> 'first_visit_on')::date > current_date then raise exception 'INVALID_REQUEST'; end if;
  return v_clean;
end $$;

-- Replaced from 20270227000001: other_conditions too (the audit keeps only their number).
create or replace function private.import_one(p_organization_id uuid, p_facility_id uuid, p_clean jsonb, p_decision text,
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
      register_page, first_visit_on, first_visit_approximate, history_summary, key_diagnoses, other_conditions, decision,
      override_reason,
      imported_by, batch_id, batch_row_id)
    values (p_organization_id, v_patient.id, p_facility_id, p_clean ->> 'legacy_register_number', p_clean ->> 'register_book',
      p_clean ->> 'register_page', (p_clean ->> 'first_visit_on')::date, (p_clean ->> 'first_visit_approximate')::boolean,
      p_clean ->> 'history_summary', array(select jsonb_array_elements_text(p_clean -> 'key_diagnoses')),
      array(select jsonb_array_elements_text(coalesce(p_clean -> 'other_conditions', '[]'::jsonb))),
      v_decision, case when v_decision = 'created_anyway' then v_reason end, v_user, p_batch_id, p_batch_row_id)
    returning * into v_import;
  -- No history or diagnoses in the audit trail: what was imported, from where, and the decision.
  perform private.write_audit(p_organization_id, p_facility_id, 'patient.import', 'patient', v_patient.id,
    jsonb_build_object('patient_number', v_patient.patient_number, 'source', 'register', 'import_id', v_import.id,
      'decision', v_decision, 'book', v_import.register_book, 'page', v_import.register_page,
      'has_history', v_import.history_summary is not null, 'diagnosis_count', cardinality(v_import.key_diagnoses),
      'condition_count', cardinality(v_import.other_conditions),
      'matches', coalesce(jsonb_array_length(v_matches), 0), 'batch_id', p_batch_id));
  return jsonb_build_object('patient_id', v_patient.id, 'patient_number', v_patient.patient_number,
    'import_id', v_import.id, 'decision', v_decision, 'register_set', v_register_set,
    'patient_row_version', v_patient.row_version);
end $$;

-- Replaced from 20270227000001: the reader may send other_conditions.
create or replace function public.save_page_extraction(p_page_id uuid, p_claimed_at timestamptz, p_rows jsonb, p_model text,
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
    'history_summary', 'key_diagnoses', 'other_conditions'];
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

-- Replaced from 20270226000001: other_conditions with the history.
create or replace function private.register_import_json(r public.register_imports, p_with_history boolean) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', r.id, 'facility_id', r.facility_id, 'legacy_register_number', r.legacy_register_number,
    'register_book', r.register_book, 'register_page', r.register_page, 'decision', r.decision,
    'imported_at', r.imported_at, 'imported_by', (select pr.full_name from public.profiles pr where pr.id = r.imported_by),
    'row_version', r.row_version)
  || case when p_with_history then jsonb_build_object('first_visit_on', r.first_visit_on,
       'first_visit_approximate', r.first_visit_approximate, 'history_summary', r.history_summary,
       'key_diagnoses', to_jsonb(r.key_diagnoses), 'other_conditions', to_jsonb(r.other_conditions),
       'override_reason', r.override_reason,
       'updated_at', r.updated_at, 'updated_by', (select pr.full_name from public.profiles pr where pr.id = r.updated_by))
     else '{}'::jsonb end;
$$;

-- Replaced from 20270226000001 with the other conditions (a new last parameter, so a new signature).
drop function public.update_register_import(uuid, uuid, integer, date, boolean, text, text[], text);
create function public.update_register_import(p_organization_id uuid, p_import_id uuid, p_row_version integer,
  p_first_visit_on date, p_first_visit_approximate boolean, p_history_summary text, p_key_diagnoses text[],
  p_idempotency_key text, p_other_conditions text[] default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'import', p_import_id, 'version', p_row_version,
                       'first', p_first_visit_on, 'approx', p_first_visit_approximate, 'history', p_history_summary,
                       'diagnoses', p_key_diagnoses, 'conditions', p_other_conditions);
  v_existing jsonb;
  v_import public.register_imports;
  v_history text := nullif(btrim(coalesce(p_history_summary, '')), '');
  v_diag text[] := coalesce((select array_agg(distinct x) from unnest(p_key_diagnoses) x), '{}');
  v_conditions text[];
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
  -- Null keeps the conditions as they are (callers from before other conditions).
  v_conditions := case when p_other_conditions is null then v_import.other_conditions
                       else private.import_conditions(to_jsonb(p_other_conditions)) end;
  if v_import.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  update public.register_imports r set first_visit_on = p_first_visit_on,
      first_visit_approximate = coalesce(p_first_visit_approximate, false) and p_first_visit_on is not null,
      history_summary = v_history, key_diagnoses = v_diag, other_conditions = v_conditions,
      updated_by = v_user, updated_at = now(),
      row_version = r.row_version + 1
    where r.id = v_import.id returning * into v_import;
  perform private.write_audit(p_organization_id, v_import.facility_id, 'patient.import_edit', 'patient', v_import.patient_id,
    jsonb_build_object('import_id', v_import.id, 'patient_number',
      (select p.patient_number from public.patients p where p.id = v_import.patient_id),
      'has_history', v_history is not null, 'diagnosis_count', cardinality(v_diag),
      'condition_count', cardinality(v_conditions)));
  v_response := private.register_import_json(v_import, true);
  perform private.idempotency_store('update_register_import', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;
revoke execute on function public.update_register_import(uuid, uuid, integer, date, boolean, text, text[], text, text[])
  from public, anon;
grant execute on function public.update_register_import(uuid, uuid, integer, date, boolean, text, text[], text, text[])
  to authenticated;

-- ===========================================================================
-- 4. DHIS2 counts (TD-262)
-- ===========================================================================
-- Replaced from 20270302000001: new patients are counted at their first visit at the site.
create or replace function private.health_count(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date, p_rule jsonb)
returns integer
language plpgsql stable set search_path = '' as $$
declare
  v_tz text := (select f.timezone from public.facilities f where f.id = p_facility_id and f.organization_id = p_organization_id);
  v_counter text := p_rule ->> 'counter';
  v_n integer;
begin
  if v_counter = 'visits' then
    select count(*) into v_n
    from public.visits v join public.patients p on p.id = v.patient_id
    where v.organization_id = p_organization_id and v.facility_id = p_facility_id and v.ticket_date between p_from and p_to
      and v.status <> 'cancelled' and p.status <> 'removed'
      and (p_rule -> 'visit_types' is null or v.visit_type in (select jsonb_array_elements_text(p_rule -> 'visit_types')))
      and private.health_person_matches(p.sex, p.date_of_birth, v.ticket_date, p_rule);
  elsif v_counter = 'new_patients' then
    -- New here: the patient's first visit at this site (not cancelled) falls in the month. Patients brought in from
    -- paper registers (02.12) were seen before and are never new; a record without a visit is not counted yet.
    select count(*) into v_n
    from public.patients p
    cross join lateral (select min(v.ticket_date) as first_day from public.visits v
                        where v.organization_id = p_organization_id and v.facility_id = p_facility_id
                          and v.patient_id = p.id and v.status <> 'cancelled') f
    where p.organization_id = p_organization_id and p.source = 'qlinicpal' and p.status <> 'removed'
      and f.first_day between p_from and p_to
      and private.health_person_matches(p.sex, p.date_of_birth, f.first_day, p_rule);
  elsif v_counter = 'diagnoses' then
    -- Each diagnosis of the latest signed version of each consultation of a visit of the month.
    select count(*) into v_n
    from public.clinical_notes n
    join public.clinical_note_versions cv on cv.note_id = n.id and cv.version = n.current_version
    join public.visits v on v.id = n.visit_id
    join public.patients p on p.id = n.patient_id
    cross join lateral jsonb_array_elements(case when jsonb_typeof(cv.content -> 'diagnoses') = 'array'
                                                 then cv.content -> 'diagnoses' else '[]'::jsonb end) d
    where n.organization_id = p_organization_id and n.kind = 'consultation' and n.current_version > 0
      and v.facility_id = p_facility_id and v.ticket_date between p_from and p_to and p.status <> 'removed'
      and private.icd_matches(private.icd_key(d.value ->> 'code'), p_rule -> 'icd10')
      and (p_rule ->> 'certainty' is null or d.value ->> 'certainty' = 'confirmed')
      and private.health_person_matches(p.sex, p.date_of_birth, v.ticket_date, p_rule);
  elsif v_counter = 'lab_tests' then
    select count(*) into v_n
    from public.lab_order_items it
    join public.lab_orders o on o.id = it.order_id
    join public.patients p on p.id = o.patient_id
    left join public.lab_results r on r.item_id = it.id and r.version = it.validated_version
    where it.organization_id = p_organization_id and o.facility_id = p_facility_id
      and it.validated_version > 0 and it.status <> 'cancelled' and p.status <> 'removed'
      and (it.validated_at at time zone v_tz)::date between p_from and p_to
      and it.test_id in (select e::uuid from jsonb_array_elements_text(p_rule -> 'test_ids') e)
      and (p_rule ->> 'result' = 'any' or r.flag in ('abnormal', 'critical'))
      and private.health_person_matches(p.sex, p.date_of_birth, (it.validated_at at time zone v_tz)::date, p_rule);
  elsif v_counter = 'referrals' then
    select count(*) into v_n
    from public.visits v join public.patients p on p.id = v.patient_id
    where v.organization_id = p_organization_id and v.facility_id = p_facility_id and v.ticket_date between p_from and p_to
      and v.status <> 'cancelled' and p.status <> 'removed'
      and v.outcome in (select jsonb_array_elements_text(p_rule -> 'outcomes'))
      and private.health_person_matches(p.sex, p.date_of_birth, v.ticket_date, p_rule);
  else
    raise exception 'INVALID_RULE';
  end if;
  return v_n;
end $$;

-- Replaced from 20270302000001: what cannot be counted well this month, and the patients imported from paper
-- registers (not counted as new).
create or replace function private.health_warnings(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'uncoded_diagnoses', (
      select count(*) from public.clinical_notes n
      join public.clinical_note_versions cv on cv.note_id = n.id and cv.version = n.current_version
      join public.visits v on v.id = n.visit_id
      cross join lateral jsonb_array_elements(case when jsonb_typeof(cv.content -> 'diagnoses') = 'array'
                                                   then cv.content -> 'diagnoses' else '[]'::jsonb end) d
      where n.organization_id = p_organization_id and n.kind = 'consultation' and n.current_version > 0
        and v.facility_id = p_facility_id and v.ticket_date between p_from and p_to
        and private.icd_key(d.value ->> 'code') is null),
    'no_birth_date', (
      select count(distinct v.patient_id) from public.visits v join public.patients p on p.id = v.patient_id
      where v.organization_id = p_organization_id and v.facility_id = p_facility_id and v.ticket_date between p_from and p_to
        and v.status <> 'cancelled' and p.status <> 'removed' and p.date_of_birth is null),
    'imported_patients', (
      select count(distinct r.patient_id) from public.register_imports r
      join public.patients p on p.id = r.patient_id
      join public.facilities f on f.id = r.facility_id
      where r.organization_id = p_organization_id and r.facility_id = p_facility_id
        and r.decision in ('created', 'created_anyway') and r.voided_at is null and p.status <> 'removed'
        and (r.imported_at at time zone f.timezone)::date between p_from and p_to));
$$;

-- ===========================================================================
-- Rights
-- ===========================================================================
revoke execute on function public.discard_import_batch(uuid, uuid, text), public.stop_import_page(uuid, uuid, text) from public, anon;
grant execute on function public.discard_import_batch(uuid, uuid, text), public.stop_import_page(uuid, uuid, text) to authenticated;
revoke execute on function private.import_conditions(jsonb) from public;
revoke execute on function app.can_delete_import_file(text) from public, anon;
grant execute on function app.can_delete_import_file(text) to authenticated;
