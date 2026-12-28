import type { PrescriptionItem } from "@/features/clinical/notes-api";
import type { CurrencyCode } from "@/lib/money";
import { call, toItemJson, type Item } from "./api";

/** 11.01 Pharmacy: dispensing against a prescription, returns, batch recall, medicine prices. */

/** The pharmacy sees only what identifies the patient (as the lab). */
export interface RxPatient {
  patientId: string; patientNumber: string; familyName: string; givenNames: string; sex: string;
  dateOfBirth: string | null; dobIsEstimated: boolean;
}
export type LineState = "open" | "partial" | "done" | "closed";
export type Outcome = "full" | "partial" | "unavailable" | "declined";
export interface RxBatch { lotId: string; batchNumber: string | null; expiryDate: string | null; quantity: number }
export interface RxGiven {
  lineId: string; outcome: Outcome; itemId: string | null; itemName: string | null; unit: string | null; quantity: number | null;
  returned: number; unitPriceMinor: number | null; currency: CurrencyCode | null; invoiceStatus: string | null;
  dispensedAt: string; dispensedByName: string | null; batches: RxBatch[];
}
export interface RxLine { index: number; item: PrescriptionItem; state: LineState; given: RxGiven[] }
export interface Rx {
  noteId: string; visitId: string; version: number; amended: boolean; signedAt: string; doctorName: string | null;
  timezone: string; ticketNumber: number; serviceLabel: string | null; state: "open" | "partial" | "done"; patient: RxPatient; lines: RxLine[];
  /** Pay before service (03.08-queue-fixes.md): priced medicine is billed first and given once paid (not urgent visits). */
  payFirst: boolean;
  bills: RxBill[];
}
/** A prescribed line billed before giving it out, and whether its bill is paid (or waived). */
export interface RxBill { index: number; itemId: string; quantity: number; unitPriceMinor: number; currency: CurrencyCode; settled: boolean }

type PatientJson = { patient_id: string; patient_number: string; family_name: string; given_names: string; sex: string;
  date_of_birth: string | null; dob_is_estimated: boolean };
type GivenJson = { line_id: string; outcome: Outcome; item_id: string | null; item_name: string | null; unit: string | null;
  quantity: number | string | null; returned: number | string; unit_price_minor: number | null; currency: CurrencyCode | null;
  invoice_status: string | null; dispensed_at: string; dispensed_by_name: string | null;
  batches: { lot_id: string; batch_number: string | null; expiry_date: string | null; quantity: number | string }[] };
type LineJson = PrescriptionItem & { index: number; state: LineState; given: GivenJson[] };
export type RxJson = { note_id: string; visit_id: string; version: number; amended: boolean; signed_at: string;
  doctor_name: string | null; timezone: string; ticket_number: number; service_label?: string | null; state: Rx["state"]; patient: PatientJson; lines: LineJson[];
  pay_first?: boolean;
  bills?: { index: number; item_id: string; quantity: number | string; unit_price_minor: number | string; currency: CurrencyCode;
    settled: boolean }[];
  credited_minor?: number; refund_due_minor?: number };

export const toPatient = (p: PatientJson): RxPatient => ({ patientId: p.patient_id, patientNumber: p.patient_number,
  familyName: p.family_name, givenNames: p.given_names, sex: p.sex, dateOfBirth: p.date_of_birth, dobIsEstimated: p.dob_is_estimated });
const num = (v: number | string | null) => (v === null ? null : Number(v));
const toGiven = (g: GivenJson): RxGiven => ({ lineId: g.line_id, outcome: g.outcome, itemId: g.item_id, itemName: g.item_name,
  unit: g.unit, quantity: num(g.quantity), returned: Number(g.returned), unitPriceMinor: num(g.unit_price_minor),
  currency: g.currency, invoiceStatus: g.invoice_status, dispensedAt: g.dispensed_at, dispensedByName: g.dispensed_by_name,
  batches: g.batches.map((b) => ({ lotId: b.lot_id, batchNumber: b.batch_number, expiryDate: b.expiry_date, quantity: Number(b.quantity) })) });
export const toRx = (r: RxJson): Rx => ({ noteId: r.note_id, visitId: r.visit_id, version: r.version, amended: r.amended,
  signedAt: r.signed_at, doctorName: r.doctor_name, timezone: r.timezone, ticketNumber: r.ticket_number, serviceLabel: r.service_label ?? null, state: r.state,
  patient: toPatient(r.patient), payFirst: r.pay_first === true,
  bills: (r.bills ?? []).map((b) => ({ index: b.index, itemId: b.item_id, quantity: Number(b.quantity),
    unitPriceMinor: Number(b.unit_price_minor), currency: b.currency, settled: b.settled === true })),
  lines: r.lines.map((l) => {
    const { index, state, given, ...item } = l;
    return { index, state, given: given.map(toGiven), item: item as PrescriptionItem };
  }) });

