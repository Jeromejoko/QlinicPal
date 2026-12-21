import { getSupabase } from "@/lib/supabase";
import type { CurrencyCode } from "@/lib/money";

/** 08.01-08.05, 08.07: catalogue, categories, locations, stock in and out, batches. */
export async function call<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await getSupabase().rpc(name, args);
  if (error) throw error;
  return data as T;
}

export type LocationKind = "store" | "pharmacy" | "laboratory" | "ward" | "other";
export const LOCATION_KINDS: LocationKind[] = ["store", "pharmacy", "laboratory", "ward", "other"];
export type OutReason = "department" | "care" | "supplier_return" | "other";
export const OUT_REASONS: OutReason[] = ["department", "care", "supplier_return", "other"];

export interface StockCategory { id: string; name: string; kind: CategoryKind; archived: boolean; rowVersion: number }
export type CategoryKind = "medicine" | "consumable" | "lab" | "equipment" | "other";

export interface Item {
  id: string; name: string; code: string | null; unit: string; categoryId: string; categoryName: string; tracksBatches: boolean;
  minLevel: number; archived: boolean; rowVersion: number;
  /** 11.01: the selling price, from the billing service the item is linked to (none when not sold). */
  serviceId: string | null; serviceName: string | null; priceMinor: number | null; currency: CurrencyCode | null;
  /** What the item's category holds (tasks 11-13): a medicine without a price is flagged. */
  categoryKind: CategoryKind;
  /** TD-194: sold at the counter only once the prescriber and where the prescription is from are recorded. */
  prescriptionOnly: boolean;
}
export interface Location {
  id: string; facilityId: string; siteName: string; name: string; kind: LocationKind; departmentId: string | null;
  departmentName: string | null; archived: boolean; rowVersion: number;
}
export interface Setup {
  canManage: boolean; canMove: boolean; categories: StockCategory[]; items: Item[]; locations: Location[];
  /** Backlog task 13: the item kinds this person sees, adds to the catalogue, and receives or moves between stores. */
  kinds: CategoryKind[]; addKinds: CategoryKind[]; receiveKinds: CategoryKind[];
  departments: { id: string; facilityId: string; name: string }[]; suppliers: { id: string; name: string }[];
}

type CategoryJson = { id: string; name: string; kind?: CategoryKind; archived: boolean; row_version: number };
type ItemJson = { id: string; name: string; code: string | null; unit: string; category_id: string; category_name: string;
  tracks_batches: boolean; min_level: number | string; archived: boolean; row_version: number; service_id?: string | null;
  service_name?: string | null; price_minor?: number | string | null; currency?: CurrencyCode | null; category_kind?: CategoryKind;
  prescription_only?: boolean };
export type LocationJson = { id: string; facility_id: string; site_name: string; name: string; kind: LocationKind; department_id: string | null;
  department_name: string | null; archived: boolean; row_version: number };
const toCategory = (c: CategoryJson): StockCategory => ({ id: c.id, name: c.name, kind: c.kind ?? "other", archived: c.archived,
  rowVersion: c.row_version });
const toItem = (i: ItemJson): Item => ({ id: i.id, name: i.name, code: i.code, unit: i.unit, categoryId: i.category_id,
  categoryName: i.category_name, tracksBatches: i.tracks_batches, minLevel: Number(i.min_level), archived: i.archived,
  rowVersion: i.row_version, serviceId: i.service_id ?? null, serviceName: i.service_name ?? null,
  priceMinor: i.price_minor === null || i.price_minor === undefined ? null : Number(i.price_minor), currency: i.currency ?? null,
  categoryKind: i.category_kind ?? "other", prescriptionOnly: i.prescription_only ?? false });
export const toItemJson = toItem;
/** A medicine (in a medicines category) that cannot be sold or billed yet (task 12). */
export const needsPrice = (i: Item) => i.categoryKind === "medicine" && !i.archived && i.priceMinor === null;
export const toLocation = (l: LocationJson): Location => ({ id: l.id, facilityId: l.facility_id, siteName: l.site_name, name: l.name,
  kind: l.kind, departmentId: l.department_id, departmentName: l.department_name, archived: l.archived, rowVersion: l.row_version });

export const ALL_KINDS: CategoryKind[] = ["medicine", "consumable", "lab", "equipment", "other"];

