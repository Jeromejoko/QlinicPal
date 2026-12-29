import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.fn();
vi.mock("@/lib/supabase", () => ({ getSupabase: () => ({ rpc }), newIdempotencyKey: () => "k" }));

const { checkInVisit, owedOf, payVisit, undoVisitCheckIn } = await import("@/features/visits/check-in");

// ADR 0019: what Today asks of the server, and the way back for a database older than the app (TD-334).
const answer = { id: "v1", row_version: 2, status: "checked_in", service_label: "C-001", stage: "waiting", gate_outcome: "pay_later",
  receipt_ids: ["r1"], can_undo: true };
const missing = { data: null, error: { code: "PGRST202", message: "Could not find the function" } };
const payment = { amountMinor: 5000, method: "cash", provider: null, reference: null };
const booked = { appointment: { id: "a1", rowVersion: 3 } };
beforeEach(() => rpc.mockReset());

describe("the refusal that opens the sheet", () => {
  it("carries the amount; any other error does not", () => {
    expect(owedOf({ message: "PAYMENT_NOT_RECEIVED", details: '{"due_minor":5000,"currency":"XAF"}' })).toEqual({ dueMinor: 5000, currency: "XAF" });
    expect(owedOf({ message: "PAYMENT_NOT_RECEIVED", details: null })).toBeNull();
    expect(owedOf({ message: "CONFLICT", details: '{"due_minor":5000}' })).toBeNull();
    expect(owedOf(null)).toBeNull();
  });
  it("is passed on, never worked around", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "P0001", message: "PAYMENT_NOT_RECEIVED" } });
    await expect(checkInVisit("org", "f", booked, false, {}, "Urgent", "k")).rejects.toMatchObject({ message: "PAYMENT_NOT_RECEIVED" });
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});

describe("check-in", () => {
  it("one command, whoever is checked in and however it is settled", async () => {
    rpc.mockResolvedValue({ data: answer, error: null });
    expect(await checkInVisit("org", "f", booked, false, {}, "Urgent", "k1")).toMatchObject({ ticket: "C-001", stage: "waiting",
      receiptIds: ["r1"], canUndo: true, freeAsked: false });
    expect(rpc.mock.calls).toEqual([["check_in_visit", { p_organization_id: "org", p_facility_id: "f",
      p_target: { appointment_id: "a1", row_version: 3 }, p_urgent: false, p_settle: null, p_idempotency_key: "k1" }]]);
    const sent = async (target: Parameters<typeof checkInVisit>[2], c: Parameters<typeof checkInVisit>[4]) => {
      await checkInVisit("org", "f", target, false, c, "Urgent", "k");
      return rpc.mock.lastCall![1] as Record<string, unknown>;
    };
    expect(await sent({ walkInId: "w1" }, { payment })).toMatchObject({ p_target: { walk_in_id: "w1" },
      p_settle: { how: "paid", amount_minor: 5000, method: "cash" } });
    expect(await sent({ followUp: { id: "u1", rowVersion: 1 } }, { reason: "other", note: " Demain " })).toMatchObject({
      p_target: { follow_up_id: "u1", row_version: 1 }, p_settle: { how: "unpaid", reason_code: "other", note: "Demain" } });
    expect(await sent({ patient: { patientId: "p1", visitType: "consultation", waitingFor: "triage", departmentId: null, assignedMembershipId: null } },
      { invoiced: { payerKind: "insurer", payerName: "Assureur Fictif", dueOn: null } })).toMatchObject({
      p_target: { patient_id: "p1", visit_type: "consultation" }, p_settle: { how: "invoiced", payer_name: "Assureur Fictif" } });
  });
  it("a Free that waits for its approver is said so", async () => {
    rpc.mockResolvedValue({ data: { ...answer, gate_outcome: null }, error: null });
    expect(await checkInVisit("org", "f", booked, false, { free: { note: "Sans ressources", approverId: "m1" } }, "Urgent", "k"))
      .toMatchObject({ freeAsked: true });
  });
  it("undo names the visit and its version", async () => {
    rpc.mockResolvedValue({ data: {}, error: null });
    await undoVisitCheckIn("org", { id: "v1", rowVersion: 2, name: "Achu" }, "k");
    expect(rpc.mock.lastCall).toEqual(["undo_visit_check_in", { p_organization_id: "org", p_visit_id: "v1", p_row_version: 2, p_idempotency_key: "k" }]);
  });
});

describe("a database older than the app (TD-334)", () => {
  it("the old command gives the ticket, at To pay, or straight on when urgent; no Undo", async () => {
    rpc.mockImplementation((name: string) => Promise.resolve(name === "arrive_visit"
      ? { data: { ...answer, stage: "payment" }, error: null } : name === "add_follow_up_card" ? { data: { walk_in_id: "w9" }, error: null } : missing));
    expect(await checkInVisit("org", "f", booked, false, {}, "Urgent", "k")).toMatchObject({ stage: "payment", canUndo: false });
    expect(rpc.mock.lastCall![1]).toMatchObject({ p_appointment_id: "a1", p_settle: "none", p_urgent: false });
    await checkInVisit("org", "f", { followUp: { id: "u1", rowVersion: 1 } }, true, {}, "Urgent", "k");
    expect(rpc.mock.lastCall![1]).toMatchObject({ p_walk_in_id: "w9", p_settle: "emergency", p_waive_reason: "Urgent" });
  });
  it("the payment goes to the old decision", async () => {
    rpc.mockImplementation((name: string) => Promise.resolve(name === "record_payment_decision" ? { data: { outcome: "paid" }, error: null } : missing));
    await payVisit("org", "v1", payment, "k");
    expect(rpc.mock.lastCall![1]).toMatchObject({ p_visit_id: "v1", p_outcome: "paid", p_amount_minor: 5000 });
  });
});
