-- Stock group 19: transfers (08.06), consumption (08.08), lab reagents (08.09), adjustments and wastage (08.12),
-- physical counts (08.13). Spec: docs/feature-specs/08.06-08.13-stock-transfers-consumption-adjustments-counts.md.
-- Needs human review (stock rules, approvals, trigger on lab results).

-- ---------------------------------------------------------------------------
-- Movements: new kinds and reasons; each movement can point to its source.
-- ---------------------------------------------------------------------------
alter table public.stock_movements drop constraint stock_movements_check;      -- (kind = 'in') = (quantity > 0)
alter table public.stock_movements drop constraint stock_movements_kind_check;
alter table public.stock_movements drop constraint stock_movements_reason_check;
alter table public.stock_movements
  add constraint stock_movements_kind_check check (kind in ('in', 'out', 'transfer', 'adjustment', 'count')),
  add constraint stock_movements_reason_check check (reason in ('receipt', 'department', 'care', 'supplier_return', 'other',
    'transfer', 'lab_test', 'expired', 'damaged', 'lost', 'correction', 'count')),
  add constraint stock_movements_sign_check check ((kind <> 'in' or quantity > 0) and (kind <> 'out' or quantity < 0)),
  add constraint stock_movements_kind_reason_check check (
    (kind = 'transfer') = (reason = 'transfer') and (kind = 'count') = (reason = 'count')
    and (kind <> 'adjustment' or reason in ('expired', 'damaged', 'lost', 'correction'))
    and (kind <> 'out' or reason in ('department', 'care', 'supplier_return', 'other', 'lab_test'))),
  add column source_type text check (source_type in ('lab_item', 'adjustment', 'count')),
  add column source_id uuid,
  add constraint stock_movements_source_check check ((source_type is null) = (source_id is null));
create index stock_movements_source on public.stock_movements (source_id) where source_id is not null;

-- Posts movements leaving a location, first to expire first (expired batches skipped unless a batch is chosen and
-- p_allow_expired); returns what could not be taken (0 when all of it). Callers hold the location-item lock.
create function private.take_stock(
  p_organization_id uuid, p_facility_id uuid, p_location_id uuid, p_item_id uuid, p_quantity numeric, p_lot_id uuid,
  p_kind text, p_reason text, p_department_id uuid, p_note text, p_group uuid, p_user uuid, p_source_type text,
  p_source_id uuid, p_allow_expired boolean default false
) returns numeric
language plpgsql set search_path = '' as $$
declare
  v_today date := (select (now() at time zone f.timezone)::date from public.facilities f where f.id = p_facility_id);
  v_left numeric(14, 3) := p_quantity;
  v_take numeric(14, 3);
  v_lot record;
begin
  for v_lot in
    select l.id, sum(m.quantity) as q
    from public.stock_lots l join public.stock_movements m on m.lot_id = l.id
    where m.location_id = p_location_id and m.item_id = p_item_id
      and (p_lot_id is null or l.id = p_lot_id)
      and (p_allow_expired or l.expiry_date is null or l.expiry_date >= v_today)
    group by l.id, l.expiry_date, l.created_at
    having sum(m.quantity) > 0
    order by l.expiry_date nulls last, l.created_at
  loop
    v_take := least(v_left, v_lot.q);
    insert into public.stock_movements (organization_id, facility_id, location_id, lot_id, item_id, kind, quantity, reason,
        department_id, note, group_id, created_by, source_type, source_id)
      values (p_organization_id, p_facility_id, p_location_id, v_lot.id, p_item_id, p_kind, -v_take, p_reason, p_department_id,
        p_note, p_group, p_user, p_source_type, p_source_id);
    v_left := v_left - v_take;
    exit when v_left = 0;
  end loop;
  return v_left;
end $$;

-- What one batch holds at one location.
create function private.lot_balance(p_location_id uuid, p_lot_id uuid) returns numeric
language sql stable set search_path = '' as $$
  select coalesce(sum(m.quantity), 0) from public.stock_movements m where m.location_id = p_location_id and m.lot_id = p_lot_id;
$$;

