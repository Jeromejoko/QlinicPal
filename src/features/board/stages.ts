/**
 * The steps of Today and Laboratory (docs/feature-specs/screen-standard-phase-2.md), in one place; they come from the
 * server (private.visit_stage, private.lab_board_stage), which enforces them. Pure rules, unit-tested (tests/unit/board-stages.test.ts).
 */

export const BOARDS = ["consultation", "follow_up", "lab"] as const;
export type BoardKind = (typeof BOARDS)[number];

/** Today: Expected → Waiting → With doctor → Done; payment is a status, checked at check-in (ADR 0019). */
export const VISIT_STAGES = ["expected", "waiting", "with_doctor", "done"] as const;
/** The same with To pay, on a database older than ADR 0019 (TD-334). */
export const OLD_VISIT_STAGES = ["expected", "payment", "waiting", "with_doctor", "done"] as const;
export type VisitStage = (typeof OLD_VISIT_STAGES)[number];
/** Laboratory: Requested → Take sample → Enter result → Check result → Ready (ADR 0018). Then the request is in History. */
export const LAB_STAGES = ["requested", "take_sample", "enter_result", "check_result", "give_result"] as const;
export type LabStage = (typeof LAB_STAGES)[number] | "done";
/** The three lists of the Laboratory; In lab holds the three steps of the work. */
export const LAB_LISTS = { requested: ["requested"], in_lab: ["take_sample", "enter_result", "check_result"], ready: ["give_result"] } as const;
export type LabList = keyof typeof LAB_LISTS;

export const oneOf = <T extends string>(list: readonly T[], v: unknown): T | null =>
  ((list as readonly unknown[]).includes(v) ? v as T : null);

/** A visit's stage as the server gives it ("payment", "waiting"…); anything unknown reads as Waiting. */
export const visitStageOf = (v: unknown): Exclude<VisitStage, "expected"> =>
  oneOf(["payment", "waiting", "with_doctor", "done"] as const, v) ?? "waiting";
/** A lab request's stage; cancelled requests count as Done. "payment" (To pay) is Requested on a database older than ADR 0018.
 *  Null when the server gives none this app knows: never guessed, since a request with results shown at the first step
 *  would ask for payment again. */
export const labStageOf = (v: unknown): LabStage | null =>
  (v === "done" || v === "cancelled" ? "done" : v === "payment" ? "requested" : oneOf(LAB_STAGES, v));

/** The decision at the payment gate, as the server stores it. */
export const GATE_OUTCOMES = ["paid", "free", "invoiced", "pay_later", "covered", "before_gate"] as const;
export type GateOutcome = (typeof GATE_OUTCOMES)[number];
/** The four outcomes someone chooses (Already covered is the server's own). */
export const CHOSEN_OUTCOMES = ["paid", "free", "invoiced", "pay_later"] as const;
export type ChosenOutcome = (typeof CHOSEN_OUTCOMES)[number];

/** Why a request goes on unpaid (ADR 0018). */
export const UNPAID_REASONS = ["urgent", "insurance", "pay_later", "other"] as const;
export type UnpaidReason = (typeof UNPAID_REASONS)[number];

/** The badge on a card: Paid / Free / Invoiced / Pay later. Already covered is Paid only when money was received in advance
 *  (`prepaid`), else Nothing to pay (ADR 0016); data from before the gate shows none (its bill tag tells the story). */
export function gateBadge(outcome: GateOutcome | null, waiver: string | null = null, prepaid = false):
  "paid" | "free" | "invoiced" | "pay_later" | "free_requested" | "nothing_due" | null {
  if (!outcome) return waiver === "pending" ? "free_requested" : null;
  if (outcome === "covered") return prepaid ? "paid" : "nothing_due";
  if (outcome === "before_gate") return null;
  return outcome;
}

/** The badge's colour on the bill page (design tokens via Badge tones). */
export const BADGE_TONE = { paid: "success", free: "neutral", invoiced: "brand", pay_later: "warning", free_requested: "warning",
  nothing_due: "neutral" } as const;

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

