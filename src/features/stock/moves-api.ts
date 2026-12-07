import { call, toLocation, toMoved, type Location, type LocationJson, type Moved, type MovedJson } from "./api";

/** 08.06, 08.08, 08.09, 08.12, 08.13: transfers, consumption, lab reagents, adjustments and counts. */

export const transferStock = (organizationId: string, r: { fromLocationId: string; toLocationId: string; itemId: string;
  quantity: number; lotId: string | null; note: string }, idempotencyKey: string) =>
  call<MovedJson & { to_location: LocationJson; to_on_hand: number | string }>("transfer_stock", {
    p_organization_id: organizationId, p_from_location_id: r.fromLocationId, p_to_location_id: r.toLocationId, p_item_id: r.itemId,
    p_quantity: r.quantity, p_lot_id: r.lotId, p_note: r.note.trim() || null, p_idempotency_key: idempotencyKey })
    .then((m): Moved & { toLocation: Location; toOnHand: number } => ({ ...toMoved(m), toLocation: toLocation(m.to_location),
      toOnHand: Number(m.to_on_hand) }));

// Lab reagents -----------------------------------------------------------------------------------------------------
export interface Reagent { itemId: string; itemName: string; unit: string; quantity: number }
export interface ReagentTest { testId: string; testName: string; code: string | null; reagents: Reagent[] }
export interface Shortfall {
  id: string; occurredAt: string; timezone: string; siteName: string; itemName: string; unit: string; quantity: number;
  locationName: string | null; testName: string | null;
}
type ReagentJson = { item_id: string; item_name: string; unit: string; quantity: number | string };
const toReagent = (r: ReagentJson): Reagent => ({ itemId: r.item_id, itemName: r.item_name, unit: r.unit, quantity: Number(r.quantity) });

export const loadReagents = (organizationId: string) =>
  call<{ can_edit: boolean; tests: { test_id: string; test_name: string; code: string | null; reagents: ReagentJson[] }[];
    shortfalls: { id: string; occurred_at: string; timezone: string; site_name: string; item_name: string; unit: string;
      quantity: number | string; location_name: string | null; test_name: string | null }[] }>(
    "list_lab_test_reagents", { p_organization_id: organizationId })
    .then((r) => ({ canEdit: r.can_edit,
      tests: r.tests.map((x): ReagentTest => ({ testId: x.test_id, testName: x.test_name, code: x.code, reagents: x.reagents.map(toReagent) })),
      shortfalls: r.shortfalls.map((s): Shortfall => ({ id: s.id, occurredAt: s.occurred_at, timezone: s.timezone, siteName: s.site_name,
        itemName: s.item_name, unit: s.unit, quantity: Number(s.quantity), locationName: s.location_name, testName: s.test_name })) }));

export const saveReagents = (organizationId: string, testId: string, reagents: { itemId: string; quantity: number }[],
  idempotencyKey: string) =>
  call<ReagentJson[]>("set_lab_test_reagents", { p_organization_id: organizationId, p_test_id: testId,
    p_reagents: reagents.map((r) => ({ item_id: r.itemId, quantity: r.quantity })), p_idempotency_key: idempotencyKey })
    .then((r) => r.map(toReagent));

// Adjustments ------------------------------------------------------------------------------------------------------
export type AdjustmentReason = "expired" | "damaged" | "lost" | "correction";
export const ADJUSTMENT_REASONS: AdjustmentReason[] = ["expired", "damaged", "lost", "correction"];
export type DecisionStatus = "pending" | "approved" | "rejected" | "cancelled";
export interface Adjustment {
  id: string; facilityId: string; siteName: string; timezone: string; locationId: string; locationName: string; lotId: string;
  batchNumber: string | null; expiryDate: string | null; itemId: string; itemName: string; unit: string; quantity: number;
  reason: AdjustmentReason; note: string; status: DecisionStatus; mine: boolean; requestedByName: string | null; requestedAt: string;
  decidedByName: string | null; decidedAt: string | null; decisionNote: string | null; rowVersion: number; held: number;
  canDecide: boolean; canCancel: boolean;
}
type AdjustmentJson = { id: string; facility_id: string; site_name: string; timezone: string; location_id: string; location_name: string;
  lot_id: string; batch_number: string | null; expiry_date: string | null; item_id: string; item_name: string; unit: string;
  quantity: number | string; reason: AdjustmentReason; note: string; status: DecisionStatus; mine: boolean;
  requested_by_name: string | null; requested_at: string; decided_by_name: string | null; decided_at: string | null;
  decision_note: string | null; row_version: number; held: number | string; can_decide: boolean; can_cancel: boolean };
