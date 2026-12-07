-- QlinicPal: lab requests, walk-in and external requests, worklist, billing of ordered tests
-- (features 06.03, 06.04, 06.05 and the billing part of 06.02)
-- Spec: docs/feature-specs/06.03-06.05-lab-requests-worklist.md
--   * A lab order belongs to a visit and its site. Its tests (items) copy the test's name when ordered.
--   * Consultation: a lab request carrying a catalogue test (test_id) is ordered when the note is signed (trigger on the
--     signed version). Amendments add new tests and cancel removed ones not yet sampled.
--   * Walk-in / external: entered by the lab (or a doctor) for a visit that is checked in or in care.
--   * Billing: each ordered test with a priced service adds a line to the visit's draft invoice (started if needed).
--   * Audit never names the tests (a test can reveal a condition).

-- Lab order numbers use the same numbering table (per site and year).
alter table private.number_sequences drop constraint number_sequences_kind_check;
alter table private.number_sequences add constraint number_sequences_kind_check
  check (kind in ('patient', 'invoice', 'receipt', 'visit_ticket', 'lab_order'));

create table public.lab_orders (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id),
  facility_id uuid not null,
  visit_id uuid not null,
  patient_id uuid not null,
  order_number text not null,
  source text not null check (source in ('consultation', 'walk_in', 'external')),
  note_id uuid,
  requested_by uuid references public.profiles (id),
  external_prescriber text check (char_length(external_prescriber) between 2 and 120),
  clinical_info text check (char_length(clinical_info) between 1 and 300),
  urgent boolean not null default false,
  created_at timestamptz not null default now(),
  row_version integer not null default 1,
  unique (organization_id, id),
  unique (organization_id, order_number),
  unique (note_id),
  foreign key (organization_id, facility_id) references public.facilities (organization_id, id),
  foreign key (organization_id, visit_id) references public.visits (organization_id, id),
  foreign key (organization_id, patient_id) references public.patients (organization_id, id),
  foreign key (organization_id, note_id) references public.clinical_notes (organization_id, id),
  check ((source = 'consultation') = (note_id is not null)),
  check ((source = 'external') = (external_prescriber is not null))
);
create index lab_orders_site on public.lab_orders (facility_id, created_at);
create index lab_orders_visit on public.lab_orders (visit_id);
create index lab_orders_patient on public.lab_orders (patient_id);

create table public.lab_order_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  order_id uuid not null,
  test_id uuid not null,
  -- Copied when ordered: renaming the test later does not change the order.
  test_name text not null,
  note text check (char_length(note) between 1 and 300),
  status text not null default 'requested' check (status in ('requested', 'collected', 'resulted', 'validated', 'cancelled')),
  price_minor bigint check (price_minor >= 0),
  invoice_id uuid,
  invoice_item_id uuid references public.invoice_items (id) on delete set null,
  cancelled_at timestamptz,
  cancelled_by uuid references public.profiles (id),
  cancel_reason text check (char_length(cancel_reason) between 1 and 200),
  -- The clock, not the transaction time: tests ordered together keep their order.
  created_at timestamptz not null default clock_timestamp(),
  row_version integer not null default 1,
  unique (organization_id, id),
  foreign key (organization_id, order_id) references public.lab_orders (organization_id, id),
  foreign key (organization_id, test_id) references public.lab_tests (organization_id, id),
  foreign key (organization_id, invoice_id) references public.invoices (organization_id, id),
  check ((status = 'cancelled') = (cancelled_at is not null)),
  check ((status = 'cancelled') = (cancel_reason is not null))
);
create index lab_order_items_order on public.lab_order_items (order_id);

alter table public.lab_orders enable row level security;
alter table public.lab_order_items enable row level security;
revoke all on public.lab_orders, public.lab_order_items from anon, authenticated;

-- A merged patient's orders follow them to the kept record.
create function private.move_merged_lab_orders() returns trigger
language plpgsql set search_path = '' as $$
begin
  update public.lab_orders o set patient_id = new.merged_into_patient_id, row_version = o.row_version + 1
    where o.organization_id = new.organization_id and o.patient_id = new.id;
  return new;
