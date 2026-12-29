import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.fn();
vi.mock("@/lib/supabase", () => ({ getSupabase: () => ({ rpc }), newIdempotencyKey: () => "k" }));

const { checkInLabOrder, firstReason, mayTakeLabPayment, owedMinor, payLabOrder } = await import("@/features/lab/check-in");
type Order = Parameters<typeof checkInLabOrder>[1];

// ADR 0018: what the screens ask of the server, and the way back for a database older than the app (TD-330).
const order = (o: Partial<Order> = {}) => ({ id: "o1", rowVersion: 3, boardStage: "requested", dueMinor: 3000, unpaidMinor: 3000, urgent: false,
  usualReason: null, items: [], ...o }) as unknown as Order;
const answer = { id: "o1", row_version: 4, items: [], board_stage: "take_sample", receipt_ids: ["r1"] };
const missing = { data: null, error: { code: "PGRST202", message: "Could not find the function" } };
const payment = { amountMinor: 3000, method: "cash", provider: null, reference: null };
beforeEach(() => rpc.mockReset());

describe("what is left to pay", () => {
  it("comes from the server; an older database says it only for a request at its first step", () => {
    expect(owedMinor(order())).toBe(3000);
    expect(owedMinor(order({ unpaidMinor: 0 }))).toBe(0);
    expect(owedMinor(order({ boardStage: "enter_result" }))).toBe(3000);
    expect(owedMinor(order({ unpaidMinor: null, boardStage: "payment" }))).toBe(3000);
    expect(owedMinor(order({ unpaidMinor: null, boardStage: "take_sample" }))).toBe(0);
  });
  it("the first reason: Urgent for an urgent request, else what was decided before, else none", () => {
    expect(firstReason(order({ urgent: true, usualReason: "insurance" }))).toBe("urgent");
    expect(firstReason(order({ usualReason: "insurance" }))).toBe("insurance");
    expect(firstReason(order({ usualReason: "something" }))).toBeNull();
    expect(firstReason(order())).toBeNull();
  });
  it("who may take the payment", () => {
    expect(mayTakeLabPayment((p) => p === "lab.payment.record")).toBe(true);
    expect(mayTakeLabPayment((p) => p === "lab.specimen.manage")).toBe(false);
  });
});

describe("check-in", () => {
  it("one command, with the payment or the reason, the version and the key", async () => {
    rpc.mockResolvedValue({ data: answer, error: null });
    expect(await checkInLabOrder("org", order(), { payment }, "", "k1")).toEqual({ id: "o1", rowVersion: 4, receiptIds: ["r1"], canUndo: true });
    expect(rpc.mock.calls).toEqual([["check_in_lab_order", { p_organization_id: "org", p_order_id: "o1", p_row_version: 3,
      p_payment: { amount_minor: 3000, method: "cash", provider: null, reference: null }, p_reason_code: null, p_note: null, p_idempotency_key: "k1" }]]);
    await checkInLabOrder("org", order(), { reason: "other", note: " Demain " }, "Other", "k2");
    expect(rpc.mock.lastCall![1]).toMatchObject({ p_payment: null, p_reason_code: "other", p_note: "Demain" });
  });
  it("a refusal is passed on, never worked around", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "P0001", message: "PAYMENT_NOT_RECEIVED" } });
    await expect(checkInLabOrder("org", order(), {}, "", "k")).rejects.toMatchObject({ message: "PAYMENT_NOT_RECEIVED" });
    expect(rpc).toHaveBeenCalledTimes(1);
  });
  it("a database older than the app: the payment or the reason goes to the old command; no Undo", async () => {
    const old = order({ boardStage: "payment", unpaidMinor: null });
    rpc.mockImplementation((name: string) => Promise.resolve(name === "record_payment_decision"
      ? { data: { outcome: "paid", board_stage: "take_sample", receipt_ids: ["r9"] }, error: null } : missing));
    expect(await checkInLabOrder("org", old, { payment }, "", "k")).toMatchObject({ canUndo: false, receiptIds: ["r9"] });
    expect(rpc.mock.lastCall![1]).toMatchObject({ p_outcome: "paid", p_amount_minor: 3000, p_lab_order_id: "o1" });
    await checkInLabOrder("org", old, { reason: "urgent" }, "Urgent", "k");
    expect(rpc.mock.lastCall![1]).toMatchObject({ p_outcome: "pay_later", p_reason: "Urgent" });
    expect(await payLabOrder("org", old, payment, "k")).toMatchObject({ receiptIds: ["r9"] });
  });
});
