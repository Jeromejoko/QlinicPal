import { describe, expect, it } from "vitest";
import {
  boardColumns, callInTarget, cardTags, draftReady, payTagOf, queuePositions, storedDraft, toReceptionBoard,
  type BookedCard, type VisitCard,
} from "@/features/visits/board";
import { knownAge, titleCaseName } from "@/features/patients/format";

// Queue fixes (docs/feature-specs/03.08-queue-fixes.md): the board's pure rules. Synthetic data only.
const raw = (over: Record<string, unknown>) => ({ visit_id: "v", patient_id: "p", status: "checked_in", column: "waiting",
  checked_in_at: "2026-12-18T08:00:00Z", ...over });
const board = (visits: Record<string, unknown>[], extra: Record<string, unknown> = {}) =>
  toReceptionBoard({ today: "2026-12-18", timezone: "UTC", currency: "XAF", visits, ...extra });
const card = (over: Record<string, unknown>): VisitCard => board([raw(over)]).visits[0]!;

describe("ticket", () => {
  it("is the service prefix and the number of the day, kept from check-in to Done", () => {
    const b = board([raw({ visit_id: "a", service_label: "C-001" }), raw({ visit_id: "b", column: "after", service_label: "L-003",
      status: "checked_in", waiting_for: "lab" })], { done: [raw({ visit_id: "c", column: "done", service_label: "P-002",
      left_reason: "finished", left_queue_at: "2026-12-18T09:00:00Z" })] });
    expect([...b.visits, ...b.done].map((v) => v.serviceLabel)).toEqual(["C-001", "L-003", "P-002"]);
    expect(b.done[0]).toMatchObject({ column: "done", leftReason: "finished" });
  });
});

describe("queue position", () => {
  it("counts per service in Checked in (waiting for triage or the doctor, UAT-20): urgent first, then arrival, then ticket; and recalculates", () => {
    const visits = [
      raw({ visit_id: "a", service_label: "C-001", checked_in_at: "2026-12-18T08:00:00Z" }),
      raw({ visit_id: "b", service_label: "C-002", checked_in_at: "2026-12-18T08:05:00Z" }),
      raw({ visit_id: "u", service_label: "C-003", checked_in_at: "2026-12-18T08:10:00Z", priority: "urgent" }),
      raw({ visit_id: "n", service_label: "C-005", checked_in_at: "2026-12-18T08:02:00Z", column: "checked_in", waiting_for: "triage" }),
      raw({ visit_id: "s", service_label: "C-006", checked_in_at: "2026-12-18T08:03:00Z", column: "checked_in", waiting_for: "triage" }),
      raw({ visit_id: "i", service_label: "I-001", checked_in_at: "2026-12-18T08:04:00Z", column: "checked_in", service: "imaging" }),
      raw({ visit_id: "r", service_label: "C-007", column: "with_doctor", status: "in_care" }),
      raw({ visit_id: "l", service_label: "L-001", column: "after", service: "lab" }),
    ];
    const pos = queuePositions(board(visits).visits);
    expect(Object.fromEntries(pos)).toEqual({ u: 1, a: 2, n: 3, s: 4, b: 5, i: 1 });
    // C-001 goes in to the doctor: everyone behind moves up.
    const after = queuePositions(board(visits.map((v) => (v.visit_id === "a" ? { ...v, column: "with_doctor" } : v))).visits);
    expect([after.get("u"), after.get("n"), after.get("b"), after.get("a")]).toEqual([1, 2, 4, undefined]);
  });
});

describe("one column per visit", () => {
  it("puts each visit in exactly one column, even if listed twice, and a dropped card where it was dropped", () => {
    const b = board([raw({ visit_id: "a", column: "checked_in" }), raw({ visit_id: "b", column: "with_doctor" }),
      raw({ visit_id: "a", column: "with_doctor" })], { done: [raw({ visit_id: "b", column: "done" }), raw({ visit_id: "d", column: "done" })] });
    const ids = (c: Record<string, VisitCard[]>) => Object.fromEntries(Object.entries(c).map(([k, v]) => [k, v.map((x) => x.id)]));
    expect(ids(boardColumns(b))).toEqual({ checked_in: ["a"], waiting: [], with_doctor: ["b"], after: [], done: ["d"] });
    expect(ids(boardColumns(b, new Map([["a", "waiting"]])))).toEqual({ checked_in: [], waiting: ["a"], with_doctor: ["b"], after: [], done: ["d"] });
  });
});

