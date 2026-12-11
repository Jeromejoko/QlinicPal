-- 11.01 Pharmacy: dispensing against a prescription (partial, not available, declined), patient returns, batch recall,
-- and a selling price for medicines. Spec: docs/feature-specs/11.01-pharmacy-dispensing.md.
-- Needs human review: stock, clinical and billing logic, a new permission, new tables (RLS default deny).
--
-- A prescription stays the medicines of a signed consultation note (05.09). The pharmacy gives out against its latest
-- signed version, line by line: each time it records, per prescribed line, what was given (stock item, quantity, the
-- batches taken first-to-expire-first) or why not. Given medicine leaves the pharmacy's stock ("used for care", linked to
-- the line) and, when the stock item has a price, is added to the visit's draft bill. Nothing waits for payment
-- (emergency care is never blocked). A patient may bring medicine back: it goes back on the shelf into the batches it came
-- from, or is thrown away; a draft bill is reduced, an issued bill shows the refund due (the cashier refunds as usual).
-- Every dispensing, return and batch recall is in the audit log, with counts and amounts only (no medicine names).

-- ---------------------------------------------------------------------------
-- 1. Who gives out medicine: the pharmacy keeper (inventory officer) and nurses.
-- ---------------------------------------------------------------------------
insert into public.permissions (key, category) values ('pharmacy.dispense', 'inventory');
insert into public.role_permissions (role_id, permission_key)
  select r.id, 'pharmacy.dispense' from public.roles r
  where r.key in ('inventory_officer', 'nurse') and r.organization_id is null;

-- ---------------------------------------------------------------------------
-- 2. A medicine's selling price: a stock item may point at a service of the billing catalogue (as lab tests do).
--    A bill line may now hold up to 10 000 units (120 tablets); people still add at most 100 by hand.
-- ---------------------------------------------------------------------------
alter table public.inventory_items add column service_id uuid,
  add constraint inventory_items_service_fk foreign key (organization_id, service_id)
    references public.services (organization_id, id);

alter table public.invoice_items drop constraint invoice_items_quantity_check,
  add constraint invoice_items_quantity_check check (quantity between 1 and 10000);

create or replace function private.inventory_item_json(p_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', i.id, 'name', i.name, 'code', i.code, 'unit', i.unit, 'category_id', i.category_id,
    'category_name', c.name, 'tracks_batches', i.tracks_batches, 'min_level', i.min_level, 'archived', i.archived,
    'row_version', i.row_version, 'service_id', i.service_id, 'service_name', s.name,
    'price_minor', (select p.amount_minor from public.service_prices p where p.service_id = s.id and p.valid_from <= now()
                    order by p.valid_from desc, p.id limit 1),
    'currency', (select p.currency from public.service_prices p where p.service_id = s.id and p.valid_from <= now()
                 order by p.valid_from desc, p.id limit 1))
  from public.inventory_items i join public.stock_categories c on c.id = i.category_id
  left join public.services s on s.id = i.service_id
  where i.id = p_id;
$$;

-- ---------------------------------------------------------------------------
-- 3. Stock movements: medicine brought back by a patient goes back on the shelf as a "return".
-- ---------------------------------------------------------------------------
alter table public.stock_movements drop constraint stock_movements_kind_check,
  drop constraint stock_movements_reason_check, drop constraint stock_movements_kind_reason_check,
  drop constraint stock_movements_sign_check, drop constraint stock_movements_source_type_check;
alter table public.stock_movements
  add constraint stock_movements_kind_check check (kind in ('in', 'out', 'transfer', 'adjustment', 'count', 'return')),
  add constraint stock_movements_reason_check check (reason in ('receipt', 'department', 'care', 'supplier_return', 'other',
    'transfer', 'lab_test', 'expired', 'damaged', 'lost', 'correction', 'count', 'patient_return')),
  add constraint stock_movements_sign_check check ((kind <> 'in' or quantity > 0) and (kind <> 'out' or quantity < 0)
    and (kind <> 'return' or quantity > 0)),
  add constraint stock_movements_kind_reason_check check (
    (kind = 'transfer') = (reason = 'transfer') and (kind = 'count') = (reason = 'count')
    and (kind = 'return') = (reason = 'patient_return')
    and (kind <> 'adjustment' or reason in ('expired', 'damaged', 'lost', 'correction'))
    and (kind <> 'out' or reason in ('department', 'care', 'supplier_return', 'other', 'lab_test'))),
  add constraint stock_movements_source_type_check
    check (source_type in ('lab_item', 'adjustment', 'count', 'goods_receipt', 'dispensation_line', 'dispensation_return'));

