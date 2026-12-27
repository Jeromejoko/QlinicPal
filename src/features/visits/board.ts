import type { Sex } from "@/features/patients/api";
import { getSupabase } from "@/lib/supabase";
import { toPayTag, type PayTag } from "./journey";
import type { FlowState } from "./flow";
import { DEFAULT_SERVICES, toServices, type ServiceSetting } from "./services";
import { GATE_OUTCOMES, visitStageOf, type GateOutcome } from "@/features/board/stages";

/**
 * Reception queue (docs/feature-specs/reception-queue.md, 03.08-queue-fixes.md, 03.08c-queue-simplify.md): one board of
 * five columns for today. Checked in → Waiting for doctor → With doctor → After consultation → Done. Today's
 * appointments and walk-ins still to arrive are the "Expected" list under Checked in; "Check in" is the arrival and gives
 * the ticket (C-001…), which never changes during the visit. Pure rules first (unit-tested), then the server calls.
 */

/** The board's columns. A visit is in exactly one, decided by the server (private.board_column). */
export const BOARD_COLUMNS = ["checked_in", "waiting", "with_doctor", "after", "done"] as const;
export type BoardColumn = (typeof BOARD_COLUMNS)[number];
/**
 * The columns shown (UAT-20, docs/feature-specs/uat-batch1-queue-board.md): Expected, Checked in (arrived and not yet
 * with the doctor: the server's checked_in and waiting), With doctor, After consultation. Done is a list under the board.
 */
export const VIEW_COLUMNS = ["expected", "checked_in", "with_doctor", "after"] as const;
export type ViewColumn = (typeof VIEW_COLUMNS)[number];
/** Where a server column shows: "waiting" (for the doctor) is part of Checked in. */
export const viewOf = (c: BoardColumn): Exclude<ViewColumn, "expected"> | "done" => (c === "waiting" ? "checked_in" : c);
/** A move's ends in History: "booked" is Expected (before the ticket). */
export const MOVE_COLUMNS = ["booked", ...BOARD_COLUMNS] as const;
export type MoveColumn = (typeof MOVE_COLUMNS)[number];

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
  /** Set before the day (appointment-prepay.md): shown already chosen on the card. A stored "free" becomes a waiver to
   *  ask for at check-in (03.08-queue-fixes.md). */
  storedChoice: "paid" | "invoiced" | "free" | null;
  /** The clinic bills and this visit type has no price: check-in is refused unless urgent (NO_SERVICE_PRICE). */
  priceMissing: boolean;
  payer: { kind: string | null; name: string | null; dueOn: string | null };
  /** Paid in advance for this appointment, and the patient's credit: both pay the fee at Next. */
  prepaidMinor: number;
  creditMinor: number;
  /** 03.08d: the follow-up this card or appointment comes from, and its lab results (never blocking). */
  followUpId: string | null;
  labResults: "ready" | "not_ready" | null;
}

/** The card's key on the board (an appointment or a walk-in card). */
export const bookedKey = (c: Pick<BookedCard, "appointmentId" | "walkInId">) => c.appointmentId ?? `walk-in:${c.walkInId}`;

