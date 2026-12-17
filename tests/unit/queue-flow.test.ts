import { describe, expect, it } from "vitest";
import { arrivalOptions, boardColumns, mayArrive, mayClear, toReceptionBoard } from "@/features/visits/board";
import { mayTake, primaryAction, type FlowEntry } from "@/features/visits/flow";
import { toPayTag, type Journey } from "@/features/visits/journey";

// Reception queue (docs/feature-specs/reception-queue.md): the main button, arrival options, the board's columns.
// Synthetic data only.
const entry = (over: Partial<FlowEntry>): FlowEntry => ({
  id: "v", rowVersion: 1, status: "checked_in", visitType: "consultation", journey: "waiting_doctor", earlier: false,
  patientName: "FICTIF Test", patientId: "p", ticketNumber: 1, payTag: null, dueMinor: 0, currency: "XAF", hasVitals: false,
  paymentRequired: false, ...over,
});
const has = (perms: string[]) => (p: string) => perms.includes(p);

describe("the main button", () => {
  it("is Start while waiting, End visit with the doctor, nothing after the visit", () => {
    const cases: [Journey, string | null][] = [["waiting_nurse", "start"], ["waiting_doctor", "start"], ["being_seen", "endVisit"],
      ["after_doctor", null], ["done", null], ["expected", null]];
    for (const [journey, action] of cases) expect(primaryAction(entry({ journey }))).toBe(action);
  });

  it("is for the doctor; a nurse ends procedure and lab-only visits", () => {
    const nurse = has(["queue.manage", "triage.record"]);
    const doctor = has(["visit.close_clinical"]);
    const reception = has(["queue.manage", "visit.checkin"]);
    expect([mayTake("start", entry({}), doctor), mayTake("start", entry({}), nurse), mayTake("start", entry({}), reception)])
      .toEqual([true, false, false]);
    expect(mayTake("endVisit", entry({}), nurse)).toBe(false);
    expect(mayTake("endVisit", entry({ visitType: "procedure" }), nurse)).toBe(true);
    expect(mayTake("endVisit", entry({}), doctor)).toBe(true);
  });
});

describe("arrival", () => {
  it("asks to settle a fee due before the doctor, never for an urgent patient", () => {
    const reception = has(["visit.checkin"]);
    expect(arrivalOptions(true, false, reception)).toEqual({ mustSettle: true, canPay: false, canBill: false, canComeIn: false });
    expect(arrivalOptions(true, true, reception)).toMatchObject({ mustSettle: false, canComeIn: true });
    expect(arrivalOptions(false, false, reception)).toMatchObject({ mustSettle: false, canComeIn: true });
    expect(arrivalOptions(true, false, has(["payment.record"]))).toMatchObject({ canPay: true, canBill: false });
    expect(arrivalOptions(true, false, has(["invoice.bill_later", "visit.checkin"]))).toMatchObject({ canPay: false, canBill: true });
  });

  it("is offered to the desk only; tags are cleared by their own desk", () => {
    expect([mayArrive(has(["visit.checkin"])), mayArrive(has(["payment.record"])), mayArrive(has(["lab.worklist.read"]))])
      .toEqual([true, true, false]);
    expect([mayClear("lab", has(["lab.worklist.read"])), mayClear("lab", has(["pharmacy.dispense"])),
      mayClear("pharmacy", has(["pharmacy.dispense"]))]).toEqual([true, false, true]);
  });
});

describe("the board", () => {
  const raw = {
    today: "2026-12-17", timezone: "Africa/Douala", currency: "XAF", closes_at: "17:00", walk_in_pay_first: true,
    booked: [{ appointment_id: "a", row_version: 1, starts_at: "2026-12-17T08:00:00Z", patient_id: "p1", family_name: "Fictif",
      given_names: "Ana", sex: "female", fee_minor: 5000, pay_first: true, incomplete: true }],
    visits: [
      { visit_id: "w", column: "waiting", ticket_number: 1, patient_id: "p2", pay_tag: "paid", status: "checked_in" },
      { visit_id: "d", column: "with_doctor", ticket_number: 2, patient_id: "p3", status: "in_care" },
      { visit_id: "x", column: "after", ticket_number: 3, patient_id: "p4", after_lab: true, status: "clinically_closed" },
    ],
  };
  it("puts each card in its column", () => {
    const b = toReceptionBoard(raw);
    const cols = boardColumns(b);
    expect(Object.fromEntries(Object.entries(cols).map(([k, v]) => [k, v.map((c) => (c.kind === "booked" ? c.appointmentId : c.id))])))
      .toEqual({ booked: ["a"], waiting: ["w"], with_doctor: ["d"], after: ["x"] });
    expect(b.booked[0]).toMatchObject({ feeMinor: 5000, payFirst: true, incomplete: true });
    expect(b.visits[2]).toMatchObject({ afterLab: true, afterPharmacy: false });
    expect(b.closesAt).toBe("17:00");
  });
});

describe("the payment tag", () => {
  it("is one of three, or none", () => {
    expect(["to_pay", "invoiced", "paid", "unpaid", null].map(toPayTag)).toEqual(["to_pay", "invoiced", "paid", null, null]);
  });
});
