import { describe, expect, it } from "vitest";
import { busyDetail, mainAction, planMove, previousColumn, toReceptionBoard, type BoardColumn, type VisitCard } from "@/features/visits/board";
import { drName, withoutTitle } from "@/lib/doctor";

// Queue moves (docs/feature-specs/03.08b-queue-moves.md): the same plan for Move to…, Move back and a drop.
describe("planMove", () => {
  const consult = (column: "checked_in" | "waiting" | "with_doctor" | "after" | "done") => ({ column, service: "consultation" });
  it("moves directly between Checked in, Waiting and With doctor, and from After consultation back", () => {
    expect(planMove(consult("checked_in"), "waiting")).toEqual({ kind: "move", to: "waiting" });
    expect(planMove(consult("checked_in"), "with_doctor")).toEqual({ kind: "move", to: "with_doctor" });
    expect(planMove(consult("waiting"), "checked_in")).toEqual({ kind: "move", to: "checked_in" });
    expect(planMove(consult("waiting"), "with_doctor")).toEqual({ kind: "move", to: "with_doctor" });
    expect(planMove(consult("with_doctor"), "waiting")).toEqual({ kind: "move", to: "waiting" });
    expect(planMove(consult("after"), "with_doctor")).toEqual({ kind: "move", to: "with_doctor" });
    expect(planMove(consult("after"), "waiting")).toEqual({ kind: "move", to: "waiting" });
  });
  it("opens the dialog that asks what is needed", () => {
    expect(planMove(consult("with_doctor"), "after")).toEqual({ kind: "send_on" });
    expect(planMove(consult("with_doctor"), "done")).toEqual({ kind: "send_on" });
    expect(planMove(consult("after"), "done")).toEqual({ kind: "finish" });
    expect(planMove(consult("waiting"), "done")).toEqual({ kind: "left" });
    expect(planMove(consult("checked_in"), "done")).toEqual({ kind: "left" });
  });
  it("refuses a finished visit, a walk-in to the doctor and Checked in or Waiting → After", () => {
    expect(planMove(consult("done"), "waiting")).toEqual({ kind: "refused", reason: "done" });
    expect(planMove(consult("waiting"), "after")).toEqual({ kind: "refused", reason: "doctor_first" });
    expect(planMove(consult("checked_in"), "after")).toEqual({ kind: "refused", reason: "doctor_first" });
    expect(planMove({ column: "after", service: "lab" }, "checked_in")).toEqual({ kind: "refused", reason: "not_consultation" });
    expect(planMove({ column: "after", service: "lab" }, "with_doctor")).toEqual({ kind: "refused", reason: "not_consultation" });
    expect(planMove({ column: "after", service: "pharmacy" }, "done")).toEqual({ kind: "finish" });
    expect(planMove(consult("waiting"), "waiting")).toBeNull();
  });
  it("Move back goes to the column before", () => {
    expect(previousColumn({ column: "after" })).toBe("with_doctor");
    expect(previousColumn({ column: "with_doctor" })).toBe("waiting");
    expect(previousColumn({ column: "waiting" })).toBe("checked_in");
    // Checked in has nothing before it: Cancel visit is the undo.
    expect(planMove(consult("checked_in"), previousColumn({ column: "checked_in" }))).toBeNull();
  });
});

describe("the busy doctor", () => {
  it("reads the doctor, ticket and patient sent with DOCTOR_BUSY", () => {
    expect(busyDetail({ message: "DOCTOR_BUSY", details: '{"doctor":"Daniel Tchoua","ticket":"C-004","patient":"Awa Ngo"}' }))
      .toEqual({ doctor: "Daniel Tchoua", ticket: "C-004", patient: "Awa Ngo" });
    expect(busyDetail({ message: "DOCTOR_BUSY", details: null })).toBeNull();
    expect(busyDetail({ message: "CONFLICT", details: '{"doctor":"x"}' })).toBeNull();
  });
});

describe("Dr once", () => {
  const t = (_key: string, p?: Record<string, string | number>) => `Dr ${p?.name}`;
  it("adds the title once, whatever the stored name", () => {
    for (const name of ["Tchoua", "Dr Tchoua", "Dr. Tchoua", "dr dr Tchoua", "Docteur Tchoua"]) {
      expect(drName(t, name)).toBe("Dr Tchoua");
      expect(drName(t, name)).not.toMatch(/Dr\.? *Dr/i);
    }
    expect(withoutTitle("Drogba Eto")).toBe("Drogba Eto");
  });
});

describe("the board's cards", () => {
  it("always have a Pay tag and a ticket", () => {
    const b = toReceptionBoard({ visits: [{ visit_id: "v1", service_label: "C-001", bill_tag: "partly_paid", stale: true,
      to_close: true, column: "with_doctor" }, { visit_id: "v2", service_label: "L-002" }], stale_hours: 3 });
    expect(b.visits.map((v) => [v.serviceLabel, v.billTag, v.stale, v.toClose])).toEqual([
      ["C-001", "partly_paid", true, true], ["L-002", "none", false, false]]);
    expect(b.staleHours).toBe(3);
  });
});

describe("the card's main button (UAT-21)", () => {
  const all = () => true;
  const only = (...keys: string[]) => (k: string) => keys.includes(k);
  const card = (column: BoardColumn, extra: Partial<Pick<VisitCard, "service" | "settled" | "waiver" | "dueMinor">> = {}) =>
    ({ column, service: "consultation" as const, settled: true, waiver: null, dueMinor: 0, ...extra });
  it("is Call in, End visit, then Take payment while money is due, else Finish", () => {
    expect(mainAction(card("checked_in"), all)).toBe("call_in");
    expect(mainAction(card("waiting"), all)).toBe("call_in");
    expect(mainAction(card("with_doctor"), all)).toBe("end_visit");
    expect(mainAction(card("after", { settled: false, dueMinor: 5000 }), all)).toBe("take_payment");
    expect(mainAction(card("after"), all)).toBe("finish");
    expect(mainAction(card("done"), all)).toBeNull();
  });
  it("shows only what this person may do", () => {
    expect(mainAction(card("with_doctor"), only("visit.checkin"))).toBeNull();
    expect(mainAction(card("checked_in"), only("pharmacy.dispense"))).toBeNull();
    expect(mainAction(card("after", { settled: false, dueMinor: 5000 }), only("visit.checkin"))).toBeNull();
    expect(mainAction(card("after", { settled: false, dueMinor: 5000, waiver: "pending" }), all)).toBeNull();
    expect(mainAction(card("checked_in", { service: "lab" }), all)).toBeNull();
  });
});
