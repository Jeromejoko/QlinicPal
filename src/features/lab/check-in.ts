import { recordPaymentDecision, openLabGate } from "@/features/board/api";
import { labStageOf, UNPAID_REASONS, type UnpaidReason } from "@/features/board/stages";
import { getSupabase } from "@/lib/supabase";
import { toOrder, type LabOrder, type OrderJson } from "./orders-api";

/**
 * Check-in of a lab request, and its payment, a status and no longer a step (docs/feature-specs/06.05-lab-check-in.md, ADR 0018).
 * The server decides: an unpaid request needs the payment or a reason, or it stays at Requested.
 */
export interface LabPayment { amountMinor: number; method: string; provider: string | null; reference: string | null }
export interface CheckInChoice { payment?: LabPayment; reason?: UnpaidReason; note?: string | null }

type Moved = Pick<LabOrder, "id" | "rowVersion"> & { receiptIds: string[]; canUndo: boolean };

/** What is left to pay. A database older than this app does not say: there, a request still to pay shows what is due. */
export const owedMinor = (o: Pick<LabOrder, "unpaidMinor" | "boardStage" | "dueMinor">): number =>
  o.unpaidMinor ?? (labStageOf(o.boardStage) === "requested" ? o.dueMinor : 0);

/** The reason the sheet selects first: Urgent for an urgent request, else what was decided before (its consultation's Pay later). */
export const firstReason = (o: Pick<LabOrder, "urgent" | "usualReason">): UnpaidReason | null =>
  o.urgent ? "urgent" : UNPAID_REASONS.find((r) => r === o.usualReason) ?? null;

export const mayTakeLabPayment = (has: (p: string) => boolean) => has("payment.record") || has("lab.payment.record");

/** TD-330: the database is older than this app (the function is not there). */
const missing = (error: unknown) => (error as { code?: unknown } | null)?.code === "PGRST202";
const paymentJson = (p: LabPayment | undefined) =>
  p ? { amount_minor: p.amountMinor, method: p.method, provider: p.provider, reference: p.reference } : null;
const moved = (r: OrderJson & { receipt_ids?: string[] }): Moved => {
  const o = toOrder(r);
  return { id: o.id, rowVersion: o.rowVersion, receiptIds: r.receipt_ids ?? [], canUndo: true };
};

async function rpc(name: string, args: Record<string, unknown>) {
  const { data, error } = await getSupabase().rpc(name, args);
  if (error) throw error;
  return data as OrderJson & { receipt_ids?: string[] };
}

/** `reasonText`: the reason in words, for a database older than this app. */
export async function checkInLabOrder(organizationId: string, order: LabOrder, c: CheckInChoice, reasonText: string, idempotencyKey: string): Promise<Moved> {
  try {
    return moved(await rpc("check_in_lab_order", { p_organization_id: organizationId, p_order_id: order.id, p_row_version: order.rowVersion,
      p_payment: paymentJson(c.payment), p_reason_code: c.reason ?? null, p_note: c.note?.trim() || null, p_idempotency_key: idempotencyKey }));
  } catch (caught) {
    if (!missing(caught)) throw caught;
    // The step before was To pay: settling it is what moves the request on. There is no undo there.
    if (await openLabGate(organizationId, order, `${idempotencyKey}:gate`)) {
      const r = await recordPaymentDecision(organizationId, { labOrderId: order.id }, c.payment
        ? { outcome: "paid", amountMinor: c.payment.amountMinor, method: c.payment.method, provider: c.payment.provider, reference: c.payment.reference }
        : { outcome: "pay_later", reason: c.note?.trim() || reasonText }, `${idempotencyKey}:pay`);
      return { id: order.id, rowVersion: order.rowVersion, receiptIds: r.receiptIds, canUndo: false };
    }
    return { id: order.id, rowVersion: order.rowVersion, receiptIds: [], canUndo: false };
  }
}

/** The payment on its own, at any step; the request does not move. */
export async function payLabOrder(organizationId: string, order: LabOrder, payment: LabPayment, idempotencyKey: string): Promise<Moved> {
  try {
    return moved(await rpc("pay_lab_order", { p_organization_id: organizationId, p_order_id: order.id, p_payment: paymentJson(payment),
      p_idempotency_key: idempotencyKey }));
  } catch (caught) {
    if (!missing(caught)) throw caught;
    return checkInLabOrder(organizationId, order, { payment }, "", idempotencyKey);
  }
}

/** Takes back a check-in, or the samples just taken; the server allows it for two minutes and keeps it in the log. */
export const undoLabStep = (organizationId: string, order: { id: string; rowVersion: number }, step: "check_in" | "sample", idempotencyKey: string) =>
  rpc("undo_lab_step", { p_organization_id: organizationId, p_order_id: order.id, p_row_version: order.rowVersion, p_step: step,
    p_idempotency_key: idempotencyKey });
