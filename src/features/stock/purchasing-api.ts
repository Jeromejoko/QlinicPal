import type { CurrencyCode } from "@/lib/money";
import { call } from "./api";

/** 08.10, 08.11, 08.15-08.17: alerts, purchase orders, goods received, valuation. Suppliers use finance/payables-api. */

// Alerts -----------------------------------------------------------------------------------------------------------
export const ALERT_DAYS = [30, 60, 90, 180] as const;
export interface LowStock {
  itemId: string; itemName: string; unit: string; categoryName: string; facilityId: string; siteName: string; minLevel: number;
  usable: number; onOrder: number;
}
export interface Expiring {
  lotId: string; itemId: string; itemName: string; unit: string; batchNumber: string | null; expiryDate: string; locationId: string;
  locationName: string; siteName: string; quantity: number; expired: boolean;
}
export const loadAlerts = (organizationId: string, days: number) =>
  call<{ low: { item_id: string; item_name: string; unit: string; category_name: string; facility_id: string; site_name: string;
    min_level: number | string; usable: number | string; on_order: number | string }[];
    expiring: { lot_id: string; item_id: string; item_name: string; unit: string; batch_number: string | null; expiry_date: string;
      location_id: string; location_name: string; site_name: string; quantity: number | string; expired: boolean }[] }>(
    "stock_alerts", { p_organization_id: organizationId, p_facility_id: null, p_days: days })
    .then((r) => ({
      low: r.low.map((x): LowStock => ({ itemId: x.item_id, itemName: x.item_name, unit: x.unit, categoryName: x.category_name,
        facilityId: x.facility_id, siteName: x.site_name, minLevel: Number(x.min_level), usable: Number(x.usable),
        onOrder: Number(x.on_order) })),
      expiring: r.expiring.map((x): Expiring => ({ lotId: x.lot_id, itemId: x.item_id, itemName: x.item_name, unit: x.unit,
        batchNumber: x.batch_number, expiryDate: x.expiry_date, locationId: x.location_id, locationName: x.location_name,
        siteName: x.site_name, quantity: Number(x.quantity), expired: x.expired })) }));

// Purchase orders --------------------------------------------------------------------------------------------------
export type OrderStatus = "draft" | "ordered" | "partially_received" | "received" | "cancelled" | "closed";
/** Still to order or to receive. */
export const isOpenOrder = (status: OrderStatus) => ["draft", "ordered", "partially_received"].includes(status);
export interface OrderLine {
  id: string; itemId: string; itemName: string; unit: string; tracksBatches: boolean; quantity: number; unitCostMinor: number;
  lineTotalMinor: number; receivedQuantity: number;
}
export interface GoodsReceipt {
  id: string; receiptNumber: string; locationName: string; reference: string | null; note: string | null; valueMinor: number;
  receivedByName: string | null; receivedAt: string;
}
export interface PurchaseOrder {
  id: string; orderNumber: string; facilityId: string; siteName: string; timezone: string; supplierId: string; supplierName: string;
  status: OrderStatus; expectedDate: string | null; note: string | null; currency: CurrencyCode; totalMinor: number;
  createdByName: string | null; createdAt: string; orderedByName: string | null; orderedAt: string | null; endedByName: string | null;
  endedAt: string | null; endNote: string | null; rowVersion: number; lines: OrderLine[]; receipts: GoodsReceipt[];
  canEdit: boolean; canReceive: boolean; canCancel: boolean; canClose: boolean;
}
type OrderJson = { id: string; order_number: string; facility_id: string; site_name: string; timezone: string; supplier_id: string;
  supplier_name: string; status: OrderStatus; expected_date: string | null; note: string | null; currency: CurrencyCode;
  total_minor: number | string; created_by_name: string | null; created_at: string; ordered_by_name: string | null;
  ordered_at: string | null; ended_by_name: string | null; ended_at: string | null; end_note: string | null; row_version: number;
  can_edit: boolean; can_receive: boolean; can_cancel: boolean; can_close: boolean;
  lines: { id: string; item_id: string; item_name: string; unit: string; tracks_batches: boolean; quantity: number | string;
    unit_cost_minor: number | string; line_total_minor: number | string; received_quantity: number | string }[];
  receipts: { id: string; receipt_number: string; location_name: string; reference: string | null; note: string | null;
    value_minor: number | string; received_by_name: string | null; received_at: string }[] };