-- ---------------------------------------------------------------------------
-- 4. Tables. All three are append-only: a mistake is corrected by a return, never by changing a row.
-- ---------------------------------------------------------------------------
-- One visit to the pharmacy counter for one prescription (signed consultation note, at the version read).
create table public.dispensations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  facility_id uuid not null,
  location_id uuid not null,
  patient_id uuid not null,
  visit_id uuid not null,
  note_id uuid not null,
  note_version integer not null check (note_version > 0),
  note text check (char_length(note) between 1 and 300),
  dispensed_by uuid not null references public.profiles (id),
  dispensed_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, location_id) references public.stock_locations (organization_id, id),
  foreign key (organization_id, patient_id) references public.patients (organization_id, id),
  foreign key (organization_id, visit_id) references public.visits (organization_id, id),
  foreign key (organization_id, note_id) references public.clinical_notes (organization_id, id)
);
create index dispensations_note on public.dispensations (note_id, dispensed_at);
create index dispensations_site_time on public.dispensations (organization_id, facility_id, dispensed_at desc);

-- What was decided for one prescribed line: given in full, given in part (more later), not available, or declined.
create table public.dispensation_lines (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  dispensation_id uuid not null,
  line_index integer not null check (line_index between 0 and 19),
  -- The prescribed medicine as written, copied for the history (the note may be amended later).
  medicine text not null check (char_length(medicine) between 1 and 200),
  outcome text not null check (outcome in ('full', 'partial', 'unavailable', 'declined')),
  item_id uuid,
  quantity numeric(14, 3) check (quantity > 0),
  unit_price_minor bigint check (unit_price_minor >= 0),
  currency char(3),
  invoice_id uuid,
  invoice_item_id uuid,
  unique (organization_id, id),
  unique (dispensation_id, line_index),
  foreign key (organization_id, dispensation_id) references public.dispensations (organization_id, id),
  foreign key (organization_id, item_id) references public.inventory_items (organization_id, id),
  foreign key (organization_id, invoice_id) references public.invoices (organization_id, id),
  check ((outcome in ('full', 'partial')) = (item_id is not null)),
  check ((item_id is null) = (quantity is null)),
  check ((unit_price_minor is null) = (currency is null)),
  check ((invoice_id is null) = (invoice_item_id is null)),
  check (invoice_id is null or unit_price_minor is not null)
);
create index dispensation_lines_dispensation on public.dispensation_lines (dispensation_id);

-- Medicine brought back by the patient.
create table public.dispensation_returns (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  facility_id uuid not null,
  line_id uuid not null,
  quantity numeric(14, 3) not null check (quantity > 0),
  restocked boolean not null,
  reason text not null check (char_length(reason) between 3 and 300),
  -- Taken off a draft bill, or owed back to the patient on an issued bill (refunded by the cashier as usual).
  credited_minor bigint not null default 0 check (credited_minor >= 0),
  refund_due_minor bigint not null default 0 check (refund_due_minor >= 0),
  returned_by uuid not null references public.profiles (id),
  returned_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, line_id) references public.dispensation_lines (organization_id, id)
);
create index dispensation_returns_line on public.dispensation_returns (line_id);

create trigger dispensations_append_only before update or delete on public.dispensations
  for each row execute function private.forbid_change();
create trigger dispensation_lines_append_only before update or delete on public.dispensation_lines
  for each row execute function private.forbid_change();
create trigger dispensation_returns_append_only before update or delete on public.dispensation_returns
  for each row execute function private.forbid_change();

alter table public.dispensations enable row level security;
alter table public.dispensation_lines enable row level security;
alter table public.dispensation_returns enable row level security;
-- No browser access: everything goes through the commands below.
revoke all on public.dispensations, public.dispensation_lines, public.dispensation_returns from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Helpers
-- ---------------------------------------------------------------------------
-- Where a prescribed line stands: the latest decision wins (full → done; partial → partial; not available or
-- declined → closed); no decision yet → open.
create function private.rx_line_state(p_note_id uuid, p_index integer) returns text
language sql stable set search_path = '' as $$
  select coalesce((select case l.outcome when 'full' then 'done' when 'partial' then 'partial' else 'closed' end
                   from public.dispensation_lines l join public.dispensations d on d.id = l.dispensation_id
                   where d.note_id = p_note_id and l.line_index = p_index
                   order by d.dispensed_at desc, l.id desc limit 1), 'open');
$$;

