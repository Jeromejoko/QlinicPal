/**
 * Queue v2 (docs/feature-specs/queue-v2.md): one visit status for Today and the queue. The server computes it
 * (private.visit_journey); these are the shared rules the two pages apply to it, kept pure so they are unit-tested.
 */

/** Where a patient is. Payment is never a status: it is shown as its own badge. */
export const JOURNEYS = ["expected", "waiting_nurse", "waiting_doctor", "being_seen", "after_doctor", "done"] as const;
export type Journey = (typeof JOURNEYS)[number];

/** A status the server sent, or "done" for anything unknown (a cancelled visit is not on either page). */
export const toJourney = (value: unknown): Journey =>
  (JOURNEYS as readonly string[]).includes(String(value)) ? (value as Journey) : "done";

/** Minutes since check-in, never negative. */
export const minutesSince = (iso: string, now: number) => Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));

/** Amber after 30 minutes, red after 60: the same rule on Today and in the queue. */
export const waitTone = (minutes: number | null): "normal" | "warning" | "danger" =>
  minutes === null || minutes <= 30 ? "normal" : minutes <= 60 ? "warning" : "danger";

export const WAIT_CLASS = { normal: "text-muted", warning: "font-semibold text-warning", danger: "font-semibold text-danger" } as const;

/**
 * Queue flow (docs/feature-specs/queue-flow.md): the one payment tag, the same on the queue, Today and Finance.
 * "to_pay": something is due now; "invoiced": billed to pay later (Finance → Unpaid); "paid": nothing left.
 */
export type PayTag = "to_pay" | "invoiced" | "paid";
export const toPayTag = (v: unknown): PayTag | null => (v === "to_pay" || v === "invoiced" || v === "paid" ? v : null);
