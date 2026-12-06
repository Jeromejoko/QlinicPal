-- QlinicPal: departments and specialties (feature 01.09)
-- Spec: docs/feature-specs/01.09-departments-specialties.md
-- Departments belong to a site (e.g. Consultation, Laboratoire). Specialties belong to the clinic and are
-- given to staff (e.g. Pédiatrie). Neither is ever deleted: visits, stock and reports will point to them,
-- so they are archived instead. Names are the clinic's own words and are not translated.

create table public.departments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  facility_id uuid not null,
  name text not null check (char_length(name) between 2 and 100),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  row_version integer not null default 1,
  unique (organization_id, id),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id)
);
-- Two active departments of one site cannot share a name (upper/lower case ignored).
create unique index departments_active_name on public.departments (facility_id, lower(name)) where archived_at is null;
create index departments_org on public.departments (organization_id);

create table public.specialties (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  name text not null check (char_length(name) between 2 and 100),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  row_version integer not null default 1,
  unique (organization_id, id)
);
create unique index specialties_active_name on public.specialties (organization_id, lower(name)) where archived_at is null;

create table public.membership_specialties (
  organization_id uuid not null,
  membership_id uuid not null,
  specialty_id uuid not null,
  granted_by uuid references public.profiles (id),
  created_at timestamptz not null default now(),
  primary key (membership_id, specialty_id),
  foreign key (organization_id, membership_id) references public.memberships (organization_id, id),
  foreign key (organization_id, specialty_id) references public.specialties (organization_id, id)
);
create index membership_specialties_org on public.membership_specialties (organization_id);

alter table public.departments enable row level security;
alter table public.specialties enable row level security;
alter table public.membership_specialties enable row level security;

-- Every active member of the clinic may read them (needed to show visits, staff, reports). Writes only via commands.
create policy departments_select on public.departments for select to authenticated
  using (app.is_member(organization_id));
create policy specialties_select on public.specialties for select to authenticated
  using (app.is_member(organization_id));
create policy membership_specialties_select on public.membership_specialties for select to authenticated
  using (app.is_member(organization_id));
grant select on public.departments, public.specialties, public.membership_specialties to authenticated;

-- ---------------------------------------------------------------------------
-- Commands
-- ---------------------------------------------------------------------------
create function private.clean_label(p_name text) returns text
language sql immutable set search_path = '' as $$
  select regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g');
$$;
revoke execute on function private.clean_label from public;