export const loadSetup = (organizationId: string) =>
  call<{ can_manage: boolean; can_move: boolean; categories: CategoryJson[]; items: ItemJson[]; locations: LocationJson[];
    kinds?: CategoryKind[]; add_kinds?: CategoryKind[]; receive_kinds?: CategoryKind[];
    departments: { id: string; facility_id: string; name: string }[]; suppliers: { id: string; name: string }[] }>(
    "list_stock_setup", { p_organization_id: organizationId })
    .then((r): Setup => ({ canManage: r.can_manage, canMove: r.can_move, categories: r.categories.map(toCategory),
      kinds: r.kinds ?? ALL_KINDS, addKinds: r.add_kinds ?? (r.can_manage ? ALL_KINDS : []),
      receiveKinds: r.receive_kinds ?? (r.can_move ? ALL_KINDS : []),
      items: r.items.map(toItem), locations: r.locations.map(toLocation),
      departments: r.departments.map((d) => ({ id: d.id, facilityId: d.facility_id, name: d.name })), suppliers: r.suppliers }));

export const saveCategory = (organizationId: string, c: { id?: string; rowVersion?: number; name: string; archived?: boolean },
  idempotencyKey: string) =>
  call<CategoryJson>("save_stock_category", { p_organization_id: organizationId, p_category_id: c.id ?? null,
    p_row_version: c.rowVersion ?? null, p_name: c.name, p_archived: c.archived ?? false, p_idempotency_key: idempotencyKey })
    .then(toCategory);
export const saveItem = (organizationId: string, i: { id?: string; rowVersion?: number; categoryId: string; name: string;
  code: string; unit: string; tracksBatches: boolean; minLevel: number; archived?: boolean }, idempotencyKey: string) =>
  call<ItemJson>("save_inventory_item", { p_organization_id: organizationId, p_item_id: i.id ?? null, p_row_version: i.rowVersion ?? null,
    p_category_id: i.categoryId, p_name: i.name, p_code: i.code.trim() || null, p_unit: i.unit, p_tracks_batches: i.tracksBatches,
    p_min_level: i.minLevel, p_archived: i.archived ?? false, p_idempotency_key: idempotencyKey }).then(toItem);
export const saveLocation = (organizationId: string, l: { id?: string; rowVersion?: number; facilityId: string; name: string;
  kind: LocationKind; departmentId: string | null; archived?: boolean }, idempotencyKey: string) =>
  call<LocationJson>("save_stock_location", { p_organization_id: organizationId, p_facility_id: l.facilityId,
    p_location_id: l.id ?? null, p_row_version: l.rowVersion ?? null, p_name: l.name, p_kind: l.kind,
    p_department_id: l.departmentId, p_archived: l.archived ?? false, p_idempotency_key: idempotencyKey }).then(toLocation);

export interface Lot { lotId: string; batchNumber: string | null; expiryDate: string | null; expired: boolean; quantity: number }
export interface Moved {
  groupId: string; item: Item; location: Location; onHand: number; lots: Lot[];
  moved: { lotId: string; batchNumber: string | null; expiryDate: string | null; quantity: number }[];
}
type LotJson = { lot_id: string; batch_number: string | null; expiry_date: string | null; expired: boolean; quantity: number | string };
const toLot = (l: LotJson): Lot => ({ lotId: l.lot_id, batchNumber: l.batch_number, expiryDate: l.expiry_date, expired: l.expired,
  quantity: Number(l.quantity) });
export type MovedJson = { group_id: string; item: ItemJson; location: LocationJson; on_hand: number | string; lots: LotJson[];
  moved: { lot_id: string; batch_number: string | null; expiry_date: string | null; quantity: number | string }[] };
export const toMoved = (m: MovedJson): Moved => ({ groupId: m.group_id, item: toItem(m.item), location: toLocation(m.location),
  onHand: Number(m.on_hand), lots: m.lots.map(toLot),
  moved: m.moved.map((x) => ({ lotId: x.lot_id, batchNumber: x.batch_number, expiryDate: x.expiry_date, quantity: Number(x.quantity) })) });

