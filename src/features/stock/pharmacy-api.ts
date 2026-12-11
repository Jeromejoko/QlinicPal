import type { PrescriptionItem } from "@/features/clinical/notes-api";
import type { CurrencyCode } from "@/lib/money";
import { call } from "./api";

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
  timezone: string; ticketNumber: number; state: "open" | "partial" | "done"; patient: RxPatient; lines: RxLine[];
}

type PatientJson = { patient_id: string; patient_number: string; family_name: string; given_names: string; sex: string;
  date_of_birth: string | null; dob_is_estimated: boolean };
type GivenJson = { line_id: string; outcome: Outcome; item_id: string | null; item_name: string | null; unit: string | null;
  quantity: number | string | null; returned: number | string; unit_price_minor: number | null; currency: CurrencyCode | null;
  invoice_status: string | null; dispensed_at: string; dispensed_by_name: string | null;
  batches: { lot_id: string; batch_number: string | null; expiry_date: string | null; quantity: number | string }[] };
type LineJson = PrescriptionItem & { index: number; state: LineState; given: GivenJson[] };
export type RxJson = { note_id: string; visit_id: string; version: number; amended: boolean; signed_at: string;
  doctor_name: string | null; timezone: string; ticket_number: number; state: Rx["state"]; patient: PatientJson; lines: LineJson[];
  credited_minor?: number; refund_due_minor?: number };

export const toPatient = (p: PatientJson): RxPatient => ({ patientId: p.patient_id, patientNumber: p.patient_number,
  familyName: p.family_name, givenNames: p.given_names, sex: p.sex, dateOfBirth: p.date_of_birth, dobIsEstimated: p.dob_is_estimated });
const num = (v: number | string | null) => (v === null ? null : Number(v));
const toGiven = (g: GivenJson): RxGiven => ({ lineId: g.line_id, outcome: g.outcome, itemId: g.item_id, itemName: g.item_name,
  unit: g.unit, quantity: num(g.quantity), returned: Number(g.returned), unitPriceMinor: num(g.unit_price_minor),
  currency: g.currency, invoiceStatus: g.invoice_status, dispensedAt: g.dispensed_at, dispensedByName: g.dispensed_by_name,
  batches: g.batches.map((b) => ({ lotId: b.lot_id, batchNumber: b.batch_number, expiryDate: b.expiry_date, quantity: Number(b.quantity) })) });
export const toRx = (r: RxJson): Rx => ({ noteId: r.note_id, visitId: r.visit_id, version: r.version, amended: r.amended,
  signedAt: r.signed_at, doctorName: r.doctor_name, timezone: r.timezone, ticketNumber: r.ticket_number, state: r.state,
  patient: toPatient(r.patient),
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
export const listBatchRecipients = (organizationId: string, lotId: string) =>
  call<{ recipients: { patient: PatientJson; dispensed_at: string; quantity: number | string }[] }>("list_batch_recipients",
    { p_organization_id: organizationId, p_lot_id: lotId })
    .then((r) => r.recipients.map((x): Recipient => ({ patient: toPatient(x.patient), dispensedAt: x.dispensed_at, quantity: Number(x.quantity) })));

export const linkItemService = (organizationId: string, itemId: string, serviceId: string | null, idempotencyKey: string) =>
  call<unknown>("link_item_service", { p_organization_id: organizationId, p_item_id: itemId, p_service_id: serviceId,
    p_idempotency_key: idempotencyKey });
