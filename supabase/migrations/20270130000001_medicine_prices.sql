-- Backlog 14 Dec 2026, tasks 11 and 12: "Add medicine" in Pharmacy → Stock, and a selling price required for medicines.
-- Spec: docs/feature-specs/backlog-2026-12-14-tasks11-12-medicines.md. Needs human review: new column, new permission,
-- stock and price logic.
--
-- 1. What a stock category holds (medicines, lab reagents...), so the app knows which items are medicines. Existing
--    categories are recognised by the names the product created them with; others are "other" until someone says.
-- 2. A new permission, medicine.price.manage: set the selling price of a medicine (owner, clinic admin, pharmacist, and
--    the inventory officer, who already adds medicines and must keep doing so now that a price is required).
-- 3. add_medicine: a medicine, its selling price and optionally its first delivery, in one step.
-- 4. set_medicine_price: a medicine's selling price (a new price from now on; the old one stays in the history).
-- 5. The setup checklist flags medicines without a price. Existing medicines without one are flagged, never blocked.

-- ---------------------------------------------------------------------------
-- 1. Category kinds.
-- ---------------------------------------------------------------------------
alter table public.stock_categories add column kind text not null default 'other'
  check (kind in ('medicine', 'consumable', 'lab', 'equipment', 'other'));
update public.stock_categories set kind = case lower(name)
    when 'médicaments' then 'medicine' when 'medicines' then 'medicine'
    when 'consommables' then 'consumable' when 'consumables' then 'consumable'
    when 'réactifs de laboratoire' then 'lab' when 'laboratory reagents' then 'lab'
    when 'matériel' then 'equipment' when 'equipment' then 'equipment'
    else 'other' end
  where true;

create or replace function private.seed_stock_categories(p_organization_id uuid) returns void
language sql set search_path = '' as $$
  insert into public.stock_categories (organization_id, name, kind)
  select p_organization_id, n, k from unnest(
    case when (select g.default_locale from public.organizations g where g.id = p_organization_id) = 'en-CM'
      then array['Medicines', 'Consumables', 'Laboratory reagents', 'Equipment', 'Other']
      else array['Médicaments', 'Consommables', 'Réactifs de laboratoire', 'Matériel', 'Autres'] end,
    array['medicine', 'consumable', 'lab', 'equipment', 'other']) as t(n, k)
  on conflict do nothing;
$$;