export const listPharmacyQueue = (organizationId: string, facilityId: string) =>
  call<RxJson[]>("list_pharmacy_queue", { p_organization_id: organizationId, p_facility_id: facilityId }).then((r) => r.map(toRx));
export const getPrescriptionDispensing = (organizationId: string, noteId: string) =>
  call<RxJson>("get_prescription_dispensing", { p_organization_id: organizationId, p_note_id: noteId }).then(toRx);

/** One decision per prescribed line; lines left out stay as they are. */
export interface Decision { index: number; outcome: Outcome; itemId?: string; quantity?: number; lotId?: string | null }
export const dispensePrescription = (organizationId: string, noteId: string, locationId: string, decisions: Decision[],
  idempotencyKey: string) =>
  call<RxJson>("dispense_prescription", { p_organization_id: organizationId, p_note_id: noteId, p_location_id: locationId,
    p_lines: decisions.map((d) => (d.outcome === "unavailable" || d.outcome === "declined"
      ? { index: d.index, outcome: d.outcome }
      : { index: d.index, outcome: d.outcome, item_id: d.itemId, quantity: d.quantity, ...(d.lotId ? { lot_id: d.lotId } : {}) })),
    p_note: null, p_idempotency_key: idempotencyKey }).then(toRx);

/** Bill priced medicine before giving it out: one line per prescribed line, whole units (an unpaid bill is replaced). */
export const billPrescription = (organizationId: string, noteId: string, lines: { index: number; itemId: string; quantity: number }[],
  idempotencyKey: string) =>
  call<RxJson>("bill_prescription", { p_organization_id: organizationId, p_note_id: noteId,
    p_lines: lines.map((l) => ({ index: l.index, item_id: l.itemId, quantity: l.quantity })), p_idempotency_key: idempotencyKey }).then(toRx);

export interface ReturnResult { rx: Rx; creditedMinor: number; refundDueMinor: number }
export const returnDispensed = (organizationId: string, r: { lineId: string; quantity: number; restock: boolean; reason: string },
  idempotencyKey: string) =>
  call<RxJson>("return_dispensed", { p_organization_id: organizationId, p_line_id: r.lineId, p_quantity: r.quantity,
    p_restock: r.restock, p_reason: r.reason.trim(), p_idempotency_key: idempotencyKey })
    .then((x): ReturnResult => ({ rx: toRx(x), creditedMinor: Number(x.credited_minor ?? 0), refundDueMinor: Number(x.refund_due_minor ?? 0) }));

export interface Dispensation {
  id: string; noteId: string; dispensedAt: string; timezone: string; byName: string | null; locationName: string; patient: RxPatient;
  lines: { lineId: string; index: number; medicine: string; outcome: Outcome; itemName: string | null; unit: string | null;
    quantity: number | null; returned: number }[];
}
export const listDispensations = (organizationId: string, facilityId: string, from: string, to: string) =>
  call<{ dispensation_id: string; note_id: string; dispensed_at: string; timezone: string; dispensed_by_name: string | null;
    location_name: string; patient: PatientJson; lines: { line_id: string; index: number; medicine: string; outcome: Outcome;
      item_name: string | null; unit: string | null; quantity: number | string | null; returned: number | string }[] }[]>(
    "list_dispensations", { p_organization_id: organizationId, p_facility_id: facilityId, p_from: from, p_to: to })
    .then((rows) => rows.map((d): Dispensation => ({ id: d.dispensation_id, noteId: d.note_id, dispensedAt: d.dispensed_at,
      timezone: d.timezone, byName: d.dispensed_by_name, locationName: d.location_name, patient: toPatient(d.patient),
      lines: d.lines.map((l) => ({ lineId: l.line_id, index: l.index, medicine: l.medicine, outcome: l.outcome, itemName: l.item_name,
        unit: l.unit, quantity: num(l.quantity), returned: Number(l.returned) })) })));

