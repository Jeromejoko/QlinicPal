-- Stock group 18: item catalogue (08.01), categories (08.02), locations (08.03), stock in (08.04), stock out (08.05),
-- batches and expiry (08.07). Spec: docs/feature-specs/08.01-08.07-stock-catalogue-movements.md.
-- Needs human review (new ledger, stock rules). Stock on hand is always the sum of the movements; movements never change.

-- ---------------------------------------------------------------------------
-- 08.02: categories, with a default list per clinic (in its language).
-- ---------------------------------------------------------------------------
create table public.stock_categories (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  name text not null check (char_length(name) between 2 and 60),
  archived boolean not null default false,
  row_version integer not null default 1,
  created_at timestamptz not null default now(),
  unique (organization_id, id)
);
create unique index stock_categories_name on public.stock_categories (organization_id, lower(name));

create function private.seed_stock_categories(p_organization_id uuid) returns void
language sql set search_path = '' as $$
  insert into public.stock_categories (organization_id, name)
  select p_organization_id, n from unnest(case when (select g.default_locale from public.organizations g where g.id = p_organization_id) = 'en-CM'
    then array['Medicines', 'Consumables', 'Laboratory reagents', 'Equipment', 'Other']
    else array['Médicaments', 'Consommables', 'Réactifs de laboratoire', 'Matériel', 'Autres'] end) n
  on conflict do nothing;
$$;
create function private.seed_stock_categories_trigger() returns trigger
language plpgsql set search_path = '' as $$
begin
  perform private.seed_stock_categories(new.id);
  return new;
end $$;
create trigger organizations_seed_stock_categories after insert on public.organizations
  for each row execute function private.seed_stock_categories_trigger();
select private.seed_stock_categories(g.id) from public.organizations g;

-- ---------------------------------------------------------------------------
-- 08.01: items. 08.03: locations (per site). 08.07: batches (per site, item, batch number and expiry date).
-- ---------------------------------------------------------------------------
create table public.inventory_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  category_id uuid not null,
  name text not null check (char_length(name) between 2 and 120),
  code text check (char_length(code) between 1 and 30),
  unit text not null check (char_length(unit) between 1 and 20),
  tracks_batches boolean not null default true,
  min_level numeric(14, 3) not null default 0 check (min_level >= 0),
  archived boolean not null default false,
  row_version integer not null default 1,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, category_id) references public.stock_categories (organization_id, id)
);
create unique index inventory_items_name on public.inventory_items (organization_id, lower(name));
create unique index inventory_items_code on public.inventory_items (organization_id, lower(code)) where code is not null;

create table public.stock_locations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  facility_id uuid not null,
  name text not null check (char_length(name) between 2 and 80),
  kind text not null check (kind in ('store', 'pharmacy', 'laboratory', 'ward', 'other')),
  department_id uuid,
  archived boolean not null default false,
  row_version integer not null default 1,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, department_id) references public.departments (organization_id, id)
);
create unique index stock_locations_name on public.stock_locations (facility_id, lower(name));

create table public.stock_lots (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  facility_id uuid not null,
  item_id uuid not null,
  batch_number text check (char_length(batch_number) between 1 and 40),
  expiry_date date,
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  unique nulls not distinct (facility_id, item_id, batch_number, expiry_date),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, item_id) references public.inventory_items (organization_id, id)
);

create table public.stock_movements (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  facility_id uuid not null,
  location_id uuid not null,
  lot_id uuid not null,
  item_id uuid not null,
  kind text not null check (kind in ('in', 'out')),
  quantity numeric(14, 3) not null check (quantity <> 0),
  reason text not null check (reason in ('receipt', 'department', 'care', 'supplier_return', 'other')),
  department_id uuid,
  supplier_id uuid,
  unit_cost_minor bigint check (unit_cost_minor >= 0),
  currency char(3),
  reference text check (char_length(reference) <= 60),
  note text check (char_length(note) <= 300),
  group_id uuid not null,
  created_by uuid not null references public.profiles (id),
  occurred_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, location_id) references public.stock_locations (organization_id, id),
  foreign key (organization_id, lot_id) references public.stock_lots (organization_id, id),
  foreign key (organization_id, item_id) references public.inventory_items (organization_id, id),
  foreign key (organization_id, department_id) references public.departments (organization_id, id),
  foreign key (organization_id, supplier_id) references public.suppliers (organization_id, id),
  check ((kind = 'in') = (quantity > 0)),
  check ((kind = 'in') = (reason = 'receipt')),
  check (unit_cost_minor is null or kind = 'in'),
  check ((unit_cost_minor is null) = (currency is null))
);
create index stock_movements_location_item on public.stock_movements (location_id, item_id);
create index stock_movements_lot on public.stock_movements (lot_id);
create index stock_movements_org_time on public.stock_movements (organization_id, occurred_at desc);

