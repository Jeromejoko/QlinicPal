-- Screen standard, phase 5 (docs/feature-specs/screen-standard-phase-5.md, ADR 0015): the small numbers in the menu.
--
-- NEEDS HUMAN REVIEW. One new function that only counts: no table, column, policy, permission or row changes, and no name,
-- amount or medical content is returned. The app works before and after this file (TD-321).

-- What waits for the signed-in person at one site they work at. A key is there only for who may handle it:
--   approvals:   what they decide, never their own requests (the same rules as dashboard_summary);
--   stock_low:   items under their minimum, of the kinds of stock they may see (as stock_alerts);
--   to_give:     tickets at "To give" on today's Pharmacy board, from the board itself so that the numbers never differ;
--   my_to_close: their own consultations of earlier days never finished (as today_board).
create function public.menu_counts(p_organization_id uuid, p_facility_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := private.require_user();
  v_me uuid;
  v_today date;
  v_approves boolean := app.has_permission(p_organization_id, 'expense.approve');
  v_adjusts boolean := app.has_permission(p_organization_id, 'stock.adjust.approve');
  v_result jsonb;
begin
  select m.id into v_me from public.memberships m
    where m.organization_id = p_organization_id and m.user_id = v_user and m.status = 'active';
  if v_me is null then raise exception 'PERMISSION_DENIED'; end if;
  if not exists (select 1 from public.facilities f where f.organization_id = p_organization_id and f.id = p_facility_id)
     or not app.can_access_facility(p_organization_id, p_facility_id) then
    raise exception 'NOT_FOUND';
  end if;
  v_today := (now() at time zone private.site_timezone(p_organization_id, p_facility_id))::date;

  v_result := jsonb_build_object('approvals', jsonb_strip_nulls(jsonb_build_object(
    'billing', case when app.has_permission(p_organization_id, 'discount.approve') or app.has_permission(p_organization_id, 'invoice.void')
                        or app.has_permission(p_organization_id, 'refund.issue') then
      (select count(*) from public.billing_adjustments b
       where b.organization_id = p_organization_id and b.facility_id = p_facility_id and b.status = 'pending' and b.requested_by <> v_user
         and app.has_permission(p_organization_id, private.adjustment_permission(b.kind))) end,
    'expenses', case when v_approves then
      (select count(*) from public.expenses e
       where e.organization_id = p_organization_id and e.facility_id = p_facility_id and e.status = 'pending' and e.requested_by <> v_user) end,
    'supplier_bills', case when v_approves then
      (select count(*) from public.supplier_bills b
       where b.organization_id = p_organization_id and b.facility_id = p_facility_id and b.status = 'pending' and b.requested_by <> v_user) end,
    'stock_adjustments', case when v_adjusts then
      (select count(*) from public.stock_adjustments a
       where a.organization_id = p_organization_id and a.facility_id = p_facility_id and a.status = 'pending' and a.requested_by <> v_user) end,
    'stock_counts', case when v_adjusts then
      (select count(*) from public.stock_counts c
       where c.organization_id = p_organization_id and c.facility_id = p_facility_id and c.status = 'submitted' and c.submitted_by <> v_user) end,
    'cash_sessions', case when app.has_permission(p_organization_id, 'cash_session.reconcile') then
      (select count(*) from public.cash_sessions c
       where c.organization_id = p_organization_id and c.facility_id = p_facility_id and c.status = 'closed' and c.cashier_id <> v_user) end)));

  if app.has_permission(p_organization_id, 'stock.read') or app.has_permission(p_organization_id, 'stock.movement.post') then
    v_result := v_result || jsonb_build_object('stock_low', (
      select count(*) from public.inventory_items i
      where i.organization_id = p_organization_id and not i.archived and i.min_level > 0
        and private.can_see_category(p_organization_id, i.category_id)
        and coalesce((select sum(m.quantity) from public.stock_movements m join public.stock_lots t on t.id = m.lot_id
                      where m.item_id = i.id and m.facility_id = p_facility_id
                        and (t.expiry_date is null or t.expiry_date >= v_today)), 0) < i.min_level));
  end if;

  if app.has_permission(p_organization_id, 'pharmacy.dispense')
     and exists (select 1 from public.stock_locations l where l.organization_id = p_organization_id
                   and l.facility_id = p_facility_id and l.kind = 'pharmacy') then
    v_result := v_result || jsonb_build_object('to_give', (
      select count(*) from jsonb_array_elements(
        public.list_pharmacy_board(p_organization_id, p_facility_id, false, null) -> 'tickets') t
      where t.value ->> 'stage' = 'give'));
  end if;

  if app.has_permission(p_organization_id, 'visit.close_clinical') then
    v_result := v_result || jsonb_build_object('my_to_close', (
      select count(*) from public.visits v
      where v.organization_id = p_organization_id and v.facility_id = p_facility_id and v.ticket_date < v_today
        and v.with_membership_id = v_me and private.board_column(v) = 'with_doctor'));
  end if;
  return v_result;
end $$;
revoke execute on function public.menu_counts(uuid, uuid) from public, anon;
grant execute on function public.menu_counts(uuid, uuid) to authenticated;