/** A visit of today on the board: waiting, with the doctor, or after the visit. */
export interface VisitCard {
  kind: "visit";
  id: string;
  rowVersion: number;
  ticketNumber: number;
  /** The place in line for this doctor (older screens); the board shows the live position instead (queuePositions). */
  lineNumber: number | null;
  /** What the desk chose at Next. */
  payChoice: PayChoice | null;
  appointmentId: string | null;
  visitType: string;
  priority: "normal" | "urgent";
  status: "checked_in" | "in_care" | "clinically_closed" | "cancelled";
  waitingFor: string;
  column: BoardColumn;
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
  /** The visit's number of the day in its service ("C-007", queue-services.md, 03.08b-queue-moves.md): every visit has one. */
  serviceLabel: string;
  /** consultation, lab, pharmacy or imaging: only consultations go to the doctor's columns. */
  service: string;
  /** The Pay tag, from the visit's bill (03.08b-queue-moves.md). */
  billTag: BillTag;
  paidMinor: number;
  /** With the doctor for longer than the clinic's limit (Settings → Queue). */
  stale: boolean;
  /** Still open after closing time or from an earlier day: someone must close it (never closed silently). */
  toClose: boolean;
  ticketDate: string;
  paymentRequired: boolean;
  /** After consultation: where the patient goes next (Lab, Imaging, Pharmacy or the cashier). */
  nextStop: NextStop | null;
  /** Paid, waived or invoiced: nothing due now and no waiver waiting. Done needs it. */
  settled: boolean;
  /** The latest waiver asked for this visit, if any. */
  waiver: "pending" | "approved" | "rejected" | null;
  /** The doctor in the room with the patient (one patient per doctor). */
  withMembershipId: string | null;
  /** Done: why the patient left (saved for reports). */
  leftReason: LeftReason | null;
  leftAt: string | null;
  /** 03.08d: the board (consultation, follow_up, lab, service), the stage, the gate's decision and the lab request's stage. */
  board: "consultation" | "follow_up" | "lab" | "service";
  stage: "payment" | "waiting" | "with_doctor" | "done";
  gateOutcome: GateOutcome | null;
  labStage: string | null;
  closedAt: string | null;
  followUpId: string | null;
  labResults: "ready" | "not_ready" | null;
}

export const NEXT_STOPS = ["lab", "imaging", "pharmacy", "cashier"] as const;
export type NextStop = (typeof NEXT_STOPS)[number];
export const LEFT_REASONS = ["left_before_seen", "finished", "referred"] as const;
export type LeftReason = (typeof LEFT_REASONS)[number];

/** Who is with which doctor right now (one patient per doctor): "Dr X is with C-001". The patient's name only for this site. */
export interface InRoom { membershipId: string; name: string; ticket: string; visitId: string; patient?: string | null }

/** A visit from an earlier day still open: off today's board, listed under "Open from earlier days" to close. */
export interface EarlierVisit {
  id: string; rowVersion: number; ticketDate: string; serviceLabel: string; column: BoardColumn;
  familyName: string; givenNames: string;
  /** The caller's own consultation, still with them (UAT-18: the doctor's "Visits to close"). */
  mine: boolean; withName: string | null;
}

export interface ReceptionBoard {
  today: string;
  timezone: string;
  currency: string;
  /** Today's closing time at the site ("HH:MM"), or null when no opening hours are set for today. */
  closesAt: string | null;
  /** A walk-in pays before the doctor (the consultation fee, a clinic paying before the doctor). */
  walkInPayFirst: boolean;
  /** The clinic's services that are on (queue-services.md), for "Check a patient in", with the check-in price
   *  (consultation and imaging; null for lab and pharmacy, priced per test or medicine). */
  services: (ServiceSetting & { priceMinor: number | null })[];
  /** The clinic bills here (a price list is in use): payment chips and the price rule apply. */
  billingInUse: boolean;
  /** Hours with the doctor before a card is flagged (Settings → Queue). */
  staleHours: number;
  inRoom: InRoom[];
  booked: BookedCard[];
  visits: VisitCard[];
  /** Today's visits that left the board (the collapsed Done column). */
  done: VisitCard[];
  earlier: EarlierVisit[];
}

/**
 * The cards of each column, in the server's order (urgent first, then by arrival). `placed` moves a card to the
 * column it was dropped on while the move is being saved (it snaps back if the move fails); each visit is in one
 * column only, even if the server listed it twice.
 */
export function boardColumns(b: Pick<ReceptionBoard, "visits" | "done">, placed: ReadonlyMap<string, BoardColumn> = new Map()):
  Record<BoardColumn, VisitCard[]> {
  const columns: Record<BoardColumn, VisitCard[]> = { checked_in: [], waiting: [], with_doctor: [], after: [], done: [] };
  const seen = new Set<string>();
  for (const v of [...b.visits, ...b.done]) {
    if (seen.has(v.id)) continue;
    seen.add(v.id);
    columns[placed.get(v.id) ?? v.column].push(v);
  }
  return columns;
}

/**
 * Position in line (the round badge), recalculated from the board each time it is read: in Checked in and in Waiting
 * for doctor only, one line per column and service (C, L, P…), urgent first, then by arrival, then by ticket.
 */
