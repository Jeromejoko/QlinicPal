-- 11.01 part 2 Pharmacy counter sales: medicine sold to someone without a prescription and without a patient record.
-- Spec: docs/feature-specs/11.01-counter-sales.md (decisions S1-S4 approved by the product owner).
-- Needs human review: billing and money logic (a bill without a visit or a patient), stock, new tables (RLS default deny).
--
-- The pharmacy creates the sale: a "counter" bill is issued at once, with no visit and no patient, and an optional buyer
-- name and phone. The buyer pays at the cashier as for any bill (S1). Once the bill is fully paid, the pharmacy hands the
-- medicine over and only then does the stock leave the shelf, first to expire first (S2). An unpaid sale can be cancelled
-- by the pharmacy the same day, with a reason (S3); later, the usual cancel request and approval apply. There is no
-- prescription-only rule in the software (S4). Medicine may be brought back as in part 1; the cashier refunds as usual.
-- Every sale, hand-over, cancellation and return is in the audit log with counts and amounts only (no medicine names).

-- ---------------------------------------------------------------------------
-- 1. Bills: a "visit" bill (as today: a visit and a patient) or a "counter" bill (neither; a buyer name and phone).
-- ---------------------------------------------------------------------------
alter table public.invoices
  add column kind text not null default 'visit' check (kind in ('visit', 'counter')),
  add column buyer_name text check (char_length(buyer_name) between 2 and 80),
  add column buyer_phone text check (buyer_phone ~ '^\+[1-9][0-9]{7,14}$'),
  alter column visit_id drop not null,
  alter column patient_id drop not null,
  add constraint invoices_kind_links check (
    (kind = 'visit' and visit_id is not null and patient_id is not null and buyer_name is null and buyer_phone is null)
    or (kind = 'counter' and visit_id is null and patient_id is null));
create index invoices_counter on public.invoices (organization_id, facility_id, issued_at desc) where kind = 'counter';

-- A receipt of a counter bill has no patient.
alter table public.receipts alter column patient_id drop not null;

-- Replaced from 20261219000001: the same rules, and what a bill is for (kind, visit, patient, buyer) never changes.
-- (Visit and patient are now compared with "is distinct from": they may be empty on a counter bill.)
create or replace function private.protect_issued_invoice() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then raise exception 'INVOICE_NOT_DRAFT'; end if;
    return old;
  end if;
  if new.kind <> old.kind or new.visit_id is distinct from old.visit_id or new.patient_id is distinct from old.patient_id
     or new.buyer_name is distinct from old.buyer_name or new.buyer_phone is distinct from old.buyer_phone then
    raise exception 'INVOICE_NOT_DRAFT';
  end if;
  if old.status <> 'draft' and (new.invoice_number is distinct from old.invoice_number
      or new.total_minor <> old.total_minor or new.discount_minor <> old.discount_minor
      or new.discount_reason is distinct from old.discount_reason
      or new.currency <> old.currency or new.facility_id <> old.facility_id or new.status = 'draft'
      or new.issued_at is distinct from old.issued_at or new.refunded_minor < old.refunded_minor
      or old.status = 'void'
      or (old.voided_at is not null and new.voided_at is distinct from old.voided_at)) then
    raise exception 'INVOICE_NOT_DRAFT';
  end if;
  -- What was paid only goes down through a reversal of that amount recorded in the same transaction.
  if new.paid_minor < old.paid_minor and not exists (
      select 1 from public.receipt_reversals rr
      join public.billing_adjustments a on a.id = rr.adjustment_id
      where a.invoice_id = new.id and rr.amount_minor = old.paid_minor - new.paid_minor and rr.reversed_at = now()) then
    raise exception 'INVOICE_NOT_DRAFT';
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Stock movements: what a counter sale took out, and what came back.
--    The reason stays "used for care" (as part 1), so stock reports count it as used (TD-197).
-- ---------------------------------------------------------------------------
alter table public.stock_movements drop constraint stock_movements_source_type_check;
alter table public.stock_movements add constraint stock_movements_source_type_check
  check (source_type in ('lab_item', 'adjustment', 'count', 'goods_receipt', 'dispensation_line', 'dispensation_return',
                         'counter_sale_line', 'counter_sale_return'));

-- ---------------------------------------------------------------------------
-- 3. Tables. All append-only: the state of a sale comes from its bill and its hand-over, never from changing a row.
-- ---------------------------------------------------------------------------
create table public.counter_sales (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  facility_id uuid not null,
  location_id uuid not null,
  invoice_id uuid not null unique,
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, location_id) references public.stock_locations (organization_id, id),
  foreign key (organization_id, invoice_id) references public.invoices (organization_id, id)
);
create index counter_sales_site_time on public.counter_sales (organization_id, facility_id, created_at desc);

create table public.counter_sale_lines (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  sale_id uuid not null,
  line_index integer not null check (line_index between 0 and 29),
  item_id uuid not null,
  quantity integer not null check (quantity between 1 and 10000),
  unit_price_minor bigint not null check (unit_price_minor >= 0),
  currency char(3) not null,
  invoice_item_id uuid not null,
  unique (organization_id, id),
  unique (sale_id, line_index),
  unique (sale_id, item_id),
  foreign key (organization_id, sale_id) references public.counter_sales (organization_id, id),
  foreign key (organization_id, item_id) references public.inventory_items (organization_id, id)
);
create index counter_sale_lines_sale on public.counter_sale_lines (sale_id);