const toAdjustment = (a: AdjustmentJson): Adjustment => ({ id: a.id, facilityId: a.facility_id, siteName: a.site_name,
  timezone: a.timezone, locationId: a.location_id, locationName: a.location_name, lotId: a.lot_id, batchNumber: a.batch_number,
  expiryDate: a.expiry_date, itemId: a.item_id, itemName: a.item_name, unit: a.unit, quantity: Number(a.quantity), reason: a.reason,
  note: a.note, status: a.status, mine: a.mine, requestedByName: a.requested_by_name, requestedAt: a.requested_at,
  decidedByName: a.decided_by_name, decidedAt: a.decided_at, decisionNote: a.decision_note, rowVersion: a.row_version,
  held: Number(a.held), canDecide: a.can_decide, canCancel: a.can_cancel });

export const listAdjustments = (organizationId: string, from: string, to: string) =>
  call<{ adjustments: AdjustmentJson[] }>("list_stock_adjustments", { p_organization_id: organizationId, p_facility_id: null,
    p_from: from, p_to: to }).then((r) => r.adjustments.map(toAdjustment));
export const requestAdjustment = (organizationId: string, r: { locationId: string; lotId: string; quantity: number;
  reason: AdjustmentReason; note: string }, idempotencyKey: string) =>
  call<AdjustmentJson>("request_stock_adjustment", { p_organization_id: organizationId, p_location_id: r.locationId, p_lot_id: r.lotId,
    p_quantity: r.quantity, p_reason: r.reason, p_note: r.note.trim(), p_idempotency_key: idempotencyKey }).then(toAdjustment);
export const decideAdjustment = (organizationId: string, a: Adjustment, approve: boolean, note: string, idempotencyKey: string) =>
  call<AdjustmentJson>("decide_stock_adjustment", { p_organization_id: organizationId, p_adjustment_id: a.id,
    p_row_version: a.rowVersion, p_approve: approve, p_note: note.trim() || null, p_idempotency_key: idempotencyKey }).then(toAdjustment);
export const cancelAdjustment = (organizationId: string, a: Adjustment, idempotencyKey: string) =>
  call<AdjustmentJson>("cancel_stock_adjustment", { p_organization_id: organizationId, p_adjustment_id: a.id,
    p_row_version: a.rowVersion, p_idempotency_key: idempotencyKey }).then(toAdjustment);

// Counts -----------------------------------------------------------------------------------------------------------
export type CountStatus = "open" | "submitted" | "approved" | "rejected" | "cancelled";
export interface CountLine {
  id: string; lotId: string; itemId: string; itemName: string; unit: string; batchNumber: string | null; expiryDate: string | null;
  expected: number | null; counted: number | null; difference: number | null;
}
export interface StockCount {
  id: string; facilityId: string; siteName: string; timezone: string; locationId: string; locationName: string; status: CountStatus;
  note: string | null; startedByName: string | null; startedAt: string; submittedByName: string | null; submittedAt: string | null;
  decidedByName: string | null; decidedAt: string | null; decisionNote: string | null; rowVersion: number; lines: CountLine[];
  canEnter: boolean; canDecide: boolean; canCancel: boolean;
}
const num = (v: number | string | null) => (v === null ? null : Number(v));
type CountJson = { id: string; facility_id: string; site_name: string; timezone: string; location_id: string; location_name: string;
  status: CountStatus; note: string | null; started_by_name: string | null; started_at: string; submitted_by_name: string | null;
  submitted_at: string | null; decided_by_name: string | null; decided_at: string | null; decision_note: string | null;
  row_version: number; can_enter: boolean; can_decide: boolean; can_cancel: boolean;
  lines: { id: string; lot_id: string; item_id: string; item_name: string; unit: string; batch_number: string | null;
    expiry_date: string | null; expected: number | string | null; counted: number | string | null; difference: number | string | null }[] };
