-- Group 1 of Epic 02: 02.06 patient information editing, 02.07 emergency contacts, 02.08 insurance.
--
-- Every change to a patient's record:
--   * needs patient.update (receptionist, nurse, doctor) and the record's current row_version
--     (two people editing at once: the second gets CONFLICT instead of overwriting the first);
--   * keeps the previous values in patient_revisions (append-only), so nothing is lost;
--   * writes a "patient.update" audit event naming the section and the fields changed, never the values.
-- Merged records cannot be changed. Insurance here is information only: claims belong to billing (Epic 04).

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table public.patient_emergency_contacts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  patient_id uuid not null,
  position smallint not null check (position between 1 and 3),
  full_name text not null check (char_length(full_name) between 2 and 150),
  relationship text not null check (relationship in
    ('parent', 'spouse', 'child', 'sibling', 'other_family', 'friend', 'guardian', 'other')),
  phone text not null check (phone ~ '^\+[1-9][0-9]{7,14}$'),
  created_at timestamptz not null default now(),
  created_by uuid references public.profiles (id),
  unique (patient_id, position),
  foreign key (organization_id, patient_id) references public.patients (organization_id, id)
);

create table public.patient_insurance (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  patient_id uuid not null,
  position smallint not null check (position between 1 and 3),
  insurer_name text not null check (char_length(insurer_name) between 2 and 150),
  policy_number text not null check (char_length(policy_number) between 1 and 60),
  -- Who holds the policy when it is not the patient (a parent, a spouse, an employer).
  policy_holder text check (char_length(policy_holder) <= 150),
  coverage_percent smallint check (coverage_percent between 0 and 100),
  valid_until date,
  created_at timestamptz not null default now(),
  created_by uuid references public.profiles (id),
  unique (patient_id, position),
  foreign key (organization_id, patient_id) references public.patients (organization_id, id)
);

-- Previous state of a record before each change (identity, contact, documents, contacts, insurance).
create table public.patient_revisions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  patient_id uuid not null,
  replaced_row_version integer not null,
  section text not null check (section in ('details', 'emergency_contacts', 'insurance')),
  changed_fields text[] not null,
  previous jsonb not null,
  changed_at timestamptz not null default now(),
  changed_by uuid references public.profiles (id),
  foreign key (organization_id, patient_id) references public.patients (organization_id, id)
);
create index patient_revisions_patient on public.patient_revisions (organization_id, patient_id, changed_at desc);

create function private.forbid_change() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'APPEND_ONLY';
end $$;
create trigger patient_revisions_append_only before update or delete on public.patient_revisions
  for each row execute function private.forbid_change();

-- Same rule as the other patient tables: RLS on, reads only through commands (no grant to the browser).
alter table public.patient_emergency_contacts enable row level security;
alter table public.patient_insurance enable row level security;
alter table public.patient_revisions enable row level security;
create policy patient_emergency_contacts_select on public.patient_emergency_contacts for select to authenticated
  using (app.has_permission(organization_id, 'patient.read'));
create policy patient_insurance_select on public.patient_insurance for select to authenticated
  using (app.has_permission(organization_id, 'patient.read'));
create policy patient_revisions_select on public.patient_revisions for select to authenticated
  using (app.has_permission(organization_id, 'audit.read'));
revoke all on public.patient_emergency_contacts, public.patient_insurance, public.patient_revisions from anon, authenticated;

-- ---------------------------------------------------------------------------
-- The whole record as one JSON value: returned when opening, after saving, and kept in revisions.
-- ---------------------------------------------------------------------------
create function private.patient_record(p_organization_id uuid, p_patient_id uuid) returns jsonb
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
                           where n.organization_id = p.organization_id and n.patient_id = p.id), '[]'::jsonb)
  )
  from public.patients p
  where p.organization_id = p_organization_id and p.id = p_patient_id;
$$;