-- The medicine was given to the buyer (once, after payment).
create table public.counter_sale_handovers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  sale_id uuid not null unique,
  handed_over_by uuid not null references public.profiles (id),
  handed_over_at timestamptz not null default now(),
  foreign key (organization_id, sale_id) references public.counter_sales (organization_id, id)
);

-- Medicine brought back by the buyer. The bill is paid, so the amount is owed back (the cashier refunds as usual).
create table public.counter_sale_returns (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  facility_id uuid not null,
  line_id uuid not null,
  quantity integer not null check (quantity > 0),
  restocked boolean not null,
  reason text not null check (char_length(reason) between 3 and 300),
  refund_due_minor bigint not null check (refund_due_minor >= 0),
  returned_by uuid not null references public.profiles (id),
  returned_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, line_id) references public.counter_sale_lines (organization_id, id)
);
create index counter_sale_returns_line on public.counter_sale_returns (line_id);

create trigger counter_sales_append_only before update or delete on public.counter_sales
  for each row execute function private.forbid_change();
create trigger counter_sale_lines_append_only before update or delete on public.counter_sale_lines
  for each row execute function private.forbid_change();
create trigger counter_sale_handovers_append_only before update or delete on public.counter_sale_handovers
  for each row execute function private.forbid_change();
create trigger counter_sale_returns_append_only before update or delete on public.counter_sale_returns
  for each row execute function private.forbid_change();

alter table public.counter_sales enable row level security;
alter table public.counter_sale_lines enable row level security;
alter table public.counter_sale_handovers enable row level security;
alter table public.counter_sale_returns enable row level security;
-- No browser access: everything goes through the commands below.
revoke all on public.counter_sales, public.counter_sale_lines, public.counter_sale_handovers, public.counter_sale_returns
  from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Helpers
-- ---------------------------------------------------------------------------
-- What one location holds of one item in batches that have not expired.
create function private.usable_stock(p_location_id uuid, p_item_id uuid, p_today date) returns numeric
language sql stable set search_path = '' as $$
  select coalesce(sum(x.q), 0) from (
    select sum(m.quantity) as q
    from public.stock_movements m join public.stock_lots l on l.id = m.lot_id
    where m.location_id = p_location_id and m.item_id = p_item_id and (l.expiry_date is null or l.expiry_date >= p_today)
    group by l.id having sum(m.quantity) > 0) x;
$$;

-- Where a sale stands: cancelled (bill void), handed over, paid (bill fully paid, nothing refunded), or to pay.
create function private.counter_sale_state(p_sale_id uuid) returns text
language sql stable set search_path = '' as $$
  select case when i.status = 'void' then 'cancelled'
              when exists (select 1 from public.counter_sale_handovers h where h.sale_id = s.id) then 'handed_over'
              when i.status = 'paid' and i.refunded_minor = 0 then 'paid'
              when i.status = 'paid' then 'refunded'
              else 'to_pay' end
  from public.counter_sales s join public.invoices i on i.id = s.invoice_id
  where s.id = p_sale_id;
$$;

-- One sale as the pharmacy sees it: the bill, the buyer, the lines with batches and returns.
create function private.counter_sale_json(p_sale_id uuid) returns jsonb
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

-- Locks a sale for a change by the pharmacy at its site.
create function private.lock_counter_sale(p_organization_id uuid, p_sale_id uuid) returns public.counter_sales
language plpgsql set search_path = '' as $$
declare
  v_sale public.counter_sales;
begin
  perform private.require_permission(p_organization_id, 'pharmacy.dispense');
  select * into v_sale from public.counter_sales s where s.organization_id = p_organization_id and s.id = p_sale_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_sale.facility_id);
  -- The bill row is the lock: payments, cancellations and hand-overs of one sale happen one at a time.
  perform 1 from public.invoices i where i.id = v_sale.invoice_id for update;
  return v_sale;
end $$;

-- ---------------------------------------------------------------------------
-- 5. Reading
-- ---------------------------------------------------------------------------
-- The pharmacy's counter sales at one site over a period (newest first, at most 500).
create function public.list_counter_sales(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_tz text;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'pharmacy.dispense');
  if not app.can_access_facility(p_organization_id, p_facility_id) then raise exception 'PERMISSION_DENIED'; end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then raise exception 'INVALID_DATE'; end if;
  select f.timezone into v_tz from public.facilities f where f.organization_id = p_organization_id and f.id = p_facility_id;
  return coalesce((
    select jsonb_agg(private.counter_sale_json(s.id) order by s.created_at desc)
    from (select s0.id, s0.created_at from public.counter_sales s0
          where s0.organization_id = p_organization_id and s0.facility_id = p_facility_id
            and (s0.created_at at time zone v_tz)::date between p_from and p_to
          order by s0.created_at desc limit 500) s), '[]'::jsonb);
end $$;

