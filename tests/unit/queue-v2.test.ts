import { describe, expect, it } from "vitest";
import { afterStep, afterStepLink, minutesSince, splitByDay, toJourney, waitTone, type Journey } from "@/features/visits/journey";

// Queue v2 (docs/feature-specs/queue-v2.md): wait-time colours, columns, earlier days, the step after the doctor.
describe("wait time on the queue card", () => {
  const now = Date.parse("2026-12-15T10:00:00Z");
  it("counts minutes since check-in", () => {
    expect(minutesSince("2026-12-15T09:37:10Z", now)).toBe(22);
    expect(minutesSince("2026-12-15T10:05:00Z", now)).toBe(0);
  });
  it("is plain up to 30 minutes, amber above 30, red above 60", () => {
    const tone = (checkedIn: string) => waitTone(minutesSince(checkedIn, now));
    expect(tone("2026-12-15T09:37:00Z")).toBe("normal");   // 23 min
    expect(tone("2026-12-15T09:30:00Z")).toBe("normal");   // 30 min
    expect(tone("2026-12-15T09:29:00Z")).toBe("warning");  // 31 min
    expect(tone("2026-12-15T09:00:00Z")).toBe("warning");  // 60 min
    expect(tone("2026-12-15T08:59:00Z")).toBe("danger");   // 61 min
  });
});

describe("columns", () => {
  const e = (id: string, journey: Journey, earlier = false) => ({ id, journey, earlier });
  it("puts today's visits in their status column and earlier days apart", () => {
    const { columns, earlier } = splitByDay([e("a", "waiting_nurse"), e("b", "waiting_doctor"), e("c", "being_seen"),
      e("d", "after_doctor"), e("y", "waiting_doctor", true), e("z", "after_doctor", true)]);
    expect(Object.fromEntries(Object.entries(columns).map(([k, v]) => [k, v.map((x) => x.id)]))).toEqual({
      waiting_nurse: ["a"], waiting_doctor: ["b"], being_seen: ["c"], after_doctor: ["d"] });
    expect(earlier.map((x) => x.id)).toEqual(["y", "z"]);
  });
  it("reads an unknown status as done", () => {
    expect(toJourney("waiting_nurse")).toBe("waiting_nurse");
    expect(toJourney("cancelled")).toBe("done");
    expect(toJourney(undefined)).toBe("done");
  });
});

describe("after the doctor", () => {
  const has = (perms: string[]) => (p: string) => perms.includes(p);
  it("offers the lab first, then the pharmacy, then the cashier", () => {
    expect(afterStep({ labOrderId: "o", rxNoteId: "n", toPay: true })).toBe("viewLab");
    expect(afterStep({ labOrderId: null, rxNoteId: "n", toPay: true })).toBe("dispense");
    expect(afterStep({ labOrderId: null, rxNoteId: null, toPay: true })).toBe("takePayment");
    expect(afterStep({ labOrderId: null, rxNoteId: null, toPay: false })).toBeNull();
  });
  it("links each step only for people who may take it", () => {
    const a = { visitId: "v", labOrderId: "o", rxNoteId: "n", toPay: true };
    expect(afterStepLink("viewLab", a, has(["lab.worklist.read"]))).toBe("/lab/orders/o");
    expect(afterStepLink("viewLab", a, has(["clinical.read"]))).toBe("/visits/v/notes");
    expect(afterStepLink("viewLab", a, has([]))).toBeNull();
    expect(afterStepLink("dispense", a, has(["pharmacy.dispense"]))).toBe("/pharmacy");
    expect(afterStepLink("takePayment", a, has(["payment.record"]))).toBe("/finance/invoices/visits/v");
    expect(afterStepLink("takePayment", a, has(["queue.manage"]))).toBeNull();
  });
});