-- 01.09: add a department to a site.
create function public.create_department(
  p_organization_id uuid, p_facility_id uuid, p_name text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_name text := private.clean_label(p_name);
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id, 'name', p_name);
  v_existing jsonb;
  v_id uuid;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('create_department', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'clinic.settings.manage');
  if not exists (select 1 from public.facilities
                 where id = p_facility_id and organization_id = p_organization_id and archived_at is null) then
    raise exception 'NOT_FOUND';
  end if;
  if char_length(v_name) not between 2 and 100 then raise exception 'INVALID_NAME'; end if;
  if exists (select 1 from public.departments where facility_id = p_facility_id
             and lower(name) = lower(v_name) and archived_at is null) then
    raise exception 'NAME_TAKEN';
  end if;

  insert into public.departments (organization_id, facility_id, name)
    values (p_organization_id, p_facility_id, v_name) returning id into v_id;
  perform private.write_audit(p_organization_id, p_facility_id, 'department.create', 'department', v_id,
    jsonb_build_object('name', v_name));

  v_response := jsonb_build_object('department_id', v_id, 'row_version', 1);
  perform private.idempotency_store('create_department', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- 01.09: rename and/or archive (archived = true) or restore (archived = false) a department.
create function public.update_department(
  p_organization_id uuid, p_department_id uuid, p_row_version integer, p_name text, p_archived boolean,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_name text := private.clean_label(p_name);
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'department', p_department_id,
                       'version', p_row_version, 'name', p_name, 'archived', p_archived);
  v_existing jsonb;
  v_d public.departments;
  v_changes jsonb := '{}'::jsonb;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('update_department', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'clinic.settings.manage');
  select * into v_d from public.departments
    where id = p_department_id and organization_id = p_organization_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_d.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if char_length(v_name) not between 2 and 100 then raise exception 'INVALID_NAME'; end if;
  if not p_archived and exists (select 1 from public.departments where facility_id = v_d.facility_id
       and lower(name) = lower(v_name) and archived_at is null and id <> p_department_id) then
    raise exception 'NAME_TAKEN';
  end if;

  v_changes := private.diff(v_changes, 'name', v_d.name, v_name);
  v_changes := private.diff(v_changes, 'archived', v_d.archived_at is not null, p_archived);
  if v_changes <> '{}'::jsonb then
    update public.departments
      set name = v_name,
          archived_at = case when not p_archived then null when archived_at is null then now() else archived_at end,
          updated_at = now(), row_version = row_version + 1
      where id = p_department_id
      returning row_version into v_d.row_version;
    perform private.write_audit(p_organization_id, v_d.facility_id, 'department.update', 'department',
      p_department_id, jsonb_build_object('changes', v_changes));
  end if;

  v_response := jsonb_build_object('department_id', p_department_id, 'row_version', v_d.row_version);
  perform private.idempotency_store('update_department', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- 01.09: add a specialty to the clinic's list.
create function public.create_specialty(
  p_organization_id uuid, p_name text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_name text := private.clean_label(p_name);
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'name', p_name);
  v_existing jsonb;
  v_id uuid;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('create_specialty', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'clinic.settings.manage');
  if char_length(v_name) not between 2 and 100 then raise exception 'INVALID_NAME'; end if;
  if exists (select 1 from public.specialties where organization_id = p_organization_id
             and lower(name) = lower(v_name) and archived_at is null) then
    raise exception 'NAME_TAKEN';
  end if;

  insert into public.specialties (organization_id, name) values (p_organization_id, v_name) returning id into v_id;
  perform private.write_audit(p_organization_id, null, 'specialty.create', 'specialty', v_id,
    jsonb_build_object('name', v_name));

  v_response := jsonb_build_object('specialty_id', v_id, 'row_version', 1);
  perform private.idempotency_store('create_specialty', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- 01.09: rename and/or archive or restore a specialty. Staff keep an archived specialty in their history,
-- but it is no longer offered for new assignments.
create function public.update_specialty(
  p_organization_id uuid, p_specialty_id uuid, p_row_version integer, p_name text, p_archived boolean,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_name text := private.clean_label(p_name);
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'specialty', p_specialty_id,
                       'version', p_row_version, 'name', p_name, 'archived', p_archived);
  v_existing jsonb;
  v_s public.specialties;
  v_changes jsonb := '{}'::jsonb;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('update_specialty', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'clinic.settings.manage');
  select * into v_s from public.specialties
    where id = p_specialty_id and organization_id = p_organization_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_s.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if char_length(v_name) not between 2 and 100 then raise exception 'INVALID_NAME'; end if;
  if not p_archived and exists (select 1 from public.specialties where organization_id = p_organization_id
       and lower(name) = lower(v_name) and archived_at is null and id <> p_specialty_id) then
    raise exception 'NAME_TAKEN';
  end if;

  v_changes := private.diff(v_changes, 'name', v_s.name, v_name);
  v_changes := private.diff(v_changes, 'archived', v_s.archived_at is not null, p_archived);
  if v_changes <> '{}'::jsonb then
    update public.specialties
      set name = v_name,
          archived_at = case when not p_archived then null when archived_at is null then now() else archived_at end,
          updated_at = now(), row_version = row_version + 1
      where id = p_specialty_id
      returning row_version into v_s.row_version;
    perform private.write_audit(p_organization_id, null, 'specialty.update', 'specialty', p_specialty_id,
      jsonb_build_object('changes', v_changes));
  end if;

  v_response := jsonb_build_object('specialty_id', p_specialty_id, 'row_version', v_s.row_version);
  perform private.idempotency_store('update_specialty', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- 01.09: set a staff member's specialties (replaces the list). Archived specialties a person already has
-- may stay; new ones must be active.
create function public.set_member_specialties(
  p_organization_id uuid, p_membership_id uuid, p_specialty_ids uuid[], p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_ids uuid[] := array(select distinct unnest(coalesce(p_specialty_ids, '{}')) order by 1);
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'membership', p_membership_id, 'specialties', v_ids);
  v_existing jsonb;
  v_old uuid[];
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('set_member_specialties', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'staff.manage');
  perform 1 from public.memberships
    where id = p_membership_id and organization_id = p_organization_id and status <> 'removed' for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if cardinality(v_ids) > 10 then raise exception 'TOO_MANY'; end if;

  v_old := array(select specialty_id from public.membership_specialties
                 where membership_id = p_membership_id order by 1);
  if exists (
    select 1 from unnest(v_ids) as wanted(id)
    where not exists (
      select 1 from public.specialties s
      where s.id = wanted.id and s.organization_id = p_organization_id
        and (s.archived_at is null or s.id = any (v_old)))
  ) then
    raise exception 'UNKNOWN_SPECIALTY';
  end if;

  if v_old is distinct from v_ids then
    delete from public.membership_specialties
      where membership_id = p_membership_id and not (specialty_id = any (v_ids));
    insert into public.membership_specialties (organization_id, membership_id, specialty_id, granted_by)
      select p_organization_id, p_membership_id, id, v_user from unnest(v_ids) as t(id)
      on conflict do nothing;
    perform private.write_audit(p_organization_id, null, 'membership.specialties_change', 'membership',
      p_membership_id, jsonb_build_object('from', to_jsonb(v_old), 'to', to_jsonb(v_ids)));
  end if;

  v_response := jsonb_build_object('membership_id', p_membership_id, 'specialty_ids', to_jsonb(v_ids));
  perform private.idempotency_store('set_member_specialties', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

revoke execute on function public.create_department, public.update_department, public.create_specialty,
  public.update_specialty, public.set_member_specialties from public, anon;
grant execute on function public.create_department, public.update_department, public.create_specialty,
  public.update_specialty, public.set_member_specialties to authenticated;