end $$;
create trigger patients_move_lab_orders after update of status on public.patients
  for each row when (new.status = 'merged' and old.status is distinct from 'merged')
  execute function private.move_merged_lab_orders();

-- ---------------------------------------------------------------------------
-- A lab request in the consultation may carry a catalogue test (replaces group 9's version).
-- Whether the test exists is checked when the note is signed, by the trigger below.
-- ---------------------------------------------------------------------------
create or replace function private.exam_request_item(p_item jsonb) returns jsonb
language plpgsql immutable set search_path = '' as $$
declare
  v_out jsonb;
  v_test uuid;
begin
  if jsonb_typeof(p_item) <> 'object'
     or exists (select 1 from jsonb_object_keys(p_item) k where k not in ('category', 'test', 'urgent', 'note', 'test_id')) then
    raise exception 'INVALID_EXAM_REQUEST';
  end if;
  v_out := jsonb_build_object(
    'category', private.json_text(p_item -> 'category', 20, 'INVALID_EXAM_REQUEST'),
    'test', private.json_text(p_item -> 'test', 200, 'INVALID_EXAM_REQUEST'),
    'urgent', private.json_bool(p_item -> 'urgent', 'INVALID_EXAM_REQUEST'),
    'note', private.json_text(p_item -> 'note', 300, 'INVALID_EXAM_REQUEST'));
  if coalesce(v_out ->> 'category', '') not in ('lab', 'imaging') or char_length(coalesce(v_out ->> 'test', '')) < 2 then
    raise exception 'INVALID_EXAM_REQUEST';
  end if;
  if p_item ? 'test_id' and jsonb_typeof(p_item -> 'test_id') <> 'null' then
    if v_out ->> 'category' <> 'lab' or jsonb_typeof(p_item -> 'test_id') <> 'string' then raise exception 'INVALID_EXAM_REQUEST'; end if;
    begin
      v_test := (p_item ->> 'test_id')::uuid;
    exception when others then
      raise exception 'INVALID_EXAM_REQUEST';
    end;
    v_out := v_out || jsonb_build_object('test_id', v_test);
  end if;
  return v_out;
end $$;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create function private.lab_order_number(p_organization_id uuid, p_facility_id uuid) returns text
language plpgsql set search_path = '' as $$
declare
  v_code text;
  v_year text;
begin
  select f.code, to_char(now() at time zone f.timezone, 'YYYY') into v_code, v_year
    from public.facilities f where f.organization_id = p_organization_id and f.id = p_facility_id;
  return v_code || '-LAB-' || v_year || '-'
    || lpad(private.next_number(p_organization_id, p_facility_id, 'lab_order', v_year)::text, 6, '0');
end $$;

-- Add a test to an order and, if it has a price, a line to the visit's draft invoice (started if none is open).
create function private.add_lab_item(p_order public.lab_orders, p_test_id uuid, p_note text, p_user uuid) returns void
language plpgsql set search_path = '' as $$
declare
  v_test public.lab_tests;
  v_service public.services;
  v_price public.service_prices;
  v_currency text;
  v_invoice uuid;
  v_line uuid;
  v_item uuid;
begin
  select * into v_test from public.lab_tests t where t.organization_id = p_order.organization_id and t.id = p_test_id;
  if not found or v_test.archived_at is not null then raise exception 'INVALID_EXAM_REQUEST'; end if;
  insert into public.lab_order_items (organization_id, order_id, test_id, test_name, note)
    values (p_order.organization_id, p_order.id, v_test.id, v_test.name, p_note) returning id into v_item;

  if v_test.service_id is null then return; end if;
  select * into v_service from public.services s where s.id = v_test.service_id;
  v_price := private.current_price(v_service.id);
  select o.default_currency into v_currency from public.organizations o where o.id = p_order.organization_id;
  if v_service.archived_at is not null or v_price.id is null or v_price.currency <> v_currency then return; end if;

  select i.id into v_invoice from public.invoices i where i.visit_id = p_order.visit_id and i.status = 'draft' for update;
  if v_invoice is null then
    insert into public.invoices (organization_id, facility_id, visit_id, patient_id, currency, created_by)
      values (p_order.organization_id, p_order.facility_id, p_order.visit_id, p_order.patient_id, v_currency, p_user)
      returning id into v_invoice;
    perform private.write_audit(p_order.organization_id, p_order.facility_id, 'invoice.create', 'invoice', v_invoice,
      jsonb_build_object('visit_ticket', (select v.ticket_number from public.visits v where v.id = p_order.visit_id), 'source', 'lab'));
  end if;
  insert into public.invoice_items (organization_id, invoice_id, service_id, description, unit_price_minor, quantity,
      line_total_minor, added_by)
    values (p_order.organization_id, v_invoice, v_service.id, v_service.name, v_price.amount_minor, 1, v_price.amount_minor, p_user)
    returning id into v_line;
  update public.invoices i set total_minor = i.total_minor + v_price.amount_minor, updated_at = now(), row_version = i.row_version + 1
    where i.id = v_invoice;
  update public.lab_order_items it set price_minor = v_price.amount_minor, invoice_id = v_invoice, invoice_item_id = v_line
    where it.id = v_item;
  perform private.write_audit(p_order.organization_id, p_order.facility_id, 'invoice.item_add', 'invoice', v_invoice,
    jsonb_build_object('category', 'laboratory', 'quantity', 1, 'line_total_minor', v_price.amount_minor, 'source', 'lab'));
end $$;

-- Cancel a test: its line leaves the invoice while it is a draft; on an issued invoice it stays (refund due).
create function private.cancel_lab_item_row(p_item public.lab_order_items, p_reason text, p_user uuid) returns void
language plpgsql set search_path = '' as $$
declare
  v_line public.invoice_items;
  v_invoice public.invoices;
begin
  update public.lab_order_items it set status = 'cancelled', cancelled_at = now(), cancelled_by = p_user, cancel_reason = p_reason,
      row_version = it.row_version + 1
    where it.id = p_item.id;
  if p_item.invoice_item_id is null then return; end if;
  select * into v_invoice from public.invoices i where i.id = p_item.invoice_id for update;
  if v_invoice.status <> 'draft' then return; end if;
  delete from public.invoice_items l where l.id = p_item.invoice_item_id returning * into v_line;
  if v_line.id is null then return; end if;
  update public.invoices i set total_minor = i.total_minor - v_line.line_total_minor, updated_at = now(), row_version = i.row_version + 1
    where i.id = v_invoice.id;
  perform private.write_audit(v_invoice.organization_id, v_invoice.facility_id, 'invoice.item_remove', 'invoice', v_invoice.id,
    jsonb_build_object('quantity', v_line.quantity, 'line_total_minor', v_line.line_total_minor, 'source', 'lab'));
end $$;

create function private.lab_order_audit(p_order public.lab_orders, p_action text, p_extra jsonb) returns void
language plpgsql set search_path = '' as $$
begin
  perform private.write_audit(p_order.organization_id, p_order.facility_id, p_action, 'patient', p_order.patient_id,
    jsonb_build_object('patient_number', (select p.patient_number from public.patients p where p.id = p_order.patient_id),
      'section', 'lab', 'order_number', p_order.order_number, 'source', p_order.source) || p_extra);
end $$;

-- An order with its tests. Billing per test: no_price, draft, to_pay, paid or removed (from the invoice line's state).
create function private.lab_order_json(p_order_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', o.id, 'order_number', o.order_number, 'visit_id', o.visit_id, 'source', o.source,
    'urgent', o.urgent, 'clinical_info', o.clinical_info, 'created_at', o.created_at, 'row_version', o.row_version,
    'prescriber', coalesce(o.external_prescriber, (select pr.full_name from public.profiles pr where pr.id = o.requested_by)),
    'requested_by_me', o.requested_by = auth.uid(),
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', it.id, 'test_id', it.test_id, 'test_name', it.test_name,
                 'note', it.note, 'status', it.status, 'price_minor', it.price_minor, 'cancel_reason', it.cancel_reason,
                 'billing', case
                   when it.price_minor is null then 'no_price'
                   when it.invoice_item_id is null then 'removed'
                   when i.status = 'draft' then 'draft'
                   when i.status = 'paid' then 'paid'
                   else 'to_pay' end,
                 'row_version', it.row_version) order by it.created_at, it.id)
               from public.lab_order_items it left join public.invoices i on i.id = it.invoice_id
               where it.order_id = o.id), '[]'::jsonb))
  from public.lab_orders o where o.id = p_order_id;