-- The cashier's list: counter bills at one site issued on a day, and every one still unpaid (oldest first).
create function public.list_counter_bills(p_organization_id uuid, p_facility_id uuid, p_date date default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_tz text;
  v_date date;
begin
  perform private.require_user();
  perform private.require_billing_view(p_organization_id);
  perform private.require_site_member(p_organization_id, p_facility_id);
  select f.timezone into v_tz from public.facilities f where f.organization_id = p_organization_id and f.id = p_facility_id;
  v_date := coalesce(p_date, (now() at time zone v_tz)::date);
  return coalesce((
    select jsonb_agg(jsonb_build_object('invoice_id', i.id, 'invoice_number', i.invoice_number, 'status', i.status,
        'state', private.counter_sale_state(s.id), 'issued_at', i.issued_at, 'timezone', v_tz,
        'buyer_name', i.buyer_name, 'currency', i.currency, 'total_minor', i.total_minor, 'paid_minor', i.paid_minor,
        'due_minor', case when i.status = 'void' then 0 else i.total_minor - i.paid_minor end,
        'items', (select count(*) from public.counter_sale_lines l where l.sale_id = s.id))
      order by i.issued_at, i.invoice_number)
    from (select i0.* from public.invoices i0
          where i0.organization_id = p_organization_id and i0.facility_id = p_facility_id and i0.kind = 'counter'
            and ((i0.issued_at at time zone v_tz)::date = v_date or i0.status in ('issued', 'partially_paid'))
          order by i0.issued_at limit 500) i
    join public.counter_sales s on s.invoice_id = i.id), '[]'::jsonb);
end $$;

-- One counter bill for the cashier: the bill (as for a visit), the buyer, the site and its receipts.
create function public.get_counter_bill(p_organization_id uuid, p_invoice_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_invoice public.invoices;
begin
  perform private.require_user();
  perform private.require_billing_view(p_organization_id);
  select * into v_invoice from public.invoices i where i.organization_id = p_organization_id and i.id = p_invoice_id
    and i.kind = 'counter';
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_invoice.facility_id);
  return jsonb_build_object(
    'invoice', private.invoice_json(v_invoice.id),
    'state', (select private.counter_sale_state(s.id) from public.counter_sales s where s.invoice_id = v_invoice.id),
    'facility_name', (select f.name from public.facilities f where f.id = v_invoice.facility_id),
    'timezone', (select f.timezone from public.facilities f where f.id = v_invoice.facility_id),
    'receipts', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'receipt_number', r.receipt_number,
                            'total_minor', r.total_minor, 'received_at', r.received_at,
                            'reversed', exists (select 1 from public.receipt_reversals rr where rr.receipt_id = r.id))
                            order by r.received_at)
                          from public.receipts r
                          where exists (select 1 from public.payments pm
                                        join public.payment_allocations a on a.payment_id = pm.id
                                        where pm.receipt_id = r.id and a.invoice_id = v_invoice.id)), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------------
