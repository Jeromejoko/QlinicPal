-- QlinicPal: service catalogue and prices (features 04.01 and 04.02)
-- Spec: docs/feature-specs/04.01-04.02-service-catalogue.md
-- The clinic's list of billable services (consultation, dressing, injection…) and their prices.
--   * Services are never deleted: invoices will point to them. They are archived instead.
--   * Prices are never changed in place: each change adds a row to service_prices, so the price on any
--     past date can be found and nobody can quietly rewrite one. Invoice lines (04.04) will copy the price.
--   * Everyone in the clinic may read the list and prices (reception tells patients the price).
--     Only owners and clinic admins change them (service.catalog.manage, price.manage).
--   * Amounts are whole numbers in the currency's smallest unit (XAF: the franc), in the clinic's currency.
--     Once a price exists, the clinic's currency can no longer be changed (it would make prices wrong).

create table public.services (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  name text not null check (char_length(name) between 2 and 120),
  -- Optional short code for quick billing, e.g. "CONS-G".
  code text check (code ~ '^[A-Z0-9][A-Z0-9-]{0,19}$'),
  category text not null check (category in
    ('consultation', 'procedure', 'nursing', 'laboratory', 'imaging', 'medication', 'other')),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid references public.profiles (id),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles (id),
  row_version integer not null default 1,
  unique (organization_id, id)
);
create unique index services_active_name on public.services (organization_id, lower(name)) where archived_at is null;
create unique index services_active_code on public.services (organization_id, code) where archived_at is null and code is not null;

create table public.service_prices (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  service_id uuid not null,
  amount_minor bigint not null check (amount_minor between 0 and 1000000000000),
  currency char(3) not null check (currency ~ '^[A-Z]{3}$'),
  valid_from timestamptz not null default now(),
  set_by uuid references public.profiles (id),
  foreign key (organization_id, service_id) references public.services (organization_id, id)
);
create index service_prices_current on public.service_prices (service_id, valid_from desc);
create trigger service_prices_append_only before update or delete on public.service_prices
  for each row execute function private.forbid_change();

alter table public.services enable row level security;
alter table public.service_prices enable row level security;
create policy services_select on public.services for select to authenticated using (app.is_member(organization_id));
create policy service_prices_select on public.service_prices for select to authenticated using (app.is_member(organization_id));
grant select on public.services, public.service_prices to authenticated;

-- The clinic's currency is fixed once a price exists.
create function private.lock_currency_once_priced() returns trigger
language plpgsql set search_path = '' as $$
begin
  if exists (select 1 from public.service_prices p where p.organization_id = new.id) then
    raise exception 'CURRENCY_LOCKED';
  end if;
  return new;
end $$;
create trigger organizations_currency_lock before update of default_currency on public.organizations
  for each row when (old.default_currency is distinct from new.default_currency)
  execute function private.lock_currency_once_priced();

-- ---------------------------------------------------------------------------
-- Shared checks
-- ---------------------------------------------------------------------------
create function private.clean_service_code(p_code text) returns text
language sql immutable set search_path = '' as $$
  select nullif(upper(regexp_replace(coalesce(p_code, ''), '\s+', '', 'g')), '');
$$;

create function private.check_service_fields(
  p_organization_id uuid, p_service_id uuid, p_name text, p_code text, p_category text
) returns void
language plpgsql stable set search_path = '' as $$
begin
  if char_length(p_name) not between 2 and 120 then raise exception 'INVALID_NAME'; end if;
  if p_code is not null and p_code !~ '^[A-Z0-9][A-Z0-9-]{0,19}$' then raise exception 'INVALID_CODE'; end if;
  if p_category is null or p_category not in
     ('consultation', 'procedure', 'nursing', 'laboratory', 'imaging', 'medication', 'other') then
    raise exception 'INVALID_SERVICE_CATEGORY';
  end if;
  if exists (select 1 from public.services s where s.organization_id = p_organization_id and s.archived_at is null
             and lower(s.name) = lower(p_name) and s.id is distinct from p_service_id) then
    raise exception 'NAME_TAKEN';
  end if;
  if p_code is not null and exists (select 1 from public.services s where s.organization_id = p_organization_id
       and s.archived_at is null and s.code = p_code and s.id is distinct from p_service_id) then
    raise exception 'SERVICE_CODE_TAKEN';
  end if;
