import type { WorklistOrder } from "@/features/lab/orders-api";
import type { Journey } from "@/features/visits/journey";
import type { BoardRow } from "./api";

export { waitTone } from "@/features/visits/journey";

/**
 * Today v2 (docs/feature-specs/today-v2.md): pure rules for the Today page, kept here so they are unit-tested.
 */

/**
 * Where a patient is today, as one status pill: the visit status the server computes for Today and the queue alike
 * (queue v2). Payment is never a status: an unpaid bill shows as its own badge.
 */
export type Status = Journey;
/**
 * The one next step a row offers: check in an expected patient, or the queue's own main button (queue flow:
 * "Next: Doctor", "Call in", "Finish", "Close visit"), with the same payment and vital-signs check.
 */
export type NextStep = "checkIn" | "flow";
/** Where a lab request is. */
/** `toPay`: the sample waits for payment (the clinic asks to pay before the sample), as Lab's "Waiting for payment". */
export type LabChip = "toPay" | "toCollect" | "inProgress" | "toValidate" | "done";

export interface LabRow { key: string; at: string; orderNumber: string; familyName: string; givenNames: string; tests: number;
  chip: LabChip; urgent: boolean }

/** The row's time on the list: the appointment's start, else the arrival. */
export const rowTime = (r: Pick<BoardRow, "appointmentAt" | "checkedInAt">) => r.appointmentAt ?? r.checkedInAt ?? "";

/**
 * Today's patients in time order (earliest first), whatever their status: the list reads like the day.
 * For a doctor, their own patients come first, each group in time order.
 */
export function sortRows<R extends Pick<BoardRow, "appointmentAt" | "checkedInAt" | "ticket" | "mine">>(rows: R[], mineFirst = false): R[] {
  const at = (r: R) => Date.parse(rowTime(r)) || 0;
  return [...rows].sort((a, b) => (mineFirst ? Number(b.mine) - Number(a.mine) : 0) || at(a) - at(b) || (a.ticket ?? 0) - (b.ticket ?? 0));
}

/** The status pill of a row: the server's visit status. */
export const rowStatus = (r: Pick<BoardRow, "journey">): Status => r.journey;

/** The next step of a row; none once done. */
export function nextStep(r: Pick<BoardRow, "journey">): NextStep | null {
  switch (r.journey) {
    case "expected": return "checkIn";
    case "done": return null;
    default: return "flow";
  }
}

/** Minutes since check-in, only while the patient waits (not in consultation, not finished). */
export function waitMinutes(r: Pick<BoardRow, "status" | "checkedInAt">, now: Date): number | null {
  if (r.status !== "checked_in" || !r.checkedInAt) return null;
  return Math.max(0, Math.floor((now.getTime() - Date.parse(r.checkedInAt)) / 60000));
}

/**
 * The name in the greeting: "Dr" and the family name (the last word) for a doctor, else the first name.
 * `doctorTitle` formats the doctor's name in the language of the page ("Dr {name}").
 */
export function greetingName(fullName: string | null | undefined, isDoctor: boolean, doctorTitle: (name: string) => string): string {
  const words = (fullName ?? "").trim().replace(/^(dr\.?|docteur|doctor)\s+/i, "").split(/\s+/).filter(Boolean);
  if (words.length === 0) return "";
  return isDoctor ? doctorTitle(words[words.length - 1]!) : words[0]!;
}

/** The lab's list: its open requests, urgent first, each with the step it has reached. */
export function labRequests(orders: WorklistOrder[]): LabRow[] {
  return orders.map((o) => {
    const live = o.items.filter((i) => i.status !== "cancelled");
    const toCollect = live.some((i) => i.status === "requested");
    const chip: LabChip = toCollect ? (o.payFirst ? "toPay" : "toCollect") : live.some((i) => i.status === "collected")
      ? "inProgress" : live.some((i) => i.status === "resulted") ? "toValidate" : "done";
    return { key: o.id, at: o.createdAt, orderNumber: o.orderNumber, familyName: o.familyName, givenNames: o.givenNames,
      tests: live.length, chip, urgent: o.urgent };
  }).filter((r) => r.chip !== "done").sort((a, b) => Number(b.urgent) - Number(a.urgent) || a.at.localeCompare(b.at));
}

/** The greeting for the hour at the site. */
export const greetingFor = (hour: number) => (hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening");