export function queuePositions(visits: Pick<VisitCard, "id" | "column" | "service" | "priority" | "checkedInAt" | "serviceLabel">[]):
  Map<string, number> {
  const lines = new Map<string, typeof visits>();
  for (const v of visits) {
    if (v.column !== "waiting" && v.column !== "checked_in") continue;
    // One line per service in Checked in (UAT-20): waiting for triage and for the doctor share it.
    const line = v.service;
    lines.set(line, [...(lines.get(line) ?? []), v]);
  }
  const positions = new Map<string, number>();
  for (const line of lines.values()) {
    [...line].sort((a, b) => (a.priority === "urgent" ? 0 : 1) - (b.priority === "urgent" ? 0 : 1)
      || Date.parse(a.checkedInAt) - Date.parse(b.checkedInAt)
      || (a.serviceLabel ?? "").localeCompare(b.serviceLabel ?? ""))
      .forEach((v, i) => positions.set(v.id, i + 1));
  }
  return positions;
}

/**
 * The doctor a "Call in" goes to: the visit's doctor, else the person pressing it when they are a doctor; null means
 * the desk must pick one. With the doctor already busy, the patient in the room ("Dr X is with C-001").
 */
export function callInTarget(card: Pick<VisitCard, "assigned">, me: { membershipId: string; isDoctor: boolean } | null,
  inRoom: InRoom[]): { membershipId: string | null; busyWith: InRoom | null } {
  const membershipId = card.assigned?.membershipId ?? (me?.isDoctor ? me.membershipId : null);
  return { membershipId, busyWith: membershipId ? inRoom.find((r) => r.membershipId === membershipId) ?? null : null };
}

/** The four payment choices at check-in (stored on the visit as pay_choice). */
export const PAY_CHOICES = ["paid", "invoiced", "waived", "unpaid"] as const;
export type PayChoice = (typeof PAY_CHOICES)[number];
const SETTLE: Record<PayChoice, Settle> = { paid: "pay", invoiced: "bill", waived: "waive", unpaid: "none" };
/** How the server settles at check-in: pay now, invoice, ask for a waiver, or nothing yet (Unpaid). */
export type Settle = "pay" | "bill" | "waive" | "emergency" | "none";
export const settleOf = (c: PayChoice) => SETTLE[c];

/**
 * Which payment choices this person may pick. Pay now takes money (the cashier, payment.record); Invoice needs
 * invoice.bill_later (the desk); Waive (with a reason and an approver) and Unpaid are for anyone at the desk.
 */
export function payChoices(has: (p: string) => boolean): Record<PayChoice, boolean> {
  const desk = mayArrive(has);
  return { paid: has("payment.record"), invoiced: has("invoice.bill_later"), waived: desk, unpaid: desk };
}

/** The Pay tag of every visit card, from its bill. */
export const BILL_TAGS = ["unpaid", "partly_paid", "paid", "invoiced", "waived", "waiver_pending", "none"] as const;
export type BillTag = (typeof BILL_TAGS)[number];

/** The payment tag a card shows (03.08c-queue-simplify.md, rule 7): Paid, Waived, Invoiced, Partly paid or Unpaid; a pending
 *  waiver says so in the Unpaid colours; no bill line (nothing due) is Paid. */
export const PAY_TAGS = ["paid", "waived", "invoiced", "partly_paid", "unpaid", "waiver_pending"] as const;
export type CardPayTag = (typeof PAY_TAGS)[number];
export const payTagOf = (bill: BillTag): CardPayTag => (bill === "none" ? "paid" : bill);

/** A card's tags, at most two: payment always (where the clinic bills), then Vitals before the doctor, or Pharmacy /
 *  Lab after the consultation while that work is still to do. None on a Done card. */