end $$;

create function private.check_amount(p_amount bigint) returns void
language plpgsql immutable set search_path = '' as $$
begin
  if p_amount is null or p_amount not between 0 and 1000000000000 then raise exception 'INVALID_AMOUNT'; end if;
end $$;

-- The service's price now (null if none yet).
create function private.current_price(p_service_id uuid) returns public.service_prices
language sql stable set search_path = '' as $$
  select * from public.service_prices p where p.service_id = p_service_id and p.valid_from <= now()
  order by p.valid_from desc, p.id limit 1;
$$;

create function private.service_json(p_service_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', s.id, 'name', s.name, 'code', s.code, 'category', s.category,
    'archived', s.archived_at is not null, 'row_version', s.row_version,
    'amount_minor', p.amount_minor, 'currency', p.currency, 'price_since', p.valid_from,
    'price_set_by', (select pr.full_name from public.profiles pr where pr.id = p.set_by))
  from public.services s
  left join lateral (select * from private.current_price(s.id)) p on true
  where s.id = p_service_id;
$$;

-- ---------------------------------------------------------------------------
-- Commands
-- ---------------------------------------------------------------------------
-- 04.01 / 04.02: add a service with its first price.
create function public.create_service(
  p_organization_id uuid, p_name text, p_code text, p_category text, p_amount_minor bigint, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_name text := private.clean_label(p_name);
  v_code text := private.clean_service_code(p_code);
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'name', p_name, 'code', p_code,
                       'category', p_category, 'amount', p_amount_minor);
  v_existing jsonb;
  v_currency text;
  v_id uuid;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('create_service', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'service.catalog.manage');
  perform private.require_permission(p_organization_id, 'price.manage');
  perform private.check_service_fields(p_organization_id, null, v_name, v_code, p_category);
  perform private.check_amount(p_amount_minor);
  select o.default_currency into v_currency from public.organizations o where o.id = p_organization_id;

  insert into public.services (organization_id, name, code, category, created_by, updated_by)
    values (p_organization_id, v_name, v_code, p_category, v_user, v_user) returning id into v_id;
  insert into public.service_prices (organization_id, service_id, amount_minor, currency, set_by)
    values (p_organization_id, v_id, p_amount_minor, v_currency, v_user);
  perform private.write_audit(p_organization_id, null, 'service.create', 'service', v_id,
    jsonb_build_object('name', v_name, 'category', p_category, 'amount_minor', p_amount_minor, 'currency', v_currency));

  v_response := private.service_json(v_id);
  perform private.idempotency_store('create_service', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- 04.01: rename, re-code, re-categorise, archive (p_archived = true) or restore a service.
create function public.update_service(
  p_organization_id uuid, p_service_id uuid, p_row_version integer, p_name text, p_code text, p_category text,
  p_archived boolean, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_name text := private.clean_label(p_name);
  v_code text := private.clean_service_code(p_code);
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'service', p_service_id, 'version', p_row_version,
                       'name', p_name, 'code', p_code, 'category', p_category, 'archived', p_archived);
  v_existing jsonb;
  v_s public.services;
  v_changes jsonb := '{}'::jsonb;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('update_service', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'service.catalog.manage');
  select * into v_s from public.services s where s.organization_id = p_organization_id and s.id = p_service_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_s.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if p_archived is null then raise exception 'INVALID_REQUEST'; end if;
  -- An archived service keeps its name; checks for clashes apply only to services in use.
  if p_archived then
    if char_length(v_name) not between 2 and 120 then raise exception 'INVALID_NAME'; end if;
  else
    perform private.check_service_fields(p_organization_id, p_service_id, v_name, v_code, p_category);
  end if;

  v_changes := private.diff(v_changes, 'name', v_s.name, v_name);
  v_changes := private.diff(v_changes, 'code', v_s.code, v_code);
  v_changes := private.diff(v_changes, 'category', v_s.category, p_category);
  v_changes := private.diff(v_changes, 'archived', v_s.archived_at is not null, p_archived);
  if v_changes <> '{}'::jsonb then
    update public.services s set name = v_name, code = v_code, category = p_category,
        archived_at = case when not p_archived then null else coalesce(s.archived_at, now()) end,
        updated_at = now(), updated_by = v_user, row_version = s.row_version + 1
      where s.id = p_service_id;
    perform private.write_audit(p_organization_id, null, 'service.update', 'service', p_service_id,
      jsonb_build_object('changes', v_changes));
  end if;

  v_response := private.service_json(p_service_id);
  perform private.idempotency_store('update_service', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- 04.02: give a service a new price, from now on. The previous price stays in the history.
create function public.set_service_price(
  p_organization_id uuid, p_service_id uuid, p_row_version integer, p_amount_minor bigint, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'service', p_service_id, 'version', p_row_version,
                       'amount', p_amount_minor);
  v_existing jsonb;
  v_s public.services;
  v_old public.service_prices;
  v_currency text;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('set_service_price', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'price.manage');
  perform private.check_amount(p_amount_minor);
  select * into v_s from public.services s where s.organization_id = p_organization_id and s.id = p_service_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_s.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_s.archived_at is not null then raise exception 'SERVICE_ARCHIVED'; end if;
  v_old := private.current_price(p_service_id);
  select o.default_currency into v_currency from public.organizations o where o.id = p_organization_id;

  if v_old.amount_minor is distinct from p_amount_minor then
    insert into public.service_prices (organization_id, service_id, amount_minor, currency, set_by)
      values (p_organization_id, p_service_id, p_amount_minor, v_currency, v_user);
    -- The price row is the change; the version moves on so a second person editing sees it.
    update public.services s set updated_at = now(), updated_by = v_user, row_version = s.row_version + 1
      where s.id = p_service_id;
    perform private.write_audit(p_organization_id, null, 'service.price_change', 'service', p_service_id,
      jsonb_build_object('from_minor', v_old.amount_minor, 'to_minor', p_amount_minor, 'currency', v_currency));
  end if;

  v_response := private.service_json(p_service_id);
  perform private.idempotency_store('set_service_price', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- 04.01: the catalogue with current prices, for every member of the clinic.
create function public.list_services(p_organization_id uuid, p_include_archived boolean default false) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_user();
  if not app.is_member(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  return coalesce((select jsonb_agg(private.service_json(s.id) order by s.archived_at nulls first, s.category, lower(s.name))
                   from public.services s
                   where s.organization_id = p_organization_id and (p_include_archived or s.archived_at is null)),
                  '[]'::jsonb);
end $$;

-- 04.02: a service's price history, newest first.
create function public.list_service_prices(p_organization_id uuid, p_service_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_user();
  if not app.is_member(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('amount_minor', p.amount_minor, 'currency', p.currency,
                     'valid_from', p.valid_from, 'set_by', pr.full_name) order by p.valid_from desc, p.id)
                   from public.service_prices p left join public.profiles pr on pr.id = p.set_by
                   where p.organization_id = p_organization_id and p.service_id = p_service_id),
                  '[]'::jsonb);
end $$;

revoke execute on function public.create_service, public.update_service, public.set_service_price,
  public.list_services, public.list_service_prices from public, anon;
grant execute on function public.create_service, public.update_service, public.set_service_price,
  public.list_services, public.list_service_prices to authenticated;
revoke execute on function private.lock_currency_once_priced, private.clean_service_code, private.check_service_fields,
  private.check_amount, private.current_price, private.service_json from public;
