-- Group 2 of Epic 02: 02.09 document attachments and 02.10 duplicate detection and controlled merge.

-- ===========================================================================
-- 02.09 Document attachments
-- ---------------------------------------------------------------------------
-- Files live in the private "clinic-files" bucket at org/<org>/patients/<patient>/<document id>.<ext>.
--   * Upload: patient.documents.upload (receptionist, nurse, doctor). The browser uploads the file, then
--     add_patient_document checks it (type, size, place) and records it.
--   * View: patient.documents.read (nurse, doctor). open_patient_document writes an audit event; storage only
--     serves the file to someone who opened it through that command in the last 10 minutes, so every
--     viewing is logged (as for records, D7). Reception can add documents but not view them.
--   * Files are never changed or deleted: a document added by mistake is "removed" with a reason, which
--     hides it but keeps it (medical records are kept).
-- ===========================================================================
create table public.patient_documents (
  id uuid primary key,
  organization_id uuid not null,
  patient_id uuid not null,
  storage_path text not null unique,
  category text not null check (category in
    ('identity', 'insurance_card', 'referral', 'external_result', 'imaging', 'consent', 'prescription', 'other')),
  title text not null check (char_length(title) between 2 and 150),
  mime_type text not null check (mime_type in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')),
  size_bytes integer not null check (size_bytes between 1 and 10485760),
  uploaded_at timestamptz not null default now(),
  uploaded_by uuid references public.profiles (id),
  removed_at timestamptz,
  removed_by uuid references public.profiles (id),
  remove_reason text check (remove_reason in ('wrong_patient', 'duplicate', 'unreadable', 'other')),
  unique (organization_id, id),
  foreign key (organization_id, patient_id) references public.patients (organization_id, id),
  check ((removed_at is null) = (remove_reason is null))
);
create index patient_documents_patient on public.patient_documents (organization_id, patient_id, uploaded_at desc);
alter table public.patient_documents enable row level security;
create policy patient_documents_select on public.patient_documents for select to authenticated
  using (app.has_permission(organization_id, 'patient.documents.read'));
revoke all on public.patient_documents from anon, authenticated;

-- Path parts of a patient file: org/<org>/patients/<patient>/<document id>.<ext>; null when it is not one.
create function app.patient_file(p_name text) returns table (organization_id uuid, patient_id uuid, document_id uuid)
language sql immutable set search_path = '' as $$
  select m[1]::uuid, m[2]::uuid, m[3]::uuid
  from regexp_match(p_name,
    '^org/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/patients/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(pdf|jpg|png|webp)$') m;
$$;

-- May the signed-in person upload this file? Their clinic, the right permission, an existing, unmerged patient.
create function app.can_upload_patient_file(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select app.has_permission(f.organization_id, 'patient.documents.upload')
           and exists (select 1 from public.patients p
                       where p.organization_id = f.organization_id and p.id = f.patient_id and p.status <> 'merged')
    from app.patient_file(p_name) f), false);
$$;

-- May the signed-in person read this file now? Only right after opening it through open_patient_document.
create function app.can_read_patient_file(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select app.has_permission(f.organization_id, 'patient.documents.read')
           and exists (select 1 from public.audit_events a
                       where a.organization_id = f.organization_id and a.entity_type = 'patient_document'
                         and a.entity_id = f.document_id and a.action = 'patient.document_open'
                         and a.actor_user_id = auth.uid() and a.occurred_at > now() - interval '10 minutes')
    from app.patient_file(p_name) f), false);
$$;

create policy patient_files_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'clinic-files' and app.can_upload_patient_file(name));
create policy patient_files_select on storage.objects for select to authenticated
  using (bucket_id = 'clinic-files' and app.can_read_patient_file(name));
-- No update or delete policy: patient files are never replaced or deleted from the browser.

create function private.document_json(d public.patient_documents) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', d.id, 'category', d.category, 'title', d.title, 'mime_type', d.mime_type,
    'size_bytes', d.size_bytes, 'uploaded_at', d.uploaded_at,
    'uploaded_by', (select pr.full_name from public.profiles pr where pr.id = d.uploaded_by));
$$;

