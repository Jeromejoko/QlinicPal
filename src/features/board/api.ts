import { saveNoteDraft, signNote, type ClinicalNote, type NoteContent } from "@/features/clinical/notes-api";
import { getSupabase } from "@/lib/supabase";
import type { ChosenOutcome, GateOutcome } from "./stages";

/**
 * Server commands of the payment gate, the steps back, Close consultation, follow-ups and the backlogs
 * (docs/feature-specs/03.08d-payment-gate-and-boards.md). Every change carries an idempotency key; the server checks
 * the person, the site, the version and the order of the stages.
 */
type Raw = Record<string, unknown>;

async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await getSupabase().rpc(name, args);
  if (error) throw error;
  return data as T;
}

export interface GateChoice {
  outcome: ChosenOutcome;
  /** Paid: the amount due (refused if the bill changed meanwhile), its method and, for mobile money, provider and reference. */
  amountMinor?: number | null; method?: string | null; provider?: string | null; reference?: string | null;
  /** Free and Emergency: why. Free asked of someone else: the approver. */
  reason?: string | null; approverId?: string | null;
  /** Billed to invoice: who pays and by when. */
  payerKind?: string | null; payerName?: string | null; dueOn?: string | null;
}

export interface GateResult {
  outcome: GateOutcome | null;
  /** A Free asked of an approver: the card stays at Payment until it is decided. */
  requested: "free" | null;
  stage: string | null;
  receiptIds: string[];
}

/** Records the decision at the gate of a visit (consultation, follow-up) or of a lab request. */
export async function recordPaymentDecision(organizationId: string, target: { visitId?: string | null; labOrderId?: string | null },
  c: GateChoice, idempotencyKey: string): Promise<GateResult> {
  const r = await rpc<Raw>("record_payment_decision", {
    p_organization_id: organizationId, p_visit_id: target.visitId ?? null, p_lab_order_id: target.labOrderId ?? null,
    p_outcome: c.outcome, p_amount_minor: c.amountMinor ?? null, p_method: c.method ?? null, p_provider: c.provider ?? null,
    p_reference: c.reference ?? null, p_reason: c.reason ?? null, p_approver: c.approverId ?? null,
    p_payer_kind: c.payerKind ?? null, p_payer_name: c.payerName ?? null, p_due_on: c.dueOn ?? null,
    p_idempotency_key: idempotencyKey,
  });
  return {
    outcome: (r.outcome ?? null) as GateOutcome | null, requested: r.requested === "free" ? "free" : null,
    stage: (r.board_stage ?? r.stage ?? null) as string | null,
    receiptIds: Array.isArray(r.receipt_ids) ? (r.receipt_ids as unknown[]).map(String) : [],
  };
}

/** Before the payment gate of a lab request. A database older than ADR 0012 keeps new requests at "requested": they are
 *  sent to payment first. Returns whether something is still to decide. (TD-314: remove once production is updated.) */
export async function openLabGate(organizationId: string, order: { id: string; rowVersion: number; boardStage: string | null },
  idempotencyKey: string): Promise<boolean> {
  if (order.boardStage !== "requested") return true;
  const r = await rpc<Raw>("send_lab_to_payment", { p_organization_id: organizationId, p_lab_order_id: order.id,
    p_row_version: order.rowVersion, p_idempotency_key: idempotencyKey });
  return (r.board_stage ?? "payment") === "payment";
}

/** Back one step, with a reason: a visit (With doctor → Waiting, Done today → With doctor) or a lab request. */
export const stepBack = (organizationId: string, target: { visitId?: string; labOrderId?: string; rowVersion: number },
  reason: string, idempotencyKey: string) =>
  rpc<Raw>("step_back", { p_organization_id: organizationId, p_visit_id: target.visitId ?? null,
    p_lab_order_id: target.labOrderId ?? null, p_row_version: target.rowVersion, p_reason: reason, p_idempotency_key: idempotencyKey });

export interface FollowUpPlan {
  /** A day (YYYY-MM-DD), a time (ISO), both, or neither ("To schedule"). */
  on: string | null; at: string | null; membershipId?: string | null; note?: string | null; labResultsNeeded: boolean;
}
export type NextStep = "finished" | "tests_today" | "come_back";
/** The doctor's note as it stands on the page: signed by Finish, or kept as a draft. */
export interface FinishNote { note: ClinicalNote; content: NoteContent; sign: boolean }

const missingFunction = (caught: unknown) => (caught as { code?: unknown } | null)?.code === "PGRST202";

/**
 * "What happens next?" (screen standard, phase 3): signs the note or keeps the draft, sends its tests to the lab, and moves the
 * ticket, all or nothing. TD-317: a database older than this app signs, then closes, in two steps, and has no "Tests today".
 */
