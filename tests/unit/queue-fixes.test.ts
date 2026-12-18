import { describe, expect, it } from "vitest";
import {
  callInTarget, draftReady, paymentChip, positionKey, queuePositions, statusChip, storedDraft, toReceptionBoard, unpaidBeforeService,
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
  it("counts per doctor in Waiting only: urgent first, then arrival, then ticket; and recalculates", () => {
    const doc = (id: string) => ({ assigned_membership_id: id, assigned_name: "Dr" });
    const visits = [
      raw({ visit_id: "a", service_label: "C-001", checked_in_at: "2026-12-18T08:00:00Z", ...doc("d1") }),
      raw({ visit_id: "b", service_label: "C-002", checked_in_at: "2026-12-18T08:05:00Z", ...doc("d1") }),
      raw({ visit_id: "u", service_label: "C-003", checked_in_at: "2026-12-18T08:10:00Z", priority: "urgent", ...doc("d1") }),
      raw({ visit_id: "o", service_label: "C-004", checked_in_at: "2026-12-18T08:01:00Z", ...doc("d2") }),
      raw({ visit_id: "n", service_label: "C-005", checked_in_at: "2026-12-18T08:02:00Z" }),
      raw({ visit_id: "s", service_label: "C-006", checked_in_at: "2026-12-18T08:02:00Z" }),
      raw({ visit_id: "r", service_label: "C-007", column: "with_doctor", status: "in_care", ...doc("d1") }),
    ];
    const pos = queuePositions(board(visits).visits);
    expect(Object.fromEntries(pos)).toEqual({ u: 1, a: 2, b: 3, o: 1, n: 1, s: 2 });
    // C-001 is called in: everyone behind moves up.
    const after = queuePositions(board(visits.map((v) => (v.visit_id === "a" ? { ...v, column: "with_doctor" } : v))).visits);
    expect([after.get("u"), after.get("b"), after.get("a")]).toEqual([1, 2, undefined]);
  });

  it("reads 1st, 2nd, 3rd, 4th, 11th, 21st, 22nd, 113th in line", () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 113].map(positionKey)).toEqual(["board.pos.first", "board.pos.nd", "board.pos.rd",
      "board.pos.th", "board.pos.th", "board.pos.th", "board.pos.th", "board.pos.st", "board.pos.nd", "board.pos.rd", "board.pos.th"]);
  });

  it("shows the position in Waiting, the minutes in the room With doctor, the stop After, the reason in Done", () => {
    const now = Date.parse("2026-12-18T08:42:30Z");
    const positions = new Map([["v", 2]]);
    expect(statusChip(card({}), positions, now)).toEqual({ kind: "position", n: 2 });
    expect(statusChip(card({ column: "with_doctor", called_at: "2026-12-18T08:30:00Z" }), positions, now))
      .toEqual({ kind: "in_room", minutes: 12 });
    expect(statusChip(card({ column: "after", next_stop: "imaging" }), positions, now)).toEqual({ kind: "stop", stop: "imaging" });
    expect(statusChip(card({ column: "done", left_reason: "referred" }), positions, now)).toEqual({ kind: "left", reason: "referred" });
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

describe("payment chip and the pay-before-service gate", () => {
  it("is Waiver pending, Waived, Unpaid, Invoiced or Paid", () => {
    expect(paymentChip(card({ waiver: "pending", pay_choice: "waived", settled: false }))).toBe("waiver_pending");
    expect(paymentChip(card({ waiver: "approved", pay_choice: "waived", pay_tag: "paid", settled: true }))).toBe("waived");
    expect(paymentChip(card({ pay_tag: "to_pay", settled: false }))).toBe("unpaid");
    expect(paymentChip(card({ pay_tag: "invoiced", settled: true }))).toBe("invoiced");
    expect(paymentChip(card({ pay_tag: "paid", settled: true }))).toBe("paid");
    // A rejected waiver leaves the bill to pay.
    expect(paymentChip(card({ waiver: "rejected", pay_choice: "unpaid", pay_tag: "to_pay", settled: false }))).toBe("unpaid");
    expect(paymentChip(card({ settled: true }))).toBeNull();
  });

  it("says Unpaid — send to cashier before Lab or Pharmacy, never for an urgent visit", () => {
    expect(unpaidBeforeService(card({ column: "after", next_stop: "lab", settled: false }))).toBe(true);
    expect(unpaidBeforeService(card({ column: "after", next_stop: "pharmacy", settled: false }))).toBe(true);
    expect(unpaidBeforeService(card({ column: "after", next_stop: "pharmacy", settled: false, priority: "urgent" }))).toBe(false);
    expect(unpaidBeforeService(card({ column: "after", next_stop: "cashier", settled: false }))).toBe(false);
    expect(unpaidBeforeService(card({ column: "after", next_stop: "lab", settled: true }))).toBe(false);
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
