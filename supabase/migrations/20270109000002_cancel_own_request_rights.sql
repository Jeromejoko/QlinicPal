-- Epic 10 (10.02): found by the permission sweep (tests/db/access-sweep.test.ts).
-- "Cancel my own request" commands checked only that the caller had made the request, not that they still work at the
-- clinic with the right to make it. A suspended or removed colleague, or one whose role was taken away, could still
-- withdraw a pending expense, supplier bill or stock adjustment. Each now first requires the same permission as making
-- the request; that check also refuses anyone who is not an active member. Nothing else changes.

CREATE OR REPLACE FUNCTION public.cancel_expense(p_organization_id uuid, p_expense_id uuid, p_row_version integer, p_idempotency_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'expense', p_expense_id, 'version', p_row_version);
  v_existing jsonb;
  v_e public.expenses;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('cancel_expense', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'expense.create');
  select * into v_e from public.expenses e
    where e.organization_id = p_organization_id and e.id = p_expense_id and e.requested_by = v_user for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_e.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_e.status <> 'pending' then raise exception 'INVALID_TRANSITION'; end if;
  update public.expenses e set status = 'cancelled', row_version = e.row_version + 1 where e.id = v_e.id;
  perform private.expense_audit(v_e.id, 'expense.cancel');
  v_response := private.expense_json(v_e.id);
  perform private.idempotency_store('cancel_expense', p_idempotency_key, v_request, v_response);
  return v_response;
end $function$;

CREATE OR REPLACE FUNCTION public.cancel_supplier_bill(p_organization_id uuid, p_bill_id uuid, p_row_version integer, p_idempotency_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'bill', p_bill_id, 'version', p_row_version);
  v_existing jsonb;
  v_b public.supplier_bills;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('cancel_supplier_bill', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'expense.create');
  select * into v_b from public.supplier_bills b
    where b.organization_id = p_organization_id and b.id = p_bill_id and b.requested_by = v_user for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if v_b.row_version <> p_row_version then raise exception 'CONFLICT'; end if;
  if v_b.status <> 'pending' then raise exception 'INVALID_TRANSITION'; end if;
  update public.supplier_bills b set status = 'cancelled', row_version = b.row_version + 1 where b.id = v_b.id;
  perform private.bill_audit(v_b.id, 'supplier_bill.cancel');
  v_response := private.bill_json(v_b.id);
  perform private.idempotency_store('cancel_supplier_bill', p_idempotency_key, v_request, v_response);
  return v_response;
end $function$;

CREATE OR REPLACE FUNCTION public.cancel_stock_adjustment(p_organization_id uuid, p_adjustment_id uuid, p_row_version integer, p_idempotency_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_user uuid := private.require_user();
  v_request jsonb := jsonb_build_object('org', p_organization_id, 'adjustment', p_adjustment_id, 'version', p_row_version);
  v_existing jsonb;
  v_a public.stock_adjustments;
  v_response jsonb;
begin
  v_existing := private.idempotency_lookup('cancel_stock_adjustment', p_idempotency_key, v_request);
  if v_existing is not null then return v_existing; end if;
  perform private.require_permission(p_organization_id, 'stock.adjust.request');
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
end $function$;
