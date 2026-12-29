import { describe, expect, it } from "vitest";
import {
  allowedOutcomes, gateBadge, LAB_LISTS, LAB_STAGES, labMainAction, mayDecide, labStageOf, labStepsBack, urgentFirst, VISIT_STAGES, visitMainAction, visitStageOf, visitStepsBack,
  waitingMinutes,
} from "@/features/board/stages";

// docs/feature-specs/03.08d-payment-gate-and-boards.md: the browser's copy of the server's rules (the server decides).
const roles = (...keys: string[]) => (p: string) => keys.includes(p);
const reception = roles("visit.checkin", "invoice.bill_later", "appointment.manage");
const cashier = roles("payment.record", "invoice.bill_later");
const owner = roles("visit.checkin", "payment.record", "invoice.bill_later", "discount.approve", "visit.close_clinical", "queue.manage");
const doctor = roles("visit.close_clinical", "clinical.write");
const lab = roles("lab.worklist.read", "lab.specimen.manage", "lab.result.enter");
const labCashier = roles("lab.worklist.read", "lab.payment.record");

describe("payment gate: who may choose each outcome", () => {
  it("Paid needs payment.record (or the lab's own key on the lab gate)", () => {
    expect(allowedOutcomes(reception, false).paid).toBe(false);
    expect(allowedOutcomes(cashier, false).paid).toBe(true);
    expect(allowedOutcomes(labCashier, false).paid).toBe(false);
    expect(allowedOutcomes(labCashier, true).paid).toBe(true);
  });
  it("Free: approvers record it, others ask; Billed to invoice needs invoice.bill_later", () => {
    expect(allowedOutcomes(owner, false)).toMatchObject({ free: true, free_direct: true });
    expect(allowedOutcomes(reception, false)).toMatchObject({ free: true, free_direct: false, invoiced: true });
    expect(allowedOutcomes(lab, true)).toMatchObject({ free: true, invoiced: false });
  });
  it("Emergency, pay later: whoever checks patients in or works the lab", () => {
    expect(allowedOutcomes(reception, false).pay_later).toBe(true);
    expect(allowedOutcomes(lab, true).pay_later).toBe(true);
    expect(allowedOutcomes(lab, false).pay_later).toBe(false);
  });
});

describe("stages and badges", () => {
  it("reads the server's stages; unknown ones fall back safely", () => {
    expect(visitStageOf("payment")).toBe("payment");
    expect(visitStageOf("after")).toBe("waiting");
    expect(labStageOf("cancelled")).toBe("done");
    expect(labStageOf("take_sample")).toBe("take_sample");
    expect(labStageOf("requested")).toBe("requested");
    // A database older than ADR 0018 says "payment" (To pay): the request is not checked in.
    expect(labStageOf("payment")).toBe("requested");
    // Never guessed: a request with results was shown at Requested while the database was older than the app.
    expect(labStageOf(undefined)).toBeNull();
    expect(labStageOf("something_new")).toBeNull();
  });
  it("one badge: Paid, Free, Invoiced or Pay later; covered shows Paid, data from before the gate none", () => {
    // Paid only when money was received (ADR 0016).
    expect(gateBadge("covered")).toBe("nothing_due");
    expect(gateBadge("covered", null, true)).toBe("paid");
    expect(gateBadge("pay_later")).toBe("pay_later");
    expect(gateBadge("before_gate")).toBeNull();
    expect(gateBadge(null, "pending")).toBe("free_requested");
    expect(gateBadge(null)).toBeNull();
  });
});