export const receiveStock = (organizationId: string, r: { locationId: string; itemId: string; quantity: number; batchNumber: string;
  expiryDate: string; unitCostMinor: number | null; supplierId: string | null; reference: string; note: string }, idempotencyKey: string) =>
  call<MovedJson>("receive_stock", { p_organization_id: organizationId, p_location_id: r.locationId, p_item_id: r.itemId,
    p_quantity: r.quantity, p_batch_number: r.batchNumber.trim() || null, p_expiry_date: r.expiryDate || null,
    p_unit_cost_minor: r.unitCostMinor, p_supplier_id: r.supplierId, p_reference: r.reference.trim() || null,
    p_note: r.note.trim() || null, p_idempotency_key: idempotencyKey }).then(toMoved);
export const issueStock = (organizationId: string, r: { locationId: string; itemId: string; quantity: number; lotId: string | null;
  reason: OutReason; departmentId: string | null; note: string }, idempotencyKey: string) =>
  call<MovedJson>("issue_stock", { p_organization_id: organizationId, p_location_id: r.locationId, p_item_id: r.itemId,
    p_quantity: r.quantity, p_lot_id: r.lotId, p_reason: r.reason, p_department_id: r.reason === "department" ? r.departmentId : null,
    p_note: r.note.trim() || null, p_idempotency_key: idempotencyKey }).then(toMoved);

export interface OnHand {
  item: Item; quantity: number;
  lots: (Lot & { locationId: string; locationName: string; siteName: string })[];
}
export const stockOnHand = (organizationId: string, facilityId: string | null, locationId: string | null) =>
  call<{ items: { item: ItemJson; quantity: number | string; lots: (LotJson & { location_id: string; location_name: string;
    site_name: string })[] }[] }>("stock_on_hand", { p_organization_id: organizationId, p_facility_id: facilityId, p_location_id: locationId })
    .then((r): OnHand[] => r.items.map((x) => ({ item: toItem(x.item), quantity: Number(x.quantity),
      lots: x.lots.map((l) => ({ ...toLot(l), locationId: l.location_id, locationName: l.location_name, siteName: l.site_name })) })));

export type MovementReason = OutReason | "receipt" | "transfer" | "lab_test" | "expired" | "damaged" | "lost" | "correction" | "count"
  | "patient_return";
export interface Movement {
  id: string; groupId: string; occurredAt: string; timezone: string; siteName: string;
  kind: "in" | "out" | "transfer" | "adjustment" | "count" | "return"; reason: MovementReason; quantity: number; itemId: string; itemName: string; unit: string; locationName: string;
  batchNumber: string | null; expiryDate: string | null; departmentName: string | null; supplierName: string | null;
  unitCostMinor: number | null; currency: CurrencyCode | null; reference: string | null; note: string | null; byName: string | null;
}
export const listMovements = (organizationId: string, f: { facilityId: string | null; locationId: string | null; itemId: string | null;
  from: string; to: string }) =>
  call<{ movements: { id: string; group_id: string; occurred_at: string; timezone: string; site_name: string; kind: Movement["kind"];
    reason: Movement["reason"]; quantity: number | string; item_id: string; item_name: string; unit: string; location_name: string;
    batch_number: string | null; expiry_date: string | null; department_name: string | null; supplier_name: string | null;
    unit_cost_minor: number | null; currency: CurrencyCode | null; reference: string | null; note: string | null;
    by_name: string | null }[] }>("list_stock_movements", { p_organization_id: organizationId, p_facility_id: f.facilityId,
    p_location_id: f.locationId, p_item_id: f.itemId, p_from: f.from, p_to: f.to })
    .then((r) => r.movements.map((m): Movement => ({ id: m.id, groupId: m.group_id, occurredAt: m.occurred_at, timezone: m.timezone,
      siteName: m.site_name, kind: m.kind, reason: m.reason, quantity: Number(m.quantity), itemId: m.item_id, itemName: m.item_name,
      unit: m.unit, locationName: m.location_name, batchNumber: m.batch_number, expiryDate: m.expiry_date,
      departmentName: m.department_name, supplierName: m.supplier_name,
      unitCostMinor: m.unit_cost_minor === null ? null : Number(m.unit_cost_minor), currency: m.currency, reference: m.reference,
      note: m.note, byName: m.by_name })));

/** A quantity typed with a comma or a dot; at most 3 decimals; null when not a positive number. */
export function parseQuantity(input: string): number | null {
  const s = input.trim().replace(/\s/g, "").replace(",", ".");
  if (!/^\d+(\.\d{1,3})?$/.test(s)) return null;
  const n = Number(s);
  return n > 0 && n < 1e9 ? n : null;
}