-- ---------------------------------------------------------------------------
-- 08.06: transfers between two locations of one site.
-- ---------------------------------------------------------------------------
create function public.transfer_stock(
  p_organization_id uuid, p_from_location_id uuid, p_to_location_id uuid, p_item_id uuid, p_quantity numeric, p_lot_id uuid,
  p_note text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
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
end $$;

-- ---------------------------------------------------------------------------
-- 08.09: reagents per lab test, used when a test's first result is saved.
-- ---------------------------------------------------------------------------
create table public.lab_test_reagents (
  organization_id uuid not null,
  test_id uuid not null,
  item_id uuid not null,
  quantity numeric(14, 3) not null check (quantity > 0),
  primary key (test_id, item_id),
  foreign key (organization_id, test_id) references public.lab_tests (organization_id, id),
  foreign key (organization_id, item_id) references public.inventory_items (organization_id, id)
);
create index lab_test_reagents_org on public.lab_test_reagents (organization_id);

-- What lab work needed and stock did not have: never an error, a list for the storekeeper.
create table public.stock_shortfalls (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  facility_id uuid not null,
  location_id uuid,
  item_id uuid not null,
  quantity numeric(14, 3) not null check (quantity > 0),
  source_type text not null check (source_type in ('lab_item')),
  source_id uuid not null,
  occurred_at timestamptz not null default now(),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, location_id) references public.stock_locations (organization_id, id),
  foreign key (organization_id, item_id) references public.inventory_items (organization_id, id)
);
create index stock_shortfalls_org_time on public.stock_shortfalls (organization_id, occurred_at desc);
create trigger stock_shortfalls_append_only before update or delete on public.stock_shortfalls
  for each row execute function private.forbid_change();

alter table public.lab_test_reagents enable row level security;
alter table public.stock_shortfalls enable row level security;
revoke all on public.lab_test_reagents, public.stock_shortfalls from anon, authenticated;

create function public.list_lab_test_reagents(p_organization_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_user();
  if not (app.has_permission(p_organization_id, 'lab.catalog.manage') or private.can_manage_stock_setup(p_organization_id)
          or app.has_permission(p_organization_id, 'stock.read')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  return jsonb_build_object(
    'can_edit', app.has_permission(p_organization_id, 'lab.catalog.manage')
                or app.has_permission(p_organization_id, 'procurement.manage'),
    'tests', coalesce((select jsonb_agg(jsonb_build_object('test_id', t.id, 'test_name', t.name, 'code', t.code,
        'reagents', coalesce((select jsonb_agg(jsonb_build_object('item_id', r.item_id, 'item_name', i.name, 'unit', i.unit,
            'quantity', r.quantity) order by lower(i.name))
          from public.lab_test_reagents r join public.inventory_items i on i.id = r.item_id where r.test_id = t.id), '[]'::jsonb))
        order by lower(t.name))
      from public.lab_tests t where t.organization_id = p_organization_id and t.archived_at is null), '[]'::jsonb),
    'shortfalls', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'occurred_at', s.occurred_at, 'timezone', f.timezone,
        'site_name', f.name, 'item_name', i.name, 'unit', i.unit, 'quantity', s.quantity, 'location_name', l.name,
        'test_name', (select it.test_name from public.lab_order_items it where it.id = s.source_id)) order by s.occurred_at desc)
      from (select * from public.stock_shortfalls s0 where s0.organization_id = p_organization_id
              and app.can_access_facility(p_organization_id, s0.facility_id)
              and s0.occurred_at > now() - interval '31 days' order by s0.occurred_at desc limit 200) s
      join public.facilities f on f.id = s.facility_id join public.inventory_items i on i.id = s.item_id
      left join public.stock_locations l on l.id = s.location_id), '[]'::jsonb));
end $$;

create function public.set_lab_test_reagents(p_organization_id uuid, p_test_id uuid, p_reagents jsonb, p_idempotency_key text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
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
                   and i.id = (v_r ->> 'item_id')::uuid and not i.archived) then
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
end $$;

-- The first result of a test uses its reagents, from the site's laboratory location. Never raises: lab work goes on.
create function private.consume_lab_reagents() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_facility uuid;
  v_location uuid;
  v_user uuid := auth.uid();
  v_r record;
  v_left numeric;
  v_group uuid;
