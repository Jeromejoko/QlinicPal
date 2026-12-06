-- QlinicPal: clinic profile, branding, language and currency (features 01.03 and 01.10)
-- Spec: docs/feature-specs/01.03-clinic-settings.md
-- All changes need clinic.settings.manage, check the row version they were based on, and are audited.

-- ---------------------------------------------------------------------------
-- Columns and limits
-- ---------------------------------------------------------------------------
alter table public.organizations
  add column logo_path text,
  add constraint organizations_currency_supported
    check (default_currency in ('XAF', 'XOF', 'NGN', 'GHS', 'KES', 'USD', 'EUR')),
  add constraint organizations_logo_path_own_folder
    check (logo_path is null or logo_path like 'org/' || id::text || '/branding/%');

alter table public.facilities
  add constraint facilities_address_length check (address is null or char_length(address) <= 300),
  add constraint facilities_phone_format check (phone is null or phone ~ '^[+0-9 ()./-]{6,40}$'),
  add constraint facilities_email_format check (email is null or (email ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' and char_length(email) <= 254));

-- ---------------------------------------------------------------------------
-- File storage: one private bucket; every file lives under org/<organization_id>/...
-- (docs/03-Database-Design.md §4.9). This slice only uses org/<id>/branding/ for the logo.
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('clinic-files', 'clinic-files', false, 10485760,
          array['image/png', 'image/jpeg', 'image/webp', 'application/pdf'])
  on conflict (id) do nothing;

-- The organization a stored file belongs to, if its path is org/<uuid>/<area>/...; otherwise null.
create function app.file_organization(p_name text, p_area text) returns uuid
language sql immutable set search_path = '' as $$
  select case
    when parts[1] = 'org' and parts[3] = p_area and array_length(parts, 1) >= 4
         and parts[2] ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then parts[2]::uuid
  end
  from (select string_to_array(p_name, '/') as parts) p;
$$;

-- Staff of the clinic may see its logo; only settings managers may add, replace or delete it.
create policy clinic_branding_select on storage.objects for select to authenticated
  using (bucket_id = 'clinic-files' and app.is_member(app.file_organization(name, 'branding')));
create policy clinic_branding_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'clinic-files'
              and app.has_permission(app.file_organization(name, 'branding'), 'clinic.settings.manage'));
create policy clinic_branding_update on storage.objects for update to authenticated
  using (bucket_id = 'clinic-files'
         and app.has_permission(app.file_organization(name, 'branding'), 'clinic.settings.manage'))
  with check (bucket_id = 'clinic-files'
              and app.has_permission(app.file_organization(name, 'branding'), 'clinic.settings.manage'));
create policy clinic_branding_delete on storage.objects for delete to authenticated
  using (bucket_id = 'clinic-files'
         and app.has_permission(app.file_organization(name, 'branding'), 'clinic.settings.manage'));

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
-- Adds {"field": {"from": old, "to": new}} to p_changes when the value changed.
create function private.diff(p_changes jsonb, p_field text, p_old anyelement, p_new anyelement) returns jsonb
language sql immutable set search_path = '' as $$
  select case when p_old is distinct from p_new
    then p_changes || jsonb_build_object(p_field, jsonb_build_object('from', p_old, 'to', p_new))
    else p_changes end;
$$;

create function private.clean(p_text text) returns text
language sql immutable set search_path = '' as $$
  select nullif(btrim(p_text), '');
$$;

-- ---------------------------------------------------------------------------
-- 01.03 / 01.10: clinic name, language and currency
-- ---------------------------------------------------------------------------
create function public.update_clinic_profile(
  p_organization_id uuid,
  p_row_version integer,
  p_name text,
  p_default_locale text,
  p_default_currency text,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'version', p_row_version, 'name', p_name,
                       'locale', p_default_locale, 'currency', p_default_currency);
  v_existing jsonb;
  v_org public.organizations;
  v_name text := btrim(coalesce(p_name, ''));
  v_changes jsonb := '{}'::jsonb;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('update_clinic_profile', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'clinic.settings.manage');

  select * into v_org from public.organizations where id = p_organization_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_org.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if char_length(v_name) not between 2 and 200 then raise exception 'INVALID_NAME'; end if;
  if p_default_locale not in ('fr-CM', 'en-CM') then raise exception 'INVALID_LOCALE'; end if;
  if p_default_currency not in ('XAF', 'XOF', 'NGN', 'GHS', 'KES', 'USD', 'EUR') then
    raise exception 'INVALID_CURRENCY';
  end if;

  v_changes := private.diff(v_changes, 'name', v_org.name, v_name);
  v_changes := private.diff(v_changes, 'default_locale', v_org.default_locale, p_default_locale);
  v_changes := private.diff(v_changes, 'default_currency', v_org.default_currency::text, p_default_currency);

  if v_changes <> '{}'::jsonb then
    update public.organizations
      set name = v_name, default_locale = p_default_locale, default_currency = p_default_currency,
          updated_at = now(), row_version = row_version + 1
      where id = p_organization_id
      returning row_version into v_org.row_version;
    perform private.write_audit(p_organization_id, null, 'organization.update', 'organization',
      p_organization_id, jsonb_build_object('changes', v_changes));
  end if;

  v_response := jsonb_build_object('organization_id', p_organization_id, 'row_version', v_org.row_version);
  perform private.idempotency_store('update_clinic_profile', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- 01.03: set or remove the clinic logo. The file must already be uploaded to the clinic's branding folder.
create function public.set_clinic_logo(
  p_organization_id uuid,
  p_logo_path text,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'path', p_logo_path);
  v_existing jsonb;
  v_old text;
  v_version integer;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('set_clinic_logo', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'clinic.settings.manage');

  if p_logo_path is not null and not exists (
    select 1 from storage.objects o
    where o.bucket_id = 'clinic-files' and o.name = p_logo_path
      and app.file_organization(o.name, 'branding') = p_organization_id
      and coalesce(o.metadata ->> 'mimetype', '') in ('image/png', 'image/jpeg', 'image/webp')
      and coalesce((o.metadata ->> 'size')::bigint, 0) between 1 and 1048576
  ) then
    raise exception 'INVALID_LOGO';
  end if;

  select logo_path into v_old from public.organizations where id = p_organization_id for update;
  update public.organizations
    set logo_path = p_logo_path, updated_at = now(), row_version = row_version + 1
    where id = p_organization_id
    returning row_version into v_version;
  perform private.write_audit(p_organization_id, null, 'organization.logo_change', 'organization',
    p_organization_id, jsonb_build_object('from', v_old, 'to', p_logo_path));

  v_response := jsonb_build_object('organization_id', p_organization_id, 'row_version', v_version,
                                   'previous_logo_path', v_old);
  perform private.idempotency_store('set_clinic_logo', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 01.03: a site's name, number code, timezone and contact details
-- Changing the code affects only numbers issued afterwards; issued numbers are never rewritten.
-- ---------------------------------------------------------------------------
create function public.update_facility(
  p_organization_id uuid,
  p_facility_id uuid,
  p_row_version integer,
  p_name text,
  p_code text,
  p_timezone text,
  p_address text,
  p_phone text,
  p_email text,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id,
                       'version', p_row_version, 'name', p_name, 'code', p_code, 'timezone', p_timezone,
                       'address', p_address, 'phone', p_phone, 'email', p_email);
  v_existing jsonb;
  v_f public.facilities;
  v_name text := btrim(coalesce(p_name, ''));
  v_code text := upper(btrim(coalesce(p_code, '')));
  v_address text := private.clean(p_address);
  v_phone text := private.clean(p_phone);
  v_email text := lower(private.clean(p_email));
  v_changes jsonb := '{}'::jsonb;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('update_facility', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'clinic.settings.manage');

  select * into v_f from public.facilities
    where id = p_facility_id and organization_id = p_organization_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_f.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if char_length(v_name) not between 2 and 200 then raise exception 'INVALID_NAME'; end if;
  if v_code !~ '^[A-Z0-9]{2,6}$' then raise exception 'INVALID_FACILITY_CODE'; end if;
  if exists (select 1 from public.facilities
             where organization_id = p_organization_id and code = v_code and id <> p_facility_id) then
    raise exception 'CODE_TAKEN';
  end if;
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = p_timezone) then
    raise exception 'INVALID_TIMEZONE';
  end if;
  if v_address is not null and char_length(v_address) > 300 then raise exception 'INVALID_ADDRESS'; end if;
  if v_phone is not null and v_phone !~ '^[+0-9 ()./-]{6,40}$' then raise exception 'INVALID_PHONE'; end if;
  if v_email is not null and (v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' or char_length(v_email) > 254) then
    raise exception 'INVALID_EMAIL';
  end if;

  v_changes := private.diff(v_changes, 'name', v_f.name, v_name);
  v_changes := private.diff(v_changes, 'code', v_f.code, v_code);
  v_changes := private.diff(v_changes, 'timezone', v_f.timezone, p_timezone);
  v_changes := private.diff(v_changes, 'address', v_f.address, v_address);
  v_changes := private.diff(v_changes, 'phone', v_f.phone, v_phone);
  v_changes := private.diff(v_changes, 'email', v_f.email, v_email);

  if v_changes <> '{}'::jsonb then
    update public.facilities
      set name = v_name, code = v_code, timezone = p_timezone, address = v_address, phone = v_phone,
          email = v_email, updated_at = now(), row_version = row_version + 1
      where id = p_facility_id
      returning row_version into v_f.row_version;
    perform private.write_audit(p_organization_id, p_facility_id, 'facility.update', 'facility',
      p_facility_id, jsonb_build_object('changes', v_changes));
  end if;

  v_response := jsonb_build_object('facility_id', p_facility_id, 'row_version', v_f.row_version);
  perform private.idempotency_store('update_facility', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke execute on function public.update_clinic_profile, public.set_clinic_logo, public.update_facility
  from public, anon;
grant execute on function public.update_clinic_profile, public.set_clinic_logo, public.update_facility
  to authenticated;
revoke execute on function private.diff, private.clean from public;
