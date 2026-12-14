-- Backlog task 13: stock by role. One catalogue, filtered by what each role handles.
--
-- Before: anyone with stock.read saw every item (medicines and their prices included), and anyone with
-- stock.movement.post could receive, issue and move any item: the lab technician could receive medicines, the
-- nurse could take deliveries. The pharmacist had procurement.manage, so could also add lab items and run orders.
--
-- After (the backlog grid):
--   Pharmacist      medicines only: add, price, receive, record use. No purchase orders, no lab items.
--   Lab technician  lab items and consumables only: add, receive, record use. No medicines, no prices.
--   Nurse           record use only (sees all stock, receives nothing, moves nothing between stores).
--   Store, clinic admin, owner: everything, as before.
--
-- 1. Two permissions: stock.items.medicine and stock.items.lab (add, receive and move items of that kind).
-- 2. Pharmacist: loses procurement.manage and stock.read, gains stock.items.medicine.
--    Lab technician: loses stock.read, gains stock.items.lab. Store and owner get both (they already handle all).
-- 3. Helpers that say which kinds a person sees, sets up and receives.
-- 4-7. Commands and reads check them. Bodies are the current ones with only the marked lines added.
--
-- Roles a clinic made itself keep what they had, except that receiving and moving stock between stores now needs
-- procurement.manage or one of the new keys (stock.movement.post alone means "record use").

-- ---------------------------------------------------------------------------
-- 1-2. Permissions and the system roles.
-- ---------------------------------------------------------------------------
insert into public.permissions (key, category) values ('stock.items.medicine', 'inventory'), ('stock.items.lab', 'inventory');

delete from public.role_permissions rp using public.roles r
  where rp.role_id = r.id and r.organization_id is null
    and ((r.key = 'pharmacist' and rp.permission_key in ('procurement.manage', 'stock.read'))
      or (r.key = 'lab_technician' and rp.permission_key = 'stock.read'));

insert into public.role_permissions (role_id, permission_key)
  select r.id, k from public.roles r
  cross join lateral unnest(case r.key
      when 'pharmacist' then array['stock.items.medicine']
      when 'lab_technician' then array['stock.items.lab']
      else array['stock.items.medicine', 'stock.items.lab'] end) k
  where r.organization_id is null and r.key in ('pharmacist', 'lab_technician', 'inventory_officer', 'owner');

-- Clinic-made roles that could receive stock before keep that: they get the keys for every kind.
insert into public.role_permissions (role_id, permission_key)
  select distinct rp.role_id, k from public.role_permissions rp
  join public.roles r on r.id = rp.role_id
  cross join unnest(array['stock.items.medicine', 'stock.items.lab']) k
  where r.organization_id is not null and rp.permission_key = 'stock.movement.post'
    and not exists (select 1 from public.role_permissions x where x.role_id = rp.role_id and x.permission_key = k);

-- ---------------------------------------------------------------------------
-- 3. Which kinds of item a person sees, sets up, receives.
-- ---------------------------------------------------------------------------
-- The kinds a person's item keys cover: medicine for stock.items.medicine; lab items and consumables for stock.items.lab.
create function private.item_key_kinds(p_organization_id uuid)
returns text[]
language sql stable
set search_path = ''
as $$
  select array_cat(
    case when app.has_permission(p_organization_id, 'stock.items.medicine') then array['medicine'] else array[]::text[] end,
    case when app.has_permission(p_organization_id, 'stock.items.lab') then array['lab', 'consumable'] else array[]::text[] end);
$$;

create function private.all_stock_kinds()
returns text[]
language sql immutable
set search_path = ''
as $$ select array['medicine', 'consumable', 'lab', 'equipment', 'other']; $$;

-- Seen: everything with stock.read or a setup right; otherwise only the kinds the item keys cover.
create function private.stock_kinds(p_organization_id uuid)
returns text[]
language sql stable
set search_path = ''
as $$
  select case when app.has_permission(p_organization_id, 'stock.read') or private.can_manage_stock_setup(p_organization_id)
              then private.all_stock_kinds() else private.item_key_kinds(p_organization_id) end;
$$;

