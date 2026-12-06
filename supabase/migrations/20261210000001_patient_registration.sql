-- QlinicPal: patient registration and automatic patient numbers (features 02.01, 02.02)
-- Spec: docs/feature-specs/02.01-patient-registration.md
-- First table with personal data. Synthetic data only outside production. Audit events record the
-- patient number, never names, phones or identifiers.

-- ---------------------------------------------------------------------------
-- Lab technicians: limited patient view (docs/04 §5: name, number, sex and age only).
-- They lose the full `patient.read` and get `patient.read_basic`, served by a dedicated view in Epic 06.
-- ---------------------------------------------------------------------------
insert into public.permissions (key, category) values ('patient.read_basic', 'patients');
delete from public.role_permissions rp using public.roles r
  where rp.role_id = r.id and r.organization_id is null and r.key = 'lab_technician'
    and rp.permission_key = 'patient.read';
insert into public.role_permissions (role_id, permission_key)
  select r.id, 'patient.read_basic' from public.roles r
  where r.organization_id is null and r.key = 'lab_technician';

-- ---------------------------------------------------------------------------
-- Clinic settings for registration (decisions D4 and D5, docs/03 §10)
-- ---------------------------------------------------------------------------
alter table public.organizations
  add column require_date_of_birth boolean not null default false,
  add column patient_identifier_types text[] not null default array['national_id', 'passport', 'insurance_number', 'other'],
  add constraint organizations_identifier_types_known check (
    patient_identifier_types <@ array['national_id', 'passport', 'insurance_number', 'birth_certificate', 'other']);

-- ---------------------------------------------------------------------------
-- Name normalisation for duplicate checks and (later) search: lower case, accents removed, single spaces.
-- Written without extensions so it behaves the same everywhere.
-- ---------------------------------------------------------------------------
create function private.normalize_name(p_text text) returns text
language sql immutable parallel safe set search_path = '' as $$
  select regexp_replace(btrim(translate(lower(coalesce(p_text, '')),
    'àáâãäåāçćčèéêëēėęìíîïīñńòóôõöøōùúûüūýÿžźżœæß''’-',
    'aaaaaaaccceeeeeeeiiiiinnooooooouuuuuyyzzzoas   ')), '\s+', ' ', 'g');
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table public.patients (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  registered_facility_id uuid not null,
  patient_number text not null,
  family_name text not null check (char_length(family_name) between 1 and 100),
  given_names text not null check (char_length(given_names) between 1 and 150),
  sex text not null check (sex in ('female', 'male', 'other', 'unknown')),
  date_of_birth date check (date_of_birth between date '1890-01-01' and date '2200-01-01'),
  dob_is_estimated boolean not null default false,
  phone_primary text check (phone_primary ~ '^\+[1-9][0-9]{7,14}$'),
  phone_secondary text check (phone_secondary ~ '^\+[1-9][0-9]{7,14}$'),
  address_text text check (char_length(address_text) <= 300),
  city text check (char_length(city) <= 100),
  preferred_language text check (preferred_language in ('fr', 'en')),
  occupation text check (char_length(occupation) <= 100),
  status text not null default 'active' check (status in ('active', 'deceased', 'merged')),
  merged_into_patient_id uuid,
  search_name text not null default '',
  created_at timestamptz not null default now(),
  created_by uuid references public.profiles (id),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles (id),
  row_version integer not null default 1,
  unique (organization_id, id),
  unique (organization_id, patient_number),
  foreign key (organization_id, registered_facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, merged_into_patient_id) references public.patients (organization_id, id),
  check (date_of_birth is not null or not dob_is_estimated)
);
create index patients_org_created on public.patients (organization_id, created_at desc);
create index patients_org_phone on public.patients (organization_id, phone_primary);
create index patients_org_search_name on public.patients (organization_id, search_name);

create function private.set_patient_search_name() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.search_name := private.normalize_name(new.family_name || ' ' || new.given_names);
  return new;
end $$;
create trigger patients_search_name before insert or update of family_name, given_names on public.patients
  for each row execute function private.set_patient_search_name();

create table public.patient_identifiers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  patient_id uuid not null,
  type text not null check (type in ('national_id', 'passport', 'insurance_number', 'birth_certificate', 'other')),
  value text not null check (char_length(value) between 2 and 60),
  -- Upper case without spaces or dashes, so "ab 123-4" and "AB1234" are the same document.
  normalized_value text generated always as (upper(regexp_replace(value, '[\s.-]', '', 'g'))) stored,
  created_at timestamptz not null default now(),
  created_by uuid references public.profiles (id),
  foreign key (organization_id, patient_id) references public.patients (organization_id, id)
);
-- The same document cannot belong to two patients of a clinic ("other" is free text and may repeat).
create unique index patient_identifiers_unique on public.patient_identifiers (organization_id, type, normalized_value)
  where type <> 'other';