-- What was given for one prescribed line, with batches, returns and the bill.
create function private.rx_line_given(p_note_id uuid, p_index integer) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'line_id', l.id, 'dispensation_id', d.id, 'outcome', l.outcome, 'medicine', l.medicine,
      'item_id', l.item_id, 'item_name', i.name, 'unit', i.unit, 'quantity', l.quantity,
      'returned', (select coalesce(sum(r.quantity), 0) from public.dispensation_returns r where r.line_id = l.id),
      'unit_price_minor', l.unit_price_minor, 'currency', l.currency,
      'invoice_id', l.invoice_id, 'invoice_status', inv.status,
      'location_name', loc.name, 'dispensed_at', d.dispensed_at,
      'dispensed_by_name', (select pr.full_name from public.profiles pr where pr.id = d.dispensed_by),
      'batches', (select coalesce(jsonb_agg(jsonb_build_object('lot_id', m.lot_id, 'batch_number', lt.batch_number,
                    'expiry_date', lt.expiry_date, 'quantity', -m.quantity) order by lt.expiry_date nulls last), '[]'::jsonb)
                  from public.stock_movements m join public.stock_lots lt on lt.id = m.lot_id
                  where m.source_type = 'dispensation_line' and m.source_id = l.id))
    order by d.dispensed_at, l.id), '[]'::jsonb)
  from public.dispensation_lines l
  join public.dispensations d on d.id = l.dispensation_id
  join public.stock_locations loc on loc.id = d.location_id
  left join public.inventory_items i on i.id = l.item_id
  left join public.invoices inv on inv.id = l.invoice_id
  where d.note_id = p_note_id and l.line_index = p_index;
$$;