-- Added and edited in the catalogue: any kind with a setup right; otherwise the item keys' kinds.
create function private.set_up_kinds(p_organization_id uuid)
returns text[]
language sql stable
set search_path = ''
as $$
  select case when private.can_manage_stock_setup(p_organization_id) then private.all_stock_kinds()
              else private.item_key_kinds(p_organization_id) end;
$$;

-- Received and moved between stores: any kind with procurement.manage; otherwise the item keys' kinds.
-- (Every movement also needs stock.movement.post, checked by check_movement.)
create function private.receive_kinds(p_organization_id uuid)
returns text[]
language sql stable
set search_path = ''
as $$
  select case when app.has_permission(p_organization_id, 'procurement.manage') then private.all_stock_kinds()
              else private.item_key_kinds(p_organization_id) end;
$$;

create function private.can_see_category(p_organization_id uuid, p_category_id uuid)
returns boolean
language sql stable
set search_path = ''
as $$
  select coalesce((select c.kind = any(private.stock_kinds(p_organization_id)) from public.stock_categories c
                   where c.id = p_category_id), false);
$$;

create function private.can_set_up_kind(p_organization_id uuid, p_kind text)
returns boolean
language sql stable
set search_path = ''
as $$ select p_kind is not null and p_kind = any(private.set_up_kinds(p_organization_id)); $$;

create function private.can_bring_in(p_organization_id uuid, p_item_id uuid)
returns boolean
language sql stable
set search_path = ''
as $$
  select coalesce((select c.kind = any(private.receive_kinds(p_organization_id)) from public.inventory_items i
                   join public.stock_categories c on c.id = i.category_id where i.id = p_item_id), false);
$$;

-- 4. Movements: only items the person may handle (check_movement serves receive, issue, transfer).
create or replace function private.check_movement(p_organization_id uuid, p_location_id uuid, p_item_id uuid, p_quantity numeric)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
  if not exists (select 1 from public.inventory_items i where i.id = p_item_id and private.can_see_category(p_organization_id, i.category_id)) then
    raise exception 'PERMISSION_DENIED';
  end if;
  perform private.check_quantity(p_quantity);
  return v_facility;
end $function$;

