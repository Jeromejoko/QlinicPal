-- TD-194: prescription-only medicines at the counter (flag, warn, record; never block).
-- Spec: docs/feature-specs/TD-194-prescription-only.md. Replaces decision S4 of 11.01 ("no rule in the software").

-- ---------------------------------------------------------------------------
-- 1. The flag, and what the sale line keeps
-- ---------------------------------------------------------------------------
alter table public.inventory_items add column prescription_only boolean not null default false;

-- The line keeps the flag as it was at the sale, and the prescription recorded for it (append-only, as the line).
alter table public.counter_sale_lines
  add column prescription_only boolean not null default false,
  add column prescriber text check (prescriber is null or char_length(prescriber) between 2 and 120),
  add column prescription_from text check (prescription_from is null or char_length(prescription_from) between 2 and 120),
  add constraint counter_sale_lines_prescription check (
    (prescription_only and prescriber is not null and prescription_from is not null)
    or (not prescription_only and prescriber is null and prescription_from is null));

-- Replaced from 20270130000001: adds the flag.
create or replace function private.inventory_item_json(p_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', i.id, 'name', i.name, 'code', i.code, 'unit', i.unit, 'category_id', i.category_id,
    'category_name', c.name, 'category_kind', c.kind, 'tracks_batches', i.tracks_batches, 'min_level', i.min_level,
    'archived', i.archived, 'prescription_only', i.prescription_only, 'row_version', i.row_version, 'service_id', i.service_id, 'service_name', s.name,
    'price_minor', (select p.amount_minor from public.service_prices p where p.service_id = s.id and p.valid_from <= now()
                    order by p.valid_from desc, p.id limit 1),
    'currency', (select p.currency from public.service_prices p where p.service_id = s.id and p.valid_from <= now()
                 order by p.valid_from desc, p.id limit 1))
  from public.inventory_items i join public.stock_categories c on c.id = i.category_id
  left join public.services s on s.id = i.service_id
  where i.id = p_id;
$$;

-- Replaced from 20270120000001: each line shows its prescription.
create or replace function private.counter_sale_json(p_sale_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'sale_id', s.id, 'invoice_id', i.id, 'invoice_number', i.invoice_number, 'invoice_status', i.status,
    'state', private.counter_sale_state(s.id), 'currency', i.currency,
    'total_minor', i.total_minor, 'paid_minor', i.paid_minor, 'refunded_minor', i.refunded_minor,
    'void_reason', i.void_reason, 'buyer_name', i.buyer_name, 'buyer_phone', i.buyer_phone,
    'location_id', s.location_id, 'location_name', loc.name, 'timezone', f.timezone, 'created_at', s.created_at,
    'created_by_name', (select pr.full_name from public.profiles pr where pr.id = s.created_by),
    'handed_over_at', h.handed_over_at,
    'handed_over_by_name', (select pr.full_name from public.profiles pr where pr.id = h.handed_over_by),
    'lines', (select coalesce(jsonb_agg(jsonb_build_object(
        'line_id', l.id, 'index', l.line_index, 'item_id', l.item_id, 'item_name', it.name, 'unit', it.unit,
        'quantity', l.quantity, 'unit_price_minor', l.unit_price_minor, 'line_total_minor', l.unit_price_minor * l.quantity,
        'prescription_only', l.prescription_only, 'prescriber', l.prescriber, 'prescription_from', l.prescription_from,
        'returned', (select coalesce(sum(r.quantity), 0) from public.counter_sale_returns r where r.line_id = l.id),
        'refund_due_minor', (select coalesce(sum(r.refund_due_minor), 0) from public.counter_sale_returns r where r.line_id = l.id),
        'batches', (select coalesce(jsonb_agg(jsonb_build_object('lot_id', m.lot_id, 'batch_number', lt.batch_number,
                      'expiry_date', lt.expiry_date, 'quantity', -m.quantity) order by lt.expiry_date nulls last), '[]'::jsonb)
                    from public.stock_movements m join public.stock_lots lt on lt.id = m.lot_id
                    where m.source_type = 'counter_sale_line' and m.source_id = l.id))
      order by l.line_index), '[]'::jsonb)
      from public.counter_sale_lines l join public.inventory_items it on it.id = l.item_id where l.sale_id = s.id))
  from public.counter_sales s
  join public.invoices i on i.id = s.invoice_id
  join public.stock_locations loc on loc.id = s.location_id
  join public.facilities f on f.id = s.facility_id
  left join public.counter_sale_handovers h on h.sale_id = s.id
  where s.id = p_sale_id;
