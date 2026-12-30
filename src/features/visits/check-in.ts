import { addFollowUpCard, recordPaymentDecision } from "@/features/board/api";
import type { CheckInChoice, TakenPayment } from "@/features/board/check-in-choice";
import { visitStageOf, type VisitStage } from "@/features/board/stages";
import { getSupabase } from "@/lib/supabase";
import { checkInPatient, toVisit, type CheckIn, type Visit } from "./api";
import { arriveVisit } from "./board";

/**
 * Check-in of a patient on Today, and the payment of a consultation, a status and no longer a step
 * (docs/feature-specs/03.08e-today-check-in.md, ADR 0019). The server decides: while money is owed it refuses with
 * PAYMENT_NOT_RECEIVED and the amount, and the patient stays in Expected until it is paid or someone says why not.
 */
export type ArrivalTarget =
  | { appointment: { id: string; rowVersion: number } }
  | { walkInId: string }
  | { followUp: { id: string; rowVersion: number } }
  /** From the patient's own page: any type of visit, with its room and doctor. */
  | { patient: Omit<CheckIn, "facilityId" | "urgent"> };

export interface ArrivalChoice extends CheckInChoice {
  free?: { note: string; approverId: string | null };
  invoiced?: { payerKind: string | null; payerName: string | null; dueOn: string | null };
}

export interface Arrived {
  visit: Visit; ticket: string; stage: Exclude<VisitStage, "expected">;
  receiptIds: string[]; canUndo: boolean;
  /** Free asked of an approver, who has not answered yet. */
  freeAsked: boolean;
}

type Raw = Record<string, unknown>;
async function rpc(name: string, args: Record<string, unknown>): Promise<Raw> {
  const { data, error } = await getSupabase().rpc(name, args);
  if (error) throw error;
  return (data ?? {}) as Raw;
}
/** TD-334: the database is older than this app (the function is not there). */
const missing = (error: unknown) => (error as { code?: unknown } | null)?.code === "PGRST202";
const paid = (p: TakenPayment) => ({ how: "paid", amount_minor: p.amountMinor, method: p.method, provider: p.provider, reference: p.reference });

const settleJson = (c: ArrivalChoice) =>
  c.payment ? paid(c.payment)
    : c.reason ? { how: "unpaid", reason_code: c.reason, note: c.note?.trim() || null }
      : c.free ? { how: "free", note: c.free.note, approver_id: c.free.approverId }
        : c.invoiced ? { how: "invoiced", payer_kind: c.invoiced.payerKind, payer_name: c.invoiced.payerName, due_on: c.invoiced.dueOn } : null;

const targetJson = (x: ArrivalTarget) =>
  "appointment" in x ? { appointment_id: x.appointment.id, row_version: x.appointment.rowVersion }
    : "walkInId" in x ? { walk_in_id: x.walkInId }
      : "followUp" in x ? { follow_up_id: x.followUp.id, row_version: x.followUp.rowVersion }
        : { patient_id: x.patient.patientId, visit_type: x.patient.visitType, waiting_for: x.patient.waitingFor,
          department_id: x.patient.departmentId, assigned_membership_id: x.patient.assignedMembershipId };

/** The amount of a check-in refused because it is not paid; null for any other error. */
export function owedOf(error: unknown): { dueMinor: number; currency: string } | null {
  const e = error as { message?: unknown; details?: unknown } | null;
  if (!String(e?.message ?? "").includes("PAYMENT_NOT_RECEIVED")) return null;
  try {
    const d = JSON.parse(String(e?.details ?? "")) as Raw;
    return { dueMinor: Number(d.due_minor), currency: String(d.currency) };
  } catch {
    return null;
  }
}

/** Checks the patient in, settled or not, all or nothing. `urgentText`: "Urgent" in words, for a database older than this app. */
export async function checkInVisit(organizationId: string, facilityId: string, target: ArrivalTarget, urgent: boolean, c: ArrivalChoice,
  urgentText: string, idempotencyKey: string): Promise<Arrived> {
  try {
    const r = await rpc("check_in_visit", { p_organization_id: organizationId, p_facility_id: facilityId, p_target: targetJson(target),
      p_urgent: urgent, p_settle: settleJson(c), p_idempotency_key: idempotencyKey });
    return { visit: toVisit(r as unknown as Parameters<typeof toVisit>[0]), ticket: String(r.service_label ?? ""), stage: visitStageOf(r.stage),
      receiptIds: Array.isArray(r.receipt_ids) ? r.receipt_ids.map(String) : [], canUndo: r.can_undo === true,
      freeAsked: !!c.free && !r.gate_outcome };
  } catch (caught) {
    if (!missing(caught)) throw caught;
  }
  // As before ADR 0019: the ticket goes to To pay, or straight on when urgent; nothing is asked and nothing can be undone.
  const done = (visit: Visit, ticket: string, stage: Arrived["stage"]): Arrived =>
    ({ visit, ticket, stage, receiptIds: [], canUndo: false, freeAsked: false });
  if ("patient" in target) {
    return done(await checkInPatient(organizationId, { ...target.patient, facilityId, urgent }, idempotencyKey), "", "waiting");
  }
  const walkInId = "followUp" in target ? (await addFollowUpCard(organizationId, target.followUp, `${idempotencyKey}:card`)).walkInId
    : "walkInId" in target ? target.walkInId : undefined;
  const v = await arriveVisit(organizationId, { facilityId, walkInId, appointment: "appointment" in target ? target.appointment : undefined,
    urgent, settle: urgent ? "emergency" : "none", waiveReason: urgent ? urgentText : null }, idempotencyKey);
  return done(v.visit, v.serviceLabel ?? "", v.stage);
}

/** What is left to pay for the consultation, at any step; the patient does not move. */
export async function payVisit(organizationId: string, visitId: string, payment: TakenPayment, idempotencyKey: string): Promise<void> {
  try {
    await rpc("pay_visit", { p_organization_id: organizationId, p_visit_id: visitId, p_payment: paid(payment), p_idempotency_key: idempotencyKey });
  } catch (caught) {
    if (!missing(caught)) throw caught;
    await recordPaymentDecision(organizationId, { visitId }, { outcome: "paid", amountMinor: payment.amountMinor, method: payment.method,
      provider: payment.provider, reference: payment.reference }, idempotencyKey);
  }
}

/** A check-in just made, to take back: the server allows it for two minutes and keeps it in the log. */
export interface UndoCheckIn { id: string; rowVersion: number; name: string }
export const undoVisitCheckIn = (organizationId: string, visit: UndoCheckIn, idempotencyKey: string) =>
  rpc("undo_visit_check_in", { p_organization_id: organizationId, p_visit_id: visit.id, p_row_version: visit.rowVersion,
    p_idempotency_key: idempotencyKey });
