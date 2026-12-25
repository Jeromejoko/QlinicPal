-- UAT batch 3, PR A (docs/feature-specs/uat-batch3-lab-tests.md): the lab test list.
--
-- UAT-50 (as decided on 25 Dec 2026): a test needs a price before it can be ordered. 0 is a price: the test is free.
--   * create_lab_order refuses a test with no price (TEST_NO_PRICE), unless the request or the visit is urgent:
--     emergency care is never blocked by billing. The walk-in request goes through create_lab_order, so it follows.
--   * A free test adds no bill line (a 0 line would sit on a draft bill and hold the sample until "paid").
--     Its reagents still leave stock when its first result is entered, as for any test.
--   * No doctor approval: the lab adds and changes its own tests (lab.catalog.manage), and only Lab prices
--     (lab.price.manage) or price.manage set prices, as before.
--   * A test ordered from a signed consultation is never refused here (a signed note is never blocked); the
--     consultation offers only priced tests (TD-280).
-- UAT-48: list_lab_services_without_test lists lab services with a price but no test behind them, so the test list
--   can flag them.
-- UAT-51: list_lab_tests also gives each test's orders in the last 90 days (the picker shows the most-ordered first)
--   and whether it can be ordered.

-- ---------------------------------------------------------------------------
-- Can a test be ordered (a price in the clinic's currency, 0 included)?
-- ---------------------------------------------------------------------------
create function private.lab_test_orderable(p_test_id uuid) returns boolean
language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.lab_tests t
      join public.services s on s.id = t.service_id and s.archived_at is null
      join public.organizations o on o.id = t.organization_id
      cross join lateral (select * from private.current_price(s.id)) p
    where t.id = p_test_id and t.archived_at is null and p.id is not null and p.currency = o.default_currency);
$$;
revoke execute on function private.lab_test_orderable from public;

-- ---------------------------------------------------------------------------
-- A test on a request: a free test (price 0) gets no bill line.
-- ---------------------------------------------------------------------------
create or replace function private.add_lab_item(p_order public.lab_orders, p_test_id uuid, p_note text, p_user uuid) returns void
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
  if v_price.amount_minor = 0 then
    update public.lab_order_items it set price_minor = 0 where it.id = v_item;
    return;
  end if;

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

-- ---------------------------------------------------------------------------
-- A request from the lab (walk-in, outside prescription): every test needs a price, unless urgent.
-- ---------------------------------------------------------------------------
create or replace function public.create_lab_order(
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
  -- UAT-50: no price, no request; an urgent request or an urgent visit is never held up by a missing price.
  if not p_urgent and v_visit.priority <> 'urgent'
     and exists (select 1 from unnest(p_test_ids) x where not private.lab_test_orderable(x)) then
    raise exception 'TEST_NO_PRICE';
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

-- ---------------------------------------------------------------------------
-- The test list: orders in the last 90 days and whether each test can be ordered.
-- ---------------------------------------------------------------------------
create or replace function public.list_lab_tests(p_organization_id uuid, p_include_archived boolean default false) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_user();
  if not app.is_member(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  return coalesce((select jsonb_agg(private.lab_test_json(t.id)
                     || jsonb_build_object('orderable', private.lab_test_orderable(t.id),
                          'recent_orders', (select count(*) from public.lab_order_items it
                                            where it.organization_id = t.organization_id and it.test_id = t.id
                                              and it.status <> 'cancelled' and it.created_at > now() - interval '90 days'))
                     order by t.archived_at nulls first, t.section, lower(t.name))
                   from public.lab_tests t
                   where t.organization_id = p_organization_id and (p_include_archived or t.archived_at is null)),
                  '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------------------
-- UAT-48: lab services with a price but no test behind them (they cannot be ordered from the lab).
-- ---------------------------------------------------------------------------
create function public.list_lab_services_without_test(p_organization_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.require_user();
  if not app.is_member(p_organization_id) then raise exception 'PERMISSION_DENIED'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'code', s.code,
                       'amount_minor', p.amount_minor, 'currency', p.currency) order by lower(s.name))
                   from public.services s
                   cross join lateral (select * from private.current_price(s.id)) p
                   where s.organization_id = p_organization_id and s.category = 'laboratory' and s.archived_at is null
                     and p.id is not null
                     and not exists (select 1 from public.lab_tests t where t.service_id = s.id and t.archived_at is null)),
                  '[]'::jsonb);
end $$;
revoke execute on function public.list_lab_services_without_test from public, anon;
grant execute on function public.list_lab_services_without_test to authenticated;