begin
  if not (old.result_version = 0 and new.result_version > 0) or v_user is null then return new; end if;
  if exists (select 1 from public.stock_movements m where m.source_type = 'lab_item' and m.source_id = new.id)
     or exists (select 1 from public.stock_shortfalls s where s.source_type = 'lab_item' and s.source_id = new.id) then
    return new;
  end if;
  select o.facility_id into v_facility from public.lab_orders o where o.id = new.order_id;
  select l.id into v_location from public.stock_locations l
    where l.facility_id = v_facility and l.kind = 'laboratory' and not l.archived order by l.created_at limit 1;
  for v_r in select r.item_id, r.quantity from public.lab_test_reagents r where r.test_id = new.test_id order by r.item_id loop
    v_left := v_r.quantity;
    if v_location is not null then
      perform private.lock_location_item(v_location, v_r.item_id);
      v_group := gen_random_uuid();
      v_left := private.take_stock(new.organization_id, v_facility, v_location, v_r.item_id, v_r.quantity, null, 'out', 'lab_test',
        null, null, v_group, v_user, 'lab_item', new.id);
    end if;
    if v_left > 0 then
      insert into public.stock_shortfalls (organization_id, facility_id, location_id, item_id, quantity, source_type, source_id)
        values (new.organization_id, v_facility, v_location, v_r.item_id, v_left, 'lab_item', new.id);
    end if;
  end loop;
  return new;
end $$;
create trigger lab_order_items_consume_reagents after update of result_version on public.lab_order_items
  for each row execute function private.consume_lab_reagents();

-- ---------------------------------------------------------------------------
-- 08.12: adjustments and wastage, approved by someone else.
-- ---------------------------------------------------------------------------
create table public.stock_adjustments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  facility_id uuid not null,
  location_id uuid not null,
  lot_id uuid not null,
  item_id uuid not null,
  quantity numeric(14, 3) not null check (quantity <> 0),
  reason text not null check (reason in ('expired', 'damaged', 'lost', 'correction')),
  note text not null check (char_length(note) between 3 and 300),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'cancelled')),
  requested_by uuid not null references public.profiles (id),
  requested_at timestamptz not null default now(),
  decided_by uuid references public.profiles (id),
  decided_at timestamptz,
  decision_note text check (char_length(decision_note) <= 300),
  row_version integer not null default 1,
  unique (organization_id, id),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, location_id) references public.stock_locations (organization_id, id),
  foreign key (organization_id, lot_id) references public.stock_lots (organization_id, id),
  foreign key (organization_id, item_id) references public.inventory_items (organization_id, id),
  check (reason = 'correction' or quantity < 0)
);
create index stock_adjustments_org_time on public.stock_adjustments (organization_id, requested_at desc);

-- ---------------------------------------------------------------------------
-- 08.13: counts of one location.
-- ---------------------------------------------------------------------------
create table public.stock_counts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  facility_id uuid not null,
  location_id uuid not null,
  status text not null default 'open' check (status in ('open', 'submitted', 'approved', 'rejected', 'cancelled')),
  note text check (char_length(note) <= 300),
  started_by uuid not null references public.profiles (id),
  started_at timestamptz not null default now(),
  submitted_by uuid references public.profiles (id),
  submitted_at timestamptz,
  decided_by uuid references public.profiles (id),
  decided_at timestamptz,
  decision_note text check (char_length(decision_note) <= 300),
  row_version integer not null default 1,
  unique (organization_id, id),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, location_id) references public.stock_locations (organization_id, id)
);
create unique index stock_counts_one_active on public.stock_counts (location_id) where status in ('open', 'submitted');
create index stock_counts_org_time on public.stock_counts (organization_id, started_at desc);

create table public.stock_count_lines (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  count_id uuid not null,
  lot_id uuid not null,
  item_id uuid not null,
  expected numeric(14, 3) not null,
  counted numeric(14, 3) check (counted >= 0),
  unique (count_id, lot_id),
  foreign key (organization_id, count_id) references public.stock_counts (organization_id, id),
  foreign key (organization_id, lot_id) references public.stock_lots (organization_id, id),
  foreign key (organization_id, item_id) references public.inventory_items (organization_id, id)
);

alter table public.stock_adjustments enable row level security;
alter table public.stock_counts enable row level security;
alter table public.stock_count_lines enable row level security;
revoke all on public.stock_adjustments, public.stock_counts, public.stock_count_lines from anon, authenticated;

-- Decided requests and counts never change again.
create function private.protect_stock_decision() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' or old.status in ('approved', 'rejected', 'cancelled') then
    raise exception 'IMMUTABLE_RECORD';
  end if;
  return new;
end $$;
create trigger stock_adjustments_protect before update or delete on public.stock_adjustments
  for each row execute function private.protect_stock_decision();
create trigger stock_counts_protect before update or delete on public.stock_counts
  for each row execute function private.protect_stock_decision();