-- 6. Commands
-- ---------------------------------------------------------------------------
-- Sell. p_lines: [{item_id, quantity}] (1 to 30, whole units, each item once). Issues the counter bill at once.
create function public.create_counter_sale(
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
    if jsonb_typeof(v_e) <> 'object' or exists (select 1 from jsonb_object_keys(v_e) k where k not in ('item_id', 'quantity')) then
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
        currency, invoice_item_id)
      values (p_organization_id, v_sale, v_index, v_item.id, v_quantity, v_price.amount_minor, v_currency, v_invoice_item);
    v_total := v_total + v_price.amount_minor * v_quantity;
    v_index := v_index + 1;
  end loop;

  v_number := private.next_billing_number(p_organization_id, v_location.facility_id, 'invoice');
  update public.invoices i set total_minor = v_total, invoice_number = v_number, issued_at = now(), issued_by = v_user,
      status = case when v_total = 0 then 'paid' else 'issued' end, updated_at = now(), row_version = i.row_version + 1
    where i.id = v_invoice;
  perform private.write_audit(p_organization_id, v_location.facility_id, 'counter_sale.create', 'invoice', v_invoice,
    jsonb_build_object('invoice_number', v_number, 'lines', v_index, 'total_minor', v_total, 'currency', v_currency,
                       'buyer_given', v_buyer is not null));

  v_response := private.counter_sale_json(v_sale);
  perform private.idempotency_store('create_counter_sale', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Hand over a paid sale: the stock leaves now, first to expire first. All lines or nothing.
create function public.hand_over_counter_sale(p_organization_id uuid, p_sale_id uuid, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'sale', p_sale_id);
  v_existing jsonb;
  v_sale public.counter_sales;
  v_state text;
  v_location public.stock_locations;
  v_line public.counter_sale_lines;
  v_left numeric;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('hand_over_counter_sale', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  v_sale := private.lock_counter_sale(p_organization_id, p_sale_id);
  v_state := private.counter_sale_state(v_sale.id);
  if v_state = 'handed_over' then raise exception 'ALREADY_HANDED_OVER'; end if;
  if v_state <> 'paid' then raise exception 'NOT_PAID'; end if;
  select * into v_location from public.stock_locations l where l.id = v_sale.location_id;
  if v_location.archived then raise exception 'LOCATION_UNAVAILABLE'; end if;

  for v_line in select * from public.counter_sale_lines l where l.sale_id = v_sale.id order by l.line_index loop
    perform private.lock_location_item(v_sale.location_id, v_line.item_id);
    v_left := private.take_stock(p_organization_id, v_sale.facility_id, v_sale.location_id, v_line.item_id, v_line.quantity,
      null, 'out', 'care', null, null, v_sale.id, v_user, 'counter_sale_line', v_line.id);
    if v_left > 0 then raise exception 'INSUFFICIENT_STOCK'; end if;
  end loop;
  insert into public.counter_sale_handovers (organization_id, sale_id, handed_over_by)
    values (p_organization_id, v_sale.id, v_user);
  perform private.write_audit(p_organization_id, v_sale.facility_id, 'counter_sale.hand_over', 'invoice', v_sale.invoice_id,
    jsonb_build_object('invoice_number', (select i.invoice_number from public.invoices i where i.id = v_sale.invoice_id),
                       'lines', (select count(*) from public.counter_sale_lines l where l.sale_id = v_sale.id)));

  v_response := private.counter_sale_json(v_sale.id);
  perform private.idempotency_store('hand_over_counter_sale', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Cancel an unpaid sale the day it was made (S3). Later, or with any payment, the usual cancel request applies.
create function public.cancel_counter_sale(p_organization_id uuid, p_sale_id uuid, p_reason text, p_idempotency_key text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'sale', p_sale_id, 'reason', p_reason);
  v_existing jsonb;
  v_sale public.counter_sales;
  v_invoice public.invoices;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_tz text;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('cancel_counter_sale', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  v_sale := private.lock_counter_sale(p_organization_id, p_sale_id);
  if v_reason is null or char_length(v_reason) < 3 then raise exception 'REASON_REQUIRED'; end if;
  if char_length(v_reason) > 300 then raise exception 'INVALID_REASON'; end if;
  select * into v_invoice from public.invoices i where i.id = v_sale.invoice_id;
  select f.timezone into v_tz from public.facilities f where f.id = v_sale.facility_id;
  if v_invoice.status <> 'issued' or v_invoice.paid_minor > 0
     or (v_invoice.issued_at at time zone v_tz)::date <> (now() at time zone v_tz)::date then
    raise exception 'NOT_CANCELLABLE';
  end if;
  if exists (select 1 from public.billing_adjustments a where a.invoice_id = v_invoice.id and a.status = 'pending') then
    raise exception 'ADJUSTMENT_PENDING';
  end if;
  update public.invoices i set status = 'void', voided_at = now(), void_reason = v_reason, updated_at = now(),
      row_version = i.row_version + 1
    where i.id = v_invoice.id;
  perform private.write_audit(p_organization_id, v_sale.facility_id, 'counter_sale.cancel', 'invoice', v_invoice.id,
    jsonb_build_object('invoice_number', v_invoice.invoice_number, 'total_minor', v_invoice.total_minor));

  v_response := private.counter_sale_json(v_sale.id);
  perform private.idempotency_store('cancel_counter_sale', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Medicine brought back after hand-over: on the shelf again (into the batches it came from) or thrown away.
-- The amount is owed back to the buyer; the cashier refunds it with the usual refund request.
create function public.return_counter_sale(
  p_organization_id uuid, p_line_id uuid, p_quantity integer, p_restock boolean, p_reason text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'line', p_line_id, 'quantity', p_quantity,
                       'restock', p_restock, 'reason', p_reason);
  v_existing jsonb;
  v_line public.counter_sale_lines;
  v_sale public.counter_sales;
  v_location public.stock_locations;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_returned integer;
  v_return uuid := gen_random_uuid();
  v_today date;
  v_left integer;
  v_put integer;
  v_lot record;
  v_refund bigint;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('return_counter_sale', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'pharmacy.dispense');
  select * into v_line from public.counter_sale_lines l where l.organization_id = p_organization_id and l.id = p_line_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  v_sale := private.lock_counter_sale(p_organization_id, v_line.sale_id);
  if private.counter_sale_state(v_sale.id) <> 'handed_over' then raise exception 'INVALID_REQUEST'; end if;
  if p_quantity is null or p_quantity <= 0 then raise exception 'INVALID_QUANTITY'; end if;
  if p_restock is null then raise exception 'INVALID_REQUEST'; end if;
  if v_reason is null or char_length(v_reason) < 3 then raise exception 'REASON_REQUIRED'; end if;
  if char_length(v_reason) > 300 then raise exception 'INVALID_REQUEST'; end if;

  perform private.lock_location_item(v_sale.location_id, v_line.item_id);
  select coalesce(sum(r.quantity), 0) into v_returned from public.counter_sale_returns r where r.line_id = v_line.id;
  if p_quantity > v_line.quantity - v_returned then raise exception 'RETURN_TOO_MUCH'; end if;

  if p_restock then
    select * into v_location from public.stock_locations l where l.id = v_sale.location_id;
    if v_location.archived then raise exception 'LOCATION_UNAVAILABLE'; end if;
    select (now() at time zone f.timezone)::date into v_today from public.facilities f where f.id = v_sale.facility_id;
    v_left := p_quantity;
    -- Back into the batches it was taken from, the one that expires last first.
    for v_lot in
      select m.lot_id, lt.expiry_date, -sum(m.quantity) - coalesce((select sum(m2.quantity) from public.stock_movements m2
               join public.counter_sale_returns r on r.id = m2.source_id
               where m2.source_type = 'counter_sale_return' and r.line_id = v_line.id and m2.lot_id = m.lot_id), 0) as room
      from public.stock_movements m join public.stock_lots lt on lt.id = m.lot_id
      where m.source_type = 'counter_sale_line' and m.source_id = v_line.id
      group by m.lot_id, lt.expiry_date
      order by lt.expiry_date desc nulls first
    loop
      continue when v_lot.room <= 0;
      if v_lot.expiry_date < v_today then raise exception 'BATCH_EXPIRED'; end if;
      v_put := least(v_left, v_lot.room::integer);
      insert into public.stock_movements (organization_id, facility_id, location_id, lot_id, item_id, kind, quantity, reason,
          note, group_id, created_by, source_type, source_id)
        values (p_organization_id, v_sale.facility_id, v_sale.location_id, v_lot.lot_id, v_line.item_id, 'return', v_put,
          'patient_return', v_reason, v_return, v_user, 'counter_sale_return', v_return);
      v_left := v_left - v_put;
      exit when v_left = 0;
    end loop;
    if v_left > 0 then raise exception 'RETURN_TOO_MUCH'; end if;
  end if;

  v_refund := v_line.unit_price_minor * p_quantity;
  insert into public.counter_sale_returns (id, organization_id, facility_id, line_id, quantity, restocked, reason,
      refund_due_minor, returned_by)
    values (v_return, p_organization_id, v_sale.facility_id, v_line.id, p_quantity, p_restock, v_reason, v_refund, v_user);
  perform private.write_audit(p_organization_id, v_sale.facility_id, 'counter_sale.return', 'invoice', v_sale.invoice_id,
    jsonb_build_object('quantity', p_quantity, 'restocked', p_restock, 'refund_due_minor', v_refund));

  v_response := private.counter_sale_json(v_sale.id) || jsonb_build_object('return_id', v_return, 'refund_due_minor', v_refund);
  perform private.idempotency_store('return_counter_sale', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 7. Readers that joined bills to visits or patients: they now keep counter bills.
-- ---------------------------------------------------------------------------
-- Replaced from 20261219000001: adds what the bill is for (kind) and the buyer.
create or replace function private.invoice_json(p_invoice_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', i.id, 'visit_id', i.visit_id, 'kind', i.kind, 'buyer_name', i.buyer_name,
    'buyer_phone', i.buyer_phone, 'invoice_number', i.invoice_number, 'status', i.status,
    'currency', i.currency, 'subtotal_minor', i.total_minor + i.discount_minor, 'discount_minor', i.discount_minor,
    'discount_reason', i.discount_reason, 'total_minor', i.total_minor, 'paid_minor', i.paid_minor,
    'due_minor', case when i.status = 'void' then 0 else i.total_minor - i.paid_minor end,
    'refunded_minor', i.refunded_minor, 'voided_at', i.voided_at, 'void_reason', i.void_reason,
    'created_at', i.created_at, 'issued_at', i.issued_at,
    'issued_by', (select pr.full_name from public.profiles pr where pr.id = i.issued_by), 'row_version', i.row_version,
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', it.id, 'service_id', it.service_id,
                         'description', it.description, 'unit_price_minor', it.unit_price_minor, 'quantity', it.quantity,
                         'line_total_minor', it.line_total_minor) order by it.added_at, it.id)
                       from public.invoice_items it where it.invoice_id = i.id), '[]'::jsonb),
    'adjustments', coalesce((select jsonb_agg(private.adjustment_json(a) order by a.requested_at, a.id)
                             from public.billing_adjustments a where a.invoice_id = i.id), '[]'::jsonb))
  from public.invoices i where i.id = p_invoice_id;
$$;

-- Replaced from 20261219000001: a receipt of a counter bill has no patient; it says "counter sale" and the buyer's name.
create or replace function public.get_receipt(p_organization_id uuid, p_receipt_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_receipt public.receipts;
begin
  perform private.require_user();
  if not (app.has_permission(p_organization_id, 'receipt.print') or private.can_view_billing(p_organization_id)) then
    raise exception 'PERMISSION_DENIED';
  end if;
  select * into v_receipt from public.receipts r where r.organization_id = p_organization_id and r.id = p_receipt_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_receipt.facility_id);
  return jsonb_build_object(
    'id', v_receipt.id, 'receipt_number', v_receipt.receipt_number, 'currency', v_receipt.currency,
    'total_minor', v_receipt.total_minor, 'received_at', v_receipt.received_at,
    'received_by', (select pr.full_name from public.profiles pr where pr.id = v_receipt.received_by),
    'reversed_at', (select rr.reversed_at from public.receipt_reversals rr where rr.receipt_id = v_receipt.id),
    'clinic', (select jsonb_build_object('name', o.name, 'logo_path', o.logo_path) from public.organizations o
               where o.id = p_organization_id),
    'site', (select jsonb_build_object('name', f.name, 'address', f.address, 'phone', f.phone, 'timezone', f.timezone)
             from public.facilities f where f.id = v_receipt.facility_id),
    'patient', (select jsonb_build_object('patient_number', p.patient_number, 'family_name', p.family_name,
                  'given_names', p.given_names) from public.patients p where p.id = v_receipt.patient_id),
    'counter_sale', v_receipt.patient_id is null,
    'buyer_name', (select i.buyer_name from public.payments pm join public.payment_allocations a on a.payment_id = pm.id
                   join public.invoices i on i.id = a.invoice_id
                   where pm.receipt_id = v_receipt.id and i.kind = 'counter' limit 1),
    'parts', (select jsonb_agg(jsonb_build_object('method', pm.method, 'provider', pm.provider, 'reference', pm.reference,
                'amount_minor', pm.amount_minor) order by pm.position)
              from public.payments pm where pm.receipt_id = v_receipt.id),
    'invoices', (select jsonb_agg(private.invoice_json(x.invoice_id) || jsonb_build_object('paid_now_minor', x.amount))
                 from (select a.invoice_id, sum(a.amount_minor) as amount
                       from public.payment_allocations a join public.payments pm on pm.id = a.payment_id
                       where pm.receipt_id = v_receipt.id group by a.invoice_id) x));
end $$;

-- Replaced from 20261219000001: requests on counter bills are listed too (no patient; "counter" and the buyer).
drop function public.list_adjustments(uuid, text);
create function public.list_adjustments(p_organization_id uuid, p_status text default 'pending')
returns table (adjustment jsonb, invoice_number text, invoice_status text, visit_id uuid, facility_name text,
               patient_id uuid, patient_number text, family_name text, given_names text, currency text,
               can_decide boolean, invoice_kind text, buyer_name text)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
begin
  perform private.require_user();
  perform private.require_billing_view(p_organization_id);
  if p_status not in ('pending', 'decided') then raise exception 'INVALID_REQUEST'; end if;
  return query
    select private.adjustment_json(a), i.invoice_number, i.status, i.visit_id, f.name, p.id, p.patient_number,
           p.family_name, p.given_names, i.currency::text,
           a.status = 'pending' and a.requested_by <> auth.uid()
             and app.has_permission(p_organization_id, private.adjustment_permission(a.kind)),
           i.kind, i.buyer_name
    from public.billing_adjustments a
    join public.invoices i on i.organization_id = a.organization_id and i.id = a.invoice_id
    left join public.patients p on p.organization_id = i.organization_id and p.id = i.patient_id
    join public.facilities f on f.organization_id = a.organization_id and f.id = a.facility_id
    where a.organization_id = p_organization_id
      and app.can_access_facility(p_organization_id, a.facility_id)
      and ((p_status = 'pending' and a.status = 'pending')
           or (p_status = 'decided' and a.status <> 'pending' and a.decided_at > now() - interval '30 days'))
    order by case when p_status = 'pending' then a.requested_at end asc, a.decided_at desc nulls last
    limit 200;
end $$;

-- Replaced from 20261218000001: counter bills still owed are listed too (no visit, no patient).
drop function public.list_unpaid_invoices(uuid, uuid);
create function public.list_unpaid_invoices(p_organization_id uuid, p_facility_id uuid default null)
returns table (invoice_id uuid, invoice_number text, status text, issued_at timestamptz, visit_id uuid, ticket_date date,
               ticket_number integer, facility_id uuid, facility_name text, patient_id uuid, patient_number text,
               family_name text, given_names text, total_minor bigint, paid_minor bigint, due_minor bigint, currency text,
               invoice_kind text, buyer_name text)
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_column
begin
  perform private.require_user();
  perform private.require_billing_view(p_organization_id);
  if p_facility_id is not null then perform private.require_site_member(p_organization_id, p_facility_id); end if;
  return query
    select i.id, i.invoice_number, i.status, i.issued_at, v.id, v.ticket_date, v.ticket_number, f.id, f.name,
           p.id, p.patient_number, p.family_name, p.given_names, i.total_minor, i.paid_minor,
           i.total_minor - i.paid_minor, i.currency::text, i.kind, i.buyer_name
    from public.invoices i
    left join public.visits v on v.organization_id = i.organization_id and v.id = i.visit_id
    left join public.patients p on p.organization_id = i.organization_id and p.id = i.patient_id
    join public.facilities f on f.organization_id = i.organization_id and f.id = i.facility_id
    where i.organization_id = p_organization_id
      and i.status in ('issued', 'partially_paid')
      and (p_facility_id is null or i.facility_id = p_facility_id)
      and app.can_access_facility(p_organization_id, i.facility_id)
    order by i.issued_at, i.invoice_number
    limit 501;
end $$;

-- Replaced from 20270102000001: counter bills are in the receivables (no patient number; "counter").
create or replace function public.accounts_receivable(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_rows jsonb;
begin
  perform private.require_report(p_organization_id, p_facility_id, null, null);
  with open as (
    select i.id, i.invoice_number, i.issued_at, i.total_minor, i.paid_minor, i.total_minor - i.paid_minor as due,
      p.patient_number, i.kind, f.name as site_name, f.timezone,
      ((now() at time zone f.timezone)::date - (i.issued_at at time zone f.timezone)::date) as days
    from public.invoices i left join public.patients p on p.id = i.patient_id join public.facilities f on f.id = i.facility_id
    where i.organization_id = p_organization_id and i.status in ('issued', 'partially_paid')
      and (p_facility_id is null or i.facility_id = p_facility_id)
      and app.can_access_facility(p_organization_id, i.facility_id)
  )
  select jsonb_build_object(
    'buckets', jsonb_build_object(
      'd0_30', coalesce(sum(due) filter (where days <= 30), 0),
      'd31_60', coalesce(sum(due) filter (where days between 31 and 60), 0),
      'd61_90', coalesce(sum(due) filter (where days between 61 and 90), 0),
      'd90_plus', coalesce(sum(due) filter (where days > 90), 0)),
    'total_minor', coalesce(sum(due), 0), 'count', count(*),
    'invoices', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'invoice_number', o.invoice_number,
        'patient_number', o.patient_number, 'kind', o.kind, 'issued_at', o.issued_at, 'site_name', o.site_name,
        'timezone', o.timezone, 'total_minor', o.total_minor, 'paid_minor', o.paid_minor, 'due_minor', o.due, 'days', o.days)
        order by o.days desc, o.invoice_number) from (select * from open order by days desc, invoice_number limit 1000) o), '[]'::jsonb))
  into v_rows from open;
  return v_rows || jsonb_build_object('currency',
    (select g.default_currency from public.organizations g where g.id = p_organization_id));