$$;

-- The lab's view of a patient (docs/04: name, number, sex and age only).
create function private.lab_patient_json(p_patient_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('patient_id', p.id, 'patient_number', p.patient_number, 'family_name', p.family_name,
    'given_names', p.given_names, 'sex', p.sex, 'date_of_birth', p.date_of_birth, 'dob_is_estimated', p.dob_is_estimated)
  from public.patients p where p.id = p_patient_id;
$$;

-- ---------------------------------------------------------------------------
-- Consultation: signing (or amending) creates or updates the note's order
-- ---------------------------------------------------------------------------
create function private.lab_orders_from_note() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_note public.clinical_notes;
  v_order public.lab_orders;
  v_wanted jsonb;
  v_x jsonb;
  v_item public.lab_order_items;
  v_added integer := 0;
  v_cancelled integer := 0;
  v_info text;
begin
  select * into v_note from public.clinical_notes n where n.id = new.note_id;
  if v_note.kind <> 'consultation' then return new; end if;
  -- One entry per catalogue test (the first request for it wins).
  select coalesce(jsonb_agg(r.value order by r.ordinality), '[]'::jsonb) into v_wanted
  from jsonb_array_elements(coalesce(new.content -> 'requests', '[]'::jsonb)) with ordinality r
  where r.value ? 'test_id' and not exists (
    select 1 from jsonb_array_elements(new.content -> 'requests') with ordinality e
    where e.ordinality < r.ordinality and e.value ->> 'test_id' = r.value ->> 'test_id');

  select * into v_order from public.lab_orders o where o.note_id = v_note.id for update;
  if v_order.id is null then
    if jsonb_array_length(v_wanted) = 0 then return new; end if;
    select left(string_agg(coalesce(d.value ->> 'code' || ' ', '') || (d.value ->> 'label'), '; ' order by d.ordinality), 300)
      into v_info from jsonb_array_elements(coalesce(new.content -> 'diagnoses', '[]'::jsonb)) with ordinality d;
    insert into public.lab_orders (organization_id, facility_id, visit_id, patient_id, order_number, source, note_id, requested_by,
        clinical_info, urgent)
      values (v_note.organization_id, v_note.facility_id, v_note.visit_id, v_note.patient_id,
        private.lab_order_number(v_note.organization_id, v_note.facility_id), 'consultation', v_note.id, new.signed_by,
        nullif(v_info, ''), exists (select 1 from jsonb_array_elements(v_wanted) w where (w.value ->> 'urgent')::boolean))
      returning * into v_order;
  end if;

  for v_x in select value from jsonb_array_elements(v_wanted) loop
    if not exists (select 1 from public.lab_order_items it where it.order_id = v_order.id and it.status <> 'cancelled'
                   and it.test_id = (v_x ->> 'test_id')::uuid) then
      perform private.add_lab_item(v_order, (v_x ->> 'test_id')::uuid, v_x ->> 'note', new.signed_by);
      v_added := v_added + 1;
    end if;
  end loop;
  for v_item in select * from public.lab_order_items it where it.order_id = v_order.id and it.status = 'requested'
                and not exists (select 1 from jsonb_array_elements(v_wanted) w where (w.value ->> 'test_id')::uuid = it.test_id)
                for update loop
    perform private.cancel_lab_item_row(v_item, 'amended', new.signed_by);
    v_cancelled := v_cancelled + 1;
  end loop;
  if v_added > 0 or v_cancelled > 0 then
    update public.lab_orders o set urgent = o.urgent or exists (select 1 from jsonb_array_elements(v_wanted) w where (w.value ->> 'urgent')::boolean),
        row_version = o.row_version + 1
      where o.id = v_order.id returning * into v_order;
    perform private.lab_order_audit(v_order, 'patient.lab_order', jsonb_build_object('added', v_added, 'cancelled', v_cancelled));
  end if;
  return new;
end $$;
create trigger clinical_note_versions_lab_orders after insert on public.clinical_note_versions
  for each row execute function private.lab_orders_from_note();

-- ---------------------------------------------------------------------------
-- Commands
-- ---------------------------------------------------------------------------
-- 06.04: a walk-in or external request, entered by the lab (or a doctor) for an active visit of the site.
create function public.create_lab_order(
  p_organization_id uuid, p_visit_id uuid, p_source text, p_prescriber text, p_clinical_info text, p_urgent boolean,
  p_test_ids uuid[], p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'visit', p_visit_id, 'source', p_source, 'prescriber', p_prescriber,
                       'info', p_clinical_info, 'urgent', p_urgent, 'tests', p_test_ids);
  v_existing jsonb;
  v_visit public.visits;
  v_prescriber text := nullif(private.clean_label(p_prescriber), '');
  v_info text := nullif(btrim(coalesce(p_clinical_info, '')), '');
  v_order public.lab_orders;
  v_test uuid;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('create_lab_order', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  if not (app.has_permission(p_organization_id, 'lab.specimen.manage') or app.has_permission(p_organization_id, 'lab.request')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform private.require_site_member(p_organization_id, v_visit.facility_id);
  if v_visit.status not in ('checked_in', 'in_care') then raise exception 'VISIT_NOT_ACTIVE'; end if;
  if p_source is null or p_source not in ('walk_in', 'external') or p_urgent is null then raise exception 'INVALID_REQUEST'; end if;
  if p_source = 'external' and (v_prescriber is null or char_length(v_prescriber) not between 2 and 120) then
    raise exception 'PRESCRIBER_REQUIRED';
  end if;
  if char_length(v_info) > 300 then raise exception 'INVALID_REQUEST'; end if;
  if p_test_ids is null or cardinality(p_test_ids) not between 1 and 20
     or cardinality(p_test_ids) <> (select count(distinct x) from unnest(p_test_ids) x) then
    raise exception 'INVALID_TESTS';
  end if;
  if (select count(*) from public.lab_tests t where t.organization_id = p_organization_id and t.id = any (p_test_ids)
      and t.archived_at is null) <> cardinality(p_test_ids) then
    raise exception 'INVALID_TESTS';
  end if;

  insert into public.lab_orders (organization_id, facility_id, visit_id, patient_id, order_number, source, requested_by,
      external_prescriber, clinical_info, urgent)
    values (p_organization_id, v_visit.facility_id, v_visit.id, v_visit.patient_id,
      private.lab_order_number(p_organization_id, v_visit.facility_id), p_source, v_user,
      case when p_source = 'external' then v_prescriber end, v_info, p_urgent)
    returning * into v_order;
  foreach v_test in array p_test_ids loop
    perform private.add_lab_item(v_order, v_test, null, v_user);
  end loop;
  perform private.lab_order_audit(v_order, 'patient.lab_order', jsonb_build_object('added', cardinality(p_test_ids), 'cancelled', 0));
  v_response := private.lab_order_json(v_order.id);
  perform private.idempotency_store('create_lab_order', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- 06.03: cancel a test not yet sampled. The lab, or the doctor who asked.
create function public.cancel_lab_item(
  p_organization_id uuid, p_item_id uuid, p_row_version integer, p_reason text, p_idempotency_key text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'item', p_item_id, 'version', p_row_version, 'reason', p_reason);
  v_existing jsonb;
  v_item public.lab_order_items;
  v_order public.lab_orders;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('cancel_lab_item', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  select * into v_item from public.lab_order_items it where it.organization_id = p_organization_id and it.id = p_item_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  select * into v_order from public.lab_orders o where o.id = v_item.order_id for update;
  if not (app.has_permission(p_organization_id, 'lab.specimen.manage')
          or (app.has_permission(p_organization_id, 'lab.request') and v_order.requested_by = v_user)) then
    raise exception 'PERMISSION_DENIED';
  end if;
  perform private.require_site_member(p_organization_id, v_order.facility_id);
  if v_item.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_item.status <> 'requested' then raise exception 'INVALID_TRANSITION'; end if;
  if v_reason is null or char_length(v_reason) > 200 then raise exception 'REASON_REQUIRED'; end if;
  perform private.cancel_lab_item_row(v_item, v_reason, v_user);
  update public.lab_orders o set row_version = o.row_version + 1 where o.id = v_order.id returning * into v_order;
  perform private.lab_order_audit(v_order, 'patient.lab_cancel', jsonb_build_object('cancelled', 1));
  v_response := private.lab_order_json(v_order.id);
  perform private.idempotency_store('cancel_lab_item', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

-- 06.05: the site's worklist: open orders (urgent first, then oldest) with the patient's basic details only, and
-- today's "lab only" visits still waiting for a request.
create function public.list_lab_worklist(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_orders jsonb;
  v_waiting jsonb;
begin
  perform private.require_user();
  perform private.require_permission(p_organization_id, 'lab.worklist.read');
  perform private.require_site_member(p_organization_id, p_facility_id);
  select coalesce(jsonb_agg(x.j order by x.urgent desc, x.created_at), '[]'::jsonb) into v_orders from (
    select o.urgent, o.created_at, private.lab_order_json(o.id) || private.lab_patient_json(o.patient_id) as j
    from public.lab_orders o
    where o.organization_id = p_organization_id and o.facility_id = p_facility_id
      and exists (select 1 from public.lab_order_items it where it.order_id = o.id and it.status in ('requested', 'collected'))
  ) x;
  select coalesce(jsonb_agg(jsonb_build_object('visit_id', v.id, 'ticket_number', v.ticket_number, 'checked_in_at', v.checked_in_at,
           'priority', v.priority) || private.lab_patient_json(v.patient_id) order by v.checked_in_at), '[]'::jsonb) into v_waiting
  from public.visits v
  where v.organization_id = p_organization_id and v.facility_id = p_facility_id and v.visit_type = 'lab_only'
    and v.status in ('checked_in', 'in_care')
    and not exists (select 1 from public.lab_orders o where o.visit_id = v.id);
  perform private.write_audit(p_organization_id, p_facility_id, 'lab.worklist_open', 'facility', p_facility_id,
    jsonb_build_object('orders', jsonb_array_length(v_orders), 'waiting', jsonb_array_length(v_waiting)));
  return jsonb_build_object('orders', v_orders, 'waiting', v_waiting);
end $$;

-- 06.03: a visit's orders, for its nurses and doctors (consultation page) and the lab.
create function public.list_visit_lab_orders(p_organization_id uuid, p_visit_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_visit public.visits;
begin
  perform private.require_user();
  if not ((app.has_permission(p_organization_id, 'clinical.read') and app.has_permission(p_organization_id, 'clinical.write'))
          or app.has_permission(p_organization_id, 'lab.worklist.read')) then
    raise exception 'PERMISSION_DENIED';
  end if;
  select * into v_visit from public.visits v where v.organization_id = p_organization_id and v.id = p_visit_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if not app.can_access_facility(p_organization_id, v_visit.facility_id) then raise exception 'PERMISSION_DENIED'; end if;
  return coalesce((select jsonb_agg(private.lab_order_json(o.id) order by o.created_at)
                   from public.lab_orders o where o.visit_id = p_visit_id), '[]'::jsonb);
end $$;

revoke execute on function public.create_lab_order, public.cancel_lab_item, public.list_lab_worklist, public.list_visit_lab_orders
  from public, anon;
grant execute on function public.create_lab_order, public.cancel_lab_item, public.list_lab_worklist, public.list_visit_lab_orders
  to authenticated;
revoke execute on function private.move_merged_lab_orders, private.lab_order_number, private.add_lab_item,
  private.cancel_lab_item_row, private.lab_order_audit, private.lab_order_json, private.lab_patient_json,
  private.lab_orders_from_note from public;
