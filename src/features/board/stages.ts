/**
 * The three boards of the Queue page (docs/feature-specs/03.08d-payment-gate-and-boards.md): Consultations and Follow-up
 * share the visit stages, Laboratory has its own; the stages come from the server (private.visit_stage,
 * private.lab_board_stage). Pure rules, unit-tested (tests/unit/board-stages.test.ts).
 */

export const BOARDS = ["consultation", "follow_up", "lab"] as const;
export type BoardKind = (typeof BOARDS)[number];

/** Consultations and Follow-up: Expected → Payment → Waiting for doctor → With doctor → Done. */
export const VISIT_STAGES = ["expected", "payment", "waiting", "with_doctor", "done"] as const;
export type VisitStage = (typeof VISIT_STAGES)[number];
/** Laboratory: Requested → Payment → Take sample → Enter result → Check result → Give result → Done. */
export const LAB_STAGES = ["requested", "payment", "take_sample", "enter_result", "check_result", "give_result", "done"] as const;
export type LabStage = (typeof LAB_STAGES)[number];

export const oneOf = <T extends string>(list: readonly T[], v: unknown): T | null =>
  ((list as readonly unknown[]).includes(v) ? v as T : null);

/** A visit's stage as the server gives it ("payment", "waiting"…); anything unknown reads as Waiting. */
export const visitStageOf = (v: unknown): Exclude<VisitStage, "expected"> =>
  oneOf(["payment", "waiting", "with_doctor", "done"] as const, v) ?? "waiting";
/** A lab request's stage; cancelled requests count as Done. Null when the server gives none this app knows: never
 *  guessed, since a request with results shown at Requested would ask for payment again. */
export const labStageOf = (v: unknown): LabStage | null => (v === "cancelled" ? "done" : oneOf(LAB_STAGES, v));

/** The decision at the payment gate, as the server stores it. */
export const GATE_OUTCOMES = ["paid", "free", "invoiced", "pay_later", "covered", "before_gate"] as const;
export type GateOutcome = (typeof GATE_OUTCOMES)[number];
/** The four outcomes someone chooses (Already covered is the server's own). */
export const CHOSEN_OUTCOMES = ["paid", "free", "invoiced", "pay_later"] as const;
export type ChosenOutcome = (typeof CHOSEN_OUTCOMES)[number];

/** The badge on a card: Paid / Free / Invoiced / Pay later. Already covered shows as Paid; data from before the gate
 *  shows none (its bill tag tells the story). */
export function gateBadge(outcome: GateOutcome | null, waiver: string | null = null):
  "paid" | "free" | "invoiced" | "pay_later" | "free_requested" | null {
  if (!outcome) return waiver === "pending" ? "free_requested" : null;
  if (outcome === "covered") return "paid";
  if (outcome === "before_gate") return null;
  return outcome;
}

/** The badge's colour (design tokens via Badge tones). */
export const BADGE_TONE = { paid: "success", free: "neutral", invoiced: "brand", pay_later: "warning", free_requested: "warning" } as const;

/**
 * Who may choose each outcome (the same rules as private.gate_decide, docs/04 5z-quinquies). `lab`: the gate of a lab
 * request, where the Lab payments add-on and the lab's own keys count too.
 */
export function allowedOutcomes(has: (p: string) => boolean, lab: boolean): Record<ChosenOutcome | "free_direct", boolean> {
  const checkIn = has("visit.checkin") || has("payment.record") || has("invoice.bill_later");
  return {
    paid: has("payment.record") || (lab && has("lab.payment.record")),
    free: checkIn || has("discount.approve") || (lab && (has("lab.specimen.manage") || has("lab.walk_in"))),
    free_direct: has("discount.approve"),
    invoiced: has("invoice.bill_later"),
    pay_later: checkIn || has("triage.record") || has("visit.close_clinical")
      || (lab && (has("lab.specimen.manage") || has("lab.walk_in") || has("lab.payment.record"))),
  };
}

/** The one main button of a visit card, by stage; null when this person has none here. */
export type VisitMain = "payment" | "call_in" | "close" | "finish";
export function visitMainAction(c: { stage: VisitStage; service: string; waiver: string | null; status: string },
  has: (p: string) => boolean): VisitMain | null {
  if (c.service !== "consultation") {
    // Pharmacy and imaging walk-ins keep their own pages (TD-302): the desk finishes them here.
    return c.stage === "done" ? null : (has("queue.manage") || has("visit.checkin") || has("pharmacy.dispense")) ? "finish" : null;
  }
  switch (c.stage) {
    case "payment": {
      const a = allowedOutcomes(has, false);
      return c.waiver === "pending" ? null : (a.paid || a.free || a.invoiced || a.pay_later) ? "payment" : null;
    }
    case "waiting":
      return has("visit.close_clinical") || has("queue.manage") || has("visit.assign") || has("triage.record")
        || has("visit.checkin") ? "call_in" : null;
    case "with_doctor":
      return has("visit.close_clinical") ? "close" : null;
    default:
      return null;
  }
}

/** The one main button of a lab card, by stage. Take sample to Give result open the request's page. */
export type LabMain = "send" | "payment" | "sample" | "result" | "check" | "give";
export function labMainAction(stage: LabStage, waiver: string | null, has: (p: string) => boolean): LabMain | null {
  switch (stage) {
    case "requested":
      return has("lab.specimen.manage") || has("lab.request") || has("visit.checkin") || has("payment.record")
        || has("invoice.bill_later") ? "send" : null;
    case "payment": {
      if (waiver === "pending") return null;
      const a = allowedOutcomes(has, true);
      return a.paid || a.free || a.invoiced || a.pay_later ? "payment" : null;
    }
    // The request's page does the work (and checks who may): the button opens it.
    case "take_sample": return has("lab.worklist.read") ? "sample" : null;
    case "enter_result": return has("lab.worklist.read") ? "result" : null;
    case "check_result": return has("lab.worklist.read") ? "check" : null;
    case "give_result": return has("lab.worklist.read") ? "give" : null;
    default: return null;
  }
}

/** Going back one step (with a reason) exists from these stages only (public.step_back). */
export const visitStepsBack = (c: { stage: VisitStage; service: string; status: string; leftReason: string | null;
  closedToday: boolean }) =>
  c.service === "consultation" && (c.stage === "with_doctor"
    || (c.stage === "done" && c.status === "clinically_closed" && c.leftReason === "finished" && c.closedToday));
export const labStepsBack = (stage: LabStage) => stage === "payment" || stage === "enter_result";

/** Urgent first, then by time (oldest first): the order of every column. */
export function urgentFirst<T>(cards: T[], urgent: (c: T) => boolean, at: (c: T) => string): T[] {
  return [...cards].sort((a, b) => Number(urgent(b)) - Number(urgent(a)) || at(a).localeCompare(at(b)));
}

/** "12 min", "1 h 05": how long since a time, in minutes (never negative). */
export function waitingMinutes(since: string, now: number): number {
  return Math.max(0, Math.floor((now - new Date(since).getTime()) / 60_000));
}
export function waitLabel(minutes: number): { h: number; m: number } {
  return { h: Math.floor(minutes / 60), m: minutes % 60 };
}
