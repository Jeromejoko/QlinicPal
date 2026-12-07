-- Stock group 20: low-stock and expiry alerts (08.10, 08.11), suppliers from Stock (08.14), purchase orders (08.15),
-- goods received (08.16), valuation (08.17). Spec: docs/feature-specs/08.10-08.17-stock-alerts-purchasing-valuation.md.
-- Needs human review (stock rules, purchase money, valuation).

-- ---------------------------------------------------------------------------
-- Numbers for orders and receipts; movements may point to a goods receipt.
-- ---------------------------------------------------------------------------
alter table private.number_sequences drop constraint number_sequences_kind_check;
alter table private.number_sequences add constraint number_sequences_kind_check
  check (kind in ('patient', 'invoice', 'receipt', 'visit_ticket', 'lab_order', 'specimen', 'expense', 'supplier_bill',
                  'purchase_order', 'goods_receipt'));
alter table public.stock_movements drop constraint stock_movements_source_type_check;
alter table public.stock_movements add constraint stock_movements_source_type_check
  check (source_type in ('lab_item', 'adjustment', 'count', 'goods_receipt'));

-- ---------------------------------------------------------------------------
-- 08.14: the storekeeper keeps suppliers too (same list as Finance).
-- ---------------------------------------------------------------------------
create or replace function public.list_suppliers(p_organization_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_user();
  if not app.has_permission(p_organization_id, 'procurement.manage') then
    perform private.require_any_finance(p_organization_id);
  end if;
  return coalesce((select jsonb_agg(private.supplier_json(s.id) order by s.archived, lower(s.name))
                   from public.suppliers s where s.organization_id = p_organization_id), '[]'::jsonb);
end $$;

create or replace function public.save_supplier(
  p_organization_id uuid, p_supplier_id uuid, p_row_version integer, p_name text, p_phone text, p_note text, p_archived boolean,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'supplier', p_supplier_id, 'version', p_row_version,
                       'name', p_name, 'phone', p_phone, 'note', p_note, 'archived', p_archived);
  v_existing jsonb;
  v_name text := private.clean_label(p_name);
  v_phone text := nullif(private.clean_label(p_phone), '');
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_s public.suppliers;
  v_id uuid;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('save_supplier', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not app.has_permission(p_organization_id, 'procurement.manage') then
    perform private.require_permission(p_organization_id, 'expense.create');
  end if;
  if char_length(v_name) not between 2 and 120 then raise exception 'INVALID_NAME'; end if;
  if char_length(coalesce(v_phone, '')) > 30 or char_length(coalesce(v_note, '')) > 300 then raise exception 'INVALID_REQUEST'; end if;
  if exists (select 1 from public.suppliers s where s.organization_id = p_organization_id and lower(s.name) = lower(v_name)
             and s.id is distinct from p_supplier_id) then
    raise exception 'SUPPLIER_TAKEN';
  end if;
  if p_supplier_id is null then
    insert into public.suppliers (organization_id, name, phone, note) values (p_organization_id, v_name, v_phone, v_note)
      returning id into v_id;
  else
    select * into v_s from public.suppliers s where s.organization_id = p_organization_id and s.id = p_supplier_id for update;
    if not found then raise exception 'NOT_FOUND'; end if;
    if v_s.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
    update public.suppliers s set name = v_name, phone = v_phone, note = v_note, archived = coalesce(p_archived, false),
        row_version = s.row_version + 1
      where s.id = p_supplier_id;
    v_id := p_supplier_id;
  end if;
  perform private.write_audit(p_organization_id, null, 'supplier.save', 'supplier', v_id,
    jsonb_build_object('name', v_name, 'archived', coalesce(p_archived, false)));
  v_response := private.supplier_json(v_id);
  perform private.idempotency_store('save_supplier', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 08.15 / 08.16: purchase orders and goods receipts.
-- ---------------------------------------------------------------------------
create table public.purchase_orders (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  facility_id uuid not null,
  order_number text not null,
  supplier_id uuid not null,
  status text not null default 'draft'
    check (status in ('draft', 'ordered', 'partially_received', 'received', 'cancelled', 'closed')),
  expected_date date,
  note text check (char_length(note) <= 300),
  currency char(3) not null,
  total_minor bigint not null default 0 check (total_minor >= 0),
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  ordered_by uuid references public.profiles (id),
  ordered_at timestamptz,
  ended_by uuid references public.profiles (id),
  ended_at timestamptz,
  end_note text check (char_length(end_note) <= 300),
  row_version integer not null default 1,
  unique (organization_id, id),
  unique (organization_id, order_number),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, supplier_id) references public.suppliers (organization_id, id),
  check (status <> 'draft' or ordered_at is null),
  check (status in ('draft', 'cancelled') or ordered_at is not null)
);
create index purchase_orders_org_created on public.purchase_orders (organization_id, created_at desc);

create table public.purchase_order_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  order_id uuid not null,
  item_id uuid not null,
  quantity numeric(14, 3) not null check (quantity > 0),
  unit_cost_minor bigint not null check (unit_cost_minor >= 0),
  line_total_minor bigint not null check (line_total_minor >= 0),
  received_quantity numeric(14, 3) not null default 0 check (received_quantity >= 0),
  position integer not null,
  unique (organization_id, id),
  unique (order_id, item_id),
  foreign key (organization_id, order_id) references public.purchase_orders (organization_id, id) on delete cascade,
  foreign key (organization_id, item_id) references public.inventory_items (organization_id, id),
  check (received_quantity <= quantity)
);

create table public.goods_receipts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  facility_id uuid not null,
  receipt_number text not null,
  order_id uuid not null,
  supplier_id uuid not null,
  location_id uuid not null,
  reference text check (char_length(reference) <= 60),
  note text check (char_length(note) <= 300),
  value_minor bigint not null check (value_minor >= 0),
  currency char(3) not null,
  received_by uuid not null references public.profiles (id),
  received_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, receipt_number),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, order_id) references public.purchase_orders (organization_id, id),
  foreign key (organization_id, supplier_id) references public.suppliers (organization_id, id),
  foreign key (organization_id, location_id) references public.stock_locations (organization_id, id)
);
create index goods_receipts_order on public.goods_receipts (order_id);
create trigger goods_receipts_append_only before update or delete on public.goods_receipts
  for each row execute function private.forbid_change();

