import { describe, expect, it } from "vitest";
import { bookedKey, boardColumns, mayArrive, mayClear, payChoices, settleOf, toReceptionBoard, visitTags } from "@/features/visits/board";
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
  it("is Send to doctor while waiting, Finish visit with the doctor, nothing after the visit", () => {
    const cases: [Journey, string | null][] = [["waiting_nurse", "start"], ["waiting_doctor", "start"], ["being_seen", "endVisit"],
      ["after_doctor", null], ["done", null], ["expected", null]];
    for (const [journey, action] of cases) expect(primaryAction(entry({ journey }))).toBe(action);
  });

  it("sends to the doctor from the desk, the nurse or the doctor; a nurse ends procedure and lab-only visits", () => {
    const nurse = has(["queue.manage", "triage.record"]);
    const doctor = has(["visit.close_clinical"]);
    const reception = has(["queue.manage", "visit.checkin"]);
    const cashier = has(["payment.record"]);
    const lab = has(["lab.worklist.read"]);
    expect([doctor, nurse, reception, cashier, lab].map((who) => mayTake("start", entry({}), who)))
      .toEqual([true, true, true, true, false]);
    expect(mayTake("endVisit", entry({}), nurse)).toBe(false);
    expect(mayTake("endVisit", entry({ visitType: "procedure" }), nurse)).toBe(true);
    expect(mayTake("endVisit", entry({}), doctor)).toBe(true);
  });
});

describe("arrival (queue-arrival-controls.md)", () => {
  it("offers Pay now to the cashier, Invoice with the right, Free and Unpaid to anyone at the desk; never blocks", () => {
    expect(payChoices(has(["visit.checkin", "invoice.bill_later"]))).toEqual({ paid: false, invoiced: true, free: true, unpaid: true });
    expect(payChoices(has(["payment.record", "invoice.bill_later"]))).toEqual({ paid: true, invoiced: true, free: true, unpaid: true });
    expect(payChoices(has(["visit.checkin"]))).toMatchObject({ invoiced: false, unpaid: true });
    expect(payChoices(has(["lab.worklist.read"]))).toEqual({ paid: false, invoiced: false, free: false, unpaid: false });
    expect(["paid", "invoiced", "free", "unpaid"].map((c) => settleOf(c as "paid"))).toEqual(["pay", "bill", "free", "none"]);
  });

  it("tags a visit: Unpaid while money is due, Invoiced, Free (vital signs have their own tag)", () => {
    expect(visitTags({ payTag: "to_pay", payChoice: "unpaid", hasVitals: true })).toEqual(["unpaid"]);
    expect(visitTags({ payTag: "invoiced", payChoice: "invoiced", hasVitals: false })).toEqual(["invoiced"]);
    expect(visitTags({ payTag: null, payChoice: "free", hasVitals: false })).toEqual(["free"]);
    expect(visitTags({ payTag: "paid", payChoice: "paid", hasVitals: false })).toEqual([]);
    // Something added after a free visit (a lab test) is to pay again.
    expect(visitTags({ payTag: "to_pay", payChoice: "free", hasVitals: false })).toEqual(["unpaid"]);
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
      given_names: "Ana", sex: "female", fee_minor: 5000, pay_first: true, incomplete: true },
      { appointment_id: null, walk_in_id: "c", row_version: 1, starts_at: "2026-12-17T08:05:00Z", patient_id: "p5",
        family_name: "Fictif", given_names: "Bea", sex: "female", fee_minor: 5000 }],
    visits: [
      { visit_id: "w", column: "waiting", ticket_number: 1, line_number: 2, pay_choice: "paid", appointment_id: "a0",
        patient_id: "p2", pay_tag: "paid", status: "checked_in" },
      { visit_id: "d", column: "with_doctor", ticket_number: 2, patient_id: "p3", status: "in_care" },
      { visit_id: "x", column: "after", ticket_number: 3, patient_id: "p4", after_lab: true, status: "clinically_closed" },
    ],
  };
  it("puts each card in its column", () => {
    const b = toReceptionBoard(raw);
    const cols = boardColumns(b);
    expect(Object.fromEntries(Object.entries(cols).map(([k, v]) => [k, v.map((c) => (c.kind === "booked" ? c.appointmentId : c.id))])))
      .toEqual({ booked: ["a", null], waiting: ["w"], with_doctor: ["d"], after: ["x"] });
    expect(b.booked.map(bookedKey)).toEqual(["a", "walk-in:c"]);
    expect(b.visits[0]).toMatchObject({ lineNumber: 2, payChoice: "paid", appointmentId: "a0" });
    expect(b.visits[1]).toMatchObject({ lineNumber: null, payChoice: null });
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