-- One prescription as the pharmacy sees it: the patient's name, number, sex and age (as the lab), the prescriber, and
-- the medicines of the latest signed version with where each stands. No diagnosis or other part of the note.
create function private.rx_dispensing_json(p_note_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  with base as (
    select n.id, n.visit_id, n.patient_id, n.facility_id, v.version, v.signed_at, v.signed_by,
           coalesce(v.content -> 'prescriptions', '[]'::jsonb) as meds
    from public.clinical_notes n
    join public.clinical_note_versions v on v.note_id = n.id and v.version = n.current_version
    where n.id = p_note_id),
  lines as (
    select e.ordinality::integer - 1 as idx, e.value as med
    from base b, jsonb_array_elements(b.meds) with ordinality e),
  states as (
    select l.idx, l.med, private.rx_line_state(b.id, l.idx) as state from lines l, base b)
  select jsonb_build_object(
    'note_id', b.id, 'visit_id', b.visit_id, 'version', b.version, 'amended', b.version > 1, 'signed_at', b.signed_at,
    'doctor_name', (select pr.full_name from public.profiles pr where pr.id = b.signed_by),
    'facility_id', b.facility_id, 'timezone', f.timezone,
    'ticket_number', vi.ticket_number, 'ticket_date', vi.ticket_date, 'visit_status', vi.status,
    'patient', private.lab_patient_json(b.patient_id),
    'state', case when not exists (select 1 from states s where s.state in ('open', 'partial')) then 'done'
                  when exists (select 1 from states s where s.state <> 'open') then 'partial' else 'open' end,
    'lines', (select coalesce(jsonb_agg(s.med || jsonb_build_object('index', s.idx, 'state', s.state,
                'given', private.rx_line_given(b.id, s.idx)) order by s.idx), '[]'::jsonb) from states s))
  from base b
  join public.facilities f on f.id = b.facility_id
  join public.visits vi on vi.id = b.visit_id;
$$;

-- Adds given medicine to the visit's draft bill (opened if none), as the lab does for tests. Returns the bill and line.
create function private.bill_dispensed(
  p_organization_id uuid, p_facility_id uuid, p_visit_id uuid, p_patient_id uuid, p_service public.services,
  p_price bigint, p_currency text, p_quantity integer, p_user uuid, out o_invoice uuid, out o_item uuid
)
language plpgsql set search_path = '' as $$
begin
  select i.id into o_invoice from public.invoices i where i.visit_id = p_visit_id and i.status = 'draft'
    order by i.created_at limit 1 for update;
  if o_invoice is null then
    insert into public.invoices (organization_id, facility_id, visit_id, patient_id, currency, created_by)
      values (p_organization_id, p_facility_id, p_visit_id, p_patient_id, p_currency, p_user) returning id into o_invoice;
    perform private.write_audit(p_organization_id, p_facility_id, 'invoice.create', 'invoice', o_invoice,
      jsonb_build_object('visit_ticket', (select v.ticket_number from public.visits v where v.id = p_visit_id),
                         'source', 'pharmacy'));
  end if;
  insert into public.invoice_items (organization_id, invoice_id, service_id, description, unit_price_minor, quantity,
      line_total_minor, added_by)
    values (p_organization_id, o_invoice, p_service.id, p_service.name, p_price, p_quantity, p_price * p_quantity, p_user)
    returning id into o_item;
  update public.invoices i set total_minor = i.total_minor + p_price * p_quantity, updated_at = now(),
      row_version = i.row_version + 1
    where i.id = o_invoice;
  perform private.write_audit(p_organization_id, p_facility_id, 'invoice.item_add', 'invoice', o_invoice,
    jsonb_build_object('category', p_service.category, 'quantity', p_quantity, 'line_total_minor', p_price * p_quantity,
                       'source', 'pharmacy'));
end $$;

-- ---------------------------------------------------------------------------
-- 6. Reading
-- ---------------------------------------------------------------------------
-- The pharmacy's list: prescriptions of the last 30 days at one site with a line still to give out, oldest first.
create function public.list_pharmacy_queue(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'pharmacy.dispense');
  if not app.can_access_facility(p_organization_id, p_facility_id) then raise exception 'PERMISSION_DENIED'; end if;
  return coalesce((
    select jsonb_agg(x.j order by (x.j ->> 'signed_at')::timestamptz)
    from (select private.rx_dispensing_json(n.id) as j
          from public.clinical_notes n
          join public.clinical_note_versions v on v.note_id = n.id and v.version = n.current_version
          where n.organization_id = p_organization_id and n.facility_id = p_facility_id and n.kind = 'consultation'
            and n.current_version > 0 and v.signed_at > now() - interval '30 days'
            and jsonb_array_length(coalesce(v.content -> 'prescriptions', '[]'::jsonb)) > 0) x
    where x.j ->> 'state' <> 'done'), '[]'::jsonb);
end $$;

-- One prescription, whatever its state (to give out the rest, or to take medicine back).
create function public.get_prescription_dispensing(p_organization_id uuid, p_note_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_note public.clinical_notes;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'pharmacy.dispense');
  select * into v_note from public.clinical_notes n where n.organization_id = p_organization_id and n.id = p_note_id
    and n.kind = 'consultation' and n.current_version > 0;
  if not found or not app.can_access_facility(p_organization_id, v_note.facility_id) then raise exception 'NOT_FOUND'; end if;
  return private.rx_dispensing_json(v_note.id);
end $$;

-- What the pharmacy gave out at one site over a period (newest first, at most 500), with returns.
create function public.list_dispensations(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date) returns jsonb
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
    select jsonb_agg(jsonb_build_object(
        'dispensation_id', d.id, 'note_id', d.note_id, 'dispensed_at', d.dispensed_at, 'timezone', v_tz,
        'dispensed_by_name', (select pr.full_name from public.profiles pr where pr.id = d.dispensed_by),
        'location_name', loc.name, 'patient', private.lab_patient_json(d.patient_id), 'note', d.note,
        'lines', (select coalesce(jsonb_agg(jsonb_build_object('line_id', l.id, 'index', l.line_index, 'medicine', l.medicine,
                    'outcome', l.outcome, 'item_name', i.name, 'unit', i.unit, 'quantity', l.quantity,
                    'returned', (select coalesce(sum(r.quantity), 0) from public.dispensation_returns r where r.line_id = l.id),
                    'unit_price_minor', l.unit_price_minor, 'currency', l.currency) order by l.line_index), '[]'::jsonb)
                  from public.dispensation_lines l left join public.inventory_items i on i.id = l.item_id
                  where l.dispensation_id = d.id))
      order by d.dispensed_at desc)
    from (select * from public.dispensations d0
          where d0.organization_id = p_organization_id and d0.facility_id = p_facility_id
            and (d0.dispensed_at at time zone v_tz)::date between p_from and p_to
          order by d0.dispensed_at desc limit 500) d
    join public.stock_locations loc on loc.id = d.location_id), '[]'::jsonb);
end $$;

