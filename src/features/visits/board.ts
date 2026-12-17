import type { Sex } from "@/features/patients/api";
import { getSupabase } from "@/lib/supabase";
import { toPayTag, type PayTag } from "./journey";
import type { FlowState } from "./flow";

/**
 * Reception queue (docs/feature-specs/reception-queue.md): one board of four columns for today. Booked appointments
 * come first; paying (or billing) is the arrival. Pure rules first (unit-tested), then the server calls.
 */

export const BOARD_COLUMNS = ["booked", "waiting", "with_doctor", "after"] as const;
export type BoardColumn = (typeof BOARD_COLUMNS)[number];

export interface BoardPatient {
  id: string; patientNumber: string; familyName: string; givenNames: string; sex: Sex; dateOfBirth: string | null;
  dobIsEstimated: boolean;
}

/** A booked appointment of today, still to arrive. */
export interface BookedCard {
  kind: "booked";
  appointmentId: string;
  rowVersion: number;
  startsAt: string;
  appointmentType: string;
  doctorName: string | null;
  patient: BoardPatient;
  /** No address yet: "Incomplete" (reception-booking.md). */
  incomplete: boolean;
  /** The fee of the visit type, and whether it must be settled now (the clinic takes payment before the doctor). */
  feeMinor: number;
  payFirst: boolean;
  /** The patient already has an open visit (arrived as a walk-in): the appointment cannot be used today. */
  alreadyIn: boolean;
}

/** A visit of today on the board: waiting, with the doctor, or after the visit. */
export interface VisitCard {
  kind: "visit";
  id: string;
  rowVersion: number;
  ticketNumber: number;
  visitType: string;
  priority: "normal" | "urgent";
  status: "checked_in" | "in_care" | "clinically_closed";
  waitingFor: string;
  column: Exclude<BoardColumn, "booked">;
  checkedInAt: string;
  calledAt: string | null;
  appointmentAt: string | null;
  patient: BoardPatient;
  assigned: { membershipId: string; name: string } | null;
  department: { id: string; name: string } | null;
  withName: string | null;
  afterLab: boolean;
  afterPharmacy: boolean;
  labOrderId: string | null;
  payTag: PayTag | null;
  dueMinor: number;
  currency: string;
  feeMissing: boolean;
  hasVitals: boolean;
  paymentRequired: boolean;
}

export interface ReceptionBoard {
  today: string;
  timezone: string;
  currency: string;
  /** Today's closing time at the site ("HH:MM"), or null when no opening hours are set for today. */
  closesAt: string | null;
  /** A walk-in pays before the doctor (the consultation fee, a clinic paying before the doctor). */
  walkInPayFirst: boolean;
  booked: BookedCard[];
  visits: VisitCard[];
}

/** The cards of each column, in the server's order (booked by time; visits urgent first, then by arrival). */
export function boardColumns(b: Pick<ReceptionBoard, "booked" | "visits">): Record<BoardColumn, (BookedCard | VisitCard)[]> {
  return {
    booked: b.booked,
    waiting: b.visits.filter((v) => v.column === "waiting"),
    with_doctor: b.visits.filter((v) => v.column === "with_doctor"),
    after: b.visits.filter((v) => v.column === "after"),
  };
}

/** How a patient may arrive: settle (pay, bill) or come straight in. */
export type Settle = "pay" | "bill" | "none";

/**
 * What the arrival popup offers this person. `mustSettle`: a fee must be paid or billed before the doctor (never for
 * an urgent patient: emergency care is not held). Without the right, an option is shown greyed with who to ask.
 */
export function arrivalOptions(payFirst: boolean, urgent: boolean, has: (p: string) => boolean) {
  const mustSettle = payFirst && !urgent;
  return {
    mustSettle,
    canPay: has("payment.record"),
    canBill: has("invoice.bill_later"),
    /** "Mark arrived" without settling: nothing due first, or urgent. */
    canComeIn: !mustSettle && (has("visit.checkin") || has("payment.record") || has("invoice.bill_later")),
  };
}

