-- Screen standard, phase 4 (docs/feature-specs/screen-standard-phase-4.md, ADR 0014): Pharmacy and Patient.
--
-- NEEDS HUMAN REVIEW (reads patient and clinical data). Nothing is stored, changed or deleted: no table, column, policy or
-- permission changes. Only what is read:
--   1. list_pharmacy_board, get_counter_sale: the Pharmacy board (To pay, To give, Done) for prescriptions and walk-in sales.
--   2. The pharmacy no longer receives the patient's phone number (it was sent, never shown).
--   3. get_patient_clinical also gives one line per visit, for nurses and doctors only.
-- The rules of paying, giving out, returning and stock are untouched. The app works before and after this file.

-- ── 1. Who the patient is, for the pharmacy: as the lab, without the phone ───────────────────────────────────────
create function private.pharmacy_patient_json(p_patient_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select private.lab_patient_json(p_patient_id) - 'phone_primary';
$$;

create or replace function private.rx_dispensing_json(p_note_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  with base as (
    select n.id, n.visit_id, n.patient_id, n.facility_id, v.version, v.signed_at, v.signed_by,
           coalesce(v.content -> 'prescriptions', '[]'::jsonb) as meds, n as note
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
    'service_label', private.service_label(vi),
    'patient', private.pharmacy_patient_json(b.patient_id),
    'state', case when not exists (select 1 from states s where s.state in ('open', 'partial')) then 'done'
                  when exists (select 1 from states s where s.state <> 'open') then 'partial' else 'open' end,
    'pay_first', private.rx_pay_first(b.note),
    'bills', private.rx_bills_json(b.id),
    'lines', (select coalesce(jsonb_agg(s.med || jsonb_build_object('index', s.idx, 'state', s.state,
                'given', private.rx_line_given(b.id, s.idx)) order by s.idx), '[]'::jsonb) from states s))
  from base b
  join public.facilities f on f.id = b.facility_id
  join public.visits vi on vi.id = b.visit_id;
$$;

create or replace function public.list_dispensations(p_organization_id uuid, p_facility_id uuid, p_from date, p_to date) returns jsonb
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
        'location_name', loc.name, 'patient', private.pharmacy_patient_json(d.patient_id), 'note', d.note,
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
  select coalesce(jsonb_agg(jsonb_build_object('patient', private.pharmacy_patient_json(x.patient_id),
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

-- ── 2. The Pharmacy board ────────────────────────────────────────────────────────────────────────────────────────
-- Where a prescription stands. "To pay" is prepared (billed, not settled) or not yet (nothing chosen from the stock).
-- Medicine that is paid is never held back by another line that still has to be prepared.
create function private.rx_board_stage(p_note public.clinical_notes, p_lines integer) returns text
language sql stable set search_path = '' as $$
  with l as (
    select private.rx_line_state(p_note.id, g.i) as state, b.id as bill, coalesce(i.status in ('paid', 'void'), false) as settled
    from generate_series(0, p_lines - 1) g(i)
    left join public.prescription_bill_lines b on b.note_id = p_note.id and b.line_index = g.i
    left join public.invoices i on i.id = b.invoice_id)
  select case
    when not exists (select 1 from l where state in ('open', 'partial')) then 'done'
    when not private.rx_pay_first(p_note) then 'give'
    when exists (select 1 from l where state in ('open', 'partial') and bill is not null and not settled) then 'pay'
    when exists (select 1 from l where state = 'partial' or (state = 'open' and settled)) then 'give'
    else 'prepare' end;
$$;

-- The last thing that happened, so that work of an earlier day that moves today is on today's board: signed, prepared,
-- paid or given out.
create function private.rx_last_event(p_note_id uuid, p_signed_at timestamptz) returns timestamptz
language sql stable set search_path = '' as $$
  select greatest(p_signed_at,
    (select max(b.created_at) from public.prescription_bill_lines b where b.note_id = p_note_id),
    (select max(a.created_at) from public.prescription_bill_lines b join public.payment_allocations a on a.invoice_id = b.invoice_id
     where b.note_id = p_note_id),
    (select max(d.dispensed_at) from public.dispensations d where d.note_id = p_note_id));
$$;

-- What was typed in the search, against a ticket: its number (C-009, c9), a name, or a whole phone number. A phone is
-- only compared, never returned, and only a complete number matches.
create function private.pharmacy_match(p_query text, p_codes text[], p_name text, p_phones text[]) returns boolean
language sql stable set search_path = '' as $$
  select case
    when p_query is null then true
    when p_query ~ '^\+[1-9][0-9]{7,14}$' then p_query = any (array_remove(p_phones, null))
    else exists (select 1 from unnest(p_codes) c(code) where c.code is not null and (
             upper(btrim(p_query)) = upper(c.code)
             or regexp_replace(upper(p_query), '[^A-Z0-9]', '', 'g') ~ '^[A-Z]*[0-9]+$'
                and regexp_replace(regexp_replace(upper(p_query), '[^A-Z0-9]', '', 'g'), '^([A-Z]*)0*', '\1')
                    in (regexp_replace(regexp_replace(upper(c.code), '[^A-Z0-9]', '', 'g'), '^([A-Z]*)0*', '\1'),
                        ltrim(substring(c.code from '[0-9]+$'), '0'))))
      or (char_length(private.normalize_name(p_query)) >= 2
          and position(private.normalize_name(p_query) in private.normalize_name(coalesce(p_name, ''))) > 0) end;
$$;

-- Prescriptions signed in the last 30 days (as list_pharmacy_queue) and counter sales, on one board.
--   default: today's tickets (anything that moved today) and how many unfinished ones wait from earlier days;
--   p_earlier: those unfinished ones, oldest first;
--   p_query: every match of the last 30 days, finished ones included (medicine is brought back on another day).
create function public.list_pharmacy_board(p_organization_id uuid, p_facility_id uuid, p_earlier boolean, p_query text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_tz text;
  v_today date;
  v_query text := nullif(btrim(coalesce(p_query, '')), '');
  v_rows jsonb;
  v_earlier integer;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'pharmacy.dispense');
  if not app.can_access_facility(p_organization_id, p_facility_id) then raise exception 'PERMISSION_DENIED'; end if;
  if char_length(v_query) > 80 then raise exception 'INVALID_REQUEST'; end if;
  select f.timezone into v_tz from public.facilities f where f.organization_id = p_organization_id and f.id = p_facility_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  v_today := (now() at time zone v_tz)::date;

  with rx as (
    select n.id, n.visit_id, n.patient_id, x.lines, x.last_at, x.stage, v.signed_at,
           coalesce(private.service_label(vi), vi.after_pharmacy_label) as code, vi.ticket_number, vi.priority = 'urgent' as urgent
    from public.clinical_notes n
    join public.clinical_note_versions v on v.note_id = n.id and v.version = n.current_version
    join public.visits vi on vi.id = n.visit_id
    cross join lateral (select jsonb_array_length(coalesce(v.content -> 'prescriptions', '[]'::jsonb)) as cnt) c
    cross join lateral (select c.cnt as lines, private.rx_last_event(n.id, v.signed_at) as last_at, private.rx_board_stage(n, c.cnt) as stage) x
    where n.organization_id = p_organization_id and n.facility_id = p_facility_id and n.kind = 'consultation'
      and n.current_version > 0 and v.signed_at > now() - interval '30 days' and c.cnt > 0),
  sales as (
    select s.id, s.invoice_id, s.created_at, i.invoice_number, i.buyer_name, i.buyer_phone, private.counter_sale_state(s.id) as state,
           (select count(*) from public.counter_sale_lines l where l.sale_id = s.id) as lines,
           greatest(s.created_at, h.handed_over_at,
             (select max(a.created_at) from public.payment_allocations a where a.invoice_id = i.id)) as last_at
    from public.counter_sales s
    join public.invoices i on i.id = s.invoice_id
    left join public.counter_sale_handovers h on h.sale_id = s.id
    where s.organization_id = p_organization_id and s.facility_id = p_facility_id
      and s.created_at > now() - interval '30 days'),
  tickets as (
    select jsonb_build_object('kind', 'rx', 'id', r.id, 'visit_id', r.visit_id, 'invoice_id', null, 'code', r.code,
             'ticket_number', r.ticket_number, 'family_name', p.family_name, 'given_names', p.given_names, 'buyer_name', null,
             'stage', case r.stage when 'prepare' then 'pay' else r.stage end, 'prepared', r.stage <> 'prepare', 'urgent', r.urgent,
             'medicines', r.lines, 'at', case when r.stage = 'done' then r.last_at else r.signed_at end,
             'paid', exists (select 1 from public.prescription_bill_lines b join public.invoices i on i.id = b.invoice_id
                             where b.note_id = r.id and i.status = 'paid')
                 and not exists (select 1 from public.prescription_bill_lines b join public.invoices i on i.id = b.invoice_id
                                 where b.note_id = r.id and i.status not in ('paid', 'void'))) as j,
           r.stage = 'done' as finished, r.last_at, r.urgent,
           private.pharmacy_match(v_query, array[r.code, r.ticket_number::text], p.family_name || ' ' || p.given_names,
             array[p.phone_primary, p.phone_secondary]) as found
    from rx r join public.patients p on p.id = r.patient_id
    union all
    -- A cancelled or refunded sale has nothing left to do: it is in History only.
    select jsonb_build_object('kind', 'sale', 'id', s.id, 'visit_id', null, 'invoice_id', s.invoice_id, 'code', s.invoice_number,
             'ticket_number', null, 'family_name', null, 'given_names', null, 'buyer_name', s.buyer_name,
             'stage', case s.state when 'to_pay' then 'pay' when 'paid' then 'give' else 'done' end, 'prepared', true, 'urgent', false,
             'medicines', s.lines, 'at', case when s.state = 'handed_over' then s.last_at else s.created_at end,
             'paid', s.state <> 'to_pay'),
           s.state = 'handed_over', s.last_at, false,
           private.pharmacy_match(v_query, array[s.invoice_number], s.buyer_name, array[s.buyer_phone])
    from sales s where s.state in ('to_pay', 'paid', 'handed_over')),
  placed as (
    select t.*, (t.last_at at time zone v_tz)::date = v_today as today from tickets t)
  select coalesce(jsonb_agg(p.j || jsonb_build_object('today', p.today) order by p.urgent desc, p.j ->> 'at')
           filter (where case when v_query is not null then p.found
                              when coalesce(p_earlier, false) then not p.today and not p.finished
                              else p.today end), '[]'::jsonb),
         count(*) filter (where not p.today and not p.finished)
    into v_rows, v_earlier from placed p;
  return jsonb_build_object('timezone', v_tz, 'today', v_today, 'tickets', v_rows, 'earlier', v_earlier);
end $$;

-- One counter sale, for its page.
create function public.get_counter_sale(p_organization_id uuid, p_sale_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_facility uuid;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'pharmacy.dispense');
  select s.facility_id into v_facility from public.counter_sales s where s.organization_id = p_organization_id and s.id = p_sale_id;
  if not found or not app.can_access_facility(p_organization_id, v_facility) then raise exception 'NOT_FOUND'; end if;
  return private.counter_sale_json(p_sale_id);
end $$;

-- ── 3. One line per visit on the patient's page (nurses and doctors) ─────────────────────────────────────────────
-- From signed notes (the current version) and checked results only: a draft or a result
-- still to check is never shown. Results need lab.result.read, as on the results page.
create function private.patient_visit_lines(p_organization_id uuid, p_patient_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_object_agg(v.id, jsonb_build_object(
    'note_id', c.note_id, 'complaint', c.content ->> 'complaint',
    'diagnoses', coalesce((select jsonb_agg(d.value ->> 'label' order by d.ordinality)
                           from jsonb_array_elements(c.content -> 'diagnoses') with ordinality d), '[]'::jsonb),
    'medicines', case when c.note_id is null then null else jsonb_array_length(coalesce(c.content -> 'prescriptions', '[]'::jsonb)) end,
    'given', exists (select 1 from public.dispensations d join public.dispensation_lines l on l.dispensation_id = d.id
                     where d.visit_id = v.id and l.outcome in ('full', 'partial')),
    'tests', case when app.has_permission(p_organization_id, 'lab.result.read') then coalesce((
        select jsonb_agg(jsonb_build_object('order_id', o.id, 'name', it.test_name, 'flag', r.flag)
                         order by o.created_at, it.created_at, it.id)
        from public.lab_orders o join public.lab_order_items it on it.order_id = o.id
        join public.lab_results r on r.item_id = it.id and r.version = it.validated_version
        where o.visit_id = v.id and it.status <> 'cancelled' and it.validated_version > 0), '[]'::jsonb) else '[]'::jsonb end)), '{}'::jsonb)
  from (select * from public.visits v0
        where v0.organization_id = p_organization_id and v0.patient_id = p_patient_id and v0.status <> 'cancelled'
          and app.can_access_facility(p_organization_id, v0.facility_id)
        order by v0.checked_in_at desc limit 100) v
  left join lateral (
    select n.id as note_id, cv.content from public.clinical_notes n
    join public.clinical_note_versions cv on cv.note_id = n.id and cv.version = n.current_version
    where n.visit_id = v.id and n.kind = 'consultation' and n.current_version > 0
    order by cv.signed_at desc limit 1) c on true;
$$;

create or replace function public.get_patient_clinical(p_organization_id uuid, p_patient_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_patient public.patients;
begin
  perform private.require_user();
  perform private.require_clinical_reader(p_organization_id);
  select * into v_patient from public.patients p where p.organization_id = p_organization_id and p.id = p_patient_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.write_audit(p_organization_id, v_patient.registered_facility_id, 'patient.clinical_open', 'patient',
    p_patient_id, jsonb_build_object('patient_number', v_patient.patient_number, 'section', 'clinical'));
  return private.patient_clinical(p_organization_id, p_patient_id)
    || jsonb_build_object('visits', private.patient_visit_lines(p_organization_id, p_patient_id));
end $$;

-- ── Access ───────────────────────────────────────────────────────────────────────────────────────────────────────
revoke execute on function public.list_pharmacy_board(uuid, uuid, boolean, text), public.get_counter_sale(uuid, uuid) from public, anon;
grant execute on function public.list_pharmacy_board(uuid, uuid, boolean, text), public.get_counter_sale(uuid, uuid) to authenticated;
revoke execute on function private.pharmacy_patient_json(uuid), private.rx_board_stage(public.clinical_notes, integer),
  private.rx_last_event(uuid, timestamptz), private.pharmacy_match(text, text[], text, text[]),
  private.patient_visit_lines(uuid, uuid) from public, anon, authenticated;