end $$;

-- Replaced from 20270102000001: the receivables export keeps counter bills (patient number empty).
create or replace function public.export_finance(p_organization_id uuid, p_kind text, p_facility_id uuid, p_from date, p_to date)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_rows jsonb;
  v_columns text[];
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'data.export');
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then raise exception 'INVALID_DATES'; end if;
  if p_facility_id is not null
     and not exists (select 1 from public.facilities f where f.organization_id = p_organization_id and f.id = p_facility_id) then
    raise exception 'NOT_FOUND';
  end if;
  if p_kind = 'transactions' then
    v_columns := array['date', 'site', 'type', 'reference', 'account', 'category', 'debit', 'credit'];
    select coalesce(jsonb_agg(jsonb_build_array(to_char(j.occurred_at at time zone f.timezone, 'YYYY-MM-DD HH24:MI'), f.name,
        j.kind, j.reference, l.account, c.name, l.debit_minor, l.credit_minor) order by j.occurred_at, j.id, l.debit_minor desc), '[]'::jsonb)
      into v_rows
      from public.journal_entries j join public.facilities f on f.id = j.facility_id
      join public.journal_lines l on l.entry_id = j.id left join public.expense_categories c on c.id = l.category_id
      where j.organization_id = p_organization_id and (p_facility_id is null or j.facility_id = p_facility_id)
        and app.can_access_facility(p_organization_id, j.facility_id)
        and (j.occurred_at at time zone f.timezone)::date between p_from and p_to;
  elsif p_kind = 'expenses' then
    v_columns := array['number', 'site', 'category', 'description', 'paid_to', 'spent_on', 'amount', 'status', 'paid_at', 'method'];
    select coalesce(jsonb_agg(jsonb_build_array(e.expense_number, f.name, c.name, e.description, e.payee, e.spent_on,
        e.amount_minor, e.status, to_char(e.paid_at at time zone f.timezone, 'YYYY-MM-DD HH24:MI'), e.method)
        order by e.requested_at), '[]'::jsonb)
      into v_rows
      from public.expenses e join public.facilities f on f.id = e.facility_id join public.expense_categories c on c.id = e.category_id
      where e.organization_id = p_organization_id and (p_facility_id is null or e.facility_id = p_facility_id)
        and app.can_access_facility(p_organization_id, e.facility_id)
        and (e.requested_at at time zone f.timezone)::date between p_from and p_to;
  elsif p_kind = 'supplier_bills' then
    v_columns := array['number', 'site', 'supplier', 'supplier_reference', 'category', 'description', 'bill_date', 'due_date',
                       'amount', 'paid', 'status'];
    select coalesce(jsonb_agg(jsonb_build_array(b.bill_number, f.name, s.name, b.supplier_reference, c.name, b.description,
        b.bill_date, b.due_date, b.amount_minor, b.paid_minor, b.status) order by b.requested_at), '[]'::jsonb)
      into v_rows
      from public.supplier_bills b join public.facilities f on f.id = b.facility_id join public.suppliers s on s.id = b.supplier_id
      join public.expense_categories c on c.id = b.category_id
      where b.organization_id = p_organization_id and (p_facility_id is null or b.facility_id = p_facility_id)
        and app.can_access_facility(p_organization_id, b.facility_id)
        and (b.requested_at at time zone f.timezone)::date between p_from and p_to;
  elsif p_kind = 'receivables' then
    -- Bills issued in the period and still owed today. Numbers only.
    v_columns := array['invoice', 'patient_number', 'site', 'issued_on', 'total', 'paid', 'due'];
    select coalesce(jsonb_agg(jsonb_build_array(i.invoice_number, p.patient_number, f.name,
        (i.issued_at at time zone f.timezone)::date, i.total_minor, i.paid_minor, i.total_minor - i.paid_minor)
        order by i.issued_at), '[]'::jsonb)
      into v_rows
      from public.invoices i left join public.patients p on p.id = i.patient_id join public.facilities f on f.id = i.facility_id
      where i.organization_id = p_organization_id and i.status in ('issued', 'partially_paid')
        and (p_facility_id is null or i.facility_id = p_facility_id)
        and app.can_access_facility(p_organization_id, i.facility_id)
        and (i.issued_at at time zone f.timezone)::date between p_from and p_to;
  else
    raise exception 'INVALID_REQUEST';
  end if;
  perform private.write_audit(p_organization_id, p_facility_id, 'finance.export', 'organization', p_organization_id,
    jsonb_build_object('kind', p_kind, 'rows', jsonb_array_length(v_rows), 'from', p_from, 'to', p_to));
  return jsonb_build_object('kind', p_kind, 'currency',
    (select g.default_currency from public.organizations g where g.id = p_organization_id),
    'columns', to_jsonb(v_columns), 'rows', v_rows);