create or replace function private.stock_category_json(p_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', c.id, 'name', c.name, 'kind', c.kind, 'archived', c.archived, 'row_version', c.row_version)
  from public.stock_categories c where c.id = p_id;
$$;

-- Replaced from 20270119000001: adds what the category holds, so the app can flag a medicine without a price.
create or replace function private.inventory_item_json(p_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', i.id, 'name', i.name, 'code', i.code, 'unit', i.unit, 'category_id', i.category_id,
    'category_name', c.name, 'category_kind', c.kind, 'tracks_batches', i.tracks_batches, 'min_level', i.min_level,
    'archived', i.archived, 'row_version', i.row_version, 'service_id', i.service_id, 'service_name', s.name,
    'price_minor', (select p.amount_minor from public.service_prices p where p.service_id = s.id and p.valid_from <= now()
                    order by p.valid_from desc, p.id limit 1),
    'currency', (select p.currency from public.service_prices p where p.service_id = s.id and p.valid_from <= now()
                 order by p.valid_from desc, p.id limit 1))
  from public.inventory_items i join public.stock_categories c on c.id = i.category_id
  left join public.services s on s.id = i.service_id
  where i.id = p_id;
$$;

-- ---------------------------------------------------------------------------
-- 2. Who sets medicine prices.
-- ---------------------------------------------------------------------------
insert into public.permissions (key, category) values ('medicine.price.manage', 'inventory');
insert into public.role_permissions (role_id, permission_key)
  select r.id, 'medicine.price.manage' from public.roles r
  where r.organization_id is null and r.key in ('owner', 'clinic_admin', 'pharmacist', 'inventory_officer');

-- A medicine's price: a new price version on its own service, or a new "medication" service named after it.
-- Shared by add_medicine and set_medicine_price; the caller has checked the rights and locked the item.
create function private.price_medicine(p_organization_id uuid, p_item_id uuid, p_amount_minor bigint, p_user uuid)
returns void
language plpgsql set search_path = '' as $$
declare
  v_item public.inventory_items;
  v_service uuid;
  v_old public.service_prices;
  v_currency text;
begin
  perform private.check_amount(p_amount_minor);
  if p_amount_minor = 0 then raise exception 'INVALID_AMOUNT'; end if;
  select * into v_item from public.inventory_items i where i.id = p_item_id;
  select o.default_currency into v_currency from public.organizations o where o.id = p_organization_id;
  v_service := v_item.service_id;
  if v_service is not null and exists (select 1 from public.services s where s.id = v_service and s.archived_at is not null) then
    v_service := null;
  end if;
  if v_service is null then
    -- A medicine service of the same name not sold as another item is reused; any other service of that name is a clash.
    select s.id into v_service from public.services s
      where s.organization_id = p_organization_id and s.archived_at is null and lower(s.name) = lower(v_item.name)
        and s.category = 'medication'
        and not exists (select 1 from public.inventory_items o where o.service_id = s.id and o.id <> v_item.id);
    if v_service is null then
      perform private.check_service_fields(p_organization_id, null, v_item.name, null, 'medication');
      insert into public.services (organization_id, name, category, created_by, updated_by)
        values (p_organization_id, v_item.name, 'medication', p_user, p_user) returning id into v_service;
      perform private.write_audit(p_organization_id, null, 'service.create', 'service', v_service,
        jsonb_build_object('name', v_item.name, 'category', 'medication', 'amount_minor', p_amount_minor, 'currency', v_currency,
          'source', 'medicine'));
    end if;
    update public.inventory_items i set service_id = v_service, row_version = i.row_version + 1 where i.id = v_item.id;
  end if;
  v_old := private.current_price(v_service);
  if v_old.amount_minor is distinct from p_amount_minor or v_old.currency is distinct from v_currency then
    insert into public.service_prices (organization_id, service_id, amount_minor, currency, set_by)
      values (p_organization_id, v_service, p_amount_minor, v_currency, p_user);
    update public.services s set updated_at = now(), updated_by = p_user, row_version = s.row_version + 1 where s.id = v_service;
    perform private.write_audit(p_organization_id, null, 'stock.item_price', 'inventory_item', v_item.id,
      jsonb_build_object('item', v_item.name, 'service_id', v_service, 'from_minor', v_old.amount_minor,
        'to_minor', p_amount_minor, 'currency', v_currency));
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 3. Add a medicine: name, code, unit, minimum, selling price (required), optional first delivery to a pharmacy.
-- ---------------------------------------------------------------------------
create function public.add_medicine(
  p_organization_id uuid, p_name text, p_code text, p_unit text, p_min_level numeric, p_price_minor bigint,
  p_location_id uuid, p_quantity numeric, p_batch_number text, p_expiry_date date, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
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
  perform private.require_stock_setup(p_organization_id);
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
end $$;

-- ---------------------------------------------------------------------------
-- 4. A medicine's selling price, from now on.
-- ---------------------------------------------------------------------------
create function public.set_medicine_price(p_organization_id uuid, p_item_id uuid, p_price_minor bigint, p_idempotency_key text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'item', p_item_id, 'price', p_price_minor);
  v_existing jsonb;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('set_medicine_price', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'medicine.price.manage');
  perform 1 from public.inventory_items i where i.organization_id = p_organization_id and i.id = p_item_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.price_medicine(p_organization_id, p_item_id, p_price_minor, v_user);
  v_response := private.inventory_item_json(p_item_id);
  perform private.idempotency_store('set_medicine_price', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

revoke execute on function public.add_medicine(uuid, text, text, text, numeric, bigint, uuid, numeric, text, date, text),
  public.set_medicine_price(uuid, uuid, bigint, text) from public, anon;
grant execute on function public.add_medicine(uuid, text, text, text, numeric, bigint, uuid, numeric, text, date, text),
  public.set_medicine_price(uuid, uuid, bigint, text) to authenticated;
revoke execute on function private.price_medicine(uuid, uuid, bigint, uuid) from public;

-- ---------------------------------------------------------------------------
-- 5. Setup checklist: every medicine in use has a selling price. Replaced from 20270116000001 (one task added).
-- ---------------------------------------------------------------------------
create or replace function public.setup_progress(p_organization_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_dismissed timestamptz;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'clinic.settings.manage');
  select o.setup_checklist_dismissed_at into v_dismissed from public.organizations o where o.id = p_organization_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  return jsonb_build_object(
    'dismissed_at', v_dismissed,
    'unpriced_medicines', private.unpriced_medicines(p_organization_id),
    'tasks', jsonb_build_object(
      'clinic_details',
        exists (select 1 from public.organizations o where o.id = p_organization_id and o.logo_path is not null)
        or exists (select 1 from public.facilities f where f.organization_id = p_organization_id and f.archived_at is null
          and (nullif(btrim(f.address), '') is not null or nullif(btrim(f.phone), '') is not null)),
      'departments',
        exists (select 1 from public.departments d where d.organization_id = p_organization_id and d.archived_at is null),
      'prices',
        exists (select 1 from public.services s join public.service_prices p
          on p.organization_id = s.organization_id and p.service_id = s.id
          where s.organization_id = p_organization_id and s.archived_at is null),
      'medicine_prices', private.unpriced_medicines(p_organization_id) = 0,
      'team',
        (select count(*) from public.memberships m where m.organization_id = p_organization_id
          and m.status in ('invited', 'active')) > 1,
      'opening_hours',
        exists (select 1 from public.clinician_schedules cs where cs.organization_id = p_organization_id
          and jsonb_array_length(cs.blocks) > 0),
      'first_patient',
        exists (select 1 from public.patients pa where pa.organization_id = p_organization_id),
      'first_visit',
        exists (select 1 from public.visits v where v.organization_id = p_organization_id)
    ));
end $$;

-- Medicines in use (not archived) with no selling price now.
create function private.unpriced_medicines(p_organization_id uuid) returns integer
language sql stable set search_path = '' as $$
  select count(*)::integer from public.inventory_items i
  join public.stock_categories c on c.id = i.category_id and c.kind = 'medicine'
  where i.organization_id = p_organization_id and not i.archived
    and not exists (select 1 from public.services s join public.service_prices p on p.service_id = s.id
                    where s.id = i.service_id and s.archived_at is null and p.valid_from <= now());
$$;
revoke execute on function private.unpriced_medicines(uuid) from public;