const toCount = (c: CountJson): StockCount => ({ id: c.id, facilityId: c.facility_id, siteName: c.site_name, timezone: c.timezone,
  locationId: c.location_id, locationName: c.location_name, status: c.status, note: c.note, startedByName: c.started_by_name,
  startedAt: c.started_at, submittedByName: c.submitted_by_name, submittedAt: c.submitted_at, decidedByName: c.decided_by_name,
  decidedAt: c.decided_at, decisionNote: c.decision_note, rowVersion: c.row_version, canEnter: c.can_enter, canDecide: c.can_decide,
  canCancel: c.can_cancel,
  lines: c.lines.map((l) => ({ id: l.id, lotId: l.lot_id, itemId: l.item_id, itemName: l.item_name, unit: l.unit,
    batchNumber: l.batch_number, expiryDate: l.expiry_date, expected: num(l.expected), counted: num(l.counted),
    difference: num(l.difference) })) });

export const listCounts = (organizationId: string, from: string, to: string) =>
  call<{ counts: CountJson[] }>("list_stock_counts", { p_organization_id: organizationId, p_from: from, p_to: to })
    .then((r) => r.counts.map(toCount));
export const startCount = (organizationId: string, locationId: string, note: string, idempotencyKey: string) =>
  call<CountJson>("start_stock_count", { p_organization_id: organizationId, p_location_id: locationId, p_note: note.trim() || null,
    p_idempotency_key: idempotencyKey }).then(toCount);
export const saveCount = (organizationId: string, c: StockCount, lines: { lineId: string; counted: number | null }[], submit: boolean,
  idempotencyKey: string) =>
  call<CountJson>("save_stock_count", { p_organization_id: organizationId, p_count_id: c.id, p_row_version: c.rowVersion,
    p_lines: lines.map((l) => ({ line_id: l.lineId, counted: l.counted })), p_submit: submit, p_idempotency_key: idempotencyKey })
    .then(toCount);
export const decideCount = (organizationId: string, c: StockCount, approve: boolean, note: string, idempotencyKey: string) =>
  call<CountJson>("decide_stock_count", { p_organization_id: organizationId, p_count_id: c.id, p_row_version: c.rowVersion,
    p_approve: approve, p_note: note.trim() || null, p_idempotency_key: idempotencyKey }).then(toCount);
export const cancelCount = (organizationId: string, c: StockCount, idempotencyKey: string) =>
  call<CountJson>("cancel_stock_count", { p_organization_id: organizationId, p_count_id: c.id, p_row_version: c.rowVersion,
    p_idempotency_key: idempotencyKey }).then(toCount);

// Consumption ------------------------------------------------------------------------------------------------------
export interface Consumption {
  items: { itemId: string; itemName: string; unit: string; categoryName: string; reasons: Record<string, number>; used: number;
    writtenOff: number }[];
  departments: { departmentName: string; itemName: string; unit: string; quantity: number }[];
}
export const loadConsumption = (organizationId: string, from: string, to: string) =>
  call<{ items: { item_id: string; item_name: string; unit: string; category_name: string; reasons: Record<string, number | string>;
    used: number | string; written_off: number | string }[];
    departments: { department_name: string; item_name: string; unit: string; quantity: number | string }[] }>(
    "stock_consumption", { p_organization_id: organizationId, p_facility_id: null, p_from: from, p_to: to })
    .then((r): Consumption => ({
      items: r.items.map((i) => ({ itemId: i.item_id, itemName: i.item_name, unit: i.unit, categoryName: i.category_name,
        reasons: Object.fromEntries(Object.entries(i.reasons).map(([k, v]) => [k, Number(v)])), used: Number(i.used),
        writtenOff: Number(i.written_off) })),
      departments: r.departments.map((d) => ({ departmentName: d.department_name, itemName: d.item_name, unit: d.unit,
        quantity: Number(d.quantity) })) }));