export async function finishConsultation(organizationId: string, visit: { id: string; rowVersion: number }, next: NextStep,
  outcome: string, note: FinishNote | null, followUp: FollowUpPlan | null, idempotencyKey: string): Promise<void> {
  const plan = followUp ? { on: followUp.on, at: followUp.at, membership_id: followUp.membershipId ?? null,
    note: followUp.note ?? null, lab_results_needed: followUp.labResultsNeeded } : null;
  try {
    await rpc<Raw>("finish_consultation", {
      p_organization_id: organizationId, p_visit_id: visit.id, p_row_version: visit.rowVersion, p_next: next, p_outcome: outcome,
      p_note: note ? { id: note.note.id, row_version: note.note.rowVersion, content: note.content, sign: note.sign } : null,
      p_follow_up: plan, p_idempotency_key: idempotencyKey,
    });
  } catch (caught) {
    if (!missingFunction(caught) || next === "tests_today") throw caught;
    if (note?.sign) await signNote(organizationId, note.note, note.content, `${idempotencyKey}:sign`);
    else if (note) await saveNoteDraft(organizationId, note.note, note.content, `${idempotencyKey}:save`);
    await rpc<Raw>("close_consultation", { p_organization_id: organizationId, p_visit_id: visit.id, p_row_version: visit.rowVersion,
      p_outcome: outcome, p_lab: null, p_follow_up: plan, p_idempotency_key: `${idempotencyKey}:close` });
  }
}

export interface FollowUp {
  id: string; rowVersion: number; patientId: string; dueOn: string | null; when: "to_schedule" | "day" | "time";
  status: string; doctorName: string | null; membershipId: string | null; startsAt: string | null; note: string | null;
  labResultsNeeded: boolean; labResults: "ready" | "not_ready" | null; labOrderId: string | null;
}
export interface BacklogItem {
  kind: "appointment" | "follow_up" | "lab_order";
  id: string; rowVersion: number; day: string | null; overdue: boolean;
  patient: { id: string; familyName: string; givenNames: string; patientNumber: string };
  /** An appointment's or a booked follow-up's time. */
  startsAt: string | null; doctorName: string | null;
  followUp: FollowUp | null;
  /** A lab request: its number, tests and whether it is urgent. */
  orderNumber: string | null; tests: string[]; urgent: boolean;
  /** The visit's short number (C-007), for a lab request; null on a database older than the app. */
  serviceLabel: string | null;
}
export interface Backlog { board: string; today: string; items: BacklogItem[]; dueToday: BacklogItem[] }

const str = (v: unknown) => (v === null || v === undefined ? null : String(v));

function toFollowUp(r: Raw): FollowUp {
  return {
    id: String(r.id), rowVersion: Number(r.row_version ?? 1), patientId: String(r.patient_id ?? ""), dueOn: str(r.due_on),
    when: r.when === "time" || r.when === "day" ? r.when : "to_schedule", status: String(r.status ?? "to_book"),
    doctorName: str(r.clinician_name), membershipId: str(r.membership_id), startsAt: str(r.appointment_starts_at),
    note: str(r.note), labResultsNeeded: r.lab_results_needed === true,
    labResults: r.lab_results === "ready" || r.lab_results === "not_ready" ? r.lab_results : null, labOrderId: str(r.lab_order_id),
  };
}

function toItem(r: Raw): BacklogItem {
  const kind = r.kind === "follow_up" || r.kind === "lab_order" ? r.kind : "appointment";
  const items = Array.isArray(r.items) ? (r.items as Raw[]) : [];
  return {
    kind, id: String(r.id), rowVersion: Number(r.row_version ?? 1), day: str(r.day), overdue: r.overdue === true,
    patient: { id: String(r.patient_id ?? ""), familyName: String(r.family_name ?? ""), givenNames: String(r.given_names ?? ""),
      patientNumber: String(r.patient_number ?? "") },
    startsAt: kind === "appointment" ? str(r.starts_at) : kind === "follow_up" ? str(r.appointment_starts_at) : str(r.created_at),
    doctorName: str(r.doctor_name ?? r.clinician_name),
    followUp: kind === "follow_up" ? toFollowUp(r) : null,
    orderNumber: str(r.order_number),
    tests: items.filter((i) => i.status !== "cancelled").map((i) => String(i.test_name ?? "")),
    urgent: r.urgent === true, serviceLabel: str(r.service_label),
  };
}

/** A board's backlog: what is not on today's board. */
export async function listBacklog(organizationId: string, facilityId: string, board: string): Promise<Backlog> {
  const r = await rpc<Raw>("list_backlog", { p_organization_id: organizationId, p_facility_id: facilityId, p_board: board });
  return {
    board: String(r.board ?? board), today: String(r.today ?? ""),
    items: ((r.items ?? []) as Raw[]).map(toItem), dueToday: ((r.due_today ?? []) as Raw[]).map(toItem),
  };
}

/** Gives a follow-up a day, or a time (which books the appointment). */
export const scheduleFollowUp = (organizationId: string, f: { id: string; rowVersion: number }, on: string | null, at: string | null,
  membershipId: string | null, idempotencyKey: string) =>
  rpc<Raw>("schedule_follow_up", { p_organization_id: organizationId, p_follow_up_id: f.id, p_row_version: f.rowVersion,
    p_on: on, p_at: at, p_membership_id: membershipId, p_idempotency_key: idempotencyKey }).then(toFollowUp);

/** On its day, a follow-up with no time gets its card; Check in then opens the visit as for any walk-in. */
export const addFollowUpCard = (organizationId: string, f: { id: string; rowVersion: number }, idempotencyKey: string) =>
  rpc<Raw>("add_follow_up_card", { p_organization_id: organizationId, p_follow_up_id: f.id, p_row_version: f.rowVersion,
    p_idempotency_key: idempotencyKey }).then((r) => ({ walkInId: String(r.walk_in_id) }));