-- Receiving and moving between stores: not for record-use-only roles (the nurse).
create or replace function public.receive_stock(p_organization_id uuid, p_location_id uuid, p_item_id uuid, p_quantity numeric, p_batch_number text, p_expiry_date date, p_unit_cost_minor bigint, p_supplier_id uuid, p_reference text, p_note text, p_idempotency_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  if not private.can_bring_in(p_organization_id, p_item_id) then raise exception 'PERMISSION_DENIED'; end if;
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
end $function$;

create or replace function public.transfer_stock(p_organization_id uuid, p_from_location_id uuid, p_to_location_id uuid, p_item_id uuid, p_quantity numeric, p_lot_id uuid, p_note text, p_idempotency_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'from', p_from_location_id, 'to', p_to_location_id,
                       'item', p_item_id, 'quantity', p_quantity, 'lot', p_lot_id, 'note', p_note);
  v_existing jsonb;
  v_facility uuid;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_group uuid := gen_random_uuid();
  v_out record;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('transfer_stock', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  v_facility := private.check_movement(p_organization_id, p_from_location_id, p_item_id, p_quantity);
  if not private.can_bring_in(p_organization_id, p_item_id) then raise exception 'PERMISSION_DENIED'; end if;
  if p_to_location_id is null or p_to_location_id = p_from_location_id
     or not exists (select 1 from public.stock_locations l where l.organization_id = p_organization_id and l.id = p_to_location_id
                    and l.facility_id = v_facility) then
    raise exception 'INVALID_REQUEST';
  end if;
  if exists (select 1 from public.stock_locations l where l.id = p_to_location_id and l.archived) then
    raise exception 'LOCATION_UNAVAILABLE';
  end if;
  if char_length(coalesce(v_note, '')) > 300 then raise exception 'INVALID_REQUEST'; end if;
  if p_lot_id is not null then
    if not exists (select 1 from public.stock_lots l where l.organization_id = p_organization_id and l.id = p_lot_id
                   and l.item_id = p_item_id and l.facility_id = v_facility) then
      raise exception 'NOT_FOUND';
    end if;
    if exists (select 1 from public.stock_lots l join public.facilities f on f.id = l.facility_id
               where l.id = p_lot_id and l.expiry_date < (now() at time zone f.timezone)::date) then
      raise exception 'BATCH_EXPIRED';
    end if;
  end if;
  -- Both ends are locked, always in the same order, so two opposite transfers cannot deadlock.
  perform private.lock_location_item(x, p_item_id)
    from unnest(array[p_from_location_id, p_to_location_id]) x order by x;
  if private.take_stock(p_organization_id, v_facility, p_from_location_id, p_item_id, p_quantity, p_lot_id, 'transfer', 'transfer',
       null, v_note, v_group, v_user, null, null) > 0 then
    raise exception 'INSUFFICIENT_STOCK';
  end if;
  for v_out in select m.lot_id, m.quantity from public.stock_movements m where m.group_id = v_group loop
    insert into public.stock_movements (organization_id, facility_id, location_id, lot_id, item_id, kind, quantity, reason, note,
        group_id, created_by)
      values (p_organization_id, v_facility, p_to_location_id, v_out.lot_id, p_item_id, 'transfer', -v_out.quantity, 'transfer',
        v_note, v_group, v_user);
  end loop;
  perform private.write_audit(p_organization_id, v_facility, 'stock.transfer', 'inventory_item', p_item_id,
    jsonb_build_object('item', (select i.name from public.inventory_items i where i.id = p_item_id), 'quantity', p_quantity,
      'from', p_from_location_id, 'to', p_to_location_id));
  v_response := private.movement_response(v_group, p_from_location_id, p_item_id)
    || jsonb_build_object('to_location', private.stock_location_json(p_to_location_id),
                          'to_on_hand', (select coalesce(sum(m.quantity), 0) from public.stock_movements m
                                         where m.location_id = p_to_location_id and m.item_id = p_item_id));
  -- Only the outgoing half counts as "moved" from the source.
  v_response := jsonb_set(v_response, '{moved}', (select coalesce(jsonb_agg(x) filter (where (x ->> 'quantity')::numeric < 0), '[]'::jsonb)
    from jsonb_array_elements(v_response -> 'moved') x));
  perform private.idempotency_store('transfer_stock', p_idempotency_key, v_request, v_response);
  return v_response;
end $function$;

-- 5. Catalogue items: the pharmacist adds medicines, the lab technician lab items; setup roles add any.
create or replace function public.save_inventory_item(p_organization_id uuid, p_item_id uuid, p_row_version integer, p_category_id uuid, p_name text, p_code text, p_unit text, p_tracks_batches boolean, p_min_level numeric, p_archived boolean, p_idempotency_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  if cardinality(private.set_up_kinds(p_organization_id)) = 0 then raise exception 'PERMISSION_DENIED'; end if;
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
  -- The new category's kind, and on an edit the item's current kind, must be ones this person sets up.
  if not private.can_set_up_kind(p_organization_id, (select c.kind from public.stock_categories c where c.id = p_category_id))
     or (p_item_id is not null and not private.can_set_up_kind(p_organization_id, (select c.kind from public.inventory_items i
           join public.stock_categories c on c.id = i.category_id where i.id = p_item_id))) then
    raise exception 'PERMISSION_DENIED';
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
end $function$;

create or replace function public.add_medicine(p_organization_id uuid, p_name text, p_code text, p_unit text, p_min_level numeric, p_price_minor bigint, p_location_id uuid, p_quantity numeric, p_batch_number text, p_expiry_date date, p_idempotency_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'name', p_name, 'code', p_code, 'unit', p_unit,
                       'min', p_min_level, 'price', p_price_minor, 'location', p_location_id, 'quantity', p_quantity,
                       'batch', p_batch_number, 'expiry', p_expiry_date);
  v_existing jsonb;
  v_category uuid;
  v_item jsonb;
  v_id uuid;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('add_medicine', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not private.can_set_up_kind(p_organization_id, 'medicine') then raise exception 'PERMISSION_DENIED'; end if;
  perform private.require_permission(p_organization_id, 'medicine.price.manage');
  if p_price_minor is null then raise exception 'PRICE_REQUIRED'; end if;
  if p_quantity is not null then
    perform private.require_permission(p_organization_id, 'stock.movement.post');
    if p_location_id is null then raise exception 'INVALID_REQUEST'; end if;
  end if;
  select c.id into v_category from public.stock_categories c
    where c.organization_id = p_organization_id and c.kind = 'medicine' and not c.archived
    order by c.created_at limit 1;
  if v_category is null then raise exception 'NO_MEDICINE_CATEGORY'; end if;

  -- The usual item checks (name, code, unit, minimum, clashes) and its own audit; batches are always tracked.
  v_item := public.save_inventory_item(p_organization_id, null, null, v_category, p_name, p_code, p_unit, true,
    coalesce(p_min_level, 0), false, 'add_medicine:' || p_idempotency_key);
  v_id := (v_item ->> 'id')::uuid;
  perform 1 from public.inventory_items i where i.id = v_id for update;
  perform private.price_medicine(p_organization_id, v_id, p_price_minor, v_user);
  if p_quantity is not null then
    perform public.receive_stock(p_organization_id, p_location_id, v_id, p_quantity, p_batch_number, p_expiry_date,
      null, null, null, null, 'add_medicine_receive:' || p_idempotency_key);
  end if;

  v_response := private.inventory_item_json(v_id);
  perform private.idempotency_store('add_medicine', p_idempotency_key, v_request, v_response);
  return v_response;
end $function$;

-- 6. Reads show only the items the person may see.
create or replace function private.require_stock_reader(p_organization_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
begin
  perform private.require_user();
  if not (app.has_permission(p_organization_id, 'stock.read') or app.has_permission(p_organization_id, 'stock.movement.post')
          or private.can_manage_stock_setup(p_organization_id)
          or cardinality(private.stock_kinds(p_organization_id)) > 0) then
    raise exception 'PERMISSION_DENIED';
  end if;
end $function$;

create or replace function public.stock_on_hand(p_organization_id uuid, p_facility_id uuid, p_location_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    where i.organization_id = p_organization_id and private.can_see_category(p_organization_id, i.category_id)
      and (not i.archived or exists (select 1 from private.stock_balances(p_organization_id, p_facility_id, p_location_id) b
                                     where b.item_id = i.id))), '[]'::jsonb));
end $function$;

create or replace function public.list_stock_setup(p_organization_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  perform private.require_stock_reader(p_organization_id);
  return jsonb_build_object(
    'can_manage', private.can_manage_stock_setup(p_organization_id),
    'can_move', app.has_permission(p_organization_id, 'stock.movement.post'),
    'kinds', to_jsonb(private.stock_kinds(p_organization_id)),
    'add_kinds', to_jsonb(private.set_up_kinds(p_organization_id)),
    'receive_kinds', to_jsonb(private.receive_kinds(p_organization_id)),
    'categories', coalesce((select jsonb_agg(private.stock_category_json(c.id) order by c.archived, lower(c.name))
      from public.stock_categories c where c.organization_id = p_organization_id
        and c.kind = any(private.stock_kinds(p_organization_id))), '[]'::jsonb),
    'items', coalesce((select jsonb_agg(private.inventory_item_json(i.id) order by i.archived, lower(i.name))
      from public.inventory_items i where i.organization_id = p_organization_id and private.can_see_category(p_organization_id, i.category_id)), '[]'::jsonb),
    'locations', coalesce((select jsonb_agg(private.stock_location_json(l.id) order by l.archived, f.name, lower(l.name))
      from public.stock_locations l join public.facilities f on f.id = l.facility_id
      where l.organization_id = p_organization_id and app.can_access_facility(p_organization_id, l.facility_id)), '[]'::jsonb),
    'departments', coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'facility_id', d.facility_id, 'name', d.name)
        order by lower(d.name))
      from public.departments d where d.organization_id = p_organization_id and d.archived_at is null
        and app.can_access_facility(p_organization_id, d.facility_id)), '[]'::jsonb),
    'suppliers', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name) order by lower(s.name))
      from public.suppliers s where s.organization_id = p_organization_id and not s.archived), '[]'::jsonb));