create index patient_identifiers_patient on public.patient_identifiers (patient_id);

alter table public.patients enable row level security;
alter table public.patient_identifiers enable row level security;

-- Full patient data: only roles with patient.read (not lab, see above). Writes only through commands.
create policy patients_select on public.patients for select to authenticated
  using (app.has_permission(organization_id, 'patient.read'));
create policy patient_identifiers_select on public.patient_identifiers for select to authenticated
  using (app.has_permission(organization_id, 'patient.read'));
grant select on public.patients, public.patient_identifiers to authenticated;

-- ---------------------------------------------------------------------------
-- 01.03 settings for registration (D4, D5)
-- ---------------------------------------------------------------------------
create function public.update_patient_settings(
  p_organization_id uuid, p_row_version integer, p_require_date_of_birth boolean, p_identifier_types text[],
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_types text[] := array(select distinct t from unnest(coalesce(p_identifier_types, '{}')) t order by 1);
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'version', p_row_version,
                       'require_dob', p_require_date_of_birth, 'types', v_types);
  v_existing jsonb;
  v_org public.organizations;
  v_changes jsonb := '{}'::jsonb;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('update_patient_settings', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'clinic.settings.manage');
  select * into v_org from public.organizations where id = p_organization_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_org.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if not (v_types <@ array['national_id', 'passport', 'insurance_number', 'birth_certificate', 'other']) then
    raise exception 'INVALID_IDENTIFIER_TYPE';
  end if;

  v_changes := private.diff(v_changes, 'require_date_of_birth', v_org.require_date_of_birth, coalesce(p_require_date_of_birth, false));
  v_changes := private.diff(v_changes, 'patient_identifier_types',
    to_jsonb(array(select unnest(v_org.patient_identifier_types) order by 1)), to_jsonb(v_types));
  if v_changes <> '{}'::jsonb then
    update public.organizations
      set require_date_of_birth = coalesce(p_require_date_of_birth, false), patient_identifier_types = v_types,
          updated_at = now(), row_version = row_version + 1
      where id = p_organization_id
      returning row_version into v_org.row_version;
    perform private.write_audit(p_organization_id, null, 'organization.patient_settings_update', 'organization',
      p_organization_id, jsonb_build_object('changes', v_changes));
  end if;

  v_response := jsonb_build_object('organization_id', p_organization_id, 'row_version', v_org.row_version);
  perform private.idempotency_store('update_patient_settings', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 02.10 (light): possible existing patients, shown before registering. Needs patient.read.
-- Matches: same normalised name and birth year, same phone, or same identity document.
-- ---------------------------------------------------------------------------
create function public.find_similar_patients(
  p_organization_id uuid, p_family_name text, p_given_names text, p_date_of_birth date,
  p_phone text, p_identifiers jsonb default '[]'::jsonb
) returns table (patient_id uuid, patient_number text, family_name text, given_names text, sex text,
                 date_of_birth date, dob_is_estimated boolean, phone_primary text, reason text)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_name text := private.normalize_name(coalesce(p_family_name, '') || ' ' || coalesce(p_given_names, ''));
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
              when p_phone is not null and (p.phone_primary = p_phone or p.phone_secondary = p_phone) then 'phone'
              else 'name' end)
    from public.patients p
    where p.organization_id = p_organization_id and p.status <> 'merged'
      and (
        (p.search_name = v_name and char_length(v_name) > 2
           and (p_date_of_birth is null or p.date_of_birth is null
                or extract(year from p.date_of_birth) = extract(year from p_date_of_birth)))
        or (p_phone is not null and (p.phone_primary = p_phone or p.phone_secondary = p_phone))
        or exists (select 1 from public.patient_identifiers i
                   cross join lateral jsonb_to_recordset(coalesce(p_identifiers, '[]'::jsonb)) as w(type text, value text)
                   where i.patient_id = p.id and i.type = w.type and i.type <> 'other'
                     and i.normalized_value = upper(regexp_replace(w.value, '[\s.-]', '', 'g')))
      )
    order by p.created_at desc
    limit 5;
end $$;

