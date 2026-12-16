/**
 * Queue v2 (docs/feature-specs/queue-v2.md): one visit status for Today and the queue. The server computes it
 * (private.visit_journey); these are the shared rules the two pages apply to it, kept pure so they are unit-tested.
 */

/** Where a patient is. Payment is never a status: it is shown as its own badge. */
export const JOURNEYS = ["expected", "waiting_nurse", "waiting_doctor", "being_seen", "after_doctor", "done"] as const;
export type Journey = (typeof JOURNEYS)[number];

/** The queue's columns, in order. */
export const QUEUE_COLUMNS = ["waiting_nurse", "waiting_doctor", "being_seen", "after_doctor"] as const;
export type QueueColumn = (typeof QUEUE_COLUMNS)[number];

/** A status the server sent, or "done" for anything unknown (a cancelled visit is not on either page). */
export const toJourney = (value: unknown): Journey =>
  (JOURNEYS as readonly string[]).includes(String(value)) ? (value as Journey) : "done";

/** Minutes since check-in, never negative. */
export const minutesSince = (iso: string, now: number) => Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));

/** Amber after 30 minutes, red after 60: the same rule on Today and in the queue. */
export const waitTone = (minutes: number | null): "normal" | "warning" | "danger" =>
  minutes === null || minutes <= 30 ? "normal" : minutes <= 60 ? "warning" : "danger";

export const WAIT_CLASS = { normal: "text-muted", warning: "font-semibold text-warning", danger: "font-semibold text-danger" } as const;

/** What is left after the doctor. Payment is not a step: it shows as the card's payment tag. */
export interface AfterDoctor { labOrderId: string | null; rxNoteId: string | null }
export type AfterStep = "viewLab" | "dispense";

/** The next step after the doctor: the lab first, then the pharmacy. */
export function afterStep(a: AfterDoctor): AfterStep | null {
  if (a.labOrderId) return "viewLab";
  if (a.rxNoteId) return "dispense";
  return null;
}

/** Where an after-the-doctor step is taken, when the person may take it. */
export function afterStepLink(step: AfterStep, a: AfterDoctor & { visitId: string }, has: (p: string) => boolean): string | null {
  switch (step) {
    case "viewLab":
      if (has("lab.worklist.read") && a.labOrderId) return `/lab/orders/${a.labOrderId}`;
      return has("clinical.read") ? `/visits/${a.visitId}/notes` : null;
    case "dispense": return has("pharmacy.dispense") ? "/pharmacy" : null;
  }
}

/**
 * Queue flow (docs/feature-specs/queue-flow.md): the one payment tag, the same on the queue, Today and Finance.
 * "to_pay": something is due now; "invoiced": billed to pay later (Finance → Unpaid); "paid": nothing left.
 */
export type PayTag = "to_pay" | "invoiced" | "paid";
export const toPayTag = (v: unknown): PayTag | null => (v === "to_pay" || v === "invoiced" || v === "paid" ? v : null);

/** Visits from an earlier site day go apart, never mixed with today's columns. */
export function splitByDay<T extends { earlier: boolean; journey: Journey }>(entries: T[]) {
  const today = entries.filter((e) => !e.earlier);
  return {
    columns: Object.fromEntries(QUEUE_COLUMNS.map((c) => [c, today.filter((e) => e.journey === c)])) as Record<QueueColumn, T[]>,
    earlier: entries.filter((e) => e.earlier),
  };
}