/** Who sees the board's "Take payment" / "Check a patient in" actions at all. */
export const mayArrive = (has: (p: string) => boolean) =>
  has("visit.checkin") || has("payment.record") || has("invoice.bill_later");

/** Who may clear an after-visit tag. */
export const mayClear = (tag: "lab" | "pharmacy", has: (p: string) => boolean) =>
  has(tag === "lab" ? "lab.worklist.read" : "pharmacy.dispense");

/** The quick follow-up targets of "End visit", in days. */
export const FOLLOW_UP_PICKS = [
  { days: 7, label: "end.in1w" }, { days: 14, label: "end.in2w" }, { days: 30, label: "end.in1m" }, { days: 91, label: "end.in3m" },
] as const;

type Raw = Record<string, unknown>;
const n = (v: unknown) => Number(v ?? 0);
const s = (v: unknown) => (v === null || v === undefined ? null : String(v));
const patientOf = (r: Raw): BoardPatient => ({
  id: String(r.patient_id), patientNumber: String(r.patient_number ?? ""), familyName: String(r.family_name ?? ""),
  givenNames: String(r.given_names ?? ""), sex: String(r.sex ?? "unknown") as Sex, dateOfBirth: s(r.date_of_birth),
  dobIsEstimated: r.dob_is_estimated === true,
});

export function toReceptionBoard(r: Raw): ReceptionBoard {
  const column = (c: unknown): VisitCard["column"] => (c === "with_doctor" || c === "after" ? c : "waiting");
  return {
    today: String(r.today ?? ""), timezone: String(r.timezone ?? "Africa/Douala"), currency: String(r.currency ?? "XAF"),
    closesAt: s(r.closes_at), walkInPayFirst: r.walk_in_pay_first === true,
    booked: ((r.booked ?? []) as Raw[]).map((a) => ({
      kind: "booked", appointmentId: String(a.appointment_id), rowVersion: n(a.row_version), startsAt: String(a.starts_at),
      appointmentType: String(a.appointment_type ?? "consultation"), doctorName: s(a.doctor_name), patient: patientOf(a),
      incomplete: a.incomplete === true, feeMinor: n(a.fee_minor), payFirst: a.pay_first === true, alreadyIn: a.already_in === true,
    })),
    visits: ((r.visits ?? []) as Raw[]).map((v) => ({
      kind: "visit", id: String(v.visit_id), rowVersion: n(v.row_version), ticketNumber: n(v.ticket_number),
      visitType: String(v.visit_type ?? "consultation"), priority: v.priority === "urgent" ? "urgent" : "normal",
      status: String(v.status) as VisitCard["status"], waitingFor: String(v.waiting_for ?? "doctor"), column: column(v.column),
      checkedInAt: String(v.checked_in_at), calledAt: s(v.called_at), appointmentAt: s(v.appointment_at), patient: patientOf(v),
      assigned: v.assigned_membership_id ? { membershipId: String(v.assigned_membership_id), name: String(v.assigned_name ?? "") } : null,
      department: v.department_id ? { id: String(v.department_id), name: String(v.department_name ?? "") } : null,
      withName: s(v.with_name), afterLab: v.after_lab === true, afterPharmacy: v.after_pharmacy === true,
      labOrderId: s(v.lab_order_id), payTag: toPayTag(v.pay_tag), dueMinor: n(v.due_minor), currency: String(v.currency ?? "XAF"),
      feeMissing: v.fee_missing === true, hasVitals: v.has_vitals === true, paymentRequired: v.payment_required === true,
    })),
  };
}

async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await getSupabase().rpc(name, args);
  if (error) throw error;
  return data as T;
}

export const loadReceptionBoard = (organizationId: string, facilityId: string) =>
  rpc<Raw>("reception_board", { p_organization_id: organizationId, p_facility_id: facilityId }).then(toReceptionBoard);