describe("one patient per doctor", () => {
  const inRoom = [{ membershipId: "d1", name: "Tchoua", ticket: "C-001", visitId: "x" }];
  it("calls in to the visit's doctor, else the doctor pressing it; busy shows who is in the room", () => {
    expect(callInTarget(card({ assigned_membership_id: "d1" }), null, inRoom))
      .toEqual({ membershipId: "d1", busyWith: inRoom[0] });
    expect(callInTarget(card({ assigned_membership_id: "d2" }), null, inRoom)).toEqual({ membershipId: "d2", busyWith: null });
    expect(callInTarget(card({}), { membershipId: "d1", isDoctor: true }, inRoom).busyWith).toEqual(inRoom[0]);
    // The desk with no doctor on the visit picks one.
    expect(callInTarget(card({}), { membershipId: "r1", isDoctor: false }, inRoom)).toEqual({ membershipId: null, busyWith: null });
  });
});

describe("tags", () => {
  it("is one of five payment tags, or Waiver pending; no bill line is Paid", () => {
    expect(["unpaid", "partly_paid", "paid", "invoiced", "waived", "waiver_pending", "none"].map((b) => payTagOf(b as never)))
      .toEqual(["unpaid", "partly_paid", "paid", "invoiced", "waived", "waiver_pending", "paid"]);
  });

  it("shows payment, then Vitals before the doctor, Lab / Pharmacy after, at most two, none on Done", () => {
    expect(cardTags(card({ column: "checked_in", bill_tag: "paid" }), true)).toEqual([{ kind: "pay", tag: "paid" }, { kind: "vitals", done: false }]);
    expect(cardTags(card({ column: "waiting", bill_tag: "unpaid", has_vitals: true }), true))
      .toEqual([{ kind: "pay", tag: "unpaid" }, { kind: "vitals", done: true }]);
    expect(cardTags(card({ column: "with_doctor", status: "in_care", bill_tag: "invoiced" }), true)).toEqual([{ kind: "pay", tag: "invoiced" }]);
    expect(cardTags(card({ column: "after", bill_tag: "paid", rx_note_id: "n1" }), true))
      .toEqual([{ kind: "pay", tag: "paid" }, { kind: "pharmacy" }]);
    expect(cardTags(card({ column: "after", bill_tag: "paid", lab_order_id: "o1", rx_note_id: "n1" }), true))
      .toEqual([{ kind: "pay", tag: "paid" }, { kind: "pharmacy" }]);
    expect(cardTags(card({ column: "after", bill_tag: "paid", lab_order_id: "o1" }), true)).toEqual([{ kind: "pay", tag: "paid" }, { kind: "lab" }]);
    expect(cardTags(card({ column: "after", lab_order_id: "o1", rx_note_id: "n1" }), false)).toEqual([{ kind: "pharmacy" }, { kind: "lab" }]);
    expect(cardTags(card({ column: "done", bill_tag: "paid" }), true)).toEqual([]);
    // A Lab walk-in has its Lab tag before any test is asked.
    expect(cardTags(card({ column: "after", bill_tag: "paid", service: "lab" }), true)).toEqual([{ kind: "pay", tag: "paid" }, { kind: "lab" }]);
  });
});

describe("waive at check-in", () => {
  it("is held only with a reason and an approver; a stored Free becomes Waive", () => {
    expect(draftReady({ choice: "waived" })).toBe(false);
    expect(draftReady({ choice: "waived", waiveReason: " ", waiveApprover: "u" })).toBe(false);
    expect(draftReady({ choice: "waived", waiveReason: "Indigent patient", waiveApprover: "u" })).toBe(true);
    expect(draftReady({ choice: "unpaid" })).toBe(true);
    const booked = { feeMinor: 5000, prepaidMinor: 0, creditMinor: 0, storedChoice: "free", payer: { kind: null, name: null, dueOn: null } };
    expect(storedDraft(booked as unknown as BookedCard)).toEqual({ choice: "waived" });
  });
});

describe("card text", () => {
  it("writes names in Title Case and leaves an unknown age out", () => {
    expect(titleCaseName({ familyName: "JOHN", givenNames: "peter" })).toBe("John Peter");
    expect(titleCaseName({ familyName: "NGO-TESTA", givenNames: "hélène  d'ALMEIDA" })).toBe("Ngo-Testa Hélène D'Almeida");
    const t = (key: string, p?: Record<string, string | number>) => `${key}:${p?.years ?? ""}`;
    expect(knownAge(t as never, { dateOfBirth: null, dobIsEstimated: false })).toBeNull();
    expect(knownAge(t as never, { dateOfBirth: "1985-01-01", dobIsEstimated: false })).toMatch(/^patients.age:\d+$/);
  });
});