end $function$;

create or replace function public.stock_alerts(p_organization_id uuid, p_facility_id uuid, p_days integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  perform private.require_stock_reader(p_organization_id);
  if p_days is null or p_days not in (30, 60, 90, 180) then raise exception 'INVALID_REQUEST'; end if;
  return jsonb_build_object(
    'low', coalesce((select jsonb_agg(jsonb_build_object('item_id', i.id, 'item_name', i.name, 'unit', i.unit,
        'category_name', c.name, 'facility_id', f.id, 'site_name', f.name, 'min_level', i.min_level, 'usable', x.usable,
        'on_order', x.on_order) order by (x.usable / i.min_level), lower(i.name))
      from public.inventory_items i
      join public.stock_categories c on c.id = i.category_id
      join public.facilities f on f.organization_id = p_organization_id
      cross join lateral (select
          coalesce((select sum(m.quantity) from public.stock_movements m join public.stock_lots t on t.id = m.lot_id
                    where m.item_id = i.id and m.facility_id = f.id
                      and (t.expiry_date is null or t.expiry_date >= (now() at time zone f.timezone)::date)), 0) as usable,
          coalesce((select sum(l.quantity - l.received_quantity) from public.purchase_order_items l
                    join public.purchase_orders o on o.id = l.order_id
                    where l.item_id = i.id and o.facility_id = f.id and o.status in ('ordered', 'partially_received')), 0)
            as on_order) x
      where i.organization_id = p_organization_id and not i.archived and i.min_level > 0 and private.can_see_category(p_organization_id, i.category_id)
        and (p_facility_id is null or f.id = p_facility_id) and app.can_access_facility(p_organization_id, f.id)
        and x.usable < i.min_level), '[]'::jsonb),
    'expiring', coalesce((select jsonb_agg(jsonb_build_object('lot_id', b.lot_id, 'item_id', b.item_id, 'item_name', i.name,
        'unit', i.unit, 'batch_number', t.batch_number, 'expiry_date', t.expiry_date, 'location_id', b.location_id,
        'location_name', l.name, 'site_name', f.name, 'quantity', b.quantity,
        'expired', t.expiry_date < (now() at time zone f.timezone)::date) order by t.expiry_date, lower(i.name))
      from (select m.lot_id, m.item_id, m.location_id, sum(m.quantity) as quantity
            from public.stock_movements m
            where m.organization_id = p_organization_id and (p_facility_id is null or m.facility_id = p_facility_id)
              and app.can_access_facility(p_organization_id, m.facility_id)
            group by m.lot_id, m.item_id, m.location_id having sum(m.quantity) > 0) b
      join public.stock_lots t on t.id = b.lot_id
      join public.inventory_items i on i.id = b.item_id
      join public.stock_locations l on l.id = b.location_id
      join public.facilities f on f.id = l.facility_id
      where t.expiry_date is not null and t.expiry_date <= (now() at time zone f.timezone)::date + p_days
        and private.can_see_category(p_organization_id, i.category_id)), '[]'::jsonb));
end $function$;

create or replace function public.list_stock_movements(p_organization_id uuid, p_facility_id uuid, p_location_id uuid, p_item_id uuid, p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
        and (p_item_id is null or m.item_id = p_item_id) and private.can_see_category(p_organization_id, i.category_id)
        and app.can_access_facility(p_organization_id, m.facility_id)
        and (m.occurred_at at time zone f.timezone)::date between p_from and p_to
      order by m.occurred_at desc, m.id limit 1000) x), '[]'::jsonb));