/** Whether this person may choose something at the gate now (the ticket's page offers what the button does not). */
export function mayDecide(waiver: string | null, has: (p: string) => boolean, lab: boolean): boolean {
  const a = allowedOutcomes(has, lab);
  return waiver !== "pending" && (a.paid || a.free || a.invoiced || a.pay_later);
}

/** The one main button of a visit card, by stage; null when this person has none here. Whoever moves the patient on has that
 *  button, paid or not; whoever only takes money has Take payment while the patient owes some (`unpaid`). */
export type VisitMain = "payment" | "call_in" | "close" | "finish";
export function visitMainAction(c: { stage: VisitStage; service: string; waiver: string | null; status: string; unpaid: boolean },
  has: (p: string) => boolean): VisitMain | null {
  if (c.service !== "consultation") {
    // Pharmacy and imaging walk-ins keep their own pages (TD-302): the desk finishes them here.
    return c.stage === "done" ? null : (has("queue.manage") || has("visit.checkin") || has("pharmacy.dispense")) ? "finish" : null;
  }
  const pay = c.waiver !== "pending" && allowedOutcomes(has, false).paid ? "payment" : null;
  switch (c.stage) {
    case "payment": // TD-334
      return pay;
    case "waiting":
      return has("visit.close_clinical") || has("queue.manage") || has("visit.assign") || has("triage.record")
        || has("visit.checkin") ? "call_in" : c.unpaid ? pay : null;
    case "with_doctor":
      return has("visit.close_clinical") ? "close" : c.unpaid ? pay : null;
    default:
      return null;
  }
}

/** The one main button of a lab ticket, by step (ADR 0018). Check in and Sample taken are done from the card; the rest opens the
 *  request's page. Someone who may not take the step gets Open. */
export type LabMain = "check_in" | "sample" | "result" | "check" | "open";
export function labMainAction(stage: LabStage, has: (p: string) => boolean): LabMain | null {
  switch (stage) {
    case "requested": return allowedOutcomes(has, true).pay_later ? "check_in" : "open";
    case "take_sample": return has("lab.specimen.manage") ? "sample" : "open";
    case "enter_result": return has("lab.result.enter") ? "result" : "open";
    case "check_result": return has("lab.worklist.read") ? "check" : "open";
    case "give_result": return "open";
    default: return null;
  }
}

/** Going back one step (with a reason) exists from these stages only (public.step_back). */
export const visitStepsBack = (c: { stage: VisitStage; service: string; status: string; leftReason: string | null;
  closedToday: boolean }) =>
  c.service === "consultation" && (c.stage === "with_doctor"
    || (c.stage === "done" && c.status === "clinically_closed" && c.leftReason === "finished" && c.closedToday));
export const labStepsBack = (stage: LabStage) => stage === "enter_result";

/** Urgent first, then by time (oldest first): the order of every column. */
export function urgentFirst<T>(cards: T[], urgent: (c: T) => boolean, at: (c: T) => string): T[] {
  return [...cards].sort((a, b) => Number(urgent(b)) - Number(urgent(a)) || at(a).localeCompare(at(b)));
}

/** A column of the Laboratory: Critical, then Urgent, then the oldest (ADR 0017). */
export function labFirst<T extends { urgent: boolean; createdAt: string; items: { status: string; resultFlag: string | null }[] }>(orders: T[]): T[] {
  const rank = (o: T) => (isCritical(o) ? 2 : 0) + (o.urgent ? 1 : 0);
  return [...orders].sort((a, b) => rank(b) - rank(a) || a.createdAt.localeCompare(b.createdAt));
}
export const isCritical = (o: { items: { status: string; resultFlag: string | null }[] }) =>
  o.items.some((i) => i.status !== "cancelled" && i.resultFlag === "critical");

/** "12 min", "1 h 05": how long since a time, in minutes (never negative). */
export function waitingMinutes(since: string, now: number): number {
  return Math.max(0, Math.floor((now - new Date(since).getTime()) / 60_000));
}
export function waitLabel(minutes: number): { h: number; m: number } {
  return { h: Math.floor(minutes / 60), m: minutes % 60 };
}