export type CardTag = { kind: "pay"; tag: CardPayTag } | { kind: "vitals"; done: boolean } | { kind: "lab" } | { kind: "pharmacy" };
export function cardTags(c: Pick<VisitCard, "column" | "billTag" | "hasVitals" | "labOrderId" | "afterLab" | "labDone" | "rxNoteId"
  | "afterPharmacy" | "medsDone" | "service">, billingInUse: boolean): CardTag[] {
  if (c.column === "done") return [];
  const tags: CardTag[] = billingInUse ? [{ kind: "pay", tag: payTagOf(c.billTag) }] : [];
  if (c.column === "checked_in" || c.column === "waiting") tags.push({ kind: "vitals", done: c.hasVitals });
  if (c.column === "after") {
    if (c.rxNoteId || (c.afterPharmacy && !c.medsDone) || c.service === "pharmacy") tags.push({ kind: "pharmacy" });
    if (c.labOrderId || (c.afterLab && !c.labDone) || c.service === "lab") tags.push({ kind: "lab" });
  }
  return tags.slice(0, 2);
}

/**
 * What moving a card to a column does (03.08b-queue-moves.md, 03.08c-queue-simplify.md). The menu's Move to… and a
 * drop use the same plan:
 * - "move": between Checked in, Waiting for doctor and With doctor, and After consultation back (move_visit_to);
 * - "send_on" (With doctor → After or Done), "finish" (After → Done) and "left" (Checked in or Waiting → Done) open
 *   their dialogs;
 * - "refused": a Done visit, a Lab / Pharmacy / Imaging walk-in to the doctor's columns, straight to After consultation.
 */
export type MovePlan =
  | { kind: "move"; to: "checked_in" | "waiting" | "with_doctor" }
  | { kind: "send_on" }
  | { kind: "finish" }
  | { kind: "left" }
  | { kind: "refused"; reason: "done" | "not_consultation" | "doctor_first" };
export function planMove(c: Pick<VisitCard, "column" | "service">, to: BoardColumn): MovePlan | null {
  if (to === c.column) return null;
  if (c.column === "done") return { kind: "refused", reason: "done" };
  if (c.service !== "consultation") return to === "done" ? { kind: "finish" } : { kind: "refused", reason: "not_consultation" };
  switch (c.column) {
    case "checked_in":
    case "waiting":
      return to === "after" ? { kind: "refused", reason: "doctor_first" } : to === "done" ? { kind: "left" } : { kind: "move", to };
    case "with_doctor":
      return to === "after" || to === "done" ? { kind: "send_on" } : { kind: "move", to };
    default:
      return to === "done" ? { kind: "finish" } : { kind: "move", to: to as "checked_in" | "waiting" | "with_doctor" };
  }
}

/**
 * The one main button of a card (UAT-21): Call in (Checked in), End visit (With doctor), then the next step after the
 * consultation: Take payment while money is due, else Finish. Null when this person cannot do it here; the "…" menu
 * and drag stay for everything else. The same permissions as the server's move_visit_to, send_visit_on and finish.
 */
export type MainAction = "call_in" | "end_visit" | "take_payment" | "finish";
export function mainAction(c: Pick<VisitCard, "column" | "service" | "settled" | "waiver" | "dueMinor">,
  has: (p: string) => boolean): MainAction | null {
  const clinician = has("visit.close_clinical") || has("triage.record");
  const desk = mayArrive(has);
  switch (c.column) {
    case "checked_in":
    case "waiting":
      if (c.service !== "consultation") return null;
      return clinician || desk ? "call_in" : null;
    case "with_doctor":
      return clinician ? "end_visit" : null;
    case "after":
      if (!c.settled && c.waiver !== "pending" && c.dueMinor > 0) return has("payment.record") ? "take_payment" : null;
      if (!c.settled) return null;
      return desk || has("queue.manage") || has("visit.assign") ? "finish" : null;
    default:
      return null;
  }
}

/** Move back: the column before this one (Checked in has none: Cancel visit is the undo). */
export const previousColumn = (c: Pick<VisitCard, "column">): BoardColumn =>
  BOARD_COLUMNS[Math.max(0, BOARD_COLUMNS.indexOf(c.column) - 1)]!;