-- Lines change only while the order is a draft; the received quantity only grows.
create function private.protect_order_line() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_status text;
begin
  select o.status into v_status from public.purchase_orders o where o.id = coalesce(new.order_id, old.order_id);
  if tg_op = 'UPDATE' and new.item_id = old.item_id and new.quantity = old.quantity
     and new.unit_cost_minor = old.unit_cost_minor and new.received_quantity >= old.received_quantity then
    return new;
  end if;
  if v_status is distinct from 'draft' and v_status is not null then raise exception 'IMMUTABLE_RECORD'; end if;
  return coalesce(new, old);
end $$;
create trigger purchase_order_items_protect before insert or update or delete on public.purchase_order_items
  for each row execute function private.protect_order_line();

alter table public.purchase_orders enable row level security;
alter table public.purchase_order_items enable row level security;
alter table public.goods_receipts enable row level security;
revoke all on public.purchase_orders, public.purchase_order_items, public.goods_receipts from anon, authenticated;

create function private.can_read_procurement(p_organization_id uuid) returns boolean
language sql stable set search_path = '' as $$
  select app.has_permission(p_organization_id, 'procurement.manage')
      or app.has_permission(p_organization_id, 'clinic.settings.manage')
      or app.has_permission(p_organization_id, 'finance.reports.read');
$$;

create function private.purchase_order_json(p_id uuid) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_o public.purchase_orders;
  v_manage boolean;