$$;

-- ---------------------------------------------------------------------------
-- 2. Mark or unmark a medicine: the people who set medicine prices.
-- ---------------------------------------------------------------------------
create function public.set_prescription_only(p_organization_id uuid, p_item_id uuid, p_row_version integer,
  p_prescription_only boolean, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'item', p_item_id, 'version', p_row_version,
                       'value', p_prescription_only);
  v_existing jsonb;
  v_item public.inventory_items;
  v_kind text;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('set_prescription_only', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'medicine.price.manage');
  if p_prescription_only is null then raise exception 'INVALID_REQUEST'; end if;
  select * into v_item from public.inventory_items i where i.organization_id = p_organization_id and i.id = p_item_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_item.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  select c.kind into v_kind from public.stock_categories c where c.id = v_item.category_id;
  if v_kind <> 'medicine' then raise exception 'INVALID_REQUEST'; end if;
  if v_item.prescription_only <> p_prescription_only then
    update public.inventory_items i set prescription_only = p_prescription_only, row_version = i.row_version + 1
      where i.id = v_item.id;
    perform private.write_audit(p_organization_id, null, 'stock.item.prescription_only', 'inventory_item', v_item.id,
      jsonb_build_object('name', v_item.name, 'prescription_only', p_prescription_only));
  end if;
  v_response := private.inventory_item_json(v_item.id);
  perform private.idempotency_store('set_prescription_only', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 3. Selling: replaced from 20270120000001 (same signature). A prescription-only line needs its prescription.
--    p_lines: [{item_id, quantity, prescriber?, prescription_from?}]; the two are kept only on prescription-only lines.
-- ---------------------------------------------------------------------------
create or replace function public.create_counter_sale(
  p_organization_id uuid, p_location_id uuid, p_lines jsonb, p_buyer_name text, p_buyer_phone text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'location', p_location_id, 'lines', p_lines,
                       'buyer', p_buyer_name, 'phone', p_buyer_phone);
  v_existing jsonb;
  v_location public.stock_locations;
  v_currency text;
  v_today date;
  v_buyer text := nullif(regexp_replace(btrim(coalesce(p_buyer_name, '')), '\s+', ' ', 'g'), '');
  v_phone text := nullif(btrim(coalesce(p_buyer_phone, '')), '');
  v_invoice uuid;
  v_sale uuid;
  v_e jsonb;
  v_index integer := 0;
  v_item public.inventory_items;
  v_quantity integer;
  v_service public.services;
  v_price public.service_prices;
  v_invoice_item uuid;
  v_total bigint := 0;
  v_prescriber text;
  v_from text;
  v_rx_lines integer := 0;
  v_number text;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('create_counter_sale', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'pharmacy.dispense');

  select * into v_location from public.stock_locations l where l.organization_id = p_organization_id and l.id = p_location_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_location.facility_id);
  if v_location.archived then raise exception 'LOCATION_UNAVAILABLE'; end if;
  if v_location.kind <> 'pharmacy' then raise exception 'NOT_A_PHARMACY'; end if;

  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 then raise exception 'INVALID_REQUEST'; end if;
  if jsonb_array_length(p_lines) > 30 then raise exception 'TOO_MANY_LINES'; end if;
  if v_buyer is not null and char_length(v_buyer) not between 2 and 80 then raise exception 'INVALID_NAME'; end if;
  if v_phone is not null and v_phone !~ '^\+[1-9][0-9]{7,14}$' then raise exception 'INVALID_PHONE'; end if;
  select o.default_currency into v_currency from public.organizations o where o.id = p_organization_id;
  select (now() at time zone f.timezone)::date into v_today from public.facilities f where f.id = v_location.facility_id;

  -- A draft first (lines can only be added to a draft), issued before the end of this command.
  insert into public.invoices (organization_id, facility_id, kind, buyer_name, buyer_phone, currency, created_by)
    values (p_organization_id, v_location.facility_id, 'counter', v_buyer, v_phone, v_currency, v_user)
    returning id into v_invoice;
  insert into public.counter_sales (organization_id, facility_id, location_id, invoice_id, created_by)
    values (p_organization_id, v_location.facility_id, v_location.id, v_invoice, v_user) returning id into v_sale;

  for v_e in select e.value from jsonb_array_elements(p_lines) e loop
    if jsonb_typeof(v_e) <> 'object' or exists (select 1 from jsonb_object_keys(v_e) k where k not in ('item_id', 'quantity', 'prescriber', 'prescription_from')) then
      raise exception 'INVALID_REQUEST';
    end if;
    if jsonb_typeof(v_e -> 'quantity') <> 'number' or (v_e ->> 'quantity') !~ '^[0-9]{1,5}$' then
      raise exception 'WHOLE_UNITS';
    end if;
    v_quantity := (v_e ->> 'quantity')::integer;
    if v_quantity < 1 or v_quantity > 10000 then raise exception 'INVALID_QUANTITY'; end if;
    select * into v_item from public.inventory_items i where i.organization_id = p_organization_id
      and i.id = case when v_e ->> 'item_id' ~ '^[0-9a-fA-F-]{36}$' then (v_e ->> 'item_id')::uuid end;
    if not found or v_item.archived then raise exception 'ITEM_UNAVAILABLE'; end if;
    if exists (select 1 from public.counter_sale_lines l where l.sale_id = v_sale and l.item_id = v_item.id) then
      raise exception 'INVALID_REQUEST';
    end if;

    -- TD-194: a prescription-only medicine is sold once the prescriber and where the prescription is from are recorded.
    v_prescriber := null;
    v_from := null;
    if v_item.prescription_only then
      v_prescriber := nullif(regexp_replace(btrim(coalesce(v_e ->> 'prescriber', '')), '\s+', ' ', 'g'), '');
      v_from := nullif(regexp_replace(btrim(coalesce(v_e ->> 'prescription_from', '')), '\s+', ' ', 'g'), '');
      if char_length(coalesce(v_prescriber, '')) not between 2 and 120 or char_length(coalesce(v_from, '')) not between 2 and 120 then
        raise exception 'PRESCRIPTION_REQUIRED';
      end if;
      v_rx_lines := v_rx_lines + 1;
    end if;

    -- Only medicine with a price in the clinic's currency is sold.
    v_service := null;
    v_price := null;
    if v_item.service_id is not null then
      select * into v_service from public.services s where s.id = v_item.service_id and s.archived_at is null;
      if v_service.id is not null then
        v_price := private.current_price(v_service.id);
        if v_price.id is null or v_price.currency <> v_currency then v_price := null; end if;
      end if;
    end if;
    if v_price.id is null then raise exception 'NO_PRICE'; end if;

    -- Not reserved: checked again at hand-over.
    if private.usable_stock(v_location.id, v_item.id, v_today) < v_quantity then raise exception 'INSUFFICIENT_STOCK'; end if;

    insert into public.invoice_items (organization_id, invoice_id, service_id, description, unit_price_minor, quantity,
        line_total_minor, added_by)
      values (p_organization_id, v_invoice, v_service.id, v_service.name, v_price.amount_minor, v_quantity,
        v_price.amount_minor * v_quantity, v_user)
      returning id into v_invoice_item;
    insert into public.counter_sale_lines (organization_id, sale_id, line_index, item_id, quantity, unit_price_minor,
        currency, invoice_item_id, prescription_only, prescriber, prescription_from)
      values (p_organization_id, v_sale, v_index, v_item.id, v_quantity, v_price.amount_minor, v_currency, v_invoice_item,
        v_item.prescription_only, v_prescriber, v_from);
    v_total := v_total + v_price.amount_minor * v_quantity;
    v_index := v_index + 1;
  end loop;

  v_number := private.next_billing_number(p_organization_id, v_location.facility_id, 'invoice');
  update public.invoices i set total_minor = v_total, invoice_number = v_number, issued_at = now(), issued_by = v_user,
      status = case when v_total = 0 then 'paid' else 'issued' end, updated_at = now(), row_version = i.row_version + 1
    where i.id = v_invoice;
  perform private.write_audit(p_organization_id, v_location.facility_id, 'counter_sale.create', 'invoice', v_invoice,
    jsonb_build_object('invoice_number', v_number, 'lines', v_index, 'total_minor', v_total, 'currency', v_currency,
                       'buyer_given', v_buyer is not null, 'prescription_lines', v_rx_lines));

  v_response := private.counter_sale_json(v_sale);
  perform private.idempotency_store('create_counter_sale', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

revoke execute on function public.set_prescription_only(uuid, uuid, integer, boolean, text) from public, anon;
grant execute on function public.set_prescription_only(uuid, uuid, integer, boolean, text) to authenticated;