-- Batch recall: who received medicine from one batch (net of what came back). Pharmacy and owners. Audited.
create function public.list_batch_recipients(p_organization_id uuid, p_lot_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_lot public.stock_lots;
  v_rows jsonb;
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
  perform private.write_audit(p_organization_id, v_lot.facility_id, 'pharmacy.batch_recall', 'inventory_item', v_lot.item_id,
    jsonb_build_object('batch', v_lot.batch_number, 'patients', jsonb_array_length(v_rows)));
  return jsonb_build_object('lot_id', v_lot.id, 'batch_number', v_lot.batch_number, 'expiry_date', v_lot.expiry_date,
    'item', private.inventory_item_json(v_lot.item_id), 'recipients', v_rows);
end $$;

-- ---------------------------------------------------------------------------
-- 7. Commands
-- ---------------------------------------------------------------------------
-- The price of a medicine: link a stock item to a service of the billing catalogue (or unlink with null).
create function public.link_item_service(p_organization_id uuid, p_item_id uuid, p_service_id uuid, p_idempotency_key text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'item', p_item_id, 'service', p_service_id);
  v_existing jsonb;
  v_item public.inventory_items;
  v_response jsonb;
begin
  perform private.require_user();
  v_existing := private.idempotency_lookup('link_item_service', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_stock_setup(p_organization_id);
  select * into v_item from public.inventory_items i where i.organization_id = p_organization_id and i.id = p_item_id
    for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if p_service_id is not null and not exists (select 1 from public.services s where s.organization_id = p_organization_id
       and s.id = p_service_id and s.archived_at is null) then
    raise exception 'NOT_FOUND';
  end if;
  update public.inventory_items i set service_id = p_service_id, row_version = i.row_version + 1 where i.id = v_item.id;
  perform private.write_audit(p_organization_id, null, 'stock.item_price', 'inventory_item', v_item.id,
    jsonb_build_object('item', v_item.name, 'service_id', p_service_id));
  v_response := private.inventory_item_json(v_item.id);
  perform private.idempotency_store('link_item_service', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Give out against a prescription. p_lines: [{index, outcome, item_id?, quantity?, lot_id?}], one entry per line decided.
create function public.dispense_prescription(
  p_organization_id uuid, p_note_id uuid, p_location_id uuid, p_lines jsonb, p_note text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'note', p_note_id, 'location', p_location_id,
                       'lines', p_lines, 'text', p_note);
  v_existing jsonb;
  v_n public.clinical_notes;
  v_version public.clinical_note_versions;
  v_meds jsonb;
  v_location public.stock_locations;
  v_patient public.patients;
  v_today date;
  v_currency text;
  v_text text := nullif(btrim(coalesce(p_note, '')), '');
  v_dispensation uuid;
  v_e jsonb;
  v_index integer;
  v_outcome text;
  v_item public.inventory_items;
  v_quantity numeric;
  v_lot public.stock_lots;
  v_service public.services;
  v_price public.service_prices;
  v_line uuid;
  v_left numeric;
  v_invoice uuid;
  v_invoice_item uuid;
  v_seen integer[] := '{}';
  v_given integer := 0;
  v_billed bigint := 0;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('dispense_prescription', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'pharmacy.dispense');

  select * into v_n from public.clinical_notes n where n.organization_id = p_organization_id and n.id = p_note_id
    and n.kind = 'consultation' and n.current_version > 0;
  if not found then raise exception 'NOT_FOUND'; end if;
  select * into v_version from public.clinical_note_versions v where v.note_id = v_n.id and v.version = v_n.current_version;
  v_meds := coalesce(v_version.content -> 'prescriptions', '[]'::jsonb);
  if jsonb_array_length(v_meds) = 0 then raise exception 'NO_PRESCRIPTION'; end if;

  select * into v_location from public.stock_locations l where l.organization_id = p_organization_id and l.id = p_location_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_location.facility_id);
  if v_location.archived then raise exception 'LOCATION_UNAVAILABLE'; end if;
  if v_location.kind <> 'pharmacy' or v_location.facility_id <> v_n.facility_id then raise exception 'NOT_A_PHARMACY'; end if;

  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0
     or jsonb_array_length(p_lines) > jsonb_array_length(v_meds) or char_length(coalesce(v_text, '')) > 300 then
    raise exception 'INVALID_REQUEST';
  end if;
  select * into v_patient from public.patients p where p.id = v_n.patient_id;
  select (now() at time zone f.timezone)::date into v_today from public.facilities f where f.id = v_n.facility_id;
  select o.default_currency into v_currency from public.organizations o where o.id = p_organization_id;

  insert into public.dispensations (organization_id, facility_id, location_id, patient_id, visit_id, note_id, note_version,
      note, dispensed_by)
    values (p_organization_id, v_n.facility_id, v_location.id, v_n.patient_id, v_n.visit_id, v_n.id, v_version.version,
      v_text, v_user)
    returning id into v_dispensation;

  for v_e in select e.value from jsonb_array_elements(p_lines) e loop
    if jsonb_typeof(v_e) <> 'object' or exists (select 1 from jsonb_object_keys(v_e) k
         where k not in ('index', 'outcome', 'item_id', 'quantity', 'lot_id'))
       or jsonb_typeof(v_e -> 'index') <> 'number' then
      raise exception 'INVALID_REQUEST';
    end if;
    v_index := (v_e ->> 'index')::numeric;
    if v_index::numeric <> (v_e ->> 'index')::numeric or v_index < 0 or v_index >= jsonb_array_length(v_meds)
       or v_index = any (v_seen) then
      raise exception 'INVALID_REQUEST';
    end if;
    v_seen := v_seen || v_index;
    v_outcome := v_e ->> 'outcome';
    if v_outcome is null or v_outcome not in ('full', 'partial', 'unavailable', 'declined') then
      raise exception 'INVALID_REQUEST';
    end if;
    if private.rx_line_state(v_n.id, v_index) in ('done', 'closed') then raise exception 'ALREADY_DISPENSED'; end if;
    v_line := gen_random_uuid();

    if v_outcome in ('unavailable', 'declined') then
      if v_e ? 'item_id' or v_e ? 'quantity' or v_e ? 'lot_id' then raise exception 'INVALID_REQUEST'; end if;
      insert into public.dispensation_lines (id, organization_id, dispensation_id, line_index, medicine, outcome)
        values (v_line, p_organization_id, v_dispensation, v_index, v_meds -> v_index ->> 'medicine', v_outcome);
      continue;
    end if;

    begin
      v_quantity := (v_e ->> 'quantity')::numeric;
    exception when others then raise exception 'INVALID_QUANTITY';
    end;
    perform private.check_quantity(v_quantity);
    select * into v_item from public.inventory_items i where i.organization_id = p_organization_id
      and i.id = case when v_e ->> 'item_id' ~ '^[0-9a-fA-F-]{36}$' then (v_e ->> 'item_id')::uuid end;
    if not found or v_item.archived then raise exception 'ITEM_UNAVAILABLE'; end if;

    -- Its price, when it has one in the clinic's currency. Billed medicine is given in whole units.
    v_service := null;
    v_price := null;
    if v_item.service_id is not null then
      select * into v_service from public.services s where s.id = v_item.service_id and s.archived_at is null;
      if v_service.id is not null then
        v_price := private.current_price(v_service.id);
        if v_price.id is null or v_price.currency <> v_currency then v_price := null; end if;
      end if;
    end if;
    if v_price.id is not null and (v_quantity <> trunc(v_quantity) or v_quantity > 10000) then
      raise exception 'WHOLE_UNITS';
    end if;

    v_lot := null;
    if v_e ? 'lot_id' and jsonb_typeof(v_e -> 'lot_id') <> 'null' then
      select * into v_lot from public.stock_lots l where l.organization_id = p_organization_id and l.item_id = v_item.id
        and l.facility_id = v_n.facility_id
        and l.id = case when v_e ->> 'lot_id' ~ '^[0-9a-fA-F-]{36}$' then (v_e ->> 'lot_id')::uuid end;
      if not found then raise exception 'NOT_FOUND'; end if;
      if v_lot.expiry_date < v_today then raise exception 'BATCH_EXPIRED'; end if;
    end if;

    perform private.lock_location_item(v_location.id, v_item.id);
    v_left := private.take_stock(p_organization_id, v_n.facility_id, v_location.id, v_item.id, v_quantity, v_lot.id,
      'out', 'care', null, null, v_dispensation, v_user, 'dispensation_line', v_line);
    if v_left > 0 then raise exception 'INSUFFICIENT_STOCK'; end if;

    v_invoice := null;
    v_invoice_item := null;
    if v_price.id is not null then
      select b.o_invoice, b.o_item into v_invoice, v_invoice_item
        from private.bill_dispensed(p_organization_id, v_n.facility_id, v_n.visit_id, v_n.patient_id, v_service,
          v_price.amount_minor, v_currency, v_quantity::integer, v_user) b;
      v_billed := v_billed + v_price.amount_minor * v_quantity::bigint;
    end if;
    insert into public.dispensation_lines (id, organization_id, dispensation_id, line_index, medicine, outcome, item_id,
        quantity, unit_price_minor, currency, invoice_id, invoice_item_id)
      values (v_line, p_organization_id, v_dispensation, v_index, v_meds -> v_index ->> 'medicine', v_outcome, v_item.id,
        v_quantity, v_price.amount_minor, case when v_price.id is not null then v_currency end, v_invoice, v_invoice_item);
    v_given := v_given + 1;
  end loop;

  perform private.write_audit(p_organization_id, v_n.facility_id, 'pharmacy.dispense', 'patient', v_n.patient_id,
    jsonb_build_object('patient_number', v_patient.patient_number, 'dispensation_id', v_dispensation,
                       'lines', jsonb_array_length(p_lines), 'given', v_given, 'billed_minor', v_billed));
  v_response := private.rx_dispensing_json(v_n.id) || jsonb_build_object('dispensation_id', v_dispensation);
  perform private.idempotency_store('dispense_prescription', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- Medicine brought back: on the shelf again (into the batches it came from, unless expired) or thrown away.
create function public.return_dispensed(
  p_organization_id uuid, p_line_id uuid, p_quantity numeric, p_restock boolean, p_reason text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'line', p_line_id, 'quantity', p_quantity,
                       'restock', p_restock, 'reason', p_reason);
  v_existing jsonb;
  v_line public.dispensation_lines;
  v_d public.dispensations;
  v_location public.stock_locations;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_returned numeric;
  v_return uuid := gen_random_uuid();
  v_today date;
  v_left numeric;
  v_put numeric;
  v_lot record;
  v_invoice public.invoices;
  v_item public.invoice_items;
  v_credit bigint := 0;
  v_refund bigint := 0;
  v_amount bigint;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('return_dispensed', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'pharmacy.dispense');
  select * into v_line from public.dispensation_lines l where l.organization_id = p_organization_id and l.id = p_line_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  select * into v_d from public.dispensations d where d.id = v_line.dispensation_id;
  perform private.require_site_member(p_organization_id, v_d.facility_id);
  if v_line.item_id is null then raise exception 'INVALID_REQUEST'; end if;
  perform private.check_quantity(p_quantity);
  if p_restock is null then raise exception 'INVALID_REQUEST'; end if;
  if v_reason is null or char_length(v_reason) < 3 then raise exception 'REASON_REQUIRED'; end if;
  if char_length(v_reason) > 300 then raise exception 'INVALID_REQUEST'; end if;
  if v_line.unit_price_minor is not null and p_quantity <> trunc(p_quantity) then raise exception 'WHOLE_UNITS'; end if;

  perform private.lock_location_item(v_d.location_id, v_line.item_id);
  select coalesce(sum(r.quantity), 0) into v_returned from public.dispensation_returns r where r.line_id = v_line.id;
  if p_quantity > v_line.quantity - v_returned then raise exception 'RETURN_TOO_MUCH'; end if;

  if p_restock then
    select * into v_location from public.stock_locations l where l.id = v_d.location_id;
    if v_location.archived then raise exception 'LOCATION_UNAVAILABLE'; end if;
    select (now() at time zone f.timezone)::date into v_today from public.facilities f where f.id = v_d.facility_id;
    v_left := p_quantity;
    -- Back into the batches it was taken from, the one that expires last first.
    for v_lot in
      select m.lot_id, lt.expiry_date, -sum(m.quantity) - coalesce((select sum(m2.quantity) from public.stock_movements m2
               join public.dispensation_returns r on r.id = m2.source_id
               where m2.source_type = 'dispensation_return' and r.line_id = v_line.id and m2.lot_id = m.lot_id), 0) as room
      from public.stock_movements m join public.stock_lots lt on lt.id = m.lot_id
      where m.source_type = 'dispensation_line' and m.source_id = v_line.id
      group by m.lot_id, lt.expiry_date
      order by lt.expiry_date desc nulls first
    loop
      continue when v_lot.room <= 0;
      if v_lot.expiry_date < v_today then raise exception 'BATCH_EXPIRED'; end if;
      v_put := least(v_left, v_lot.room);
      insert into public.stock_movements (organization_id, facility_id, location_id, lot_id, item_id, kind, quantity, reason,
          note, group_id, created_by, source_type, source_id)
        values (p_organization_id, v_d.facility_id, v_d.location_id, v_lot.lot_id, v_line.item_id, 'return', v_put,
          'patient_return', v_reason, v_return, v_user, 'dispensation_return', v_return);
      v_left := v_left - v_put;
      exit when v_left = 0;
    end loop;
    if v_left > 0 then raise exception 'RETURN_TOO_MUCH'; end if;
  end if;

  -- The bill: a draft is reduced; on an issued bill the amount is owed back to the patient.
  if v_line.invoice_item_id is not null then
    select * into v_invoice from public.invoices i where i.id = v_line.invoice_id for update;
    select * into v_item from public.invoice_items it where it.id = v_line.invoice_item_id;
    if v_item.id is not null then
      v_amount := v_line.unit_price_minor * least(p_quantity::bigint, v_item.quantity);
      if v_invoice.status = 'draft' then
        if v_item.quantity <= p_quantity then
          delete from public.invoice_items it where it.id = v_item.id;
        else
          update public.invoice_items it set quantity = it.quantity - p_quantity::integer,
              line_total_minor = it.unit_price_minor * (it.quantity - p_quantity::integer)
            where it.id = v_item.id;
          -- As when a line is added or removed: a discount was given on the old total, so it goes.
          update public.invoices i set total_minor = i.total_minor + i.discount_minor, discount_minor = 0, discount_reason = null
            where i.id = v_invoice.id and i.discount_minor > 0;
        end if;
        update public.invoices i set total_minor = i.total_minor - v_amount, updated_at = now(), row_version = i.row_version + 1
          where i.id = v_invoice.id;
        v_credit := v_amount;
        perform private.write_audit(p_organization_id, v_d.facility_id, 'invoice.item_remove', 'invoice', v_invoice.id,
          jsonb_build_object('quantity', p_quantity, 'line_total_minor', v_amount, 'source', 'pharmacy_return'));
      else
        v_refund := v_amount;
      end if;
    end if;
  end if;

  insert into public.dispensation_returns (id, organization_id, facility_id, line_id, quantity, restocked, reason,
      credited_minor, refund_due_minor, returned_by)
    values (v_return, p_organization_id, v_d.facility_id, v_line.id, p_quantity, p_restock, v_reason, v_credit, v_refund,
      v_user);
  perform private.write_audit(p_organization_id, v_d.facility_id, 'pharmacy.return', 'patient', v_d.patient_id,
    jsonb_build_object('patient_number', (select p.patient_number from public.patients p where p.id = v_d.patient_id),
                       'quantity', p_quantity, 'restocked', p_restock, 'credited_minor', v_credit,
                       'refund_due_minor', v_refund));
  v_response := private.rx_dispensing_json(v_d.note_id)
    || jsonb_build_object('return_id', v_return, 'credited_minor', v_credit, 'refund_due_minor', v_refund);
  perform private.idempotency_store('return_dispensed', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- ---------------------------------------------------------------------------
-- 8. The patient file's Prescriptions tab (UX PR 7) shows where each medicine stands at the pharmacy.
-- ---------------------------------------------------------------------------
create or replace function public.list_patient_prescriptions(p_organization_id uuid, p_patient_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_patient public.patients;
  v_rows jsonb;
begin
  perform private.require_user();
  perform private.require_clinical_reader(p_organization_id);
  select * into v_patient from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'note_id', n.id, 'visit_id', n.visit_id, 'version', v.version, 'signed_at', v.signed_at,
      'amended', v.version > 1,
      'doctor_name', (select pr.full_name from public.profiles pr where pr.id = v.signed_by),
      'facility_name', f.name, 'timezone', f.timezone,
      'ticket_number', vi.ticket_number, 'ticket_date', vi.ticket_date,
      'medicines', v.content -> 'prescriptions',
      'dispensing', (select coalesce(jsonb_agg(jsonb_build_object('state', private.rx_line_state(n.id, e.ordinality::integer - 1),
                        'given', (select coalesce(sum(l.quantity), 0) - coalesce(sum((select sum(r.quantity)
                                    from public.dispensation_returns r where r.line_id = l.id)), 0)
                                  from public.dispensation_lines l join public.dispensations d on d.id = l.dispensation_id
                                  where d.note_id = n.id and l.line_index = e.ordinality::integer - 1))
                      order by e.ordinality), '[]'::jsonb)
                     from jsonb_array_elements(v.content -> 'prescriptions') with ordinality e),
      'review_in_days', v.content -> 'review_in_days')
    order by v.signed_at desc), '[]'::jsonb) into v_rows
    from public.clinical_notes n
    join public.clinical_note_versions v on v.note_id = n.id and v.version = n.current_version
    join public.facilities f on f.id = n.facility_id
    join public.visits vi on vi.id = n.visit_id
    where n.organization_id = p_organization_id and n.patient_id = v_patient.id and n.kind = 'consultation'
      and n.current_version > 0 and app.can_access_facility(p_organization_id, n.facility_id)
      and jsonb_array_length(coalesce(v.content -> 'prescriptions', '[]'::jsonb)) > 0;
  perform private.write_audit(p_organization_id, null, 'patient.prescriptions_open', 'patient', v_patient.id,
    jsonb_build_object('patient_number', v_patient.patient_number, 'section', 'prescriptions',
                       'prescriptions', jsonb_array_length(v_rows)));
  return v_rows;
end $$;

revoke execute on function private.rx_line_state, private.rx_line_given, private.rx_dispensing_json, private.bill_dispensed
  from public;
revoke execute on function public.list_pharmacy_queue, public.get_prescription_dispensing, public.list_dispensations,
  public.list_batch_recipients, public.link_item_service, public.dispense_prescription, public.return_dispensed
  from public, anon;
grant execute on function public.list_pharmacy_queue, public.get_prescription_dispensing, public.list_dispensations,
  public.list_batch_recipients, public.link_item_service, public.dispense_prescription, public.return_dispensed
  to authenticated;