describe("one main button per card", () => {
  const card = (stage: "payment" | "waiting" | "with_doctor" | "done", waiver: string | null = null, unpaid = false) =>
    ({ stage, service: "consultation", waiver, status: "checked_in", unpaid });
  it("Take payment, Start, Finish; at To pay only for those who take money", () => {
    expect(visitMainAction(card("payment"), cashier)).toBe("payment");
    // Reception and doctors read "Waiting for payment"; the ticket's page still offers invoice, free or an emergency.
    for (const who of [reception, doctor]) {
      expect(visitMainAction(card("payment"), who)).toBeNull();
      expect(mayDecide(null, who, false)).toBe(true);
    }
    expect(mayDecide("pending", owner, false)).toBe(false);
    expect(mayDecide(null, roles("clinical.write"), false)).toBe(false);
    expect(visitMainAction(card("payment", "pending"), cashier)).toBeNull();
    expect(visitMainAction(card("waiting"), doctor)).toBe("call_in");
    expect(visitMainAction(card("with_doctor"), doctor)).toBe("close");
    expect(visitMainAction(card("with_doctor"), reception)).toBeNull();
    expect(visitMainAction(card("done"), owner)).toBeNull();
  });
  it("Unpaid never takes the place of Start or Finish; whoever only takes money gets Take payment (ADR 0019)", () => {
    expect(VISIT_STAGES).toEqual(["expected", "waiting", "with_doctor", "done"]);
    for (const stage of ["waiting", "with_doctor"] as const) {
      const main = stage === "waiting" ? "call_in" : "close";
      expect(visitMainAction(card(stage, null, true), doctor)).toBe(main);
      expect(visitMainAction(card(stage, null, true), owner)).toBe(main);
      expect(visitMainAction(card(stage, null, true), cashier)).toBe("payment");
      expect(visitMainAction(card(stage, "pending", true), cashier)).toBeNull();
      expect(visitMainAction(card(stage), cashier)).toBeNull();
    }
    expect(visitMainAction(card("done", null, true), owner)).toBeNull();
  });
  it("lab: Check in, Sample taken, then the request's page; Open for who may not take the step; payment is no step (ADR 0018)", () => {
    expect(LAB_STAGES).toEqual(["requested", "take_sample", "enter_result", "check_result", "give_result"]);
    expect(Object.values(LAB_LISTS).flat()).toEqual([...LAB_STAGES]);
    for (const who of [lab, labCashier, reception, cashier]) expect(labMainAction("requested", who)).toBe("check_in");
    expect(labMainAction("requested", roles("lab.worklist.read"))).toBe("open");
    expect(labMainAction("take_sample", lab)).toBe("sample");
    expect(labMainAction("take_sample", labCashier)).toBe("open");
    expect(labMainAction("enter_result", lab)).toBe("result");
    expect(labMainAction("check_result", lab)).toBe("check");
    expect(labMainAction("give_result", lab)).toBe("open");
    expect(labMainAction("done", lab)).toBeNull();
  });
});

describe("back one step", () => {
  const base = { service: "consultation", status: "in_care", leftReason: null, closedToday: false };
  it("from With doctor, and from Done for a consultation closed today", () => {
    expect(visitStepsBack({ ...base, stage: "with_doctor" })).toBe(true);
    expect(visitStepsBack({ ...base, stage: "waiting" })).toBe(false);
    expect(visitStepsBack({ ...base, stage: "done", status: "clinically_closed", leftReason: "finished", closedToday: true })).toBe(true);
    expect(visitStepsBack({ ...base, stage: "done", status: "clinically_closed", leftReason: "finished", closedToday: false })).toBe(false);
    expect(visitStepsBack({ ...base, stage: "done", status: "cancelled", leftReason: null, closedToday: true })).toBe(false);
    expect(labStepsBack("requested")).toBe(false);
    expect(labStepsBack("enter_result")).toBe(true);
    expect(labStepsBack("take_sample")).toBe(false);
  });
});

describe("order and time", () => {
  it("urgent first, then oldest first", () => {
    const cards = [{ id: "a", u: false, at: "2026-12-01T08:00:00Z" }, { id: "b", u: true, at: "2026-12-01T09:00:00Z" },
      { id: "c", u: false, at: "2026-12-01T07:00:00Z" }];
    expect(urgentFirst(cards, (c) => c.u, (c) => c.at).map((c) => c.id)).toEqual(["b", "c", "a"]);
  });
  it("waiting time in minutes, never negative", () => {
    const now = Date.parse("2026-12-01T09:30:00Z");
    expect(waitingMinutes("2026-12-01T09:00:00Z", now)).toBe(30);
    expect(waitingMinutes("2026-12-01T10:00:00Z", now)).toBe(0);
  });
});