create trigger stock_movements_append_only before update or delete on public.stock_movements
  for each row execute function private.forbid_change();
create trigger stock_lots_append_only before update or delete on public.stock_lots
  for each row execute function private.forbid_change();

alter table public.stock_categories enable row level security;
alter table public.inventory_items enable row level security;
alter table public.stock_locations enable row level security;
alter table public.stock_lots enable row level security;
alter table public.stock_movements enable row level security;
revoke all on public.stock_categories, public.inventory_items, public.stock_locations, public.stock_lots, public.stock_movements
  from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Shared checks and JSON shapes.
-- ---------------------------------------------------------------------------
create function private.can_manage_stock_setup(p_organization_id uuid) returns boolean
language sql stable set search_path = '' as $$
  select app.has_permission(p_organization_id, 'procurement.manage') or app.has_permission(p_organization_id, 'clinic.settings.manage');
$$;

create function private.require_stock_reader(p_organization_id uuid) returns void
language plpgsql stable set search_path = '' as $$
begin
  perform private.require_user();
  if not (app.has_permission(p_organization_id, 'stock.read') or app.has_permission(p_organization_id, 'stock.movement.post')
          or private.can_manage_stock_setup(p_organization_id)) then
    raise exception 'PERMISSION_DENIED';
  end if;
end $$;

create function private.require_stock_setup(p_organization_id uuid) returns void
language plpgsql stable set search_path = '' as $$
begin
  perform private.require_user();
  if not private.can_manage_stock_setup(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
end $$;

-- A quantity typed by a person: above 0, at most 3 decimals, below a billion.
create function private.check_quantity(p_quantity numeric) returns void
language plpgsql immutable set search_path = '' as $$
begin
  if p_quantity is null or p_quantity <= 0 or p_quantity >= 1000000000 or p_quantity <> round(p_quantity, 3) then
    raise exception 'INVALID_QUANTITY';
  end if;
end $$;

create function private.stock_category_json(p_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', c.id, 'name', c.name, 'archived', c.archived, 'row_version', c.row_version)
  from public.stock_categories c where c.id = p_id;
$$;

create function private.inventory_item_json(p_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', i.id, 'name', i.name, 'code', i.code, 'unit', i.unit, 'category_id', i.category_id,
    'category_name', c.name, 'tracks_batches', i.tracks_batches, 'min_level', i.min_level, 'archived', i.archived,
    'row_version', i.row_version)
  from public.inventory_items i join public.stock_categories c on c.id = i.category_id where i.id = p_id;
$$;

create function private.stock_location_json(p_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', l.id, 'facility_id', l.facility_id, 'site_name', f.name, 'name', l.name, 'kind', l.kind,
    'department_id', l.department_id, 'department_name', d.name, 'archived', l.archived, 'row_version', l.row_version)
  from public.stock_locations l join public.facilities f on f.id = l.facility_id
  left join public.departments d on d.id = l.department_id where l.id = p_id;
$$;

-- ---------------------------------------------------------------------------
-- Setup: list, and save categories, items and locations.
-- ---------------------------------------------------------------------------
create function public.list_stock_setup(p_organization_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_stock_reader(p_organization_id);
  return jsonb_build_object(
    'can_manage', private.can_manage_stock_setup(p_organization_id),
    'can_move', app.has_permission(p_organization_id, 'stock.movement.post'),
    'categories', coalesce((select jsonb_agg(private.stock_category_json(c.id) order by c.archived, lower(c.name))
      from public.stock_categories c where c.organization_id = p_organization_id), '[]'::jsonb),
    'items', coalesce((select jsonb_agg(private.inventory_item_json(i.id) order by i.archived, lower(i.name))
      from public.inventory_items i where i.organization_id = p_organization_id), '[]'::jsonb),
    'locations', coalesce((select jsonb_agg(private.stock_location_json(l.id) order by l.archived, f.name, lower(l.name))
      from public.stock_locations l join public.facilities f on f.id = l.facility_id
      where l.organization_id = p_organization_id and app.can_access_facility(p_organization_id, l.facility_id)), '[]'::jsonb),
    'departments', coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'facility_id', d.facility_id, 'name', d.name)
        order by lower(d.name))
      from public.departments d where d.organization_id = p_organization_id and d.archived_at is null
        and app.can_access_facility(p_organization_id, d.facility_id)), '[]'::jsonb),
    'suppliers', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name) order by lower(s.name))
      from public.suppliers s where s.organization_id = p_organization_id and not s.archived), '[]'::jsonb));