-- ---------------------------------------------------------------------------
-- 02.01 / 02.02: register a patient and give them the next number of the registering site.
-- p_identifiers: [{"type": "national_id", "value": "..."}]
-- ---------------------------------------------------------------------------
create function public.register_patient(
  p_organization_id uuid,
  p_facility_id uuid,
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
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id,
                       'family', p_family_name, 'given', p_given_names, 'sex', p_sex, 'dob', p_date_of_birth,
                       'age', p_estimated_age_years, 'phone', p_phone_primary, 'phone2', p_phone_secondary,
                       'address', p_address_text, 'city', p_city, 'lang', p_preferred_language,
                       'occupation', p_occupation, 'ids', coalesce(p_identifiers, '[]'::jsonb));
  v_existing jsonb;
  v_org public.organizations;
  v_code text;
  v_family text := regexp_replace(btrim(coalesce(p_family_name, '')), '\s+', ' ', 'g');
  v_given text := regexp_replace(btrim(coalesce(p_given_names, '')), '\s+', ' ', 'g');
  v_dob date := p_date_of_birth;
  v_estimated boolean := false;
  v_number text;
  v_id uuid;
  v_identifier record;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('register_patient', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'patient.create');

  select * into v_org from public.organizations where id = p_organization_id;
  select code into v_code from public.facilities
    where id = p_facility_id and organization_id = p_organization_id and archived_at is null
    for update;  -- one registration at a time per site, so numbers are handed out in order
  if not found then raise exception 'NOT_FOUND'; end if;

  if char_length(v_family) not between 1 and 100 or char_length(v_given) not between 1 and 150 then
    raise exception 'INVALID_NAME';
  end if;
  if p_sex is null or p_sex not in ('female', 'male', 'other', 'unknown') then raise exception 'INVALID_SEX'; end if;
  if v_dob is not null and p_estimated_age_years is not null then raise exception 'DOB_OR_AGE'; end if;
  if p_estimated_age_years is not null then
    if p_estimated_age_years not between 0 and 130 then raise exception 'INVALID_DATE_OF_BIRTH'; end if;
    v_dob := (current_date - make_interval(years => p_estimated_age_years))::date;
    v_estimated := true;
  end if;
  if v_dob is not null and (v_dob > current_date or v_dob < current_date - interval '130 years') then
    raise exception 'INVALID_DATE_OF_BIRTH';
  end if;
  if v_dob is null and v_org.require_date_of_birth then raise exception 'DATE_OF_BIRTH_REQUIRED'; end if;
  if p_phone_primary is not null and p_phone_primary !~ '^\+[1-9][0-9]{7,14}$'
     or p_phone_secondary is not null and p_phone_secondary !~ '^\+[1-9][0-9]{7,14}$' then
    raise exception 'INVALID_PHONE';
  end if;
  if p_preferred_language is not null and p_preferred_language not in ('fr', 'en') then
    raise exception 'INVALID_LOCALE';
  end if;
  if jsonb_typeof(coalesce(p_identifiers, '[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(p_identifiers, '[]'::jsonb)) > 5 then
    raise exception 'INVALID_REQUEST';
  end if;

  -- 02.02: next number of this site. Patient numbers may have gaps (a failed registration uses none,
  -- but a number already taken, e.g. after a site code was reused, is skipped). Never reused.
  loop
    v_number := v_code || '-' || lpad(private.next_number(p_organization_id, p_facility_id, 'patient', 'all')::text, 6, '0');
    exit when not exists (select 1 from public.patients
                          where organization_id = p_organization_id and patient_number = v_number);
  end loop;

  insert into public.patients (organization_id, registered_facility_id, patient_number, family_name, given_names,
      sex, date_of_birth, dob_is_estimated, phone_primary, phone_secondary, address_text, city,
      preferred_language, occupation, created_by, updated_by)
    values (p_organization_id, p_facility_id, v_number, v_family, v_given, p_sex, v_dob, v_estimated,
      p_phone_primary, p_phone_secondary, private.clean(p_address_text), private.clean(p_city),
      p_preferred_language, private.clean(p_occupation), v_user, v_user)
    returning id into v_id;

  for v_identifier in
    select btrim(w.type) as type, btrim(w.value) as value
    from jsonb_to_recordset(coalesce(p_identifiers, '[]'::jsonb)) as w(type text, value text)
  loop
    if v_identifier.type is null or not (v_identifier.type = any (v_org.patient_identifier_types)) then
      raise exception 'INVALID_IDENTIFIER_TYPE';
    end if;
    if char_length(coalesce(v_identifier.value, '')) not between 2 and 60 then raise exception 'INVALID_IDENTIFIER'; end if;
    begin
      insert into public.patient_identifiers (organization_id, patient_id, type, value, created_by)
        values (p_organization_id, v_id, v_identifier.type, v_identifier.value, v_user);
    exception when unique_violation then
      raise exception 'IDENTIFIER_TAKEN';
    end;
  end loop;

  -- No personal data in the audit trail: the number identifies the record.
  perform private.write_audit(p_organization_id, p_facility_id, 'patient.register', 'patient', v_id,
    jsonb_build_object('patient_number', v_number, 'dob_estimated', v_estimated,
                       'identifier_count', jsonb_array_length(coalesce(p_identifiers, '[]'::jsonb))));

  v_response := jsonb_build_object('patient_id', v_id, 'patient_number', v_number);
  perform private.idempotency_store('register_patient', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

revoke execute on function public.register_patient, public.find_similar_patients, public.update_patient_settings
  from public, anon;
grant execute on function public.register_patient, public.find_similar_patients, public.update_patient_settings
  to authenticated;
revoke execute on function private.normalize_name, private.set_patient_search_name from public;