/** The doctor, the ticket and the patient of a DOCTOR_BUSY refusal (sent in the error's detail), if any. */
export function busyDetail(error: unknown): { doctor: string; ticket: string; patient: string | null } | null {
  const e = error as { message?: unknown; details?: unknown; detail?: unknown } | null;
  if (!e || !String(e.message ?? "").includes("DOCTOR_BUSY")) return null;
  try {
    const d = JSON.parse(String(e.details ?? e.detail ?? "")) as Raw;
    return d && typeof d === "object" ? { doctor: String(d.doctor ?? ""), ticket: String(d.ticket ?? ""), patient: s(d.patient) } : null;
  } catch {
    return null;
  }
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

const labResultsOf = (v: unknown) => (v === "ready" || v === "not_ready" ? v : null);
const oneOf = <T extends string>(list: readonly T[], v: unknown): T | null => ((list as readonly unknown[]).includes(v) ? v as T : null);

function toVisitCard(v: Raw): VisitCard {
  const column = (c: unknown): BoardColumn => oneOf(BOARD_COLUMNS, c) ?? "waiting";
  return {
    kind: "visit", id: String(v.visit_id), rowVersion: n(v.row_version), ticketNumber: n(v.ticket_number),
    lineNumber: v.line_number === null || v.line_number === undefined ? null : n(v.line_number),
    payChoice: oneOf(PAY_CHOICES, v.pay_choice),
    appointmentId: s(v.appointment_id),
    visitType: String(v.visit_type ?? "consultation"), priority: v.priority === "urgent" ? "urgent" : "normal",
    status: String(v.status) as VisitCard["status"], waitingFor: String(v.waiting_for ?? "doctor"), column: column(v.column),
    checkedInAt: String(v.checked_in_at), calledAt: s(v.called_at), appointmentAt: s(v.appointment_at), patient: patientOf(v),
    assigned: v.assigned_membership_id ? { membershipId: String(v.assigned_membership_id), name: String(v.assigned_name ?? "") } : null,
    department: v.department_id ? { id: String(v.department_id), name: String(v.department_name ?? "") } : null,
    withName: s(v.with_name), afterLab: v.after_lab === true, afterPharmacy: v.after_pharmacy === true,
    labOrderId: s(v.lab_order_id), payTag: toPayTag(v.pay_tag), dueMinor: n(v.due_minor), currency: String(v.currency ?? ""),
    feeMissing: v.fee_missing === true, hasVitals: v.has_vitals === true, paymentRequired: v.payment_required === true,
    vitalsAt: s(v.vitals_at), serviceLabel: String(v.service_label ?? ""), service: String(v.service ?? "consultation"),
    billTag: oneOf(BILL_TAGS, v.bill_tag) ?? "none", paidMinor: n(v.paid_minor), stale: v.stale === true,
    toClose: v.to_close === true, ticketDate: String(v.ticket_date ?? ""), rxNoteId: s(v.rx_note_id), doctorId: s(v.doctor_membership_id),
    afterLabLabel: s(v.after_lab_label), afterPharmacyLabel: s(v.after_pharmacy_label), labDone: v.lab_done === true,
    medsDone: v.meds_done === true,
    nextStop: oneOf(NEXT_STOPS, v.next_stop), settled: v.settled !== false,
    waiver: oneOf(["pending", "approved", "rejected"] as const, v.waiver),
    withMembershipId: s(v.with_membership_id), leftReason: oneOf(LEFT_REASONS, v.left_reason), leftAt: s(v.left_queue_at),
    board: oneOf(["consultation", "follow_up", "lab", "service"] as const, v.board) ?? "consultation",
    stage: visitStageOf(v.stage), gateOutcome: oneOf(GATE_OUTCOMES, v.gate_outcome), labStage: s(v.lab_stage),
    closedAt: s(v.closed_at), followUpId: s(v.follow_up_id), labResults: labResultsOf(v.lab_results),
  };
}

export function toReceptionBoard(r: Raw): ReceptionBoard {
  return {
    today: String(r.today ?? ""), timezone: String(r.timezone ?? "UTC"), currency: String(r.currency ?? ""),
    closesAt: s(r.closes_at), walkInPayFirst: r.walk_in_pay_first === true,
    services: (r.services === undefined ? DEFAULT_SERVICES : toServices(r.services).filter((x) => x.enabled)).map((x) => ({
      ...x, priceMinor: (() => {
        const price = ((r.services ?? []) as Raw[]).find((y) => y.service === x.service)?.price_minor;
        return price === null || price === undefined ? null : Number(price);
      })(),
    })),
    billingInUse: r.billing_in_use === true, staleHours: r.stale_hours === undefined ? 2 : n(r.stale_hours),
    inRoom: ((r.in_room ?? []) as Raw[]).map((x) => ({ membershipId: String(x.membership_id), name: String(x.name ?? ""),
      ticket: String(x.ticket ?? ""), visitId: String(x.visit_id), patient: s(x.patient) })),
    booked: ((r.booked ?? []) as Raw[]).map((a) => ({
      kind: "booked", appointmentId: s(a.appointment_id), walkInId: s(a.walk_in_id), rowVersion: n(a.row_version),
      startsAt: String(a.starts_at),
      appointmentType: String(a.appointment_type ?? "consultation"), doctorName: s(a.doctor_name), patient: patientOf(a),
      incomplete: a.incomplete === true, feeMinor: n(a.fee_minor), payFirst: a.pay_first === true,
      storedChoice: a.pay_choice === "paid" || a.pay_choice === "invoiced" || a.pay_choice === "free" ? a.pay_choice : null,
      payer: { kind: s(a.payer_kind), name: s(a.payer_name), dueOn: s(a.payer_due_on) },
      prepaidMinor: n(a.prepaid_minor), creditMinor: n(a.credit_minor), priceMissing: a.price_missing === true,
      followUpId: s(a.follow_up_id), labResults: labResultsOf(a.lab_results),
    })),
    visits: ((r.visits ?? []) as Raw[]).map(toVisitCard),
    done: ((r.done ?? []) as Raw[]).map(toVisitCard),
    earlier: ((r.earlier ?? []) as Raw[]).map((e) => ({ id: String(e.visit_id), rowVersion: n(e.row_version),
      ticketDate: String(e.ticket_date ?? ""), serviceLabel: String(e.service_label ?? ""), column: oneOf(BOARD_COLUMNS, e.column) ?? "waiting",
      familyName: String(e.family_name ?? ""), givenNames: String(e.given_names ?? ""), mine: e.mine === true,
      withName: s(e.with_name) })),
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
  /** Waive: the reason and the person asked to approve (discount.approve, not oneself). */
  waiveReason?: string | null; waiveApprover?: string | null;
}

/** Check in: the visit opens waiting for the doctor with its line number, and is paid, invoiced, free or unpaid, in one step. */
export async function arriveVisit(organizationId: string, a: Arrival, idempotencyKey: string):
  Promise<FlowState & { visitId: string; serviceLabel: string | null }> {
  const data = await rpc<Raw & { flow: Raw }>("arrive_visit", {
    p_organization_id: organizationId, p_facility_id: a.facilityId, p_appointment_id: a.appointment?.id ?? null,
    p_appointment_row_version: a.appointment?.rowVersion ?? null, p_walk_in_id: a.walkInId ?? null, p_urgent: a.urgent,
    p_settle: a.settle, p_method: a.method ?? null, p_provider: a.provider ?? null, p_reference: a.reference ?? null,
    p_payer_kind: a.payerKind ?? null, p_payer_name: a.payerName ?? null, p_due_on: a.dueOn ?? null,
    p_idempotency_key: idempotencyKey, p_waive_reason: a.waiveReason ?? null, p_waive_approver: a.waiveApprover ?? null,
  });
  return { visitId: String(data.id), journey: "waiting_doctor", payTag: toPayTag(data.flow?.pay_tag),
    dueMinor: n(data.flow?.due_minor), hasVitals: data.flow?.has_vitals === true, paymentRequired: data.flow?.payment_required === true,
    serviceLabel: s(data.service_label) };
}

/**
 * "Call in": the doctor takes the patient. Neither payment nor vital signs hold anyone; a doctor who already has a
 * patient in the room cannot (DOCTOR_BUSY). `doctorMembershipId` names the doctor when the desk calls the patient in.
 */
export const startVisit = (organizationId: string, visit: { id: string; rowVersion: number }, idempotencyKey: string,
  doctorMembershipId: string | null = null) =>
  rpc<Raw>("start_visit", { p_organization_id: organizationId, p_visit_id: visit.id, p_row_version: visit.rowVersion,
    p_idempotency_key: idempotencyKey, p_doctor_membership_id: doctorMembershipId });

/** "Send on" from With doctor: the outcome, the next stop (or Done) and maybe a follow-up. */
export const sendVisitOn = (organizationId: string, visit: { id: string; rowVersion: number },
  e: { outcome: string; stop: NextStop | "done"; followUpOn: string | null; followUpAt: string | null; followUpNote: string | null },
  idempotencyKey: string) =>
  rpc<Raw>("send_visit_on", { p_organization_id: organizationId, p_visit_id: visit.id, p_row_version: visit.rowVersion,
    p_outcome: e.outcome, p_next_stop: e.stop, p_follow_up_on: e.followUpOn, p_follow_up_at: e.followUpAt,
    p_follow_up_note: e.followUpNote, p_idempotency_key: idempotencyKey });

/** After consultation: send the patient to another stop. */
export const setNextStop = (organizationId: string, visit: { id: string; rowVersion: number }, stop: NextStop, idempotencyKey: string) =>
  rpc<Raw>("set_next_stop", { p_organization_id: organizationId, p_visit_id: visit.id, p_row_version: visit.rowVersion,
    p_next_stop: stop, p_idempotency_key: idempotencyKey });

/** "Patient left", with the reason (saved for reports). */
export const patientLeft = (organizationId: string, visit: { id: string; rowVersion: number }, reason: LeftReason, idempotencyKey: string) =>
  rpc<Raw>("patient_left", { p_organization_id: organizationId, p_visit_id: visit.id, p_row_version: visit.rowVersion,
    p_reason: reason, p_idempotency_key: idempotencyKey });

/** Waive a checked-in visit: a reason and the person asked to approve it in Finance → Approvals. */
export const requestVisitWaiver = (organizationId: string, visitId: string, reason: string, approverId: string, idempotencyKey: string) =>
  rpc<Raw>("request_visit_waiver", { p_organization_id: organizationId, p_visit_id: visitId, p_reason: reason,
    p_approver: approverId, p_idempotency_key: idempotencyKey });

/** Who may approve a waiver at this site (discount approval, never the person asking). */
export const listWaiverApprovers = (organizationId: string, facilityId: string) =>
  rpc<Raw[]>("list_waiver_approvers", { p_organization_id: organizationId, p_facility_id: facilityId })
    .then((list) => (list ?? []).map((a) => ({ userId: String(a.user_id), name: String(a.name ?? "") })));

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

/** After consultation → Finish for a Lab, Pharmacy or Imaging walk-in (finish_service_visit; settled first). */
export const finishServiceVisitCard = (organizationId: string, visit: { id: string; rowVersion: number }, idempotencyKey: string) =>
  rpc<Raw>("finish_service_visit", { p_organization_id: organizationId, p_visit_id: visit.id, p_row_version: visit.rowVersion,
    p_idempotency_key: idempotencyKey });

/** "Check a patient in": the walk-in gets a card on "Booked" (the same card if already there). */
export const addWalkInCard = (organizationId: string, facilityId: string, patientId: string, idempotencyKey: string) =>
  rpc<Raw>("add_walk_in_card", { p_organization_id: organizationId, p_facility_id: facilityId, p_patient_id: patientId,
    p_idempotency_key: idempotencyKey }).then((r) => String(r.walk_in_id));

/** The walk-in left before Next: the card is taken off "Booked". */
export const removeWalkInCard = (organizationId: string, walkInId: string, idempotencyKey: string) =>
  rpc<Raw>("remove_walk_in_card", { p_organization_id: organizationId, p_walk_in_id: walkInId, p_idempotency_key: idempotencyKey });

/** An Unpaid card settled later as an invoice (Pay now uses take_visit_payment; Waive, request_visit_waiver). */
export const settleVisit = (organizationId: string, visitId: string, how: "bill",
  payer: { kind: string | null; name: string | null; dueOn: string | null }, idempotencyKey: string): Promise<FlowState> =>
  rpc<Raw & { flow: Raw }>("settle_visit", { p_organization_id: organizationId, p_visit_id: visitId, p_settle: how,
    p_payer_kind: payer.kind, p_payer_name: payer.name, p_due_on: payer.dueOn, p_idempotency_key: idempotencyKey })
    .then((d) => ({ journey: "waiting_doctor", payTag: toPayTag(d.flow?.pay_tag), dueMinor: n(d.flow?.due_minor),
      hasVitals: d.flow?.has_vitals === true, paymentRequired: false }));

/**
 * What a Booked card starts with (appointment-prepay.md): money paid in advance (or the patient's credit) that covers the
 * fee is "Paid" (Check in sends nothing to pay: the server uses the money); a stored Invoiced is preselected. A stored
 * Free becomes Waive, still to be given a reason and an approver at check-in.
 */
export function storedDraft(c: BookedCard): { choice: PayChoice; prepaid?: boolean; payerKind?: string | null;
  payerName?: string | null; dueOn?: string | null } | null {
  if (c.feeMinor > 0 && (c.prepaidMinor >= c.feeMinor || c.creditMinor >= c.feeMinor)) return { choice: "paid", prepaid: true };
  if (c.storedChoice === "invoiced") return { choice: "invoiced", payerKind: c.payer.kind, payerName: c.payer.name, dueOn: c.payer.dueOn };
  if (c.storedChoice === "free") return { choice: "waived" };
  return null;
}

/** A held choice that can be sent at once ("Check in" without the popup): Waive needs its reason and approver first. */
export const draftReady = <D extends { choice: PayChoice; waiveReason?: string | null; waiveApprover?: string | null }>(d: D | null):
  d is D => !!d && (d.choice !== "waived" || (!!d.waiveReason?.trim() && !!d.waiveApprover));

/** Move back / Move to… (and a drop): between Checked in, Waiting and With doctor, or After consultation back (move_visit_to). */
export const moveVisitTo = (organizationId: string, visit: { id: string; rowVersion: number }, to: "checked_in" | "waiting" | "with_doctor",
  via: "menu" | "drag", doctorMembershipId: string | null, idempotencyKey: string) =>
  rpc<Raw>("move_visit_to", { p_organization_id: organizationId, p_visit_id: visit.id, p_row_version: visit.rowVersion,
    p_to: to, p_doctor_membership_id: doctorMembershipId, p_via: via, p_idempotency_key: idempotencyKey });

/** Cancel visit (Waiting only, queue.manage): checked in by mistake, or another reason. */
export const cancelVisit = (organizationId: string, visit: { id: string; rowVersion: number },
  reason: "checked_in_by_mistake" | "other", idempotencyKey: string) =>
  rpc<Raw>("move_visit", { p_organization_id: organizationId, p_visit_id: visit.id, p_row_version: visit.rowVersion,
    p_action: "cancel", p_cancel_reason: reason, p_idempotency_key: idempotencyKey });

/** Close a visit left open from an earlier day (queue.manage or visit.assign): its bill stays due. */
export const closeEarlierVisit = (organizationId: string, visit: { id: string; rowVersion: number }, idempotencyKey: string) =>
  rpc<Raw>("close_earlier_visit", { p_organization_id: organizationId, p_visit_id: visit.id, p_row_version: visit.rowVersion,
    p_idempotency_key: idempotencyKey });

export interface VisitMove { at: string; from: MoveColumn; to: MoveColumn; via: "menu" | "drag" | "button" | "system"; by: string | null }
/** The moves of a visit, oldest first (who, when, from, to, how). */
export const listVisitMoves = (organizationId: string, visitId: string) =>
  rpc<Raw[]>("list_visit_moves", { p_organization_id: organizationId, p_visit_id: visitId }).then((list) =>
    (list ?? []).map((m): VisitMove => ({ at: String(m.at), from: (oneOf(MOVE_COLUMNS, m.from) ?? "booked"),
      to: (oneOf(MOVE_COLUMNS, m.to) ?? "booked"), via: oneOf(["menu", "drag", "button", "system"] as const, m.via) ?? "button",
      by: s(m.by) })));

