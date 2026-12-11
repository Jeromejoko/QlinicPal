import { describe, expect, it } from "vitest";
import type { CalendarAppointment } from "@/features/appointments/api";
import type { DeskVisit } from "@/features/billing/billing-api";
import type { WorklistOrder } from "@/features/lab/orders-api";
import type { QueueEntry } from "@/features/visits/api";
import { greetingFor, labRequests, recentActivity, todaysPatients, trendOf } from "@/features/dashboard/today-model";

// Today layout: the patients list, the lab list, the activity and the comparison with yesterday. Synthetic data only.
const person = (n: number) => ({ id: `p-${n}`, patientNumber: `T-${n}`, familyName: `FICTIF${n}`, givenNames: "Test", sex: "male" as const,
  dateOfBirth: null, dobIsEstimated: false });
const queue = (n: number, over: Partial<QueueEntry> = {}): QueueEntry => ({
  id: `v-${n}`, facilityId: "f", ticketNumber: n, visitType: "consultation", priority: "normal", status: "checked_in", waitingFor: "doctor",
  checkedInAt: `2026-12-11T0${n}:00:00Z`, calledAt: null, rowVersion: 1, patient: person(n), department: null, assigned: null,
  withName: null, paymentState: null, paymentRequired: false, ...over });
const desk = (n: number, over: Partial<DeskVisit> = {}): DeskVisit => ({
  visitId: `v-${n}`, ticketNumber: n, visitStatus: "clinically_closed", priority: "normal", checkedInAt: `2026-12-11T0${n}:00:00Z`,
  patient: person(n), billingState: "paid", totalMinor: 5000, paidMinor: 5000, dueMinor: 0, currency: "XAF", ...over });
const order = (n: number, statuses: string[], over: Partial<WorklistOrder> = {}) => ({
  id: `o-${n}`, orderNumber: `L-${n}`, visitId: `v-${n}`, urgent: false, createdAt: `2026-12-11T0${n}:30:00Z`,
  familyName: `FICTIF${n}`, givenNames: "Test", items: statuses.map((status, i) => ({ id: `i-${n}-${i}`, status })), ...over,
}) as unknown as WorklistOrder;
const appt = (n: number, status = "booked") => ({ id: `a-${n}`, patientId: `p-${n}`, startsAt: `2026-12-11T1${n}:00:00Z`, status,
  patient: { familyName: `FICTIF${n}`, givenNames: "Test" } }) as unknown as CalendarAppointment;

describe("today's patients", () => {
  it("gives each visit one chip, from the most precise source the person may see", () => {
    const rows = todaysPatients({
      queue: [queue(1), queue(2, { status: "in_care" }), queue(3), queue(4, { paymentRequired: true, paymentState: "unpaid" })],
      lab: [order(3, ["collected"])],
      billing: [desk(1, { visitStatus: "checked_in", dueMinor: 2000, billingState: "to_pay" }), desk(5), desk(6, { dueMinor: 3000, billingState: "to_pay" }),
        desk(7, { visitStatus: "cancelled" })],
      appointments: [appt(8), appt(9, "no_show")],
    }, "reception");
    const chip = Object.fromEntries(rows.map((r) => [r.key, r.chip]));
    expect(chip).toEqual({ "v-1": "pay", "v-2": "consult", "v-3": "lab", "v-4": "pay", "v-5": "done", "v-6": "pay", "a-8": "expected" });
    // Done visits come last.
    expect(rows.at(-1)!.key).toBe("v-5");
  });

  it("shows a doctor only who waits for a doctor or is in consultation, and a cashier what is to pay first", () => {
    const src = { queue: [queue(1, { waitingFor: "triage" }), queue(2), queue(3, { status: "in_care", waitingFor: "triage" })] };
    expect(todaysPatients(src, "doctor").map((r) => r.key)).toEqual(["v-2", "v-3"]);
    const cash = todaysPatients({ billing: [desk(1, { visitStatus: "checked_in" }), desk(2, { dueMinor: 1000 })] }, "cashier");
    expect(cash.map((r) => [r.key, r.chip])).toEqual([["v-2", "pay"], ["v-1", "waiting"]]);
  });

  it("puts urgent patients first", () => {
    const rows = todaysPatients({ queue: [queue(1), queue(2, { priority: "urgent" })] }, "nurse");
    expect(rows.map((r) => r.key)).toEqual(["v-2", "v-1"]);
  });
});

describe("the lab's requests", () => {
  it("names the step each request has reached", () => {
    const rows = labRequests([order(1, ["requested", "collected"]), order(2, ["collected", "validated"]),
      order(3, ["resulted", "cancelled"]), order(4, ["validated"], { urgent: true })]);
    expect(rows.map((r) => [r.key, r.chip, r.tests])).toEqual([["o-4", "done", 1], ["o-1", "toCollect", 2], ["o-2", "inProgress", 2],
      ["o-3", "toValidate", 1]]);
  });
});

describe("recent activity", () => {
  it("lists today's arrivals, calls and lab requests, newest first, without repeating a visit", () => {
    const list = recentActivity({
      queue: [queue(1), queue(2, { status: "in_care", calledAt: "2026-12-11T05:00:00Z" })],
      billing: [desk(1), desk(3)],
      lab: [order(4, ["requested"]), order(9, ["requested"], { createdAt: "2026-12-10T09:00:00Z" })],
    }, (iso) => iso.startsWith("2026-12-11"));
    expect(list.map((a) => a.key)).toEqual(["call-v-2", "lab-o-4", "in-v-3", "in-v-2", "in-v-1"]);
  });
});

describe("comparison and greeting", () => {
  it("compares with yesterday only when there is a figure", () => {
    expect(trendOf({ today: 5, yesterday: 3 })).toBe(2);
    expect(trendOf({ today: 1, yesterday: 4 })).toBe(-3);
    expect(trendOf(undefined)).toBeNull();
  });
  it("greets by the hour at the site", () => {
    expect([greetingFor(8), greetingFor(13), greetingFor(19)]).toEqual(["morning", "afternoon", "evening"]);
  });
});