-- Opening a record (02.05) now also returns contacts and insurance. Still logged on every opening.
create or replace function public.open_patient_record(p_organization_id uuid, p_patient_id uuid)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_patient public.patients;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'patient.read');
  select * into v_patient from public.patients where organization_id = p_organization_id and id = p_patient_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.write_audit(p_organization_id, v_patient.registered_facility_id, 'patient.open', 'patient',
    v_patient.id, jsonb_build_object('patient_number', v_patient.patient_number));
  return private.patient_record(p_organization_id, p_patient_id);
end $$;

-- ---------------------------------------------------------------------------
-- Shared steps of every change
-- ---------------------------------------------------------------------------
-- Lock the record for this change; refuse if it moved on since the person loaded it, or was merged.
create function private.lock_patient_for_change(p_organization_id uuid, p_patient_id uuid, p_row_version integer)
returns public.patients
language plpgsql set search_path = '' as $$
declare
  v_patient public.patients;
begin
  perform private.require_permission(p_organization_id, 'patient.update');
  select * into v_patient from public.patients
    where organization_id = p_organization_id and id = p_patient_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_patient.status = 'merged' then raise exception 'PATIENT_MERGED'; end if;
  if v_patient.row_version is distinct from p_row_version then raise exception 'CONFLICT'; end if;
  return v_patient;
end $$;

-- Keep the previous values, move the version on, and log which fields changed (names only).
create function private.record_patient_change(
  p_patient public.patients, p_section text, p_fields text[], p_previous jsonb
) returns integer
language plpgsql set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_version integer;
begin
  insert into public.patient_revisions (organization_id, patient_id, replaced_row_version, section, changed_fields,
      previous, changed_by)
    values (p_patient.organization_id, p_patient.id, p_patient.row_version, p_section, p_fields, p_previous, v_user);
  update public.patients set row_version = row_version + 1, updated_at = now(), updated_by = v_user
    where organization_id = p_patient.organization_id and id = p_patient.id
    returning row_version into v_version;
  perform private.write_audit(p_patient.organization_id, p_patient.registered_facility_id, 'patient.update', 'patient',
    p_patient.id, jsonb_build_object('patient_number', p_patient.patient_number, 'section', p_section, 'fields', to_jsonb(p_fields)));
  return v_version;
end $$;

create function private.add_if_changed(p_fields text[], p_field text, p_old anyelement, p_new anyelement) returns text[]
language sql immutable set search_path = '' as $$
  select case when p_old is distinct from p_new then p_fields || p_field else p_fields end;
$$;