end $$;

-- Replaced from 20270107000001: counter bills count as revenue; by department they are one row "counter" (no department).
create or replace function public.report_revenue(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_result jsonb;
begin
  perform private.report_access(p_organization_id, p_facility_id, p_from, p_to, 'revenue');
  with inv as (
    select i.* from public.invoices i join private.report_sites(p_organization_id, p_facility_id) s on s.id = i.facility_id
    where i.organization_id = p_organization_id and i.status in ('issued', 'partially_paid', 'paid')
      and (i.issued_at at time zone s.timezone)::date between p_from and p_to),
  lines as (
    select it.*, sv.name as service_name, sv.category, v.department_id, i.kind
    from inv i join public.invoice_items it on it.invoice_id = i.id join public.services sv on sv.id = it.service_id
    left join public.visits v on v.id = i.visit_id)
  select jsonb_build_object(
    'currency', (select g.default_currency from public.organizations g where g.id = p_organization_id),
    'totals', jsonb_build_object('invoices', (select count(*) from inv),
      'billed_minor', (select coalesce(sum(line_total_minor), 0) from lines),
      'discounts_minor', (select coalesce(sum(discount_minor), 0) from inv),
      'paid_minor', (select coalesce(sum(paid_minor), 0) from inv)),
    'by_service', (select coalesce(jsonb_agg(jsonb_build_object('name', n, 'category', c, 'quantity', q, 'amount_minor', a)
        order by a desc, n), '[]'::jsonb)
      from (select service_id, min(service_name) as n, min(category) as c, sum(quantity) as q, sum(line_total_minor) as a
            from lines group by service_id) t),
    'by_category', (select coalesce(jsonb_agg(jsonb_build_object('category', category, 'amount_minor', a) order by a desc), '[]'::jsonb)
      from (select category, sum(line_total_minor) as a from lines group by category) t),
    'by_department', (select coalesce(jsonb_agg(jsonb_build_object('name', d.name, 'counter', t.kind = 'counter',
        'amount_minor', t.a, 'invoices', t.n) order by t.a desc, d.name), '[]'::jsonb)
      from (select department_id, kind, sum(line_total_minor) as a, count(distinct invoice_id) as n from lines
            group by department_id, kind) t
      left join public.departments d on d.id = t.department_id))
  into v_result;
  return v_result;
end $$;

-- Replaced from 20270119000001: batch recall also lists counter sales (the buyer's name and phone, if given).
create or replace function public.list_batch_recipients(p_organization_id uuid, p_lot_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_lot public.stock_lots;
  v_rows jsonb;
  v_sales jsonb;
begin
  perform private.require_user();
  if not (app.has_permission(p_organization_id, 'pharmacy.dispense')
          or app.has_permission(p_organization_id, 'clinic.settings.manage')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  select * into v_lot from public.stock_lots l where l.organization_id = p_organization_id and l.id = p_lot_id;
  if not found or not app.can_access_facility(p_organization_id, v_lot.facility_id) then raise exception 'NOT_FOUND'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('patient', private.lab_patient_json(x.patient_id),
      'dispensed_at', x.dispensed_at, 'quantity', x.q, 'line_id', x.line_id, 'note_id', x.note_id) order by x.dispensed_at desc),
    '[]'::jsonb) into v_rows
  from (select d.patient_id, d.dispensed_at, d.note_id, l.id as line_id,
               -sum(m.quantity) - coalesce((select sum(m2.quantity) from public.stock_movements m2
                 join public.dispensation_returns r on r.id = m2.source_id
                 where m2.source_type = 'dispensation_return' and r.line_id = l.id and m2.lot_id = v_lot.id), 0) as q
        from public.stock_movements m
        join public.dispensation_lines l on l.id = m.source_id
        join public.dispensations d on d.id = l.dispensation_id
        where m.source_type = 'dispensation_line' and m.lot_id = v_lot.id
        group by d.patient_id, d.dispensed_at, d.note_id, l.id) x;
  select coalesce(jsonb_agg(jsonb_build_object('invoice_number', x.invoice_number, 'buyer_name', x.buyer_name,
      'buyer_phone', x.buyer_phone, 'handed_over_at', x.handed_over_at, 'quantity', x.q, 'line_id', x.line_id)
      order by x.handed_over_at desc), '[]'::jsonb) into v_sales
  from (select i.invoice_number, i.buyer_name, i.buyer_phone, h.handed_over_at, l.id as line_id,
               -sum(m.quantity) - coalesce((select sum(m2.quantity) from public.stock_movements m2
                 join public.counter_sale_returns r on r.id = m2.source_id
                 where m2.source_type = 'counter_sale_return' and r.line_id = l.id and m2.lot_id = v_lot.id), 0) as q
        from public.stock_movements m
        join public.counter_sale_lines l on l.id = m.source_id
        join public.counter_sales s on s.id = l.sale_id
        join public.invoices i on i.id = s.invoice_id
        join public.counter_sale_handovers h on h.sale_id = s.id
        where m.source_type = 'counter_sale_line' and m.lot_id = v_lot.id
        group by i.invoice_number, i.buyer_name, i.buyer_phone, h.handed_over_at, l.id) x;
  perform private.write_audit(p_organization_id, v_lot.facility_id, 'pharmacy.batch_recall', 'inventory_item', v_lot.item_id,
    jsonb_build_object('batch', v_lot.batch_number, 'patients', jsonb_array_length(v_rows),
                       'counter_sales', jsonb_array_length(v_sales)));
  return jsonb_build_object('lot_id', v_lot.id, 'batch_number', v_lot.batch_number, 'expiry_date', v_lot.expiry_date,
    'item', private.inventory_item_json(v_lot.item_id), 'recipients', v_rows, 'counter_sales', v_sales);
end $$;

revoke execute on function private.usable_stock, private.counter_sale_state, private.counter_sale_json,
  private.lock_counter_sale from public;
revoke execute on function public.list_counter_sales, public.list_counter_bills, public.get_counter_bill,
  public.create_counter_sale, public.hand_over_counter_sale, public.cancel_counter_sale, public.return_counter_sale,
  public.list_adjustments, public.list_unpaid_invoices
  from public, anon;
grant execute on function public.list_counter_sales, public.list_counter_bills, public.get_counter_bill,
  public.create_counter_sale, public.hand_over_counter_sale, public.cancel_counter_sale, public.return_counter_sale,
  public.list_adjustments, public.list_unpaid_invoices
  to authenticated;
