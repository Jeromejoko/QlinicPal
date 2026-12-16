import { patientName } from "@/features/patients/format";
import { getSupabase } from "@/lib/supabase";
import { toVisit, type QueueEntry, type Visit } from "./api";
import { QUEUE_COLUMNS, toJourney, toPayTag, type Journey, type PayTag, type QueueColumn } from "./journey";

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
}

/** The main button of a card: one per column. */
export type PrimaryAction = "toDoctor" | "callIn" | "finish" | "closeVisit";
export const PRIMARY_ACTION: Record<QueueColumn, PrimaryAction> = {
  waiting_nurse: "toDoctor", waiting_doctor: "callIn", being_seen: "finish", after_doctor: "closeVisit",
};
export const primaryAction = (e: Pick<FlowEntry, "journey">): PrimaryAction | null =>
  (QUEUE_COLUMNS as readonly string[]).includes(e.journey) ? PRIMARY_ACTION[e.journey as QueueColumn] : null;

/** May this person press the main button? The server checks again. A nurse finishes procedure and lab-only visits alone. */
export function mayTake(action: PrimaryAction, entry: Pick<FlowEntry, "visitType">, has: (p: string) => boolean): boolean {
  switch (action) {
    case "toDoctor": return has("queue.manage");
    case "callIn": return has("visit.close_clinical");
    case "finish": return has("visit.close_clinical") || (has("triage.record") && ["procedure", "lab_only"].includes(entry.visitType));
    case "closeVisit": return has("queue.manage") || has("visit.assign");
  }
}

/** What stops a patient going to the doctor ("Next: Doctor" and "Call in"); an empty list means go straight on. */
export interface GateMissing { payment: boolean; vitals: boolean }
export function gateMissing(e: Pick<FlowEntry, "paymentRequired" | "hasVitals">, vitalsSkipped = false): GateMissing {
  return { payment: e.paymentRequired, vitals: !e.hasVitals && !vitalsSkipped };
}
export const gateClear = (m: GateMissing) => !m.payment && !m.vitals;
export const runsGate = (a: PrimaryAction | null) => a === "toDoctor" || a === "callIn";

/** "←": back one column; never from the first one. From after the doctor it reopens the visit (same day, the closer). */
export const canStepBack = (e: Pick<FlowEntry, "journey" | "earlier">) =>
  !e.earlier && (e.journey === "waiting_doctor" || e.journey === "being_seen" || e.journey === "after_doctor");

/** A queue card as the flow buttons see it. */
export const queueFlowEntry = (e: QueueEntry): FlowEntry => ({
  id: e.id, rowVersion: e.rowVersion, status: e.status, visitType: e.visitType, journey: e.journey, earlier: e.earlier,
  patientName: patientName(e.patient), patientId: e.patient.id,
  ticketNumber: e.ticketNumber, payTag: e.payTag, dueMinor: e.dueMinor, currency: e.currency, hasVitals: e.hasVitals,
  paymentRequired: e.paymentRequired,
});

type VisitJson = Parameters<typeof toVisit>[0];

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

/**
 * Queue flow: the main button. Sends the patient to the doctor, calls them in, or takes them off the queue after the
 * doctor. The server checks payment and vital signs before the doctor (PAYMENT_REQUIRED, VITALS_MISSING);
 * `skipVitals` is "Send anyway" and never skips payment.
 */
export async function advanceVisit(organizationId: string, visit: { id: string; rowVersion: number }, skipVitals: boolean,
  idempotencyKey: string): Promise<Visit & { flow: FlowState }> {
  const data = await rpc<VisitJson & { flow: Record<string, unknown> }>("advance_visit", {
    p_organization_id: organizationId, p_visit_id: visit.id, p_row_version: visit.rowVersion, p_skip_vitals: skipVitals,
    p_idempotency_key: idempotencyKey,
  });
  return { ...toVisit(data), flow: toFlow(data.flow) };
}

/** Queue flow: "←", back one column. From after the doctor it reopens the visit (same rules as reopening). */
export async function stepBackVisit(organizationId: string, visit: { id: string; rowVersion: number }, idempotencyKey: string) {
  const data = await rpc<VisitJson & { flow?: Record<string, unknown> }>("step_back_visit", {
    p_organization_id: organizationId, p_visit_id: visit.id, p_row_version: visit.rowVersion, p_idempotency_key: idempotencyKey,
  });
  return toVisit(data);
}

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
