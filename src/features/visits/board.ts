import type { Sex } from "@/features/patients/api";
import { getSupabase } from "@/lib/supabase";
import { toPayTag, type PayTag } from "./journey";
import type { FlowState } from "./flow";
import { DEFAULT_SERVICES, toServices, type ServiceSetting } from "./services";

/**
 * Reception queue (docs/feature-specs/reception-queue.md, queue-arrival-controls.md): one board of four columns for
 * today. Booked appointments and walk-ins come first, with Pay, Vital signs and Next; Next is the arrival and gives the
 * patient a line number for their doctor. Pure rules first (unit-tested), then the server calls.
 */

export const BOARD_COLUMNS = ["booked", "waiting", "with_doctor", "after"] as const;
export type BoardColumn = (typeof BOARD_COLUMNS)[number];

export interface BoardPatient {
  id: string; patientNumber: string; familyName: string; givenNames: string; sex: Sex; dateOfBirth: string | null;
  dobIsEstimated: boolean;
}

/** A booked appointment of today, or a walk-in added with "Check a patient in", still to arrive. */
export interface BookedCard {
  kind: "booked";
  /** The appointment, or null for a walk-in card. */
  appointmentId: string | null;
  walkInId: string | null;
  rowVersion: number;
  /** The appointment's time, or when the walk-in card was added. */
  startsAt: string;
  appointmentType: string;
  doctorName: string | null;
  patient: BoardPatient;
  /** No address yet: "Incomplete" (reception-booking.md). */
  incomplete: boolean;
  /** The fee of the visit type, and whether it must be settled now (the clinic takes payment before the doctor). */
  feeMinor: number;
  payFirst: boolean;
  /** Set before the day (appointment-prepay.md): shown already chosen on the card. */
  storedChoice: "paid" | "invoiced" | "free" | null;
  payer: { kind: string | null; name: string | null; dueOn: string | null };
  /** Paid in advance for this appointment, and the patient's credit: both pay the fee at Next. */
  prepaidMinor: number;
  creditMinor: number;
}

/** The card's key on the board (an appointment or a walk-in card). */
export const bookedKey = (c: Pick<BookedCard, "appointmentId" | "walkInId">) => c.appointmentId ?? `walk-in:${c.walkInId}`;