export interface Recipient { patient: RxPatient; dispensedAt: string; quantity: number }
/** A counter sale from the batch (11.01 part 2): the buyer's name and phone, when given. */
export interface SaleRecipient { invoiceNumber: string; buyerName: string | null; buyerPhone: string | null; handedOverAt: string; quantity: number }
export const listBatchRecipients = (organizationId: string, lotId: string) =>
  call<{ recipients: { patient: PatientJson; dispensed_at: string; quantity: number | string }[];
    counter_sales?: { invoice_number: string; buyer_name: string | null; buyer_phone: string | null; handed_over_at: string;
      quantity: number | string }[] }>("list_batch_recipients", { p_organization_id: organizationId, p_lot_id: lotId })
    .then((r) => ({
      patients: r.recipients.map((x): Recipient => ({ patient: toPatient(x.patient), dispensedAt: x.dispensed_at, quantity: Number(x.quantity) })),
      sales: (r.counter_sales ?? []).map((x): SaleRecipient => ({ invoiceNumber: x.invoice_number, buyerName: x.buyer_name,
        buyerPhone: x.buyer_phone, handedOverAt: x.handed_over_at, quantity: Number(x.quantity) })),
    }));

export const linkItemService = (organizationId: string, itemId: string, serviceId: string | null, idempotencyKey: string) =>
  call<unknown>("link_item_service", { p_organization_id: organizationId, p_item_id: itemId, p_service_id: serviceId,
    p_idempotency_key: idempotencyKey });

// ---------------------------------------------------------------------------
// 11.01 part 2: counter sales (no prescription, no patient). The buyer pays at the cashier; the pharmacy hands over after.
// ---------------------------------------------------------------------------
export type SaleState = "to_pay" | "paid" | "handed_over" | "cancelled" | "refunded";
export interface SaleLine {
  lineId: string; index: number; itemId: string; itemName: string; unit: string; quantity: number; unitPriceMinor: number;
  lineTotalMinor: number; returned: number; refundDueMinor: number; batches: RxBatch[];
  /** TD-194: the medicine was prescription only at the sale, and the prescription recorded for it. */
  prescriptionOnly: boolean; prescriber: string | null; prescriptionFrom: string | null;
}
export interface Sale {
  saleId: string; invoiceId: string; invoiceNumber: string; invoiceStatus: string; state: SaleState; currency: CurrencyCode;
  totalMinor: number; paidMinor: number; refundedMinor: number; voidReason: string | null; buyerName: string | null;
  buyerPhone: string | null; locationName: string; timezone: string; createdAt: string; createdByName: string | null;
  handedOverAt: string | null; handedOverByName: string | null; lines: SaleLine[];
}
type SaleJson = { sale_id: string; invoice_id: string; invoice_number: string; invoice_status: string; state: SaleState;
  currency: CurrencyCode; total_minor: number | string; paid_minor: number | string; refunded_minor: number | string;
  void_reason: string | null; buyer_name: string | null; buyer_phone: string | null; location_name: string; timezone: string;
  created_at: string; created_by_name: string | null; handed_over_at: string | null; handed_over_by_name: string | null;
  lines: { line_id: string; index: number; item_id: string; item_name: string; unit: string; quantity: number | string;
    unit_price_minor: number | string; line_total_minor: number | string; returned: number | string; refund_due_minor: number | string;
    batches: { lot_id: string; batch_number: string | null; expiry_date: string | null; quantity: number | string }[];
    prescription_only?: boolean; prescriber?: string | null; prescription_from?: string | null }[];
  refund_due_minor?: number | string };
const toSale = (s: SaleJson): Sale => ({ saleId: s.sale_id, invoiceId: s.invoice_id, invoiceNumber: s.invoice_number,
  invoiceStatus: s.invoice_status, state: s.state, currency: s.currency, totalMinor: Number(s.total_minor), paidMinor: Number(s.paid_minor),
  refundedMinor: Number(s.refunded_minor), voidReason: s.void_reason, buyerName: s.buyer_name, buyerPhone: s.buyer_phone,
  locationName: s.location_name, timezone: s.timezone, createdAt: s.created_at, createdByName: s.created_by_name,
  handedOverAt: s.handed_over_at, handedOverByName: s.handed_over_by_name,
  lines: s.lines.map((l) => ({ lineId: l.line_id, index: l.index, itemId: l.item_id, itemName: l.item_name, unit: l.unit,
    quantity: Number(l.quantity), unitPriceMinor: Number(l.unit_price_minor), lineTotalMinor: Number(l.line_total_minor),
    returned: Number(l.returned), refundDueMinor: Number(l.refund_due_minor), prescriptionOnly: l.prescription_only ?? false,
    prescriber: l.prescriber ?? null, prescriptionFrom: l.prescription_from ?? null,
    batches: l.batches.map((b) => ({ lotId: b.lot_id, batchNumber: b.batch_number, expiryDate: b.expiry_date, quantity: Number(b.quantity) })) })) });

/** At most this many lines in one sale (as the server). */
export const SALE_MAX_LINES = 30;