create function private.protect_count_line() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' or (select c.status from public.stock_counts c where c.id = old.count_id) <> 'open' then
    raise exception 'IMMUTABLE_RECORD';
  end if;
  return new;
end $$;
create trigger stock_count_lines_protect before update or delete on public.stock_count_lines
  for each row execute function private.protect_count_line();

create function private.stock_adjustment_json(p_id uuid) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_a public.stock_adjustments;
  v_user uuid := auth.uid();
begin
  select * into v_a from public.stock_adjustments a where a.id = p_id;
  return (select jsonb_build_object('id', v_a.id, 'facility_id', v_a.facility_id, 'site_name', f.name, 'timezone', f.timezone,
    'location_id', v_a.location_id, 'location_name', l.name, 'lot_id', v_a.lot_id, 'batch_number', t.batch_number,
    'expiry_date', t.expiry_date, 'item_id', v_a.item_id, 'item_name', i.name, 'unit', i.unit, 'quantity', v_a.quantity,
    'reason', v_a.reason, 'note', v_a.note, 'status', v_a.status, 'mine', v_a.requested_by = v_user,
    'requested_by_name', (select p.full_name from public.profiles p where p.id = v_a.requested_by), 'requested_at', v_a.requested_at,
    'decided_by_name', (select p.full_name from public.profiles p where p.id = v_a.decided_by), 'decided_at', v_a.decided_at,
    'decision_note', v_a.decision_note, 'row_version', v_a.row_version,
    'held', private.lot_balance(v_a.location_id, v_a.lot_id),
    'can_decide', v_a.status = 'pending' and v_a.requested_by <> v_user
                  and app.has_permission(v_a.organization_id, 'stock.adjust.approve')
                  and app.can_access_facility(v_a.organization_id, v_a.facility_id),
    'can_cancel', v_a.status = 'pending' and v_a.requested_by = v_user)
    from public.facilities f, public.stock_locations l, public.stock_lots t, public.inventory_items i
    where f.id = v_a.facility_id and l.id = v_a.location_id and t.id = v_a.lot_id and i.id = v_a.item_id);
end $$;

