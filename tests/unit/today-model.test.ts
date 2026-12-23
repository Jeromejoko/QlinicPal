import { describe, expect, it } from "vitest";
import type { WorklistOrder } from "@/features/lab/orders-api";
import { boardFlowEntry, toBoard, type BoardRow } from "@/features/dashboard/api";
import {
  greetingFor, greetingName, labRequests, nextStep, rowStatus, sortRows, waitMinutes, waitTone,
} from "@/features/dashboard/today-model";

// Today v2 (docs/feature-specs/today-v2.md): list order, status and next step, wait time, greeting, activity. Synthetic data only.
const row = (over: Partial<BoardRow>): BoardRow => ({
  kind: "visit", id: over.id ?? "v", visitId: over.id ?? "v", patientId: "p", familyName: "FICTIF", givenNames: "Test", ticket: null,
  appointmentAt: null, checkedInAt: null, closedAt: null, status: "checked_in", waitingFor: "doctor", urgent: false, mine: false,
  labOrderId: null, journey: "waiting_doctor", rxNoteId: null, payTag: null, dueMinor: 0, currency: "XAF", hasVitals: false,
  paymentRequired: false, rowVersion: 1, visitType: "consultation", ...over });
const order = (n: number, statuses: string[], over: Partial<WorklistOrder> = {}) => ({
  id: `o-${n}`, orderNumber: `L-${n}`, visitId: `v-${n}`, urgent: false, createdAt: `2026-12-11T0${n}:30:00Z`,
  familyName: `FICTIF${n}`, givenNames: "Test", items: statuses.map((status, i) => ({ id: `i-${n}-${i}`, status })), ...over,
}) as unknown as WorklistOrder;

describe("today's patients", () => {
  it("lists the day in time order: the finished first visit (ticket 1) stays first, the 09:00 appointment comes before 09:58", () => {
    const rows = sortRows([
      row({ id: "v2", ticket: 2, status: "in_care", checkedInAt: "2026-12-11T07:40:00Z" }),
      row({ id: "a6", kind: "appointment", visitId: null, status: "expected", appointmentAt: "2026-12-11T08:00:00Z" }),
      row({ id: "v4", ticket: 4, checkedInAt: "2026-12-11T08:58:00Z" }),
      row({ id: "v3", ticket: 3, checkedInAt: "2026-12-11T08:12:00Z", urgent: true }),
      row({ id: "v1", ticket: 1, status: "clinically_closed", checkedInAt: "2026-12-11T07:05:00Z" }),
    ]);
    expect(rows.map((r) => r.id)).toEqual(["v1", "v2", "a6", "v3", "v4"]);
    expect(rows[0]!.ticket).toBe(1);
  });

  it("puts a visit that came from an appointment at the appointment's time", () => {
    const rows = sortRows([row({ id: "late", checkedInAt: "2026-12-11T08:30:00Z" }),
      row({ id: "booked", appointmentAt: "2026-12-11T08:00:00Z", checkedInAt: "2026-12-11T09:10:00Z" })]);
    expect(rows.map((r) => r.id)).toEqual(["booked", "late"]);
  });

  it("puts a doctor's own patients first, each group in time order", () => {
    const rows = sortRows([row({ id: "a", checkedInAt: "2026-12-11T07:00:00Z" }), row({ id: "b", checkedInAt: "2026-12-11T09:00:00Z", mine: true }),
      row({ id: "c", checkedInAt: "2026-12-11T08:00:00Z", mine: true })], true);
    expect(rows.map((r) => r.id)).toEqual(["c", "b", "a"]);
  });

  it("gives each row the server's visit status and one next step (the queue's own button); payment is never a status", () => {
    const cases: [Partial<BoardRow>, string, string | null][] = [
      [{ kind: "appointment", status: "expected", journey: "expected" }, "expected", "checkIn"],
      [{ journey: "waiting_nurse" }, "waiting_nurse", "flow"],
      // Unpaid but waiting for the doctor: still "waiting for the doctor" (the queue says the same).
      [{ journey: "waiting_doctor", payTag: "to_pay", dueMinor: 5000 }, "waiting_doctor", "flow"],
      [{ status: "in_care", journey: "being_seen" }, "being_seen", "flow"],
      [{ status: "clinically_closed", journey: "after_doctor", labOrderId: "o-2", payTag: "to_pay" }, "after_doctor", "flow"],
      [{ status: "clinically_closed", journey: "done" }, "done", null],
    ];
    for (const [over, status, step] of cases) {
      const r = row(over);
      expect([rowStatus(r), nextStep(r)]).toEqual([status, step]);
    }
  });

  it("reads the status from the board as the queue does", () => {
    const b = toBoard({ site: { id: "s" }, list: [
      { kind: "visit", id: "v", visit_id: "v", patient_id: "p", status: "checked_in", journey: "waiting_doctor", pay_tag: "to_pay",
        due_minor: "5000", currency: "XAF", has_vitals: true, payment_required: true, row_version: 3 },
      { kind: "appointment", id: "a", patient_id: "p", status: "expected" },
      { kind: "visit", id: "w", visit_id: "w", patient_id: "p", status: "clinically_closed", journey: "odd" }] });
    expect(b.list!.map((r) => [r.journey, r.payTag, r.dueMinor])).toEqual([["waiting_doctor", "to_pay", 5000], ["expected", null, 0],
      ["done", null, 0]]);
    const flow = boardFlowEntry(b.list![0]!);
    expect([flow.id, flow.rowVersion, flow.hasVitals, flow.paymentRequired]).toEqual(["v", 3, true, true]);
  });
});