/** A line; a prescription-only medicine (TD-194) also carries who prescribed it and where the prescription is from. */
export interface NewSaleLine { itemId: string; quantity: number; prescription?: { prescriber: string; from: string } }
export const createCounterSale = (organizationId: string, locationId: string, lines: NewSaleLine[],
  buyerName: string, buyerPhone: string | null, idempotencyKey: string) =>
  call<SaleJson>("create_counter_sale", { p_organization_id: organizationId, p_location_id: locationId,
    p_lines: lines.map((l) => ({ item_id: l.itemId, quantity: l.quantity,
      ...(l.prescription ? { prescriber: l.prescription.prescriber.trim(), prescription_from: l.prescription.from.trim() } : {}) })),
    p_buyer_name: buyerName.trim() || null,
    p_buyer_phone: buyerPhone, p_idempotency_key: idempotencyKey }).then(toSale);
export const listCounterSales = (organizationId: string, facilityId: string, from: string, to: string) =>
  call<SaleJson[]>("list_counter_sales", { p_organization_id: organizationId, p_facility_id: facilityId, p_from: from, p_to: to })
    .then((rows) => rows.map(toSale));
/** One sale, for its page. TD-319: an older database gives it from the list of the last year. */
export async function getCounterSale(organizationId: string, facilityId: string, saleId: string): Promise<Sale> {
  try {
    return toSale(await call<SaleJson>("get_counter_sale", { p_organization_id: organizationId, p_sale_id: saleId }));
  } catch (caught) {
    if ((caught as { code?: unknown } | null)?.code !== "PGRST202") throw caught;
    const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
    const sale = (await listCounterSales(organizationId, facilityId, day(364), day(-1))).find((s) => s.saleId === saleId);
    if (!sale) throw new Error("NOT_FOUND", { cause: caught });
    return sale;
  }
}
export const handOverCounterSale = (organizationId: string, saleId: string, idempotencyKey: string) =>
  call<SaleJson>("hand_over_counter_sale", { p_organization_id: organizationId, p_sale_id: saleId, p_idempotency_key: idempotencyKey })
    .then(toSale);
export const cancelCounterSale = (organizationId: string, saleId: string, reason: string, idempotencyKey: string) =>
  call<SaleJson>("cancel_counter_sale", { p_organization_id: organizationId, p_sale_id: saleId, p_reason: reason.trim(),
    p_idempotency_key: idempotencyKey }).then(toSale);
export const returnCounterSale = (organizationId: string, r: { lineId: string; quantity: number; restock: boolean; reason: string },
  idempotencyKey: string) =>
  call<SaleJson>("return_counter_sale", { p_organization_id: organizationId, p_line_id: r.lineId, p_quantity: r.quantity,
    p_restock: r.restock, p_reason: r.reason.trim(), p_idempotency_key: idempotencyKey })
    .then((x) => ({ sale: toSale(x), refundDueMinor: Number(x.refund_due_minor ?? 0) }));

// ---------------------------------------------------------------------------
// Backlog tasks 11-12: add a medicine with its selling price (and optionally its first delivery); change a price.
// ---------------------------------------------------------------------------
export interface NewMedicine {
  name: string; code: string; unit: string; minLevel: number; priceMinor: number;
  first: { locationId: string; quantity: number; batchNumber: string; expiryDate: string } | null;
}
export const addMedicine = (organizationId: string, m: NewMedicine, idempotencyKey: string): Promise<Item> =>
  call<Parameters<typeof toItemJson>[0]>("add_medicine", { p_organization_id: organizationId, p_name: m.name, p_code: m.code.trim() || null,
    p_unit: m.unit, p_min_level: m.minLevel, p_price_minor: m.priceMinor, p_location_id: m.first?.locationId ?? null,
    p_quantity: m.first?.quantity ?? null, p_batch_number: m.first?.batchNumber.trim() || null,
    p_expiry_date: m.first?.expiryDate || null, p_idempotency_key: idempotencyKey }).then(toItemJson);
/** TD-194: mark a medicine prescription only, or remove the mark. */
export const setPrescriptionOnly = (organizationId: string, item: Item, value: boolean, idempotencyKey: string): Promise<Item> =>
  call<Parameters<typeof toItemJson>[0]>("set_prescription_only", { p_organization_id: organizationId, p_item_id: item.id,
    p_row_version: item.rowVersion, p_prescription_only: value, p_idempotency_key: idempotencyKey }).then(toItemJson);
export const setMedicinePrice = (organizationId: string, itemId: string, priceMinor: number, idempotencyKey: string): Promise<Item> =>
  call<Parameters<typeof toItemJson>[0]>("set_medicine_price", { p_organization_id: organizationId, p_item_id: itemId,
    p_price_minor: priceMinor, p_idempotency_key: idempotencyKey }).then(toItemJson);