end $function$;

create or replace function public.stock_consumption(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  perform private.require_stock_reader(p_organization_id);
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then raise exception 'INVALID_DATES'; end if;
  if p_facility_id is not null and not exists (select 1 from public.facilities f
       where f.organization_id = p_organization_id and f.id = p_facility_id) then
    raise exception 'NOT_FOUND';
  end if;
  return jsonb_build_object(
    'items', coalesce((select jsonb_agg(jsonb_build_object('item_id', x.item_id, 'item_name', i.name, 'unit', i.unit,
        'category_name', c.name, 'reasons', x.reasons, 'used', x.used, 'written_off', x.written_off) order by lower(i.name))
      from (select m.item_id, jsonb_object_agg(m.reason, m.q) as reasons,
              coalesce(sum(m.q) filter (where m.reason in ('department', 'care', 'lab_test')), 0) as used,
              coalesce(sum(m.q) filter (where m.reason in ('expired', 'damaged', 'lost')), 0) as written_off
            from (select m0.item_id, m0.reason, -sum(m0.quantity) as q
                  from public.stock_movements m0 join public.facilities f on f.id = m0.facility_id
                  where m0.organization_id = p_organization_id and (p_facility_id is null or m0.facility_id = p_facility_id)
                    and app.can_access_facility(p_organization_id, m0.facility_id)
                    and (m0.occurred_at at time zone f.timezone)::date between p_from and p_to
                    and (m0.kind = 'out' or (m0.kind = 'adjustment' and m0.reason in ('expired', 'damaged', 'lost')))
                  group by m0.item_id, m0.reason) m
            group by m.item_id) x
      join public.inventory_items i on i.id = x.item_id join public.stock_categories c on c.id = i.category_id
      where private.can_see_category(p_organization_id, i.category_id)), '[]'::jsonb),
    'departments', coalesce((select jsonb_agg(jsonb_build_object('department_name', d.name, 'item_name', i.name, 'unit', i.unit,
        'quantity', x.q) order by lower(d.name), lower(i.name))
      from (select m.department_id, m.item_id, -sum(m.quantity) as q
            from public.stock_movements m join public.facilities f on f.id = m.facility_id
            where m.organization_id = p_organization_id and (p_facility_id is null or m.facility_id = p_facility_id)
              and app.can_access_facility(p_organization_id, m.facility_id)
              and (m.occurred_at at time zone f.timezone)::date between p_from and p_to
              and m.kind = 'out' and m.department_id is not null
            group by m.department_id, m.item_id) x
      join public.departments d on d.id = x.department_id join public.inventory_items i on i.id = x.item_id
      where private.can_see_category(p_organization_id, i.category_id)), '[]'::jsonb));
end $function$;

-- 7. A lab test's reagents: only items the person may see (no medicines for the lab technician).
create or replace function public.set_lab_test_reagents(p_organization_id uuid, p_test_id uuid, p_reagents jsonb, p_idempotency_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'test', p_test_id, 'reagents', p_reagents);
  v_existing jsonb;
  v_r jsonb;
  v_q numeric;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('set_lab_test_reagents', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not (app.has_permission(p_organization_id, 'lab.catalog.manage') or app.has_permission(p_organization_id, 'procurement.manage')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  if not exists (select 1 from public.lab_tests t where t.organization_id = p_organization_id and t.id = p_test_id) then
    raise exception 'NOT_FOUND';
  end if;
  if p_reagents is null or jsonb_typeof(p_reagents) <> 'array' or jsonb_array_length(p_reagents) > 20 then
    raise exception 'INVALID_REQUEST';
  end if;
  delete from public.lab_test_reagents r where r.test_id = p_test_id;
  for v_r in select * from jsonb_array_elements(p_reagents) loop
    begin
      v_q := (v_r ->> 'quantity')::numeric;
    exception when others then
      raise exception 'INVALID_QUANTITY';
    end;
    perform private.check_quantity(v_q);
    if not exists (select 1 from public.inventory_items i where i.organization_id = p_organization_id
                   and i.id = (v_r ->> 'item_id')::uuid and not i.archived and private.can_see_category(p_organization_id, i.category_id)) then
      raise exception 'ITEM_UNAVAILABLE';
    end if;
    insert into public.lab_test_reagents (organization_id, test_id, item_id, quantity)
      values (p_organization_id, p_test_id, (v_r ->> 'item_id')::uuid, v_q)
      on conflict (test_id, item_id) do update set quantity = excluded.quantity;
  end loop;
  perform private.write_audit(p_organization_id, null, 'stock.reagents', 'lab_test', p_test_id,
    jsonb_build_object('reagents', jsonb_array_length(p_reagents)));
  v_response := coalesce((select jsonb_agg(jsonb_build_object('item_id', r.item_id, 'item_name', i.name, 'unit', i.unit,
      'quantity', r.quantity) order by lower(i.name))
    from public.lab_test_reagents r join public.inventory_items i on i.id = r.item_id where r.test_id = p_test_id), '[]'::jsonb);
  perform private.idempotency_store('set_lab_test_reagents', p_idempotency_key, v_request, v_response);
  return v_response;
end $function$;

revoke execute on function private.item_key_kinds(uuid), private.all_stock_kinds(), private.stock_kinds(uuid),
  private.set_up_kinds(uuid), private.receive_kinds(uuid), private.can_see_category(uuid, uuid),
  private.can_set_up_kind(uuid, text), private.can_bring_in(uuid, uuid) from public;