begin
  select * into v_o from public.purchase_orders o where o.id = p_id;
  v_manage := app.has_permission(v_o.organization_id, 'procurement.manage')
              and app.can_access_facility(v_o.organization_id, v_o.facility_id);
  return (select jsonb_build_object('id', v_o.id, 'order_number', v_o.order_number, 'facility_id', v_o.facility_id,
    'site_name', f.name, 'timezone', f.timezone, 'supplier_id', v_o.supplier_id, 'supplier_name', s.name, 'status', v_o.status,
    'expected_date', v_o.expected_date, 'note', v_o.note, 'currency', v_o.currency, 'total_minor', v_o.total_minor,
    'created_by_name', (select p.full_name from public.profiles p where p.id = v_o.created_by), 'created_at', v_o.created_at,
    'ordered_by_name', (select p.full_name from public.profiles p where p.id = v_o.ordered_by), 'ordered_at', v_o.ordered_at,
    'ended_by_name', (select p.full_name from public.profiles p where p.id = v_o.ended_by), 'ended_at', v_o.ended_at,
    'end_note', v_o.end_note, 'row_version', v_o.row_version,
    'lines', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'item_id', l.item_id, 'item_name', i.name, 'unit', i.unit,
        'tracks_batches', i.tracks_batches, 'quantity', l.quantity, 'unit_cost_minor', l.unit_cost_minor,
        'line_total_minor', l.line_total_minor, 'received_quantity', l.received_quantity) order by l.position)
      from public.purchase_order_items l join public.inventory_items i on i.id = l.item_id where l.order_id = v_o.id), '[]'::jsonb),
    'receipts', coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'receipt_number', g.receipt_number,
        'location_name', l.name, 'reference', g.reference, 'note', g.note, 'value_minor', g.value_minor,
        'received_by_name', (select p.full_name from public.profiles p where p.id = g.received_by), 'received_at', g.received_at)
        order by g.received_at)
      from public.goods_receipts g join public.stock_locations l on l.id = g.location_id where g.order_id = v_o.id), '[]'::jsonb),
    'can_edit', v_manage and v_o.status = 'draft',
    'can_receive', v_manage and v_o.status in ('ordered', 'partially_received')
                   and app.has_permission(v_o.organization_id, 'stock.movement.post'),
    'can_cancel', v_manage and v_o.status in ('draft', 'ordered'),
    'can_close', v_manage and v_o.status = 'partially_received')
    from public.facilities f, public.suppliers s where f.id = v_o.facility_id and s.id = v_o.supplier_id);
end $$;

create function private.require_order(p_organization_id uuid, p_order_id uuid, p_row_version integer)
returns public.purchase_orders
language plpgsql set search_path = '' as $$
declare
  v_o public.purchase_orders;
begin
  perform private.require_permission(p_organization_id, 'procurement.manage');
  select * into v_o from public.purchase_orders o where o.organization_id = p_organization_id and o.id = p_order_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_o.facility_id);
  if v_o.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  return v_o;
end $$;