create function public.request_stock_adjustment(
  p_organization_id uuid, p_location_id uuid, p_lot_id uuid, p_quantity numeric, p_reason text, p_note text,
  p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'location', p_location_id, 'lot', p_lot_id,
                       'quantity', p_quantity, 'reason', p_reason, 'note', p_note);
  v_existing jsonb;
  v_note text := btrim(coalesce(p_note, ''));
  v_lot public.stock_lots;
  v_facility uuid;
  v_id uuid;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('request_stock_adjustment', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'stock.adjust.request');
  select l.facility_id into v_facility from public.stock_locations l where l.organization_id = p_organization_id and l.id = p_location_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_facility);
  select * into v_lot from public.stock_lots t where t.organization_id = p_organization_id and t.id = p_lot_id
    and t.facility_id = v_facility;
  if not found then raise exception 'NOT_FOUND'; end if;
  if p_reason is null or p_reason not in ('expired', 'damaged', 'lost', 'correction') then raise exception 'INVALID_REQUEST'; end if;
  if p_quantity is null or p_quantity = 0 then raise exception 'INVALID_QUANTITY'; end if;
  perform private.check_quantity(abs(p_quantity));
  if p_reason <> 'correction' and p_quantity > 0 then raise exception 'INVALID_QUANTITY'; end if;
  if char_length(v_note) not between 3 and 300 then raise exception 'REASON_REQUIRED'; end if;
  if p_quantity < 0 and private.lot_balance(p_location_id, p_lot_id) < -p_quantity then raise exception 'INSUFFICIENT_STOCK'; end if;
  insert into public.stock_adjustments (organization_id, facility_id, location_id, lot_id, item_id, quantity, reason, note,
      requested_by)
    values (p_organization_id, v_facility, p_location_id, p_lot_id, v_lot.item_id, p_quantity, p_reason, v_note, v_user)
    returning id into v_id;
  perform private.write_audit(p_organization_id, v_facility, 'stock_adjustment.request', 'stock_adjustment', v_id,
    jsonb_build_object('item_id', v_lot.item_id, 'quantity', p_quantity, 'reason', p_reason));
  v_response := private.stock_adjustment_json(v_id);
  perform private.idempotency_store('request_stock_adjustment', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create function public.decide_stock_adjustment(
  p_organization_id uuid, p_adjustment_id uuid, p_row_version integer, p_approve boolean, p_note text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'adjustment', p_adjustment_id, 'version', p_row_version,
                       'approve', p_approve, 'note', p_note);
  v_existing jsonb;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_a public.stock_adjustments;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('decide_stock_adjustment', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'stock.adjust.approve');
  select * into v_a from public.stock_adjustments a where a.organization_id = p_organization_id and a.id = p_adjustment_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_a.facility_id);
  if v_a.status <> 'pending' then raise exception 'INVALID_TRANSITION'; end if;
  if v_a.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_a.requested_by = v_user then raise exception 'SELF_APPROVAL'; end if;
  if not p_approve and char_length(coalesce(v_note, '')) < 3 then raise exception 'REASON_REQUIRED'; end if;
  if char_length(coalesce(v_note, '')) > 300 then raise exception 'INVALID_REQUEST'; end if;
  if p_approve then
    perform private.lock_location_item(v_a.location_id, v_a.item_id);
    if v_a.quantity < 0 and private.lot_balance(v_a.location_id, v_a.lot_id) < -v_a.quantity then
      raise exception 'INSUFFICIENT_STOCK';
    end if;
    insert into public.stock_movements (organization_id, facility_id, location_id, lot_id, item_id, kind, quantity, reason, note,
        group_id, created_by, source_type, source_id)
      values (v_a.organization_id, v_a.facility_id, v_a.location_id, v_a.lot_id, v_a.item_id, 'adjustment', v_a.quantity, v_a.reason,
        v_a.note, gen_random_uuid(), v_user, 'adjustment', v_a.id);
  end if;
  update public.stock_adjustments a set status = case when p_approve then 'approved' else 'rejected' end, decided_by = v_user,
      decided_at = now(), decision_note = v_note, row_version = a.row_version + 1
    where a.id = v_a.id;
  perform private.write_audit(p_organization_id, v_a.facility_id,
    case when p_approve then 'stock_adjustment.approve' else 'stock_adjustment.reject' end, 'stock_adjustment', v_a.id,
    jsonb_build_object('item_id', v_a.item_id, 'quantity', v_a.quantity, 'reason', v_a.reason));
  v_response := private.stock_adjustment_json(v_a.id);
  perform private.idempotency_store('decide_stock_adjustment', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create function public.cancel_stock_adjustment(p_organization_id uuid, p_adjustment_id uuid, p_row_version integer,
  p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'adjustment', p_adjustment_id, 'version', p_row_version);
  v_existing jsonb;
  v_a public.stock_adjustments;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('cancel_stock_adjustment', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  select * into v_a from public.stock_adjustments a where a.organization_id = p_organization_id and a.id = p_adjustment_id for update;
  if not found or v_a.requested_by <> v_user then raise exception 'NOT_FOUND'; end if;
  if v_a.status <> 'pending' then raise exception 'INVALID_TRANSITION'; end if;
  if v_a.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  update public.stock_adjustments a set status = 'cancelled', row_version = a.row_version + 1 where a.id = v_a.id;
  perform private.write_audit(p_organization_id, v_a.facility_id, 'stock_adjustment.cancel', 'stock_adjustment', v_a.id,
    jsonb_build_object('item_id', v_a.item_id, 'quantity', v_a.quantity));
  v_response := private.stock_adjustment_json(v_a.id);
  perform private.idempotency_store('cancel_stock_adjustment', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Pending ones whatever their date, decided ones of the period.
create function public.list_stock_adjustments(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_user();
  if not (app.has_permission(p_organization_id, 'stock.adjust.request') or app.has_permission(p_organization_id, 'stock.adjust.approve')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then raise exception 'INVALID_DATES'; end if;
  return jsonb_build_object('adjustments', coalesce((select jsonb_agg(private.stock_adjustment_json(x.id) order by x.requested_at desc)
    from (select a.id, a.requested_at from public.stock_adjustments a join public.facilities f on f.id = a.facility_id
          where a.organization_id = p_organization_id and (p_facility_id is null or a.facility_id = p_facility_id)
            and app.can_access_facility(p_organization_id, a.facility_id)
            and (a.status = 'pending' or (a.requested_at at time zone f.timezone)::date between p_from and p_to)
          order by a.requested_at desc limit 500) x), '[]'::jsonb));
end $$;

-- Counts ------------------------------------------------------------------------------------------------------------
create function private.stock_count_json(p_id uuid) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v_c public.stock_counts;
  v_user uuid := auth.uid();
begin
  select * into v_c from public.stock_counts c where c.id = p_id;
  return (select jsonb_build_object('id', v_c.id, 'facility_id', v_c.facility_id, 'site_name', f.name, 'timezone', f.timezone,
    'location_id', v_c.location_id, 'location_name', l.name, 'status', v_c.status, 'note', v_c.note,
    'started_by_name', (select p.full_name from public.profiles p where p.id = v_c.started_by), 'started_at', v_c.started_at,
    'submitted_by_name', (select p.full_name from public.profiles p where p.id = v_c.submitted_by), 'submitted_at', v_c.submitted_at,
    'decided_by_name', (select p.full_name from public.profiles p where p.id = v_c.decided_by), 'decided_at', v_c.decided_at,
    'decision_note', v_c.decision_note, 'row_version', v_c.row_version,
    'lines', coalesce((select jsonb_agg(jsonb_build_object('id', n.id, 'lot_id', n.lot_id, 'item_id', n.item_id, 'item_name', i.name,
        'unit', i.unit, 'batch_number', t.batch_number, 'expiry_date', t.expiry_date, 'expected', n.expected, 'counted', n.counted,
        'difference', n.counted - n.expected) order by lower(i.name), t.expiry_date nulls last)
      from public.stock_count_lines n join public.inventory_items i on i.id = n.item_id join public.stock_lots t on t.id = n.lot_id
      where n.count_id = v_c.id), '[]'::jsonb),
    'can_enter', v_c.status = 'open' and app.has_permission(v_c.organization_id, 'stock.adjust.request'),
    'can_decide', v_c.status = 'submitted' and v_c.submitted_by <> v_user
                  and app.has_permission(v_c.organization_id, 'stock.adjust.approve'),
    'can_cancel', v_c.status = 'open' and v_c.started_by = v_user)
    from public.facilities f, public.stock_locations l where f.id = v_c.facility_id and l.id = v_c.location_id);
end $$;

create function private.require_count(p_organization_id uuid, p_count_id uuid, p_row_version integer) returns public.stock_counts
language plpgsql set search_path = '' as $$
declare
  v_c public.stock_counts;
begin
  select * into v_c from public.stock_counts c where c.organization_id = p_organization_id and c.id = p_count_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_c.facility_id);
  if v_c.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  return v_c;
end $$;

create function public.start_stock_count(p_organization_id uuid, p_location_id uuid, p_note text, p_idempotency_key text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'location', p_location_id, 'note', p_note);
  v_existing jsonb;
  v_facility uuid;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_id uuid;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('start_stock_count', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'stock.adjust.request');
  select l.facility_id into v_facility from public.stock_locations l
    where l.organization_id = p_organization_id and l.id = p_location_id and not l.archived;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_facility);
  if char_length(coalesce(v_note, '')) > 300 then raise exception 'INVALID_REQUEST'; end if;
  if exists (select 1 from public.stock_counts c where c.location_id = p_location_id and c.status in ('open', 'submitted')) then
    raise exception 'COUNT_IN_PROGRESS';
  end if;
  insert into public.stock_counts (organization_id, facility_id, location_id, note, started_by)
    values (p_organization_id, v_facility, p_location_id, v_note, v_user) returning id into v_id;
  insert into public.stock_count_lines (organization_id, count_id, lot_id, item_id, expected)
    select p_organization_id, v_id, m.lot_id, m.item_id, sum(m.quantity)
    from public.stock_movements m where m.location_id = p_location_id
    group by m.lot_id, m.item_id having sum(m.quantity) <> 0;
  perform private.write_audit(p_organization_id, v_facility, 'stock_count.start', 'stock_count', v_id,
    jsonb_build_object('location_id', p_location_id));
  v_response := private.stock_count_json(v_id);
  perform private.idempotency_store('start_stock_count', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create function public.save_stock_count(p_organization_id uuid, p_count_id uuid, p_row_version integer, p_lines jsonb,
  p_submit boolean, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'count', p_count_id, 'version', p_row_version,
                       'lines', p_lines, 'submit', p_submit);
  v_existing jsonb;
  v_c public.stock_counts;
  v_l jsonb;
  v_q numeric;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('save_stock_count', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'stock.adjust.request');
  v_c := private.require_count(p_organization_id, p_count_id, p_row_version);
  if v_c.status <> 'open' then raise exception 'INVALID_TRANSITION'; end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' then raise exception 'INVALID_REQUEST'; end if;
  for v_l in select * from jsonb_array_elements(p_lines) loop
    if v_l -> 'counted' is null or jsonb_typeof(v_l -> 'counted') = 'null' then
      v_q := null;
    else
      begin
        v_q := (v_l ->> 'counted')::numeric;
      exception when others then
        raise exception 'INVALID_QUANTITY';
      end;
      if v_q < 0 or v_q >= 1000000000 or v_q <> round(v_q, 3) then raise exception 'INVALID_QUANTITY'; end if;
    end if;
    update public.stock_count_lines n set counted = v_q where n.count_id = v_c.id and n.id = (v_l ->> 'line_id')::uuid;
    if not found then raise exception 'NOT_FOUND'; end if;
  end loop;
  if coalesce(p_submit, false) then
    if exists (select 1 from public.stock_count_lines n where n.count_id = v_c.id and n.counted is null) then
      raise exception 'COUNT_INCOMPLETE';
    end if;
    -- The expected quantity is what the ledger says when the count is handed in.
    perform private.lock_location_item(v_c.location_id, x.item_id)
      from (select distinct n.item_id from public.stock_count_lines n where n.count_id = v_c.id order by n.item_id) x;
    -- Lines are frozen once submitted, so the expected quantities are set while the count is still open.
    update public.stock_count_lines n set expected = private.lot_balance(v_c.location_id, n.lot_id) where n.count_id = v_c.id;
    update public.stock_counts c set status = 'submitted', submitted_by = v_user, submitted_at = now(),
        row_version = c.row_version + 1
      where c.id = v_c.id;
    perform private.write_audit(p_organization_id, v_c.facility_id, 'stock_count.submit', 'stock_count', v_c.id,
      jsonb_build_object('lines', (select count(*) from public.stock_count_lines n where n.count_id = v_c.id),
        'differences', (select count(*) from public.stock_count_lines n where n.count_id = v_c.id and n.counted <> n.expected)));
  else
    update public.stock_counts c set row_version = c.row_version + 1 where c.id = v_c.id;
  end if;
  v_response := private.stock_count_json(v_c.id);
  perform private.idempotency_store('save_stock_count', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create function public.decide_stock_count(p_organization_id uuid, p_count_id uuid, p_row_version integer, p_approve boolean,
  p_note text, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'count', p_count_id, 'version', p_row_version,
                       'approve', p_approve, 'note', p_note);
  v_existing jsonb;
  v_c public.stock_counts;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_n record;
  v_group uuid := gen_random_uuid();
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('decide_stock_count', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'stock.adjust.approve');
  v_c := private.require_count(p_organization_id, p_count_id, p_row_version);
  if v_c.status <> 'submitted' then raise exception 'INVALID_TRANSITION'; end if;
  if v_c.submitted_by = v_user then raise exception 'SELF_APPROVAL'; end if;
  if not p_approve and char_length(coalesce(v_note, '')) < 3 then raise exception 'REASON_REQUIRED'; end if;
  if char_length(coalesce(v_note, '')) > 300 then raise exception 'INVALID_REQUEST'; end if;
  if p_approve then
    perform private.lock_location_item(v_c.location_id, x.item_id)
      from (select distinct n.item_id from public.stock_count_lines n where n.count_id = v_c.id order by n.item_id) x;
    for v_n in select n.* from public.stock_count_lines n where n.count_id = v_c.id and n.counted <> n.expected loop
      -- Stock that left since the count was handed in could take the batch below zero: count again.
      if private.lot_balance(v_c.location_id, v_n.lot_id) + (v_n.counted - v_n.expected) < 0 then
        raise exception 'COUNT_OUTDATED';
      end if;
      insert into public.stock_movements (organization_id, facility_id, location_id, lot_id, item_id, kind, quantity, reason,
          group_id, created_by, source_type, source_id)
        values (v_c.organization_id, v_c.facility_id, v_c.location_id, v_n.lot_id, v_n.item_id, 'count', v_n.counted - v_n.expected,
          'count', v_group, v_user, 'count', v_c.id);
    end loop;
  end if;
  update public.stock_counts c set status = case when p_approve then 'approved' else 'rejected' end, decided_by = v_user,
      decided_at = now(), decision_note = v_note, row_version = c.row_version + 1
    where c.id = v_c.id;
  perform private.write_audit(p_organization_id, v_c.facility_id,
    case when p_approve then 'stock_count.approve' else 'stock_count.reject' end, 'stock_count', v_c.id,
    jsonb_build_object('differences', (select count(*) from public.stock_count_lines n where n.count_id = v_c.id
                                       and n.counted <> n.expected)));
  v_response := private.stock_count_json(v_c.id);
  perform private.idempotency_store('decide_stock_count', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create function public.cancel_stock_count(p_organization_id uuid, p_count_id uuid, p_row_version integer, p_idempotency_key text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'count', p_count_id, 'version', p_row_version);
  v_existing jsonb;
  v_c public.stock_counts;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('cancel_stock_count', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  v_c := private.require_count(p_organization_id, p_count_id, p_row_version);
  if v_c.started_by <> v_user then raise exception 'NOT_FOUND'; end if;
  if v_c.status <> 'open' then raise exception 'INVALID_TRANSITION'; end if;
  update public.stock_counts c set status = 'cancelled', row_version = c.row_version + 1 where c.id = v_c.id;
  perform private.write_audit(p_organization_id, v_c.facility_id, 'stock_count.cancel', 'stock_count', v_c.id, '{}'::jsonb);
  v_response := private.stock_count_json(v_c.id);
  perform private.idempotency_store('cancel_stock_count', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

create function public.list_stock_counts(p_organization_id uuid, p_from date, p_to date) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform private.require_user();
  if not (app.has_permission(p_organization_id, 'stock.adjust.request') or app.has_permission(p_organization_id, 'stock.adjust.approve')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then raise exception 'INVALID_DATES'; end if;
  return jsonb_build_object('counts', coalesce((select jsonb_agg(private.stock_count_json(x.id) order by x.started_at desc)
    from (select c.id, c.started_at from public.stock_counts c join public.facilities f on f.id = c.facility_id
          where c.organization_id = p_organization_id and app.can_access_facility(p_organization_id, c.facility_id)
            and (c.status in ('open', 'submitted') or (c.started_at at time zone f.timezone)::date between p_from and p_to)
          order by c.started_at desc limit 200) x), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------------
-- 08.08: what left stock in a period, per item and reason, and per department.
-- ---------------------------------------------------------------------------
create function public.stock_consumption(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date) returns jsonb
language plpgsql security definer set search_path = '' as $$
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
      join public.inventory_items i on i.id = x.item_id join public.stock_categories c on c.id = i.category_id), '[]'::jsonb),
    'departments', coalesce((select jsonb_agg(jsonb_build_object('department_name', d.name, 'item_name', i.name, 'unit', i.unit,
        'quantity', x.q) order by lower(d.name), lower(i.name))
      from (select m.department_id, m.item_id, -sum(m.quantity) as q
            from public.stock_movements m join public.facilities f on f.id = m.facility_id
            where m.organization_id = p_organization_id and (p_facility_id is null or m.facility_id = p_facility_id)
              and app.can_access_facility(p_organization_id, m.facility_id)
              and (m.occurred_at at time zone f.timezone)::date between p_from and p_to
              and m.kind = 'out' and m.department_id is not null
            group by m.department_id, m.item_id) x
      join public.departments d on d.id = x.department_id join public.inventory_items i on i.id = x.item_id), '[]'::jsonb));
end $$;

revoke execute on function public.transfer_stock, public.list_lab_test_reagents, public.set_lab_test_reagents,
  public.request_stock_adjustment, public.decide_stock_adjustment, public.cancel_stock_adjustment, public.list_stock_adjustments,
  public.start_stock_count, public.save_stock_count, public.decide_stock_count, public.cancel_stock_count, public.list_stock_counts,
  public.stock_consumption from public, anon;
grant execute on function public.transfer_stock, public.list_lab_test_reagents, public.set_lab_test_reagents,
  public.request_stock_adjustment, public.decide_stock_adjustment, public.cancel_stock_adjustment, public.list_stock_adjustments,
  public.start_stock_count, public.save_stock_count, public.decide_stock_count, public.cancel_stock_count, public.list_stock_counts,
  public.stock_consumption to authenticated;
revoke execute on function private.take_stock, private.lot_balance, private.consume_lab_reagents, private.protect_stock_decision,
  private.protect_count_line, private.stock_adjustment_json, private.stock_count_json, private.require_count from public;