describe("wait time", () => {
  const now = new Date("2026-12-11T10:00:00Z");
  it("counts minutes since check-in only while the patient waits", () => {
    expect(waitMinutes(row({ checkedInAt: "2026-12-11T09:15:30Z" }), now)).toBe(44);
    expect(waitMinutes(row({ status: "in_care", checkedInAt: "2026-12-11T08:00:00Z" }), now)).toBeNull();
    expect(waitMinutes(row({ status: "clinically_closed", checkedInAt: "2026-12-11T08:00:00Z" }), now)).toBeNull();
    expect(waitMinutes(row({ kind: "appointment", status: "expected" }), now)).toBeNull();
  });
  it("turns amber after 30 minutes and red after 60", () => {
    expect([waitTone(null), waitTone(0), waitTone(30), waitTone(31), waitTone(60), waitTone(61)])
      .toEqual(["normal", "normal", "normal", "warning", "warning", "danger"]);
  });
});

describe("greeting", () => {
  const dr = (n: string) => `Dr ${n}`;
  it("calls a doctor Dr and their family name, anyone else by first name", () => {
    expect(greetingName("Daniel Owona", true, dr)).toBe("Dr Owona");
    expect(greetingName("Dr Daniel Owona", true, dr)).toBe("Dr Owona");
    expect(greetingName("Aline Ngo Bassa", false, dr)).toBe("Aline");
    expect(greetingName("", true, dr)).toBe("");
    expect(greetingName(undefined, false, dr)).toBe("");
  });
  it("greets by the hour at the site", () => {
    expect([greetingFor(8), greetingFor(13), greetingFor(19)]).toEqual(["morning", "afternoon", "evening"]);
  });
});

describe("activity feed", () => {
  it("reads every kind of today's event from the board, in the server's order (newest first)", () => {
    const b = toBoard({ site: { id: "f", name: "Douala – Akwa", timezone: "Africa/Douala" }, today: "2026-12-11", activity: [
      { at: "2026-12-11T09:40:00Z", kind: "dispensed", family_name: "A", given_names: "Test" },
      { at: "2026-12-11T09:30:00Z", kind: "lab_validated", family_name: "B", given_names: "Test", number: "L-1" },
      { at: "2026-12-11T09:20:00Z", kind: "paid", family_name: "C", given_names: "Test", number: "REC-1" },
      { at: "2026-12-11T09:10:00Z", kind: "called", family_name: "C", given_names: "Test", ticket: 1 },
      { at: "2026-12-11T09:00:00Z", kind: "checked_in", family_name: "C", given_names: "Test", ticket: 1 },
    ] });
    expect(b.activity.map((e) => e.kind)).toEqual(["dispensed", "lab_validated", "paid", "called", "checked_in"]);
    expect(b.activity[4]).toMatchObject({ ticket: 1, familyName: "C" });
    expect(b.site.name).toBe("Douala – Akwa");
    // Sections the person may not see stay missing.
    expect(b.revenue).toBeUndefined();
    expect(b.list).toBeUndefined();
  });
});

describe("lab list", () => {
  it("lists open requests, urgent first, each with its step", () => {
    const rows = labRequests([order(1, ["requested", "collected"]), order(2, ["collected", "validated"]),
      order(3, ["resulted", "cancelled"]), order(4, ["validated"], { urgent: true })]);
    expect(rows.map((r) => [r.key, r.chip, r.tests])).toEqual([["o-1", "toCollect", 2], ["o-2", "inProgress", 2], ["o-3", "toValidate", 1]]);
  });

  it("says the sample waits for payment, as Lab does, when the clinic asks to pay first", () => {
    const rows = labRequests([order(1, ["requested"], { payFirst: true }), order(2, ["requested"]),
      order(3, ["collected"], { payFirst: true })]);
    expect(rows.map((r) => [r.key, r.chip])).toEqual([["o-1", "toPay"], ["o-2", "toCollect"], ["o-3", "inProgress"]]);
  });
});