-- A draft: created when p_order_id is null, otherwise its supplier, date, note and lines are replaced.
create function public.save_purchase_order(
  p_organization_id uuid, p_order_id uuid, p_row_version integer, p_facility_id uuid, p_supplier_id uuid, p_expected_date date,
  p_note text, p_lines jsonb, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'order', p_order_id, 'version', p_row_version,
                       'facility', p_facility_id, 'supplier', p_supplier_id, 'expected', p_expected_date, 'note', p_note,
                       'lines', p_lines);
  v_existing jsonb;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_o public.purchase_orders;
  v_facility uuid := p_facility_id;
  v_code text;
  v_year text;
  v_today date;
  v_id uuid;
  v_line jsonb;
  v_q numeric;
  v_cost bigint;
  v_item uuid;
  v_pos integer := 0;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('save_purchase_order', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'procurement.manage');
  if p_order_id is not null then
    v_o := private.require_order(p_organization_id, p_order_id, p_row_version);
    if v_o.status <> 'draft' then raise exception 'INVALID_TRANSITION'; end if;
    v_facility := v_o.facility_id;
  end if;
  select f.code, to_char(now() at time zone f.timezone, 'YYYY'), (now() at time zone f.timezone)::date
    into v_code, v_year, v_today
    from public.facilities f where f.organization_id = p_organization_id and f.id = v_facility;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_facility);
  if not exists (select 1 from public.suppliers s where s.organization_id = p_organization_id and s.id = p_supplier_id
                 and not s.archived) then
    raise exception 'SUPPLIER_UNAVAILABLE';
  end if;
  if char_length(coalesce(v_note, '')) > 300 then raise exception 'INVALID_REQUEST'; end if;
  if p_expected_date is not null and (p_expected_date < v_today - 1 or p_expected_date > v_today + 366) then
    raise exception 'INVALID_DATE';
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then raise exception 'ORDER_EMPTY'; end if;
  if jsonb_array_length(p_lines) > 50 then raise exception 'INVALID_REQUEST'; end if;

  if p_order_id is null then
    insert into public.purchase_orders (organization_id, facility_id, order_number, supplier_id, expected_date, note, currency,
        created_by)
      values (p_organization_id, v_facility,
              v_code || '-PO-' || v_year || '-'
                || lpad(private.next_number(p_organization_id, v_facility, 'purchase_order', v_year)::text, 6, '0'),
              p_supplier_id, p_expected_date, v_note,
              (select g.default_currency from public.organizations g where g.id = p_organization_id), v_user)
      returning id into v_id;
  else
    v_id := p_order_id;
    update public.purchase_orders o set supplier_id = p_supplier_id, expected_date = p_expected_date, note = v_note,
        row_version = o.row_version + 1
      where o.id = v_id;
    delete from public.purchase_order_items l where l.order_id = v_id;
  end if;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    begin
      v_item := (v_line ->> 'item_id')::uuid;
      v_q := (v_line ->> 'quantity')::numeric;
      v_cost := (v_line ->> 'unit_cost_minor')::bigint;
    exception when others then
      raise exception 'INVALID_REQUEST';
    end;
    perform private.check_quantity(v_q);
    if v_cost is null or v_cost < 0 or v_cost > 1000000000000 then raise exception 'INVALID_AMOUNT'; end if;
    if not exists (select 1 from public.inventory_items i where i.organization_id = p_organization_id and i.id = v_item
                   and not i.archived) then
      raise exception 'ITEM_UNAVAILABLE';
    end if;
    if exists (select 1 from public.purchase_order_items l where l.order_id = v_id and l.item_id = v_item) then
      raise exception 'INVALID_REQUEST';
    end if;
    v_pos := v_pos + 1;
    insert into public.purchase_order_items (organization_id, order_id, item_id, quantity, unit_cost_minor, line_total_minor, position)
      values (p_organization_id, v_id, v_item, v_q, v_cost, round(v_q * v_cost)::bigint, v_pos);
  end loop;
  update public.purchase_orders o set total_minor = (select coalesce(sum(l.line_total_minor), 0)
      from public.purchase_order_items l where l.order_id = v_id)
    where o.id = v_id;

  perform private.write_audit(p_organization_id, v_facility, 'purchase_order.save', 'purchase_order', v_id,
    (select jsonb_build_object('number', o.order_number, 'lines', v_pos, 'total_minor', o.total_minor)
     from public.purchase_orders o where o.id = v_id));
  v_response := private.purchase_order_json(v_id);
  perform private.idempotency_store('save_purchase_order', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create function public.place_purchase_order(p_organization_id uuid, p_order_id uuid, p_row_version integer,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'order', p_order_id, 'version', p_row_version);
  v_existing jsonb;
  v_o public.purchase_orders;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('place_purchase_order', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  v_o := private.require_order(p_organization_id, p_order_id, p_row_version);
  if v_o.status <> 'draft' then raise exception 'INVALID_TRANSITION'; end if;
  if exists (select 1 from public.suppliers s where s.id = v_o.supplier_id and s.archived) then
    raise exception 'SUPPLIER_UNAVAILABLE';
  end if;
  update public.purchase_orders o set status = 'ordered', ordered_by = v_user, ordered_at = now(), row_version = o.row_version + 1
    where o.id = p_order_id;
  perform private.write_audit(p_organization_id, v_o.facility_id, 'purchase_order.place', 'purchase_order', p_order_id,
    jsonb_build_object('number', v_o.order_number, 'total_minor', v_o.total_minor));
  v_response := private.purchase_order_json(p_order_id);
  perform private.idempotency_store('place_purchase_order', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Cancel (draft, or placed with nothing received) or close (partly received: the rest will not come).
create function public.end_purchase_order(p_organization_id uuid, p_order_id uuid, p_row_version integer, p_note text,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'order', p_order_id, 'version', p_row_version, 'note', p_note);
  v_existing jsonb;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_o public.purchase_orders;
  v_status text;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('end_purchase_order', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  v_o := private.require_order(p_organization_id, p_order_id, p_row_version);
  v_status := case v_o.status when 'draft' then 'cancelled' when 'ordered' then 'cancelled'
                              when 'partially_received' then 'closed' end;
  if v_status is null then raise exception 'INVALID_TRANSITION'; end if;
  if v_o.status <> 'draft' and char_length(coalesce(v_note, '')) < 3 then raise exception 'REASON_REQUIRED'; end if;
  if char_length(coalesce(v_note, '')) > 300 then raise exception 'INVALID_REQUEST'; end if;
  update public.purchase_orders o set status = v_status, ended_by = v_user, ended_at = now(), end_note = v_note,
      row_version = o.row_version + 1
    where o.id = p_order_id;
  perform private.write_audit(p_organization_id, v_o.facility_id,
    case v_status when 'closed' then 'purchase_order.close' else 'purchase_order.cancel' end, 'purchase_order', p_order_id,
    jsonb_build_object('number', v_o.order_number));
  v_response := private.purchase_order_json(p_order_id);
  perform private.idempotency_store('end_purchase_order', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create function public.list_purchase_orders(p_organization_id uuid, p_from date, p_to date) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_user();
  if not private.can_read_procurement(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then raise exception 'INVALID_DATES'; end if;
  return jsonb_build_object(
    'can_manage', app.has_permission(p_organization_id, 'procurement.manage'),
    'orders', coalesce((select jsonb_agg(private.purchase_order_json(x.id) order by x.created_at desc)
      from (select o.id, o.created_at from public.purchase_orders o join public.facilities f on f.id = o.facility_id
            where o.organization_id = p_organization_id and app.can_access_facility(p_organization_id, o.facility_id)
              and (o.status in ('draft', 'ordered', 'partially_received')
                   or (o.created_at at time zone f.timezone)::date between p_from and p_to)
            order by o.created_at desc limit 300) x), '[]'::jsonb));
end $$;

-- Receive part or all of a placed order into one location of its site.
create function public.receive_purchase_order(
  p_organization_id uuid, p_order_id uuid, p_row_version integer, p_location_id uuid, p_reference text, p_note text,
  p_lines jsonb, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'order', p_order_id, 'version', p_row_version,
                       'location', p_location_id, 'reference', p_reference, 'note', p_note, 'lines', p_lines);
  v_existing jsonb;
  v_reference text := nullif(private.clean_label(p_reference), '');
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_o public.purchase_orders;
  v_today date;
  v_code text;
  v_year text;
  v_receipt uuid := gen_random_uuid();
  v_number text;
  v_group uuid := gen_random_uuid();
  v_line jsonb;
  v_l public.purchase_order_items;
  v_item public.inventory_items;
  v_q numeric;
  v_cost bigint;
  v_batch text;
  v_expiry date;
  v_lot uuid;
  v_value bigint := 0;
  v_count integer := 0;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('receive_purchase_order', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  v_o := private.require_order(p_organization_id, p_order_id, p_row_version);
  perform private.require_permission(p_organization_id, 'stock.movement.post');
  if v_o.status not in ('ordered', 'partially_received') then raise exception 'INVALID_TRANSITION'; end if;
  if not exists (select 1 from public.stock_locations l where l.organization_id = p_organization_id and l.id = p_location_id
                 and l.facility_id = v_o.facility_id) then
    raise exception 'INVALID_REQUEST';
  end if;
  if exists (select 1 from public.stock_locations l where l.id = p_location_id and l.archived) then
    raise exception 'LOCATION_UNAVAILABLE';
  end if;
  if char_length(coalesce(v_reference, '')) > 60 or char_length(coalesce(v_note, '')) > 300 then raise exception 'INVALID_REQUEST'; end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) > 50 then raise exception 'INVALID_REQUEST'; end if;
  select f.code, to_char(now() at time zone f.timezone, 'YYYY'), (now() at time zone f.timezone)::date into v_code, v_year, v_today
    from public.facilities f where f.id = v_o.facility_id;
  v_number := v_code || '-GRN-' || v_year || '-'
    || lpad(private.next_number(p_organization_id, v_o.facility_id, 'goods_receipt', v_year)::text, 6, '0');
  for v_line in select * from jsonb_array_elements(p_lines) loop
    begin
      v_q := (v_line ->> 'quantity')::numeric;
      v_cost := (v_line ->> 'unit_cost_minor')::bigint;
      v_expiry := (v_line ->> 'expiry_date')::date;
    exception when others then
      raise exception 'INVALID_REQUEST';
    end;
    if v_q is null or v_q = 0 then continue; end if;
    perform private.check_quantity(v_q);
    select * into v_l from public.purchase_order_items l where l.order_id = p_order_id and l.id = (v_line ->> 'line_id')::uuid
      for update;
    if not found then raise exception 'NOT_FOUND'; end if;
    if v_l.received_quantity + v_q > v_l.quantity then raise exception 'RECEIPT_EXCEEDS_ORDER'; end if;
    select * into v_item from public.inventory_items i where i.id = v_l.item_id;
    v_cost := coalesce(v_cost, v_l.unit_cost_minor);
    if v_cost < 0 or v_cost > 1000000000000 then raise exception 'INVALID_AMOUNT'; end if;
    v_batch := upper(nullif(private.clean_label(v_line ->> 'batch_number'), ''));
    if char_length(coalesce(v_batch, '')) > 40 then raise exception 'INVALID_REQUEST'; end if;
    if v_item.tracks_batches then
      if v_batch is null or v_expiry is null then raise exception 'BATCH_REQUIRED'; end if;
      if v_expiry < v_today and coalesce(char_length(v_note), 0) < 3 then raise exception 'EXPIRED_BATCH'; end if;
      if v_expiry > v_today + 3660 then raise exception 'INVALID_DATE'; end if;
    else
      v_batch := null;
      v_expiry := null;
    end if;
    perform private.lock_location_item(p_location_id, v_l.item_id);
    insert into public.stock_lots (organization_id, facility_id, item_id, batch_number, expiry_date)
      values (p_organization_id, v_o.facility_id, v_l.item_id, v_batch, v_expiry)
      on conflict (facility_id, item_id, batch_number, expiry_date) do nothing;
    select l.id into v_lot from public.stock_lots l where l.facility_id = v_o.facility_id and l.item_id = v_l.item_id
      and l.batch_number is not distinct from v_batch and l.expiry_date is not distinct from v_expiry;
    insert into public.stock_movements (organization_id, facility_id, location_id, lot_id, item_id, kind, quantity, reason,
        supplier_id, unit_cost_minor, currency, reference, note, group_id, created_by, source_type, source_id)
      values (p_organization_id, v_o.facility_id, p_location_id, v_lot, v_l.item_id, 'in', v_q, 'receipt', v_o.supplier_id,
        v_cost, v_o.currency, v_number, v_note, v_group, v_user, 'goods_receipt', v_receipt);
    update public.purchase_order_items l set received_quantity = l.received_quantity + v_q where l.id = v_l.id;
    v_value := v_value + round(v_q * v_cost)::bigint;
    v_count := v_count + 1;
  end loop;
  if v_count = 0 then raise exception 'ORDER_EMPTY'; end if;

  -- The receipt (append-only) is written once its value is known; its movements already carry its id.
  insert into public.goods_receipts (id, organization_id, facility_id, receipt_number, order_id, supplier_id, location_id,
      reference, note, value_minor, currency, received_by)
    values (v_receipt, p_organization_id, v_o.facility_id, v_number, p_order_id, v_o.supplier_id, p_location_id, v_reference,
      v_note, v_value, v_o.currency, v_user);

  update public.purchase_orders o set
      status = case when exists (select 1 from public.purchase_order_items l where l.order_id = p_order_id
                                 and l.received_quantity < l.quantity) then 'partially_received' else 'received' end,
      row_version = o.row_version + 1
    where o.id = p_order_id;
  perform private.write_audit(p_organization_id, v_o.facility_id, 'goods_receipt.create', 'goods_receipt', v_receipt,
    jsonb_build_object('number', v_number, 'order', v_o.order_number, 'lines', v_count, 'value_minor', v_value));
  v_response := private.purchase_order_json(p_order_id);
  perform private.idempotency_store('receive_purchase_order', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 08.10 / 08.11: what runs low and what expires.
-- ---------------------------------------------------------------------------
create function public.stock_alerts(p_organization_id uuid, p_facility_id uuid, p_days integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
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
      where i.organization_id = p_organization_id and not i.archived and i.min_level > 0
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
      where t.expiry_date is not null and t.expiry_date <= (now() at time zone f.timezone)::date + p_days), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------------
-- 08.17: what the stock on hand is worth, each batch at its average received cost.
-- ---------------------------------------------------------------------------
create function public.stock_valuation(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_user();
  if not private.can_read_procurement(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  if p_facility_id is not null and not exists (select 1 from public.facilities f
       where f.organization_id = p_organization_id and f.id = p_facility_id) then
    raise exception 'NOT_FOUND';
  end if;
  return (
    with lots as (
      select m.lot_id, m.item_id, m.facility_id, sum(m.quantity) as quantity
      from public.stock_movements m
      where m.organization_id = p_organization_id and (p_facility_id is null or m.facility_id = p_facility_id)
        and app.can_access_facility(p_organization_id, m.facility_id)
      group by m.lot_id, m.item_id, m.facility_id having sum(m.quantity) > 0),
    costed as (
      select l.*, c.avg_cost,
        t.expiry_date is not null and t.expiry_date < (now() at time zone f.timezone)::date as expired,
        case when c.avg_cost is null then null else round(l.quantity * c.avg_cost)::bigint end as value_minor
      from lots l
      join public.stock_lots t on t.id = l.lot_id
      join public.facilities f on f.id = l.facility_id
      left join lateral (select sum(r.quantity * r.unit_cost_minor) / nullif(sum(r.quantity), 0) as avg_cost
                         from public.stock_movements r
                         where r.lot_id = l.lot_id and r.kind = 'in' and r.unit_cost_minor is not null) c on true),
    items as (
      select x.item_id, sum(x.quantity) as quantity, coalesce(sum(x.value_minor), 0)::bigint as value_minor,
        coalesce(sum(x.quantity) filter (where x.value_minor is null), 0) as uncosted_quantity,
        coalesce(sum(x.value_minor) filter (where x.expired), 0)::bigint as expired_value_minor
      from costed x group by x.item_id)
    select jsonb_build_object(
      'currency', (select g.default_currency from public.organizations g where g.id = p_organization_id),
      'total_minor', coalesce((select sum(it.value_minor) from items it), 0),
      'expired_minor', coalesce((select sum(it.expired_value_minor) from items it), 0),
      'uncosted_items', (select count(*) from items it where it.uncosted_quantity > 0),
      'items', coalesce((select jsonb_agg(jsonb_build_object('item_id', it.item_id, 'item_name', i.name, 'unit', i.unit,
          'category_name', c.name, 'quantity', it.quantity, 'value_minor', it.value_minor,
          'uncosted_quantity', it.uncosted_quantity, 'expired_value_minor', it.expired_value_minor)
          order by it.value_minor desc, lower(i.name))
        from items it join public.inventory_items i on i.id = it.item_id join public.stock_categories c on c.id = i.category_id),
        '[]'::jsonb),
      'categories', coalesce((select jsonb_agg(jsonb_build_object('category_name', y.name, 'value_minor', y.value_minor)
          order by y.value_minor desc, lower(y.name))
        from (select c.name, sum(it.value_minor)::bigint as value_minor from items it
              join public.inventory_items i on i.id = it.item_id join public.stock_categories c on c.id = i.category_id
              group by c.name) y), '[]'::jsonb)));
end $$;

revoke execute on function public.save_purchase_order, public.place_purchase_order, public.end_purchase_order,
  public.list_purchase_orders, public.receive_purchase_order, public.stock_alerts, public.stock_valuation from public, anon;
grant execute on function public.save_purchase_order, public.place_purchase_order, public.end_purchase_order,
  public.list_purchase_orders, public.receive_purchase_order, public.stock_alerts, public.stock_valuation to authenticated;
revoke execute on function private.protect_order_line, private.can_read_procurement, private.purchase_order_json,
  private.require_order from public;
