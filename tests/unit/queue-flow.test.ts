import { describe, expect, it } from "vitest";
import { bookedKey, boardColumns, mayArrive, payChoices, settleOf, toReceptionBoard } from "@/features/visits/board";
import { toPayTag } from "@/features/visits/journey";

// Reception queue (docs/feature-specs/reception-queue.md): arrival options, the board's columns.
// Synthetic data only.
const has = (perms: string[]) => (p: string) => perms.includes(p);

describe("arrival (queue-arrival-controls.md)", () => {
  it("offers Pay now to the cashier, Invoice with the right, Waive and Unpaid to anyone at the desk; never blocks", () => {
    expect(payChoices(has(["visit.checkin", "invoice.bill_later"]))).toEqual({ paid: false, invoiced: true, waived: true, unpaid: true });
    expect(payChoices(has(["payment.record", "invoice.bill_later"]))).toEqual({ paid: true, invoiced: true, waived: true, unpaid: true });
    expect(payChoices(has(["visit.checkin"]))).toMatchObject({ invoiced: false, unpaid: true });
    expect(payChoices(has(["lab.worklist.read"]))).toEqual({ paid: false, invoiced: false, waived: false, unpaid: false });
    expect(["paid", "invoiced", "waived", "unpaid"].map((c) => settleOf(c as "paid"))).toEqual(["pay", "bill", "waive", "none"]);
  });

  it("is offered to the desk only", () => {
    expect([mayArrive(has(["visit.checkin"])), mayArrive(has(["payment.record"])), mayArrive(has(["lab.worklist.read"]))])
      .toEqual([true, true, false]);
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
    expect(Object.fromEntries(Object.entries(cols).map(([k, v]) => [k, v.map((c) => c.id)])))
      .toEqual({ checked_in: [], waiting: ["w"], with_doctor: ["d"], after: ["x"], done: [] });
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