-- ---------------------------------------------------------------------------
-- 02.06: identity, contact details and identity documents.
-- p_estimated_age_years: when the birth date is unknown. Sending the same age again keeps the stored date.
-- p_identifiers: the full list after the change, [{"type": "...", "value": "..."}]. Documents kept as they
-- are stay even if the clinic no longer offers their type; new ones must be of an offered type.
-- ---------------------------------------------------------------------------
create function public.update_patient(
  p_organization_id uuid,
  p_patient_id uuid,
  p_row_version integer,
  p_family_name text,
  p_given_names text,
  p_sex text,
  p_date_of_birth date,
  p_estimated_age_years integer,
  p_phone_primary text,
  p_phone_secondary text,
  p_address_text text,
  p_city text,
  p_preferred_language text,
  p_occupation text,
  p_identifiers jsonb,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'patient', p_patient_id, 'version', p_row_version,
                       'family', p_family_name, 'given', p_given_names, 'sex', p_sex, 'dob', p_date_of_birth,
                       'age', p_estimated_age_years, 'phone', p_phone_primary, 'phone2', p_phone_secondary,
                       'address', p_address_text, 'city', p_city, 'lang', p_preferred_language,
                       'occupation', p_occupation, 'ids', coalesce(p_identifiers, '[]'::jsonb));
  v_existing jsonb;
  v_patient public.patients;
  v_org public.organizations;
  v_previous jsonb;
  v_family text := regexp_replace(btrim(coalesce(p_family_name, '')), '\s+', ' ', 'g');
  v_given text := regexp_replace(btrim(coalesce(p_given_names, '')), '\s+', ' ', 'g');
  v_dob date := p_date_of_birth;
  v_estimated boolean := false;
  v_address text := private.clean(p_address_text);
  v_city text := private.clean(p_city);
  v_occupation text := private.clean(p_occupation);
  v_old_ids jsonb;
  v_new_ids jsonb;
  v_identifier record;
  v_fields text[] := '{}';
  v_version integer;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('update_patient', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  v_patient := private.lock_patient_for_change(p_organization_id, p_patient_id, p_row_version);
  select * into v_org from public.organizations where id = p_organization_id;

  -- Same checks as registration.
  if char_length(v_family) not between 1 and 100 or char_length(v_given) not between 1 and 150 then
    raise exception 'INVALID_NAME';
  end if;
  if p_sex is null or p_sex not in ('female', 'male', 'other', 'unknown') then raise exception 'INVALID_SEX'; end if;
  if v_dob is not null and p_estimated_age_years is not null then raise exception 'DOB_OR_AGE'; end if;
  if p_estimated_age_years is not null then
    if p_estimated_age_years not between 0 and 130 then raise exception 'INVALID_DATE_OF_BIRTH'; end if;
    v_estimated := true;
    if v_patient.dob_is_estimated
       and extract(year from age(current_date, v_patient.date_of_birth))::integer = p_estimated_age_years then
      v_dob := v_patient.date_of_birth;  -- same age as before: keep the stored date
    else
      v_dob := (current_date - make_interval(years => p_estimated_age_years))::date;
    end if;
  end if;
  if v_dob is not null and (v_dob > current_date or v_dob < current_date - interval '130 years') then
    raise exception 'INVALID_DATE_OF_BIRTH';
  end if;
  if v_dob is null and v_org.require_date_of_birth then raise exception 'DATE_OF_BIRTH_REQUIRED'; end if;
  if p_phone_primary is not null and p_phone_primary !~ '^\+[1-9][0-9]{7,14}$'
     or p_phone_secondary is not null and p_phone_secondary !~ '^\+[1-9][0-9]{7,14}$' then
    raise exception 'INVALID_PHONE';
  end if;
  if p_preferred_language is not null and p_preferred_language not in ('fr', 'en') then raise exception 'INVALID_LOCALE'; end if;
  if char_length(v_address) > 300 or char_length(v_city) > 100 or char_length(v_occupation) > 100 then
    raise exception 'INVALID_REQUEST';
  end if;
  if jsonb_typeof(coalesce(p_identifiers, '[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(p_identifiers, '[]'::jsonb)) > 5 then
    raise exception 'INVALID_REQUEST';
  end if;

  v_previous := private.patient_record(p_organization_id, p_patient_id);

  v_fields := private.add_if_changed(v_fields, 'family_name', v_patient.family_name, v_family);
  v_fields := private.add_if_changed(v_fields, 'given_names', v_patient.given_names, v_given);
  v_fields := private.add_if_changed(v_fields, 'sex', v_patient.sex, p_sex);
  v_fields := private.add_if_changed(v_fields, 'date_of_birth', v_patient.date_of_birth, v_dob);
  v_fields := private.add_if_changed(v_fields, 'dob_is_estimated', v_patient.dob_is_estimated, v_estimated and v_dob is not null);
  v_fields := private.add_if_changed(v_fields, 'phone_primary', v_patient.phone_primary, p_phone_primary);
  v_fields := private.add_if_changed(v_fields, 'phone_secondary', v_patient.phone_secondary, p_phone_secondary);
  v_fields := private.add_if_changed(v_fields, 'address_text', v_patient.address_text, v_address);
  v_fields := private.add_if_changed(v_fields, 'city', v_patient.city, v_city);
  v_fields := private.add_if_changed(v_fields, 'preferred_language', v_patient.preferred_language, p_preferred_language);
  v_fields := private.add_if_changed(v_fields, 'occupation', v_patient.occupation, v_occupation);

  -- Documents: compare the lists as sets of (type, value).
  select coalesce(jsonb_agg(jsonb_build_array(i.type, i.value) order by i.type, i.value), '[]'::jsonb) into v_old_ids
    from public.patient_identifiers i where i.organization_id = p_organization_id and i.patient_id = p_patient_id;
  select coalesce(jsonb_agg(distinct jsonb_build_array(btrim(w.type), btrim(w.value))), '[]'::jsonb) into v_new_ids
    from jsonb_to_recordset(coalesce(p_identifiers, '[]'::jsonb)) as w(type text, value text);
  select coalesce(jsonb_agg(x order by x->>0, x->>1), '[]'::jsonb) into v_new_ids from jsonb_array_elements(v_new_ids) x;
  if v_old_ids <> v_new_ids then
    v_fields := v_fields || 'identifiers'::text;
    delete from public.patient_identifiers i
      where i.organization_id = p_organization_id and i.patient_id = p_patient_id
        and not v_new_ids @> jsonb_build_array(jsonb_build_array(i.type, i.value));
    for v_identifier in
      select x->>0 as type, x->>1 as value from jsonb_array_elements(v_new_ids) x
      where not v_old_ids @> jsonb_build_array(x)
    loop
      if v_identifier.type is null or not (v_identifier.type = any (v_org.patient_identifier_types)) then
        raise exception 'INVALID_IDENTIFIER_TYPE';
      end if;
      if char_length(coalesce(v_identifier.value, '')) not between 2 and 60 then raise exception 'INVALID_IDENTIFIER'; end if;
      begin
        insert into public.patient_identifiers (organization_id, patient_id, type, value, created_by)
          values (p_organization_id, p_patient_id, v_identifier.type, v_identifier.value, v_user);
      exception when unique_violation then
        raise exception 'IDENTIFIER_TAKEN';
      end;
    end loop;
  end if;

  v_version := v_patient.row_version;
  if cardinality(v_fields) > 0 then
    update public.patients
      set family_name = v_family, given_names = v_given, sex = p_sex, date_of_birth = v_dob,
          dob_is_estimated = v_estimated and v_dob is not null, phone_primary = p_phone_primary,
          phone_secondary = p_phone_secondary, address_text = v_address, city = v_city,
          preferred_language = p_preferred_language, occupation = v_occupation
      where organization_id = p_organization_id and id = p_patient_id;
    v_version := private.record_patient_change(v_patient, 'details', v_fields, v_previous);
  end if;

  v_response := jsonb_build_object('row_version', v_version, 'changed_fields', to_jsonb(v_fields),
                                   'record', private.patient_record(p_organization_id, p_patient_id));
  perform private.idempotency_store('update_patient', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 02.07: emergency contacts (up to 3, in order of whom to call first). The list replaces the previous one.
-- p_contacts: [{"full_name": "...", "relationship": "parent", "phone": "+237..."}]
-- ---------------------------------------------------------------------------
create function public.set_patient_emergency_contacts(
  p_organization_id uuid, p_patient_id uuid, p_row_version integer, p_contacts jsonb, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'patient', p_patient_id, 'version', p_row_version,
                       'contacts', coalesce(p_contacts, '[]'::jsonb));
  v_existing jsonb;
  v_patient public.patients;
  v_previous jsonb;
  v_contact record;
  v_version integer;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('set_patient_emergency_contacts', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  v_patient := private.lock_patient_for_change(p_organization_id, p_patient_id, p_row_version);
  if jsonb_typeof(coalesce(p_contacts, '[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(p_contacts, '[]'::jsonb)) > 3 then
    raise exception 'INVALID_REQUEST';
  end if;

  v_previous := private.patient_record(p_organization_id, p_patient_id);
  delete from public.patient_emergency_contacts c where c.organization_id = p_organization_id and c.patient_id = p_patient_id;
  for v_contact in
    select w.ordinality::smallint as position, regexp_replace(btrim(coalesce(w.value->>'full_name', '')), '\s+', ' ', 'g') as full_name,
           w.value->>'relationship' as relationship, w.value->>'phone' as phone
    from jsonb_array_elements(coalesce(p_contacts, '[]'::jsonb)) with ordinality as w(value, ordinality)
  loop
    if char_length(v_contact.full_name) not between 2 and 150 then raise exception 'INVALID_NAME'; end if;
    if v_contact.relationship is null or v_contact.relationship not in
       ('parent', 'spouse', 'child', 'sibling', 'other_family', 'friend', 'guardian', 'other') then
      raise exception 'INVALID_RELATIONSHIP';
    end if;
    if v_contact.phone is null or v_contact.phone !~ '^\+[1-9][0-9]{7,14}$' then raise exception 'INVALID_PHONE'; end if;
    insert into public.patient_emergency_contacts (organization_id, patient_id, position, full_name, relationship, phone, created_by)
      values (p_organization_id, p_patient_id, v_contact.position, v_contact.full_name, v_contact.relationship, v_contact.phone, v_user);
  end loop;

  v_version := v_patient.row_version;
  if (select coalesce(jsonb_agg(c - 'id'), '[]'::jsonb) from jsonb_array_elements(v_previous->'emergency_contacts') c)
         is distinct from
         (select coalesce(jsonb_agg(jsonb_build_object('full_name', c.full_name, 'relationship', c.relationship, 'phone', c.phone)
                                    order by c.position), '[]'::jsonb)
          from public.patient_emergency_contacts c where c.organization_id = p_organization_id and c.patient_id = p_patient_id) then
    v_version := private.record_patient_change(v_patient, 'emergency_contacts', array['emergency_contacts'], v_previous);
  end if;

  v_response := jsonb_build_object('row_version', v_version, 'record', private.patient_record(p_organization_id, p_patient_id));
  perform private.idempotency_store('set_patient_emergency_contacts', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 02.08: insurance (up to 3 policies, the main one first). Information only: no claims or amounts here.
-- p_policies: [{"insurer_name": "...", "policy_number": "...", "policy_holder": null,
--               "coverage_percent": 80, "valid_until": "2027-12-31"}]
-- ---------------------------------------------------------------------------
create function public.set_patient_insurance(
  p_organization_id uuid, p_patient_id uuid, p_row_version integer, p_policies jsonb, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'patient', p_patient_id, 'version', p_row_version,
                       'policies', coalesce(p_policies, '[]'::jsonb));
  v_existing jsonb;
  v_patient public.patients;
  v_previous jsonb;
  v_policy record;
  v_version integer;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('set_patient_insurance', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  v_patient := private.lock_patient_for_change(p_organization_id, p_patient_id, p_row_version);
  if jsonb_typeof(coalesce(p_policies, '[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(p_policies, '[]'::jsonb)) > 3 then
    raise exception 'INVALID_REQUEST';
  end if;

  v_previous := private.patient_record(p_organization_id, p_patient_id);
  delete from public.patient_insurance n where n.organization_id = p_organization_id and n.patient_id = p_patient_id;
  for v_policy in
    select w.ordinality::smallint as position,
           regexp_replace(btrim(coalesce(w.value->>'insurer_name', '')), '\s+', ' ', 'g') as insurer_name,
           btrim(coalesce(w.value->>'policy_number', '')) as policy_number,
           private.clean(w.value->>'policy_holder') as policy_holder,
           w.value->'coverage_percent' as coverage, w.value->>'valid_until' as valid_until
    from jsonb_array_elements(coalesce(p_policies, '[]'::jsonb)) with ordinality as w(value, ordinality)
  loop
    if char_length(v_policy.insurer_name) not between 2 and 150 then raise exception 'INVALID_INSURER'; end if;
    if char_length(v_policy.policy_number) not between 1 and 60 then raise exception 'INVALID_POLICY_NUMBER'; end if;
    if char_length(v_policy.policy_holder) > 150 then raise exception 'INVALID_NAME'; end if;
    -- Coverage: a whole percentage from 0 to 100, or nothing.
    if v_policy.coverage is not null and v_policy.coverage <> 'null'::jsonb
       and (jsonb_typeof(v_policy.coverage) <> 'number' or (v_policy.coverage)::numeric not between 0 and 100
            or (v_policy.coverage)::numeric <> trunc((v_policy.coverage)::numeric)) then
      raise exception 'INVALID_COVERAGE';
    end if;
    if v_policy.valid_until is not null then
      begin
        if v_policy.valid_until !~ '^\d{4}-\d{2}-\d{2}$' or v_policy.valid_until::date < date '2000-01-01' then
          raise exception 'INVALID_DATE';
        end if;
      exception when datetime_field_overflow or invalid_datetime_format then
        raise exception 'INVALID_DATE';
      end;
    end if;
    insert into public.patient_insurance (organization_id, patient_id, position, insurer_name, policy_number, policy_holder,
        coverage_percent, valid_until, created_by)
      values (p_organization_id, p_patient_id, v_policy.position, v_policy.insurer_name, v_policy.policy_number,
        v_policy.policy_holder, nullif(v_policy.coverage, 'null'::jsonb)::smallint, v_policy.valid_until::date, v_user);
  end loop;

  v_version := v_patient.row_version;
  if (select coalesce(jsonb_agg(n - 'id'), '[]'::jsonb) from jsonb_array_elements(v_previous->'insurance') n)
     is distinct from
     (select coalesce(jsonb_agg(jsonb_build_object('insurer_name', n.insurer_name, 'policy_number', n.policy_number,
                                'policy_holder', n.policy_holder, 'coverage_percent', n.coverage_percent,
                                'valid_until', n.valid_until) order by n.position), '[]'::jsonb)
      from public.patient_insurance n where n.organization_id = p_organization_id and n.patient_id = p_patient_id) then
    v_version := private.record_patient_change(v_patient, 'insurance', array['insurance'], v_previous);
  end if;

  v_response := jsonb_build_object('row_version', v_version, 'record', private.patient_record(p_organization_id, p_patient_id));
  perform private.idempotency_store('set_patient_insurance', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- Access list (02.05) now also says which section and fields a change touched.
-- ---------------------------------------------------------------------------
drop function public.list_patient_access(uuid, uuid, integer);
create function public.list_patient_access(p_organization_id uuid, p_patient_id uuid, p_limit integer default 20)
returns table (occurred_at timestamptz, actor_name text, action text, section text, fields text[])
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'audit.read');
  if p_limit not between 1 and 100 then raise exception 'INVALID_REQUEST'; end if;
  return query
    select a.occurred_at, coalesce(nullif(pr.full_name, ''), '?'), a.action, a.summary->>'section',
           array(select jsonb_array_elements_text(coalesce(a.summary->'fields', '[]'::jsonb)))
    from public.audit_events a
    left join public.profiles pr on pr.id = a.actor_user_id
    where a.organization_id = p_organization_id and a.entity_type = 'patient' and a.entity_id = p_patient_id
    order by a.seq desc
    limit p_limit;
end $$;

revoke execute on function public.update_patient, public.set_patient_emergency_contacts, public.set_patient_insurance,
  public.list_patient_access from public, anon;
grant execute on function public.update_patient, public.set_patient_emergency_contacts, public.set_patient_insurance,
  public.list_patient_access to authenticated;
revoke execute on function private.patient_record, private.lock_patient_for_change, private.record_patient_change,
  private.add_if_changed, private.forbid_change from public;
