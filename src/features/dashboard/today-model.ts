import type { CalendarAppointment } from "@/features/appointments/api";
import type { DeskVisit } from "@/features/billing/billing-api";
import type { WorklistOrder } from "@/features/lab/orders-api";
import type { QueueEntry } from "@/features/visits/api";
import type { TodayRole } from "./role";

/** Where a patient is in today's visit, as one chip. */
export type Chip = "expected" | "waiting" | "consult" | "lab" | "pay" | "done";
/** Where a lab request is. */
export type LabChip = "toCollect" | "inProgress" | "toValidate" | "done";

export interface PatientRow {
  key: string;
  /** ISO time: arrival, or the appointment's start. */
  at: string;
  patientId: string;
  familyName: string;
  givenNames: string;
  ticket: number | null;
  chip: Chip;
  urgent: boolean;
}

export interface LabRow { key: string; at: string; orderNumber: string; familyName: string; givenNames: string; tests: number;
  chip: LabChip; urgent: boolean }

export interface Activity { key: string; at: string; kind: "checkedIn" | "called" | "lab"; familyName: string; givenNames: string;
  number?: string }

/** What the page could load for this person; a source is missing when they may not see it. */
export interface Sources {
  queue?: QueueEntry[];
  appointments?: CalendarAppointment[];
  lab?: WorklistOrder[];
  billing?: DeskVisit[];
}

const OPEN_LAB = new Set(["requested", "collected", "resulted"]);

/**
 * Today's patients: appointments still expected, people in the queue, and (for those who see billing) visits that are
 * finished, to pay or done. One row per visit; a visit's chip comes from the most precise source the person may see.
 */
export function todaysPatients(src: Sources, role: TodayRole): PatientRow[] {
  const atLab = new Set((src.lab ?? []).filter((o) => o.items.some((i) => OPEN_LAB.has(i.status))).map((o) => o.visitId));
  const rows = new Map<string, PatientRow & { waitingFor?: string }>();
  for (const v of src.queue ?? []) {
    const chip: Chip = v.status === "in_care" ? "consult" : atLab.has(v.id) ? "lab"
      : v.paymentRequired && v.paymentState === "unpaid" ? "pay" : "waiting";
    rows.set(v.id, { key: v.id, at: v.checkedInAt, patientId: v.patient.id, familyName: v.patient.familyName,
      givenNames: v.patient.givenNames, ticket: v.ticketNumber, chip, urgent: v.priority === "urgent", waitingFor: v.waitingFor });
  }
  for (const b of src.billing ?? []) {
    const known = rows.get(b.visitId);
    if (known) {
      if (known.chip === "waiting" && b.dueMinor > 0) known.chip = "pay";
      continue;
    }
    if (b.visitStatus === "cancelled") continue;
    const chip: Chip = b.visitStatus === "in_care" ? "consult" : b.visitStatus === "checked_in" ? (atLab.has(b.visitId) ? "lab" : "waiting")
      : b.dueMinor > 0 ? "pay" : "done";
    rows.set(b.visitId, { key: b.visitId, at: b.checkedInAt, patientId: b.patient.id, familyName: b.patient.familyName,
      givenNames: b.patient.givenNames, ticket: b.ticketNumber, chip, urgent: b.priority === "urgent" });
  }
  for (const a of src.appointments ?? []) {
    if (a.status !== "booked") continue;
    rows.set(a.id, { key: a.id, at: a.startsAt, patientId: a.patientId, familyName: a.patient.familyName,
      givenNames: a.patient.givenNames, ticket: null, chip: "expected", urgent: false });
  }
  let out = [...rows.values()];
  // A doctor's list: who waits for a doctor, and who is in consultation.
  if (role === "doctor") out = out.filter((r) => r.chip === "consult" || (r.waitingFor === "doctor" && r.chip !== "done"));
  const rank = (r: PatientRow) => (role === "cashier" && r.chip === "pay" ? 0 : r.chip === "done" ? 2 : 1);
  return out.sort((a, b) => rank(a) - rank(b) || Number(b.urgent) - Number(a.urgent) || a.at.localeCompare(b.at))
    .map(({ waitingFor, ...r }) => (void waitingFor, r));
}

/** The lab's list: its open requests, urgent first, each with the step it has reached. */
export function labRequests(orders: WorklistOrder[]): LabRow[] {
  return orders.map((o) => {
    const live = o.items.filter((i) => i.status !== "cancelled");
    const chip: LabChip = live.some((i) => i.status === "requested") ? "toCollect" : live.some((i) => i.status === "collected")
      ? "inProgress" : live.some((i) => i.status === "resulted") ? "toValidate" : "done";
    return { key: o.id, at: o.createdAt, orderNumber: o.orderNumber, familyName: o.familyName, givenNames: o.givenNames,
      tests: live.length, chip, urgent: o.urgent };
  }).sort((a, b) => Number(b.urgent) - Number(a.urgent) || a.at.localeCompare(b.at));
}

/** What happened today, newest first, from what the person already sees (no new data is read for it). */
export function recentActivity(src: Sources, isToday: (iso: string) => boolean, size = 10): Activity[] {
  const out: Activity[] = [];
  const seen = new Set<string>();
  for (const v of src.queue ?? []) {
    seen.add(v.id);
    out.push({ key: `in-${v.id}`, at: v.checkedInAt, kind: "checkedIn", familyName: v.patient.familyName, givenNames: v.patient.givenNames });
    if (v.status === "in_care" && v.calledAt) {
      out.push({ key: `call-${v.id}`, at: v.calledAt, kind: "called", familyName: v.patient.familyName, givenNames: v.patient.givenNames });
    }
  }
  for (const b of src.billing ?? []) {
    if (seen.has(b.visitId) || b.visitStatus === "cancelled") continue;
    out.push({ key: `in-${b.visitId}`, at: b.checkedInAt, kind: "checkedIn", familyName: b.patient.familyName, givenNames: b.patient.givenNames });
  }
  for (const o of src.lab ?? []) {
    out.push({ key: `lab-${o.id}`, at: o.createdAt, kind: "lab", familyName: o.familyName, givenNames: o.givenNames, number: o.orderNumber });
  }
  return out.filter((a) => isToday(a.at)).sort((a, b) => b.at.localeCompare(a.at)).slice(0, size);
}

/** Today's figure against yesterday's at the same time; null when there is nothing to compare with. */
export const trendOf = (pair: { today: number; yesterday: number } | undefined) => (pair ? pair.today - pair.yesterday : null);

/** The greeting for the hour at the site. */
export const greetingFor = (hour: number) => (hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening");
