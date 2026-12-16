import { describe, expect, it } from "vitest";
import { canStepBack, gateClear, gateMissing, mayTake, primaryAction, runsGate, type FlowEntry } from "@/features/visits/flow";
import { toPayTag, type Journey } from "@/features/visits/journey";

// Queue flow (docs/feature-specs/queue-flow.md): the main button, the check before the doctor, "←". Synthetic data only.
const entry = (over: Partial<FlowEntry>): FlowEntry => ({
  id: "v", rowVersion: 1, status: "checked_in", visitType: "consultation", journey: "waiting_nurse", earlier: false,
  patientName: "FICTIF Test", patientId: "p", ticketNumber: 1, payTag: null, dueMinor: 0, currency: "XAF", hasVitals: false,
  paymentRequired: false, ...over,
});
const has = (perms: string[]) => (p: string) => perms.includes(p);

describe("the main button", () => {
  it("has one label per column, none once done", () => {
    const cases: [Journey, string | null][] = [["waiting_nurse", "toDoctor"], ["waiting_doctor", "callIn"], ["being_seen", "finish"],
      ["after_doctor", "closeVisit"], ["done", null], ["expected", null]];
    for (const [journey, action] of cases) expect(primaryAction(entry({ journey }))).toBe(action);
  });

  it("runs the check before the doctor on 'Next: Doctor' and 'Call in' only", () => {
    expect(["toDoctor", "callIn", "finish", "closeVisit", null].map((a) => runsGate(a as never))).toEqual([true, true, false, false, false]);
  });

  it("is for the roles that may take the step", () => {
    const nurse = has(["queue.manage", "triage.record"]);
    const doctor = has(["queue.manage", "visit.close_clinical"]);
    const reception = has(["queue.manage"]);
    const cashier = has(["payment.record"]);
    expect([mayTake("toDoctor", entry({}), nurse), mayTake("toDoctor", entry({}), cashier)]).toEqual([true, false]);
    expect([mayTake("callIn", entry({}), doctor), mayTake("callIn", entry({}), nurse)]).toEqual([true, false]);
    expect(mayTake("finish", entry({}), nurse)).toBe(false);
    expect(mayTake("finish", entry({ visitType: "procedure" }), nurse)).toBe(true);
    expect(mayTake("finish", entry({}), doctor)).toBe(true);
    expect([mayTake("closeVisit", entry({}), reception), mayTake("closeVisit", entry({}), cashier)]).toEqual([true, false]);
  });
});

describe("the check before the doctor", () => {
  it("lists what is missing: payment (from the server's answer) and vital signs", () => {
    // payment state × vital signs; the clinic setting and the urgent exemption are in the server's paymentRequired.
    for (const paymentRequired of [false, true]) {
      for (const hasVitals of [false, true]) {
        const m = gateMissing(entry({ paymentRequired, hasVitals }));
        expect(m).toEqual({ payment: paymentRequired, vitals: !hasVitals });
        expect(gateClear(m)).toBe(!paymentRequired && hasVitals);
      }
    }
  });

  it("lets 'Send anyway' skip the vital signs, never the payment", () => {
    expect(gateClear(gateMissing(entry({ paymentRequired: false }), true))).toBe(true);
    expect(gateClear(gateMissing(entry({ paymentRequired: true }), true))).toBe(false);
  });
});

describe("back one column", () => {
  it("is hidden in the first column and for visits from an earlier day", () => {
    expect(canStepBack(entry({ journey: "waiting_nurse" }))).toBe(false);
    expect(canStepBack(entry({ journey: "waiting_doctor" }))).toBe(true);
    expect(canStepBack(entry({ journey: "being_seen" }))).toBe(true);
    expect(canStepBack(entry({ journey: "after_doctor" }))).toBe(true);
    expect(canStepBack(entry({ journey: "waiting_doctor", earlier: true }))).toBe(false);
  });
});

describe("the payment tag", () => {
  it("is one of three, or none", () => {
    expect(["to_pay", "invoiced", "paid", "unpaid", null].map(toPayTag)).toEqual(["to_pay", "invoiced", "paid", null, null]);
  });
});