/** A visit of today on the board: waiting, with the doctor, or after the visit. */
export interface VisitCard {
  kind: "visit";
  id: string;
  rowVersion: number;
  ticketNumber: number;
  /** The place in line for this doctor today (#1, #2…), given at Next; null for visits opened the earlier way. */
  lineNumber: number | null;
  /** What the desk chose at Next. */
  payChoice: PayChoice | null;
  appointmentId: string | null;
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
  /** Finish visit (finish-visit.md): the signed prescription still to give out, the doctor, the after-visit numbers and
   *  whether each tag's work is complete. */
  rxNoteId: string | null;
  doctorId: string | null;
  afterLabLabel: string | null;
  afterPharmacyLabel: string | null;
  labDone: boolean;
  medsDone: boolean;
  payTag: PayTag | null;
  dueMinor: number;
  currency: string;
  feeMissing: boolean;
  hasVitals: boolean;
  /** When the latest vital signs were taken (not struck out), for "Vitals ✓ 09:42". */
  vitalsAt: string | null;
  /** The visit's number of the day in its service ("C-007", queue-services.md); null for visits made before. */
  serviceLabel: string | null;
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
  /** The clinic's services that are on (queue-services.md), for "Check a patient in". */
  services: ServiceSetting[];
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

/** The four payment choices of a Booked card (stored on the visit as pay_choice). */
export const PAY_CHOICES = ["paid", "invoiced", "free", "unpaid"] as const;
export type PayChoice = (typeof PAY_CHOICES)[number];
const SETTLE: Record<PayChoice, Settle> = { paid: "pay", invoiced: "bill", free: "free", unpaid: "none" };
/** How the server settles at Next: pay now, invoice, free, or nothing yet (Unpaid). */
export type Settle = "pay" | "bill" | "free" | "none";
export const settleOf = (c: PayChoice) => SETTLE[c];

/**
 * Which payment choices this person may pick. Pay now takes money (the cashier, payment.record); Invoice needs
 * invoice.bill_later (the desk); Free and Unpaid are for anyone at the desk. Never blocking: Unpaid is always there.
 */
export function payChoices(has: (p: string) => boolean): Record<PayChoice, boolean> {
  const desk = mayArrive(has);
  return { paid: has("payment.record"), invoiced: has("invoice.bill_later"), free: desk, unpaid: desk };
}

/**
 * The small payment tags of a visit card: Unpaid (red) while money is due, Invoiced, Free. Vital signs have their own
 * tag (queue-board-buttons.md: "Vitals not done" / "Vitals ✓ 09:42").
 */
export function visitTags(c: Pick<VisitCard, "payTag" | "payChoice" | "hasVitals">): ("unpaid" | "invoiced" | "free")[] {
  const tags: ("unpaid" | "invoiced" | "free")[] = [];
  if (c.payTag === "to_pay") tags.push("unpaid");
  else if (c.payTag === "invoiced") tags.push("invoiced");
  else if (c.payChoice === "free") tags.push("free");
  return tags;
}

/** Who sees the board's Pay / Next / "Check a patient in" actions at all. */
export const mayArrive = (has: (p: string) => boolean) =>
  has("visit.checkin") || has("payment.record") || has("invoice.bill_later");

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
    services: r.services === undefined ? DEFAULT_SERVICES : toServices(r.services).filter((x) => x.enabled),
    booked: ((r.booked ?? []) as Raw[]).map((a) => ({
      kind: "booked", appointmentId: s(a.appointment_id), walkInId: s(a.walk_in_id), rowVersion: n(a.row_version),
      startsAt: String(a.starts_at),
      appointmentType: String(a.appointment_type ?? "consultation"), doctorName: s(a.doctor_name), patient: patientOf(a),
      incomplete: a.incomplete === true, feeMinor: n(a.fee_minor), payFirst: a.pay_first === true,
      storedChoice: a.pay_choice === "paid" || a.pay_choice === "invoiced" || a.pay_choice === "free" ? a.pay_choice : null,
      payer: { kind: s(a.payer_kind), name: s(a.payer_name), dueOn: s(a.payer_due_on) },
      prepaidMinor: n(a.prepaid_minor), creditMinor: n(a.credit_minor),
    })),
    visits: ((r.visits ?? []) as Raw[]).map((v) => ({
      kind: "visit", id: String(v.visit_id), rowVersion: n(v.row_version), ticketNumber: n(v.ticket_number),
      lineNumber: v.line_number === null || v.line_number === undefined ? null : n(v.line_number),
      payChoice: (PAY_CHOICES as readonly unknown[]).includes(v.pay_choice) ? v.pay_choice as PayChoice : null,
      appointmentId: s(v.appointment_id),
      visitType: String(v.visit_type ?? "consultation"), priority: v.priority === "urgent" ? "urgent" : "normal",
      status: String(v.status) as VisitCard["status"], waitingFor: String(v.waiting_for ?? "doctor"), column: column(v.column),
      checkedInAt: String(v.checked_in_at), calledAt: s(v.called_at), appointmentAt: s(v.appointment_at), patient: patientOf(v),
      assigned: v.assigned_membership_id ? { membershipId: String(v.assigned_membership_id), name: String(v.assigned_name ?? "") } : null,
      department: v.department_id ? { id: String(v.department_id), name: String(v.department_name ?? "") } : null,
      withName: s(v.with_name), afterLab: v.after_lab === true, afterPharmacy: v.after_pharmacy === true,
      labOrderId: s(v.lab_order_id), payTag: toPayTag(v.pay_tag), dueMinor: n(v.due_minor), currency: String(v.currency ?? "XAF"),
      feeMissing: v.fee_missing === true, hasVitals: v.has_vitals === true, paymentRequired: v.payment_required === true,
      vitalsAt: s(v.vitals_at), serviceLabel: s(v.service_label), rxNoteId: s(v.rx_note_id), doctorId: s(v.doctor_membership_id),
      afterLabLabel: s(v.after_lab_label), afterPharmacyLabel: s(v.after_pharmacy_label), labDone: v.lab_done === true,
      medsDone: v.meds_done === true,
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

export interface Arrival {
  facilityId: string;
  appointment?: { id: string; rowVersion: number };
  walkInId?: string;
  urgent: boolean;
  settle: Settle;
  method?: "cash" | "mobile_money" | null; provider?: string | null; reference?: string | null;
  payerKind?: string | null; payerName?: string | null; dueOn?: string | null;
}

/** Next: the visit opens waiting for the doctor with its line number, and is paid, invoiced, free or unpaid, in one step. */
export async function arriveVisit(organizationId: string, a: Arrival, idempotencyKey: string): Promise<FlowState & { visitId: string }> {
  const data = await rpc<Raw & { flow: Raw }>("arrive_visit", {
    p_organization_id: organizationId, p_facility_id: a.facilityId, p_appointment_id: a.appointment?.id ?? null,
    p_appointment_row_version: a.appointment?.rowVersion ?? null, p_walk_in_id: a.walkInId ?? null, p_urgent: a.urgent,
    p_settle: a.settle, p_method: a.method ?? null, p_provider: a.provider ?? null, p_reference: a.reference ?? null,
    p_payer_kind: a.payerKind ?? null, p_payer_name: a.payerName ?? null, p_due_on: a.dueOn ?? null,
    p_idempotency_key: idempotencyKey,
  });
  return { visitId: String(data.id), journey: "waiting_doctor", payTag: toPayTag(data.flow?.pay_tag),
    dueMinor: n(data.flow?.due_minor), hasVitals: data.flow?.has_vitals === true, paymentRequired: data.flow?.payment_required === true };
}

/** "Start": the doctor takes the patient. Neither payment nor vital signs hold anyone. */
export const startVisit = (organizationId: string, visit: { id: string; rowVersion: number }, idempotencyKey: string) =>
  rpc<Raw>("start_visit", { p_organization_id: organizationId, p_visit_id: visit.id, p_row_version: visit.rowVersion,
    p_idempotency_key: idempotencyKey });

export interface EndVisit {
  outcome: string; lab: boolean; pharmacy: boolean; followUpOn: string | null; followUpNote: string | null;
  /** A time with the doctor: the follow-up is booked as an appointment at once (finish-visit.md). */
  followUpAt: string | null;
}
/** "Finish visit": the outcome, Lab and Medication (each with its number), and maybe a follow-up. */
export const finishVisit = (organizationId: string, visit: { id: string; rowVersion: number }, e: EndVisit, idempotencyKey: string) =>
  rpc<Raw>("finish_visit", { p_organization_id: organizationId, p_visit_id: visit.id, p_row_version: visit.rowVersion,
    p_outcome: e.outcome, p_lab: e.lab, p_pharmacy: e.pharmacy, p_follow_up_on: e.followUpOn, p_follow_up_at: e.followUpAt,
    p_follow_up_membership_id: null, p_follow_up_note: e.followUpNote, p_idempotency_key: idempotencyKey });

/** "Lab & meds" Done: every tag's work is complete (the server checks: NOT_COMPLETE otherwise). */
export const completeAfterVisit = (organizationId: string, visit: { id: string; rowVersion: number }, idempotencyKey: string) =>
  rpc<Raw>("complete_after_visit", { p_organization_id: organizationId, p_visit_id: visit.id, p_row_version: visit.rowVersion,
    p_idempotency_key: idempotencyKey });

/** "Check a patient in": the walk-in gets a card on "Booked" (the same card if already there). */
export const addWalkInCard = (organizationId: string, facilityId: string, patientId: string, idempotencyKey: string) =>
  rpc<Raw>("add_walk_in_card", { p_organization_id: organizationId, p_facility_id: facilityId, p_patient_id: patientId,
    p_idempotency_key: idempotencyKey }).then((r) => String(r.walk_in_id));

/** The walk-in left before Next: the card is taken off "Booked". */
export const removeWalkInCard = (organizationId: string, walkInId: string, idempotencyKey: string) =>
  rpc<Raw>("remove_walk_in_card", { p_organization_id: organizationId, p_walk_in_id: walkInId, p_idempotency_key: idempotencyKey });

/** An Unpaid card settled later as Invoice or Free (Pay now uses take_visit_payment). */
export const settleVisit = (organizationId: string, visitId: string, how: "bill" | "free",
  payer: { kind: string | null; name: string | null; dueOn: string | null }, idempotencyKey: string): Promise<FlowState> =>
  rpc<Raw & { flow: Raw }>("settle_visit", { p_organization_id: organizationId, p_visit_id: visitId, p_settle: how,
    p_payer_kind: payer.kind, p_payer_name: payer.name, p_due_on: payer.dueOn, p_idempotency_key: idempotencyKey })
    .then((d) => ({ journey: "waiting_doctor", payTag: toPayTag(d.flow?.pay_tag), dueMinor: n(d.flow?.due_minor),
      hasVitals: d.flow?.has_vitals === true, paymentRequired: false }));

/**
 * What a Booked card starts with (appointment-prepay.md): money paid in advance (or the patient's credit) that covers the
 * fee is "Paid" (Next sends nothing to pay: the server uses the money); a stored Invoiced or Free is preselected.
 */
export function storedDraft(c: BookedCard): { choice: PayChoice; prepaid?: boolean; payerKind?: string | null;
  payerName?: string | null; dueOn?: string | null } | null {
  if (c.feeMinor > 0 && (c.prepaidMinor >= c.feeMinor || c.creditMinor >= c.feeMinor)) return { choice: "paid", prepaid: true };
  if (c.storedChoice === "invoiced") return { choice: "invoiced", payerKind: c.payer.kind, payerName: c.payer.name, dueOn: c.payer.dueOn };
  if (c.storedChoice === "free") return { choice: "free" };
  return null;
}
