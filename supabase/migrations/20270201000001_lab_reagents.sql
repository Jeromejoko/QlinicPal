-- Backlog 14 Dec 2026, tasks 14 and 15: lab reagents.
--
-- 1. The setup checklist gets a "Reagents" step: done when every active lab test says which stock items it uses.
--    (A clinic with no lab tests has nothing to do.)
-- 2. record_lab_extra_use: when a test is run again (rerun, or the first run failed), the lab records the reagents used
--    again. They leave the site's laboratory location like the first run's; what is missing is a shortfall, never a block.
--    The movements carry source_type 'lab_rerun' so the automatic first-run use still happens once, whatever the order.
-- Task 14 itself (demo lab items, a Laboratory location, reagents for GE and GLY) is in scripts/demo-clinic/seed.ts.

-- ---------------------------------------------------------------------------
-- 1. Setup checklist.
-- ---------------------------------------------------------------------------
create function private.tests_without_reagents(p_organization_id uuid)
returns integer
language sql stable
set search_path = ''
as $$
  select count(*)::integer from public.lab_tests t
  where t.organization_id = p_organization_id and t.archived_at is null
    and not exists (select 1 from public.lab_test_reagents r where r.test_id = t.id);
$$;
revoke execute on function private.tests_without_reagents(uuid) from public;

create or replace function public.setup_progress(p_organization_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    'tests_without_reagents', private.tests_without_reagents(p_organization_id),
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
      'reagents', private.tests_without_reagents(p_organization_id) = 0,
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
end $function$;

-- ---------------------------------------------------------------------------
-- 2. Extra use for a rerun or a failed test.
-- ---------------------------------------------------------------------------
alter table public.stock_movements drop constraint stock_movements_source_type_check;
alter table public.stock_movements add constraint stock_movements_source_type_check check (source_type = any (array[
  'lab_item', 'lab_rerun', 'adjustment', 'count', 'goods_receipt', 'dispensation_line', 'dispensation_return',
  'counter_sale_line', 'counter_sale_return']));
alter table public.stock_shortfalls drop constraint stock_shortfalls_source_type_check;
alter table public.stock_shortfalls add constraint stock_shortfalls_source_type_check
  check (source_type = any (array['lab_item', 'lab_rerun']));

create function public.record_lab_extra_use(p_organization_id uuid, p_item_id uuid, p_reason text, p_note text,
  p_idempotency_key text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'item', p_item_id, 'reason', p_reason, 'note', p_note);
  v_existing jsonb;
  v_i public.lab_order_items;
  v_facility uuid;
  v_location uuid;
  v_r record;
  v_left numeric;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_used jsonb := '[]'::jsonb;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('record_lab_extra_use', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'lab.result.enter');
  if p_reason is null or p_reason not in ('rerun', 'failed') or char_length(coalesce(v_note, '')) > 200 then
    raise exception 'INVALID_REQUEST';
  end if;
  select * into v_i from public.lab_order_items i where i.organization_id = p_organization_id and i.id = p_item_id for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  select o.facility_id into v_facility from public.lab_orders o where o.id = v_i.order_id;
  perform private.require_site_member(p_organization_id, v_facility);
  if not exists (select 1 from public.lab_test_reagents r where r.test_id = v_i.test_id) then raise exception 'NO_REAGENTS'; end if;
  -- Only a test whose sample was taken can be run again.
  if v_i.status not in ('collected', 'resulted', 'validated') then raise exception 'INVALID_TRANSITION'; end if;

  select l.id into v_location from public.stock_locations l
    where l.facility_id = v_facility and l.kind = 'laboratory' and not l.archived order by l.created_at limit 1;
  for v_r in select r.item_id, r.quantity, it.name, it.unit from public.lab_test_reagents r
             join public.inventory_items it on it.id = r.item_id where r.test_id = v_i.test_id order by r.item_id loop
    v_left := v_r.quantity;
    if v_location is not null then
      perform private.lock_location_item(v_location, v_r.item_id);
      v_left := private.take_stock(p_organization_id, v_facility, v_location, v_r.item_id, v_r.quantity, null, 'out', 'lab_test',
        null, left(case p_reason when 'rerun' then 'Reprise' else 'Test raté' end || coalesce(' : ' || v_note, ''), 300),
        gen_random_uuid(), v_user, 'lab_rerun', v_i.id);
    end if;
    if v_left > 0 then
      insert into public.stock_shortfalls (organization_id, facility_id, location_id, item_id, quantity, source_type, source_id)
        values (p_organization_id, v_facility, v_location, v_r.item_id, v_left, 'lab_rerun', v_i.id);
    end if;
    v_used := v_used || jsonb_build_object('item_id', v_r.item_id, 'item_name', v_r.name, 'unit', v_r.unit,
      'quantity', v_r.quantity, 'missing', v_left);
  end loop;

  perform private.write_audit(p_organization_id, v_facility, 'lab.extra_use', 'lab_order_item', v_i.id,
    jsonb_build_object('reason', p_reason, 'items', jsonb_array_length(v_used)));
  v_response := jsonb_build_object('item_id', v_i.id, 'reason', p_reason, 'used', v_used,
    'no_laboratory', v_location is null);
  perform private.idempotency_store('record_lab_extra_use', p_idempotency_key, v_request, v_response);
  return v_response;
end $$;

revoke execute on function public.record_lab_extra_use(uuid, uuid, text, text, text) from public, anon;
grant execute on function public.record_lab_extra_use(uuid, uuid, text, text, text) to authenticated;