end $$;

create function public.save_stock_category(
  p_organization_id uuid, p_category_id uuid, p_row_version integer, p_name text, p_archived boolean, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'category', p_category_id, 'version', p_row_version,
                       'name', p_name, 'archived', p_archived);
  v_existing jsonb;
  v_name text := private.clean_label(p_name);
  v_c public.stock_categories;
  v_id uuid;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('save_stock_category', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_stock_setup(p_organization_id);
  if char_length(v_name) not between 2 and 60 then raise exception 'INVALID_NAME'; end if;
  if exists (select 1 from public.stock_categories c where c.organization_id = p_organization_id and lower(c.name) = lower(v_name)
             and c.id is distinct from p_category_id) then
    raise exception 'CATEGORY_TAKEN';
  end if;
  if p_category_id is null then
    insert into public.stock_categories (organization_id, name) values (p_organization_id, v_name) returning id into v_id;
  else
    select * into v_c from public.stock_categories c where c.organization_id = p_organization_id and c.id = p_category_id for update;
    if not found then raise exception 'NOT_FOUND'; end if;
    if v_c.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
    update public.stock_categories c set name = v_name, archived = coalesce(p_archived, false), row_version = c.row_version + 1
      where c.id = p_category_id;
    v_id := p_category_id;
  end if;
  perform private.write_audit(p_organization_id, null, 'stock.category', 'stock_category', v_id,
    jsonb_build_object('name', v_name, 'archived', coalesce(p_archived, false)));
  v_response := private.stock_category_json(v_id);
  perform private.idempotency_store('save_stock_category', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create function public.save_inventory_item(
  p_organization_id uuid, p_item_id uuid, p_row_version integer, p_category_id uuid, p_name text, p_code text, p_unit text,
  p_tracks_batches boolean, p_min_level numeric, p_archived boolean, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'item', p_item_id, 'version', p_row_version,
                       'category', p_category_id, 'name', p_name, 'code', p_code, 'unit', p_unit, 'batches', p_tracks_batches,
                       'min', p_min_level, 'archived', p_archived);
  v_existing jsonb;
  v_name text := private.clean_label(p_name);
  v_code text := nullif(private.clean_label(p_code), '');
  v_unit text := private.clean_label(p_unit);
  v_i public.inventory_items;
  v_id uuid;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('save_inventory_item', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_stock_setup(p_organization_id);
  if char_length(v_name) not between 2 and 120 then raise exception 'INVALID_NAME'; end if;
  if char_length(coalesce(v_unit, '')) not between 1 and 20 or char_length(coalesce(v_code, '')) > 30 then
    raise exception 'INVALID_REQUEST';
  end if;
  if p_min_level is null or p_min_level < 0 or p_min_level >= 1000000000 or p_min_level <> round(p_min_level, 3) then
    raise exception 'INVALID_QUANTITY';
  end if;
  -- A new item, or a change of category, needs an active category; an item may keep an archived one.
  if not exists (select 1 from public.stock_categories c where c.organization_id = p_organization_id and c.id = p_category_id
                 and (not c.archived or c.id = (select i.category_id from public.inventory_items i where i.id = p_item_id))) then
    raise exception 'CATEGORY_UNAVAILABLE';
  end if;
  if exists (select 1 from public.inventory_items i where i.organization_id = p_organization_id and lower(i.name) = lower(v_name)
             and i.id is distinct from p_item_id)
     or (v_code is not null and exists (select 1 from public.inventory_items i where i.organization_id = p_organization_id
             and lower(i.code) = lower(v_code) and i.id is distinct from p_item_id)) then
    raise exception 'ITEM_TAKEN';
  end if;
  if p_item_id is null then
    insert into public.inventory_items (organization_id, category_id, name, code, unit, tracks_batches, min_level)
      values (p_organization_id, p_category_id, v_name, v_code, v_unit, coalesce(p_tracks_batches, true), p_min_level)
      returning id into v_id;
  else
    select * into v_i from public.inventory_items i where i.organization_id = p_organization_id and i.id = p_item_id for update;
    if not found then raise exception 'NOT_FOUND'; end if;
    if v_i.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
    -- Batch tracking is fixed once stock has moved, so old and new batches stay comparable.
    if coalesce(p_tracks_batches, true) <> v_i.tracks_batches
       and exists (select 1 from public.stock_movements m where m.item_id = p_item_id) then
      raise exception 'ITEM_IN_USE';
    end if;
    update public.inventory_items i set category_id = p_category_id, name = v_name, code = v_code, unit = v_unit,
        tracks_batches = coalesce(p_tracks_batches, true), min_level = p_min_level, archived = coalesce(p_archived, false),
        row_version = i.row_version + 1
      where i.id = p_item_id;
    v_id := p_item_id;
  end if;
  perform private.write_audit(p_organization_id, null, 'stock.item', 'inventory_item', v_id,
    jsonb_build_object('name', v_name, 'archived', coalesce(p_archived, false)));
  v_response := private.inventory_item_json(v_id);
  perform private.idempotency_store('save_inventory_item', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create function public.save_stock_location(
  p_organization_id uuid, p_facility_id uuid, p_location_id uuid, p_row_version integer, p_name text, p_kind text,
  p_department_id uuid, p_archived boolean, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'facility', p_facility_id, 'location', p_location_id,
                       'version', p_row_version, 'name', p_name, 'kind', p_kind, 'department', p_department_id,
                       'archived', p_archived);
  v_existing jsonb;
  v_name text := private.clean_label(p_name);
  v_l public.stock_locations;
  v_facility uuid := p_facility_id;
  v_id uuid;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('save_stock_location', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_stock_setup(p_organization_id);
  if p_location_id is not null then
    select * into v_l from public.stock_locations l where l.organization_id = p_organization_id and l.id = p_location_id for update;
    if not found then raise exception 'NOT_FOUND'; end if;
    v_facility := v_l.facility_id; -- a location never moves to another site
  end if;
  if not exists (select 1 from public.facilities f where f.organization_id = p_organization_id and f.id = v_facility) then
    raise exception 'NOT_FOUND';
  end if;
  perform private.require_site_member(p_organization_id, v_facility);
  if char_length(v_name) not between 2 and 80 then raise exception 'INVALID_NAME'; end if;
  if p_kind is null or p_kind not in ('store', 'pharmacy', 'laboratory', 'ward', 'other') then raise exception 'INVALID_REQUEST'; end if;
  if p_department_id is not null and not exists (select 1 from public.departments d where d.organization_id = p_organization_id
       and d.id = p_department_id and d.facility_id = v_facility
       and (d.archived_at is null or d.id is not distinct from v_l.department_id)) then
    raise exception 'INVALID_REQUEST';
  end if;
  if exists (select 1 from public.stock_locations l where l.facility_id = v_facility and lower(l.name) = lower(v_name)
             and l.id is distinct from p_location_id) then
    raise exception 'LOCATION_TAKEN';
  end if;
  if p_location_id is null then
    insert into public.stock_locations (organization_id, facility_id, name, kind, department_id)
      values (p_organization_id, v_facility, v_name, p_kind, p_department_id) returning id into v_id;
  else
    if v_l.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
    update public.stock_locations l set name = v_name, kind = p_kind, department_id = p_department_id,
        archived = coalesce(p_archived, false), row_version = l.row_version + 1
      where l.id = p_location_id;
    v_id := p_location_id;
  end if;
  perform private.write_audit(p_organization_id, v_facility, 'stock.location', 'stock_location', v_id,
    jsonb_build_object('name', v_name, 'kind', p_kind, 'archived', coalesce(p_archived, false)));
  v_response := private.stock_location_json(v_id);
  perform private.idempotency_store('save_stock_location', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- Movements.
-- ---------------------------------------------------------------------------
-- What is at a location now, per batch, for one item (expired batches included, flagged).
create function private.location_item_stock(p_location_id uuid, p_item_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('lot_id', x.id, 'batch_number', x.batch_number, 'expiry_date', x.expiry_date,
      'expired', x.expiry_date < (now() at time zone f.timezone)::date, 'quantity', x.q)
      order by x.expiry_date nulls last, x.created_at), '[]'::jsonb)
  from (select l.id, l.batch_number, l.expiry_date, l.created_at, l.facility_id, sum(m.quantity) as q
        from public.stock_lots l join public.stock_movements m on m.lot_id = l.id
        where m.location_id = p_location_id and m.item_id = p_item_id
        group by l.id having sum(m.quantity) > 0) x
  join public.facilities f on f.id = x.facility_id;
$$;

-- One person at a time moves a given item at a given location (no two people take the last box).
create function private.lock_location_item(p_location_id uuid, p_item_id uuid) returns void
language sql set search_path = '' as $$
  select pg_advisory_xact_lock(hashtextextended(p_location_id::text || ':' || p_item_id::text, 0));
$$;

create function private.movement_response(p_group uuid, p_location_id uuid, p_item_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('group_id', p_group,
    'item', private.inventory_item_json(p_item_id), 'location', private.stock_location_json(p_location_id),
    'moved', (select coalesce(jsonb_agg(jsonb_build_object('lot_id', m.lot_id, 'batch_number', l.batch_number,
        'expiry_date', l.expiry_date, 'quantity', m.quantity) order by m.quantity), '[]'::jsonb)
      from public.stock_movements m join public.stock_lots l on l.id = m.lot_id where m.group_id = p_group),
    'on_hand', (select coalesce(sum(m.quantity), 0) from public.stock_movements m
      where m.location_id = p_location_id and m.item_id = p_item_id),
    'lots', private.location_item_stock(p_location_id, p_item_id));
$$;

-- Checks shared by stock in and out; returns the site of the location.
create function private.check_movement(p_organization_id uuid, p_location_id uuid, p_item_id uuid, p_quantity numeric)
returns uuid
language plpgsql set search_path = '' as $$
declare
  v_facility uuid;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'stock.movement.post');
  select l.facility_id into v_facility from public.stock_locations l
    where l.organization_id = p_organization_id and l.id = p_location_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_facility);
  if exists (select 1 from public.stock_locations l where l.id = p_location_id and l.archived) then
    raise exception 'LOCATION_UNAVAILABLE';
  end if;
  if not exists (select 1 from public.inventory_items i where i.organization_id = p_organization_id and i.id = p_item_id
                 and not i.archived) then
    raise exception 'ITEM_UNAVAILABLE';
  end if;
  perform private.check_quantity(p_quantity);
  return v_facility;
end $$;

-- 08.04 / 08.07: stock in, into one batch (created the first time its number and expiry date are seen at the site).
create function public.receive_stock(
  p_organization_id uuid, p_location_id uuid, p_item_id uuid, p_quantity numeric, p_batch_number text, p_expiry_date date,
  p_unit_cost_minor bigint, p_supplier_id uuid, p_reference text, p_note text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'location', p_location_id, 'item', p_item_id,
                       'quantity', p_quantity, 'batch', p_batch_number, 'expiry', p_expiry_date, 'cost', p_unit_cost_minor,
                       'supplier', p_supplier_id, 'reference', p_reference, 'note', p_note);
  v_existing jsonb;
  v_facility uuid;
  v_item public.inventory_items;
  v_batch text := upper(nullif(private.clean_label(p_batch_number), ''));
  v_expiry date := p_expiry_date;
  v_reference text := nullif(private.clean_label(p_reference), '');
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_today date;
  v_lot uuid;
  v_group uuid := gen_random_uuid();
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('receive_stock', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  v_facility := private.check_movement(p_organization_id, p_location_id, p_item_id, p_quantity);
  select * into v_item from public.inventory_items i where i.id = p_item_id;
  select (now() at time zone f.timezone)::date into v_today from public.facilities f where f.id = v_facility;
  if char_length(coalesce(v_reference, '')) > 60 or char_length(coalesce(v_note, '')) > 300
     or char_length(coalesce(v_batch, '')) > 40 then
    raise exception 'INVALID_REQUEST';
  end if;
  if v_item.tracks_batches then
    if v_batch is null or v_expiry is null then raise exception 'BATCH_REQUIRED'; end if;
    if v_expiry < v_today and coalesce(char_length(v_note), 0) < 3 then raise exception 'EXPIRED_BATCH'; end if;
    if v_expiry > v_today + 3660 then raise exception 'INVALID_DATE'; end if;
  else
    v_batch := null;
    v_expiry := null;
  end if;
  if p_unit_cost_minor is not null and (p_unit_cost_minor < 0 or p_unit_cost_minor > 1000000000000) then
    raise exception 'INVALID_AMOUNT';
  end if;
  if p_supplier_id is not null and not exists (select 1 from public.suppliers s where s.organization_id = p_organization_id
       and s.id = p_supplier_id and not s.archived) then
    raise exception 'SUPPLIER_UNAVAILABLE';
  end if;
  perform private.lock_location_item(p_location_id, p_item_id);
  insert into public.stock_lots (organization_id, facility_id, item_id, batch_number, expiry_date)
    values (p_organization_id, v_facility, p_item_id, v_batch, v_expiry)
    on conflict (facility_id, item_id, batch_number, expiry_date) do nothing;
  select l.id into v_lot from public.stock_lots l where l.facility_id = v_facility and l.item_id = p_item_id
    and l.batch_number is not distinct from v_batch and l.expiry_date is not distinct from v_expiry;
  insert into public.stock_movements (organization_id, facility_id, location_id, lot_id, item_id, kind, quantity, reason,
      supplier_id, unit_cost_minor, currency, reference, note, group_id, created_by)
    values (p_organization_id, v_facility, p_location_id, v_lot, p_item_id, 'in', p_quantity, 'receipt', p_supplier_id,
      p_unit_cost_minor, case when p_unit_cost_minor is not null
        then (select g.default_currency from public.organizations g where g.id = p_organization_id) end,
      v_reference, v_note, v_group, v_user);
  perform private.write_audit(p_organization_id, v_facility, 'stock.in', 'inventory_item', p_item_id,
    jsonb_build_object('item', v_item.name, 'quantity', p_quantity, 'location_id', p_location_id, 'batch', v_batch));
  v_response := private.movement_response(v_group, p_location_id, p_item_id);
  perform private.idempotency_store('receive_stock', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- 08.05: stock out. From the batch that expires first (expired ones skipped), or from the batch chosen.
create function public.issue_stock(
  p_organization_id uuid, p_location_id uuid, p_item_id uuid, p_quantity numeric, p_lot_id uuid, p_reason text,
  p_department_id uuid, p_note text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'location', p_location_id, 'item', p_item_id,
                       'quantity', p_quantity, 'lot', p_lot_id, 'reason', p_reason, 'department', p_department_id,
                       'note', p_note);
  v_existing jsonb;
  v_facility uuid;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_today date;
  v_left numeric(14, 3) := p_quantity;
  v_take numeric(14, 3);
  v_lot record;
  v_group uuid := gen_random_uuid();
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('issue_stock', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  v_facility := private.check_movement(p_organization_id, p_location_id, p_item_id, p_quantity);
  select (now() at time zone f.timezone)::date into v_today from public.facilities f where f.id = v_facility;
  if p_reason is null or p_reason not in ('department', 'care', 'supplier_return', 'other') then
    raise exception 'INVALID_REQUEST';
  end if;
  if char_length(coalesce(v_note, '')) > 300 then raise exception 'INVALID_REQUEST'; end if;
  if p_reason = 'other' and coalesce(char_length(v_note), 0) < 3 then raise exception 'REASON_REQUIRED'; end if;
  if p_department_id is not null and not exists (select 1 from public.departments d where d.organization_id = p_organization_id
       and d.id = p_department_id and d.facility_id = v_facility and d.archived_at is null) then
    raise exception 'INVALID_REQUEST';
  end if;
  if p_reason = 'department' and p_department_id is null then raise exception 'DEPARTMENT_REQUIRED'; end if;
  if p_lot_id is not null then
    select l.* into v_lot from public.stock_lots l
      where l.organization_id = p_organization_id and l.id = p_lot_id and l.item_id = p_item_id and l.facility_id = v_facility;
    if not found then raise exception 'NOT_FOUND'; end if;
    if v_lot.expiry_date < v_today then raise exception 'BATCH_EXPIRED'; end if;
  end if;
  perform private.lock_location_item(p_location_id, p_item_id);
  for v_lot in
    select l.id, sum(m.quantity) as q
    from public.stock_lots l join public.stock_movements m on m.lot_id = l.id
    where m.location_id = p_location_id and m.item_id = p_item_id
      and (p_lot_id is null or l.id = p_lot_id)
      and (l.expiry_date is null or l.expiry_date >= v_today)
    group by l.id, l.expiry_date, l.created_at
    having sum(m.quantity) > 0
    order by l.expiry_date nulls last, l.created_at
  loop
    v_take := least(v_left, v_lot.q);
    insert into public.stock_movements (organization_id, facility_id, location_id, lot_id, item_id, kind, quantity, reason,
        department_id, note, group_id, created_by)
      values (p_organization_id, v_facility, p_location_id, v_lot.id, p_item_id, 'out', -v_take, p_reason, p_department_id,
        v_note, v_group, v_user);
    v_left := v_left - v_take;
    exit when v_left = 0;
  end loop;
  if v_left > 0 then raise exception 'INSUFFICIENT_STOCK'; end if;
  perform private.write_audit(p_organization_id, v_facility, 'stock.out', 'inventory_item', p_item_id,
    jsonb_build_object('item', (select i.name from public.inventory_items i where i.id = p_item_id), 'quantity', p_quantity,
      'location_id', p_location_id, 'reason', p_reason));
  v_response := private.movement_response(v_group, p_location_id, p_item_id);
  perform private.idempotency_store('issue_stock', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- Reading: stock on hand per item, location and batch; the movements of a period.
-- ---------------------------------------------------------------------------
create function public.stock_on_hand(p_organization_id uuid, p_facility_id uuid, p_location_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_stock_reader(p_organization_id);
  if p_facility_id is not null and not exists (select 1 from public.facilities f
       where f.organization_id = p_organization_id and f.id = p_facility_id) then
    raise exception 'NOT_FOUND';
  end if;
  if p_location_id is not null and not exists (select 1 from public.stock_locations l
       where l.organization_id = p_organization_id and l.id = p_location_id) then
    raise exception 'NOT_FOUND';
  end if;
  return jsonb_build_object('items', coalesce((
    select jsonb_agg(jsonb_build_object('item', private.inventory_item_json(i.id),
        'quantity', coalesce((select sum(b.quantity) from private.stock_balances(p_organization_id, p_facility_id, p_location_id) b
                              where b.item_id = i.id), 0),
        'lots', coalesce((select jsonb_agg(jsonb_build_object('lot_id', b.lot_id, 'location_id', b.location_id,
            'location_name', b.location_name, 'site_name', b.site_name, 'batch_number', b.batch_number,
            'expiry_date', b.expiry_date, 'expired', b.expired, 'quantity', b.quantity)
            order by b.expiry_date nulls last, b.location_name)
          from private.stock_balances(p_organization_id, p_facility_id, p_location_id) b where b.item_id = i.id), '[]'::jsonb))
      order by lower(i.name))
    from public.inventory_items i
    where i.organization_id = p_organization_id
      and (not i.archived or exists (select 1 from private.stock_balances(p_organization_id, p_facility_id, p_location_id) b
                                     where b.item_id = i.id))), '[]'::jsonb));
end $$;

-- Balances above zero per location and batch, at sites the caller can access.
create function private.stock_balances(p_organization_id uuid, p_facility_id uuid, p_location_id uuid)
returns table (item_id uuid, location_id uuid, location_name text, site_name text, lot_id uuid, batch_number text,
               expiry_date date, expired boolean, quantity numeric)
language sql stable set search_path = '' as $$
  select m.item_id, m.location_id, l.name, f.name, m.lot_id, t.batch_number, t.expiry_date,
    coalesce(t.expiry_date < (now() at time zone f.timezone)::date, false), sum(m.quantity)
  from public.stock_movements m join public.stock_locations l on l.id = m.location_id
  join public.facilities f on f.id = m.facility_id join public.stock_lots t on t.id = m.lot_id
  where m.organization_id = p_organization_id
    and (p_facility_id is null or m.facility_id = p_facility_id)
    and (p_location_id is null or m.location_id = p_location_id)
    and app.can_access_facility(p_organization_id, m.facility_id)
  group by m.item_id, m.location_id, l.name, f.name, m.lot_id, t.batch_number, t.expiry_date, f.timezone
  having sum(m.quantity) > 0;
$$;

create function public.list_stock_movements(
  p_organization_id uuid, p_facility_id uuid, p_location_id uuid, p_item_id uuid, p_from date, p_to date
) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_stock_reader(p_organization_id);
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then raise exception 'INVALID_DATES'; end if;
  return jsonb_build_object('movements', coalesce((
    select jsonb_agg(x.j order by x.occurred_at desc, x.id) from (
      select m.id, m.occurred_at, jsonb_build_object('id', m.id, 'group_id', m.group_id, 'occurred_at', m.occurred_at,
          'timezone', f.timezone, 'site_name', f.name, 'kind', m.kind, 'reason', m.reason, 'quantity', m.quantity,
          'item_id', m.item_id, 'item_name', i.name, 'unit', i.unit, 'location_id', m.location_id, 'location_name', l.name,
          'batch_number', t.batch_number, 'expiry_date', t.expiry_date, 'department_name', d.name, 'supplier_name', s.name,
          'unit_cost_minor', m.unit_cost_minor, 'currency', m.currency, 'reference', m.reference, 'note', m.note,
          'by_name', (select p.full_name from public.profiles p where p.id = m.created_by)) as j
      from public.stock_movements m join public.facilities f on f.id = m.facility_id
      join public.inventory_items i on i.id = m.item_id join public.stock_locations l on l.id = m.location_id
      join public.stock_lots t on t.id = m.lot_id left join public.departments d on d.id = m.department_id
      left join public.suppliers s on s.id = m.supplier_id
      where m.organization_id = p_organization_id
        and (p_facility_id is null or m.facility_id = p_facility_id)
        and (p_location_id is null or m.location_id = p_location_id)
        and (p_item_id is null or m.item_id = p_item_id)
        and app.can_access_facility(p_organization_id, m.facility_id)
        and (m.occurred_at at time zone f.timezone)::date between p_from and p_to
      order by m.occurred_at desc, m.id limit 1000) x), '[]'::jsonb));
end $$;

revoke execute on function public.list_stock_setup, public.save_stock_category, public.save_inventory_item,
  public.save_stock_location, public.receive_stock, public.issue_stock, public.stock_on_hand, public.list_stock_movements
  from public, anon;
grant execute on function public.list_stock_setup, public.save_stock_category, public.save_inventory_item,
  public.save_stock_location, public.receive_stock, public.issue_stock, public.stock_on_hand, public.list_stock_movements
  to authenticated;
revoke execute on function private.seed_stock_categories, private.seed_stock_categories_trigger, private.can_manage_stock_setup,
  private.require_stock_reader, private.require_stock_setup, private.check_quantity, private.stock_category_json,
  private.inventory_item_json, private.stock_location_json, private.location_item_stock, private.lock_location_item,
  private.movement_response, private.check_movement, private.stock_balances from public;