-- Record a file the browser has just uploaded for a patient.
create function public.add_patient_document(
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
  if v_patient.status = 'merged' then raise exception 'PATIENT_MERGED'; end if;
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

create function public.list_patient_documents(p_organization_id uuid, p_patient_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'patient.documents.read');
  return coalesce((select jsonb_agg(private.document_json(d) order by d.uploaded_at desc)
                   from public.patient_documents d
                   where d.organization_id = p_organization_id and d.patient_id = p_patient_id and d.removed_at is null),
                  '[]'::jsonb);
end $$;

-- Open one document: logged, then the browser may fetch the file for 10 minutes.
create function public.open_patient_document(p_organization_id uuid, p_document_id uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_document public.patient_documents;
  v_patient public.patients;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'patient.documents.read');
  select * into v_document from public.patient_documents d
    where d.organization_id = p_organization_id and d.id = p_document_id and d.removed_at is null;
  if not found then raise exception 'NOT_FOUND'; end if;
  select * into v_patient from public.patients p where p.organization_id = p_organization_id and p.id = v_document.patient_id;
  perform private.write_audit(p_organization_id, v_patient.registered_facility_id, 'patient.document_open', 'patient_document',
    p_document_id, jsonb_build_object('patient_number', v_patient.patient_number, 'category', v_document.category));
  return private.document_json(v_document) || jsonb_build_object('storage_path', v_document.storage_path);
end $$;

-- Hide a document added by mistake. The file is kept.
create function public.remove_patient_document(
  p_organization_id uuid, p_document_id uuid, p_reason text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'document', p_document_id, 'reason', p_reason);
  v_existing jsonb;
  v_document public.patient_documents;
  v_patient public.patients;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('remove_patient_document', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  -- Removing needs both: seeing what you remove, and being allowed to add documents.
  perform private.require_permission(p_organization_id, 'patient.documents.read');
  perform private.require_permission(p_organization_id, 'patient.documents.upload');
  if p_reason is null or p_reason not in ('wrong_patient', 'duplicate', 'unreadable', 'other') then
    raise exception 'INVALID_REQUEST';
  end if;
  select * into v_document from public.patient_documents d
    where d.organization_id = p_organization_id and d.id = p_document_id and d.removed_at is null for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  update public.patient_documents set removed_at = now(), removed_by = v_user, remove_reason = p_reason
    where id = p_document_id;
  select * into v_patient from public.patients p where p.organization_id = p_organization_id and p.id = v_document.patient_id;
  perform private.write_audit(p_organization_id, v_patient.registered_facility_id, 'patient.document_remove', 'patient_document',
    p_document_id, jsonb_build_object('patient_number', v_patient.patient_number, 'reason', p_reason));
  v_response := jsonb_build_object('id', p_document_id, 'removed', true);
  perform private.idempotency_store('remove_patient_document', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ===========================================================================
-- 02.10 Duplicate detection and controlled merge (patient.merge: owner, doctor)
-- ---------------------------------------------------------------------------
-- Two records of the same person are merged into the one to keep:
--   * the merged record stays, marked "merged" with a link to the kept one (never deleted);
--   * its visits, identity documents and attached documents move to the kept record;
--   * details missing on the kept record (phone, address, birth date…) are copied from the other;
--     emergency contacts and insurance are copied only if the kept record has none;
--   * the kept record's previous state goes to patient_revisions and the whole operation to patient_merges.
-- A merge cannot be undone from the app (TD-046). A patient with a visit under way cannot be merged.
-- ===========================================================================
alter table public.patient_revisions drop constraint patient_revisions_section_check;
alter table public.patient_revisions add constraint patient_revisions_section_check
  check (section in ('details', 'emergency_contacts', 'insurance', 'merge'));

create table public.patient_merges (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  kept_patient_id uuid not null,
  merged_patient_id uuid not null,
  reason text not null check (char_length(reason) between 3 and 500),
  merged_record jsonb not null,
  moved jsonb not null,
  merged_at timestamptz not null default now(),
  merged_by uuid references public.profiles (id),
  unique (merged_patient_id),
  foreign key (organization_id, kept_patient_id) references public.patients (organization_id, id),
  foreign key (organization_id, merged_patient_id) references public.patients (organization_id, id),
  check (kept_patient_id <> merged_patient_id)
);
create trigger patient_merges_append_only before update or delete on public.patient_merges
  for each row execute function private.forbid_change();

-- Pairs someone checked and found to be two different people: no longer suggested.
create table public.patient_duplicate_dismissals (
  organization_id uuid not null,
  patient_a uuid not null,
  patient_b uuid not null,
  dismissed_at timestamptz not null default now(),
  dismissed_by uuid references public.profiles (id),
  primary key (organization_id, patient_a, patient_b),
  foreign key (organization_id, patient_a) references public.patients (organization_id, id),
  foreign key (organization_id, patient_b) references public.patients (organization_id, id),
  check (patient_a < patient_b)
);

alter table public.patient_merges enable row level security;
alter table public.patient_duplicate_dismissals enable row level security;
create policy patient_merges_select on public.patient_merges for select to authenticated
  using (app.has_permission(organization_id, 'patient.merge'));
create policy patient_duplicate_dismissals_select on public.patient_duplicate_dismissals for select to authenticated
  using (app.has_permission(organization_id, 'patient.merge'));
revoke all on public.patient_merges, public.patient_duplicate_dismissals from anon, authenticated;

-- Possible duplicates: same name (accents ignored) and same birth year or no birth date, or same phone.
create function public.list_possible_duplicates(p_organization_id uuid, p_limit integer default 50)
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
           (case when a.search_name = b.search_name then 'name' else 'phone' end),
           a.patient_number, a.family_name, a.given_names, a.sex, a.date_of_birth, a.dob_is_estimated, a.phone_primary,
           b.patient_number, b.family_name, b.given_names, b.sex, b.date_of_birth, b.dob_is_estimated, b.phone_primary
    from public.patients a
    join public.patients b on b.organization_id = a.organization_id and a.id < b.id and b.status <> 'merged'
      and ((a.search_name = b.search_name
            and (a.date_of_birth is null or b.date_of_birth is null
                 or extract(year from a.date_of_birth) = extract(year from b.date_of_birth)))
           or (a.phone_primary is not null and a.phone_primary in (b.phone_primary, b.phone_secondary))
           or (a.phone_secondary is not null and a.phone_secondary in (b.phone_primary, b.phone_secondary)))
    where a.organization_id = p_organization_id and a.status <> 'merged'
      and not exists (select 1 from public.patient_duplicate_dismissals x
                      where x.organization_id = p_organization_id and x.patient_a = a.id and x.patient_b = b.id)
    order by greatest(a.created_at, b.created_at) desc
    limit p_limit;
end $$;

-- Saying twice that two records are different people changes nothing, so no idempotency key is needed.
create function public.dismiss_possible_duplicate(p_organization_id uuid, p_patient_a uuid, p_patient_b uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_low uuid := least(p_patient_a, p_patient_b);
  v_high uuid := greatest(p_patient_a, p_patient_b);
begin
  perform private.require_permission(p_organization_id, 'patient.merge');
  if v_low = v_high or (select count(*) from public.patients p
                        where p.organization_id = p_organization_id and p.id in (v_low, v_high)) <> 2 then
    raise exception 'NOT_FOUND';
  end if;
  insert into public.patient_duplicate_dismissals (organization_id, patient_a, patient_b, dismissed_by)
    values (p_organization_id, v_low, v_high, v_user)
    on conflict do nothing;
  if found then
    perform private.write_audit(p_organization_id, null, 'patient.duplicate_dismiss', 'patient', v_low,
      jsonb_build_object('other_patient_id', v_high));
  end if;
  return jsonb_build_object('dismissed', true);
end $$;

create function public.merge_patients(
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

-- ===========================================================================
-- The access list of a record (02.05) now includes its documents being added, opened or removed.
-- ===========================================================================
create or replace function public.list_patient_access(p_organization_id uuid, p_patient_id uuid, p_limit integer default 20)
returns table (occurred_at timestamptz, actor_name text, action text, section text, fields text[])
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'audit.read');
  if p_limit not between 1 and 100 then raise exception 'INVALID_REQUEST'; end if;
  return query
    select a.occurred_at, coalesce(nullif(pr.full_name, ''), '?'), a.action,
           coalesce(a.summary->>'section', a.summary->>'category'),
           array(select jsonb_array_elements_text(coalesce(a.summary->'fields', '[]'::jsonb)))
    from public.audit_events a
    left join public.profiles pr on pr.id = a.actor_user_id
    where a.organization_id = p_organization_id
      and ((a.entity_type = 'patient' and a.entity_id = p_patient_id)
           or (a.entity_type = 'patient_document' and a.entity_id in
                 (select d.id from public.patient_documents d
                  where d.organization_id = p_organization_id and d.patient_id = p_patient_id)))
    order by a.seq desc
    limit p_limit;
end $$;

revoke execute on function public.add_patient_document, public.list_patient_documents, public.open_patient_document,
  public.remove_patient_document, public.list_possible_duplicates, public.dismiss_possible_duplicate, public.merge_patients
  from public, anon;
grant execute on function public.add_patient_document, public.list_patient_documents, public.open_patient_document,
  public.remove_patient_document, public.list_possible_duplicates, public.dismiss_possible_duplicate, public.merge_patients
  to authenticated;
revoke execute on function private.document_json from public;
grant execute on function app.patient_file, app.can_upload_patient_file, app.can_read_patient_file to authenticated;
