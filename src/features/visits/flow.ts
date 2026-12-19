import { patientName } from "@/features/patients/format";
import { getSupabase } from "@/lib/supabase";
import type { VisitCard } from "./board";
import { toJourney, toPayTag, type Journey, type PayTag } from "./journey";

/**
 * Queue flow (docs/feature-specs/queue-flow.md): the main button of each column, the check before the doctor, "←",
 * and the server commands behind them. Pure rules first (unit-tested), then the calls.
 */

/** What the flow buttons need to know about a visit; read from the queue and from Today alike. */
export interface FlowEntry {
  id: string;
  rowVersion: number;
  status: "checked_in" | "in_care" | "clinically_closed" | "cancelled";
  visitType: string;
  journey: Journey;
  earlier: boolean;
  patientName: string;
  patientId: string;
  ticketNumber: number;
  payTag: PayTag | null;
  dueMinor: number;
  currency: string;
  hasVitals: boolean;
  /** The server's answer: the clinic wants payment before the doctor and this visit is not settled (urgent is exempt). */
  paymentRequired: boolean;
  /** Finish visit (finish-visit.md): the tests asked, the signed prescription and the doctor, when the screen has them. */
  labOrderId?: string | null;
  rxNoteId?: string | null;
  doctorId?: string | null;
}

/**
 * Reception queue (docs/feature-specs/reception-queue.md, queue-board-buttons.md): the main button of a visit. "Send to
 * doctor" while waiting, "Finish visit" while with the doctor; nothing after the visit (each desk clears its tag).
 */
export type PrimaryAction = "start" | "endVisit";
export function primaryAction(e: Pick<FlowEntry, "journey">): PrimaryAction | null {
  if (e.journey === "waiting_nurse" || e.journey === "waiting_doctor") return "start";
  if (e.journey === "being_seen") return "endVisit";
  return null;
}

/**
 * May this person press the main button? The server checks again. The desk, the nurse or the doctor sends a patient to
 * the doctor (queue-board-buttons.md); a nurse ends procedure and lab-only visits alone.
 */
export function mayTake(action: PrimaryAction, entry: Pick<FlowEntry, "visitType">, has: (p: string) => boolean): boolean {
  switch (action) {
    case "start": return has("visit.close_clinical") || has("triage.record")
      || has("visit.checkin") || has("payment.record") || has("invoice.bill_later");
    case "endVisit": return has("visit.close_clinical") || (has("triage.record") && ["procedure", "lab_only"].includes(entry.visitType));
  }
}

/** A board card as the flow buttons see it. */
export const cardFlowEntry = (e: VisitCard): FlowEntry => ({
  id: e.id, rowVersion: e.rowVersion, status: e.status, visitType: e.visitType,
  journey: e.column === "checked_in" ? "waiting_nurse" : e.column === "waiting" ? "waiting_doctor" : e.column === "with_doctor" ? "being_seen" : "after_doctor", earlier: false,
  patientName: patientName(e.patient), patientId: e.patient.id,
  ticketNumber: e.ticketNumber, payTag: e.payTag, dueMinor: e.dueMinor, currency: e.currency, hasVitals: e.hasVitals,
  paymentRequired: e.paymentRequired, labOrderId: e.labOrderId, rxNoteId: e.rxNoteId, doctorId: e.doctorId,
});

async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await getSupabase().rpc(name, args);
  if (error) throw error;
  return data as T;
}

/** Queue flow: what the server says about a visit after a step (the same fields as a queue row). */
export interface FlowState { journey: Journey; payTag: PayTag | null; dueMinor: number; hasVitals: boolean; paymentRequired: boolean }
const toFlow = (f: Record<string, unknown> | null | undefined): FlowState => ({
  journey: toJourney(f?.journey), payTag: toPayTag(f?.pay_tag), dueMinor: Number(f?.due_minor ?? 0),
  hasVitals: f?.has_vitals === true, paymentRequired: f?.payment_required === true,
});

export type QuickMethod = "cash" | "mobile_money";
/** Queue flow: take what the visit owes now, in one payment (cash or Mobile Money). Split payments stay in Finance. */
export async function takeVisitPayment(organizationId: string, visitId: string, method: QuickMethod, provider: string | null,
  reference: string | null, idempotencyKey: string) {
  const data = await rpc<{ receipts: unknown; flow: Record<string, unknown> }>("take_visit_payment", {
    p_organization_id: organizationId, p_visit_id: visitId, p_method: method, p_provider: provider, p_reference: reference,
    p_idempotency_key: idempotencyKey,
  });
  return toFlow(data.flow);
}

export const PAYER_KINDS = ["patient", "insurer", "employer", "family"] as const;
export type PayerKind = (typeof PAYER_KINDS)[number];
/** Queue flow: put what the visit owes on an invoice, to pay later (Finance → Unpaid). */
export async function billVisitLater(organizationId: string, visitId: string, payerKind: PayerKind, payerName: string | null,
  dueOn: string | null, idempotencyKey: string) {
  const data = await rpc<{ bills: number; flow: Record<string, unknown> }>("bill_visit_later", {
    p_organization_id: organizationId, p_visit_id: visitId, p_payer_kind: payerKind, p_payer_name: payerName, p_due_on: dueOn,
    p_idempotency_key: idempotencyKey,
  });
  return toFlow(data.flow);
}