export interface ArrivalQuote { feeMinor: number; currency: string; payFirst: boolean; incomplete: boolean; alreadyIn: boolean }
export const arrivalQuote = (organizationId: string, facilityId: string, who: { appointmentId?: string; patientId?: string }) =>
  rpc<Raw>("arrival_quote", { p_organization_id: organizationId, p_facility_id: facilityId,
    p_appointment_id: who.appointmentId ?? null, p_patient_id: who.patientId ?? null })
    .then((q): ArrivalQuote => ({ feeMinor: n(q.fee_minor), currency: String(q.currency ?? "XAF"), payFirst: q.pay_first === true,
      incomplete: q.incomplete === true, alreadyIn: q.already_in === true }));

export interface Arrival {
  facilityId: string;
  appointment?: { id: string; rowVersion: number };
  patientId?: string;
  urgent: boolean;
  settle: Settle;
  method?: "cash" | "mobile_money" | null; provider?: string | null; reference?: string | null;
  payerKind?: string | null; payerName?: string | null; dueOn?: string | null;
}

/** The patient arrives: the visit opens waiting for the doctor and is paid, billed or let in, in one step. */
export async function arriveVisit(organizationId: string, a: Arrival, idempotencyKey: string): Promise<FlowState & { visitId: string }> {
  const data = await rpc<Raw & { flow: Raw }>("arrive_visit", {
    p_organization_id: organizationId, p_facility_id: a.facilityId, p_appointment_id: a.appointment?.id ?? null,
    p_appointment_row_version: a.appointment?.rowVersion ?? null, p_patient_id: a.patientId ?? null, p_urgent: a.urgent,
    p_settle: a.settle, p_method: a.method ?? null, p_provider: a.provider ?? null, p_reference: a.reference ?? null,
    p_payer_kind: a.payerKind ?? null, p_payer_name: a.payerName ?? null, p_due_on: a.dueOn ?? null,
    p_idempotency_key: idempotencyKey,
  });
  return { visitId: String(data.id), journey: "waiting_doctor", payTag: toPayTag(data.flow?.pay_tag),
    dueMinor: n(data.flow?.due_minor), hasVitals: data.flow?.has_vitals === true, paymentRequired: data.flow?.payment_required === true };
}

/** "Start": the doctor takes the patient. The server checks payment (PAYMENT_REQUIRED); vital signs never hold anyone. */
export const startVisit = (organizationId: string, visit: { id: string; rowVersion: number }, idempotencyKey: string) =>
  rpc<Raw>("start_visit", { p_organization_id: organizationId, p_visit_id: visit.id, p_row_version: visit.rowVersion,
    p_idempotency_key: idempotencyKey });

export interface EndVisit { outcome: string; lab: boolean; pharmacy: boolean; followUpOn: string | null; followUpNote: string | null }
/** "End visit": the outcome, what is left (Lab, Pharmacy) and maybe a follow-up, created at once. */
export const endVisit = (organizationId: string, visit: { id: string; rowVersion: number }, e: EndVisit, idempotencyKey: string) =>
  rpc<Raw>("end_visit", { p_organization_id: organizationId, p_visit_id: visit.id, p_row_version: visit.rowVersion,
    p_outcome: e.outcome, p_lab: e.lab, p_pharmacy: e.pharmacy, p_follow_up_on: e.followUpOn,
    p_follow_up_note: e.followUpNote, p_idempotency_key: idempotencyKey });

/** The lab or the pharmacy is done with this patient. */
export const clearVisitTag = (organizationId: string, visitId: string, tag: "lab" | "pharmacy", idempotencyKey: string) =>
  rpc<Raw>("clear_visit_tag", { p_organization_id: organizationId, p_visit_id: visitId, p_tag: tag,
    p_idempotency_key: idempotencyKey });