const toOrder = (o: OrderJson): PurchaseOrder => ({ id: o.id, orderNumber: o.order_number, facilityId: o.facility_id,
  siteName: o.site_name, timezone: o.timezone, supplierId: o.supplier_id, supplierName: o.supplier_name, status: o.status,
  expectedDate: o.expected_date, note: o.note, currency: o.currency, totalMinor: Number(o.total_minor),
  createdByName: o.created_by_name, createdAt: o.created_at, orderedByName: o.ordered_by_name, orderedAt: o.ordered_at,
  endedByName: o.ended_by_name, endedAt: o.ended_at, endNote: o.end_note, rowVersion: o.row_version, canEdit: o.can_edit,
  canReceive: o.can_receive, canCancel: o.can_cancel, canClose: o.can_close,
  lines: o.lines.map((l) => ({ id: l.id, itemId: l.item_id, itemName: l.item_name, unit: l.unit, tracksBatches: l.tracks_batches,
    quantity: Number(l.quantity), unitCostMinor: Number(l.unit_cost_minor), lineTotalMinor: Number(l.line_total_minor),
    receivedQuantity: Number(l.received_quantity) })),
  receipts: o.receipts.map((g) => ({ id: g.id, receiptNumber: g.receipt_number, locationName: g.location_name, reference: g.reference,
    note: g.note, valueMinor: Number(g.value_minor), receivedByName: g.received_by_name, receivedAt: g.received_at })) });

export const listOrders = (organizationId: string, from: string, to: string) =>
  call<{ can_manage: boolean; orders: OrderJson[] }>("list_purchase_orders", { p_organization_id: organizationId, p_from: from, p_to: to })
    .then((r) => ({ canManage: r.can_manage, orders: r.orders.map(toOrder) }));
export const saveOrder = (organizationId: string, o: { order: PurchaseOrder | null; facilityId: string; supplierId: string;
  expectedDate: string; note: string; lines: { itemId: string; quantity: number; unitCostMinor: number }[] }, idempotencyKey: string) =>
  call<OrderJson>("save_purchase_order", { p_organization_id: organizationId, p_order_id: o.order?.id ?? null,
    p_row_version: o.order?.rowVersion ?? null, p_facility_id: o.facilityId, p_supplier_id: o.supplierId,
    p_expected_date: o.expectedDate || null, p_note: o.note.trim() || null,
    p_lines: o.lines.map((l) => ({ item_id: l.itemId, quantity: l.quantity, unit_cost_minor: l.unitCostMinor })),
    p_idempotency_key: idempotencyKey }).then(toOrder);
export const placeOrder = (organizationId: string, o: PurchaseOrder, idempotencyKey: string) =>
  call<OrderJson>("place_purchase_order", { p_organization_id: organizationId, p_order_id: o.id, p_row_version: o.rowVersion,
    p_idempotency_key: idempotencyKey }).then(toOrder);
export const endOrder = (organizationId: string, o: PurchaseOrder, note: string, idempotencyKey: string) =>
  call<OrderJson>("end_purchase_order", { p_organization_id: organizationId, p_order_id: o.id, p_row_version: o.rowVersion,
    p_note: note.trim() || null, p_idempotency_key: idempotencyKey }).then(toOrder);
export const receiveOrder = (organizationId: string, o: PurchaseOrder, r: { locationId: string; reference: string; note: string;
  lines: { lineId: string; quantity: number; batchNumber: string; expiryDate: string; unitCostMinor: number | null }[] },
  idempotencyKey: string) =>
  call<OrderJson>("receive_purchase_order", { p_organization_id: organizationId, p_order_id: o.id, p_row_version: o.rowVersion,
    p_location_id: r.locationId, p_reference: r.reference.trim() || null, p_note: r.note.trim() || null,
    p_lines: r.lines.map((l) => ({ line_id: l.lineId, quantity: l.quantity, batch_number: l.batchNumber.trim() || null,
      expiry_date: l.expiryDate || null, unit_cost_minor: l.unitCostMinor })),
    p_idempotency_key: idempotencyKey }).then(toOrder);

// Valuation --------------------------------------------------------------------------------------------------------
export interface Valuation {
  currency: CurrencyCode; totalMinor: number; expiredMinor: number; uncostedItems: number;
  items: { itemId: string; itemName: string; unit: string; categoryName: string; quantity: number; valueMinor: number;
    uncostedQuantity: number; expiredValueMinor: number }[];
  categories: { categoryName: string; valueMinor: number }[];
}
export const loadValuation = (organizationId: string) =>
  call<{ currency: CurrencyCode; total_minor: number | string; expired_minor: number | string; uncosted_items: number;
    items: { item_id: string; item_name: string; unit: string; category_name: string; quantity: number | string;
      value_minor: number | string; uncosted_quantity: number | string; expired_value_minor: number | string }[];
    categories: { category_name: string; value_minor: number | string }[] }>(
    "stock_valuation", { p_organization_id: organizationId, p_facility_id: null })
    .then((r): Valuation => ({ currency: r.currency, totalMinor: Number(r.total_minor), expiredMinor: Number(r.expired_minor),
      uncostedItems: Number(r.uncosted_items),
      items: r.items.map((i) => ({ itemId: i.item_id, itemName: i.item_name, unit: i.unit, categoryName: i.category_name,
        quantity: Number(i.quantity), valueMinor: Number(i.value_minor), uncostedQuantity: Number(i.uncosted_quantity),
        expiredValueMinor: Number(i.expired_value_minor) })),
      categories: r.categories.map((c) => ({ categoryName: c.category_name, valueMinor: Number(c.value_minor) })) }));
