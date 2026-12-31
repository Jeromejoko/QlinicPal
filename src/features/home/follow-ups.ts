import { addDays, bookUrl, listCalendarRange, siteDate, type CalendarRange } from "@/features/appointments/api";
import { daysBetween } from "@/features/board/calm-list";
import { patientName, titleCaseName } from "@/features/patients/format";
import { listFollowUps, type FollowUpToBook } from "@/features/visits/closure";

export type FollowUpKind = "missed" | "to_book";

/** One thing to follow up: what is wrong, since when, and the page that fixes it. */
export interface HomeItem {
  key: string; kind: FollowUpKind; name: string;
  /** The missed day, or the day the doctor asked for (null: none yet). */
  day: string | null;
  daysLate: number;
  to: string;
}

/** Home shows this many; "See all" opens the rest. */
export const HOME_ROWS = 5;
/** A missed appointment is shown for this many days. */
export const MISSED_DAYS = 7;
/** How far ahead a new appointment is looked for (the server gives at most 42 days at once). */
export const AHEAD_DAYS = 35;

/**
 * Appointments missed in the last days, unless the patient came back or has a new appointment since, or the same visit is in the
 * doctors' follow-ups (a missed follow-up goes back there to be booked again).
 */
export function missedItems(range: Pick<CalendarRange, "appointments" | "walkIns">, followUps: readonly FollowUpToBook[], timeZone: string, today: string): HomeItem[] {
  const again = new Set(followUps.map((f) => f.appointmentId));
  // One line for each patient: their last missed appointment.
  const last = new Map(range.appointments.filter((a) => a.status === "no_show").map((a) => [a.patientId, a]));
  return [...last.values()].filter((a) => !again.has(a.id)
    && !range.appointments.some((b) => b.patientId === a.patientId && b.startsAt > a.startsAt && (b.status === "booked" || b.status === "checked_in"))
    && !range.walkIns.some((w) => w.patient.patientNumber === a.patient.patientNumber && w.checkedInAt > a.startsAt))
    .map((a) => {
      const day = siteDate(a.startsAt, timeZone);
      return { key: `missed-${a.id}`, kind: "missed" as const, name: titleCaseName(a.patient), day, daysLate: daysBetween(day, today),
        to: bookUrl({ id: a.patientId, name: patientName(a.patient), patientNumber: a.patient.patientNumber }) };
    });
}

/** Follow-ups still to book. One due today is not here: that patient is in Expected already. */
export const toBookItems = (followUps: readonly FollowUpToBook[], today: string): HomeItem[] => followUps.filter((f) => f.dueOn !== today).map((f) => {
  // "To schedule": the doctor gave no day.
  const day = (f.dueOn as string | null) ?? null;
  return { key: `to_book-${f.id}`, kind: "to_book" as const, name: titleCaseName(f.patient), day,
    daysLate: day ? Math.max(0, daysBetween(day, today)) : 0, to: "/appointments?view=followups" };
});

/** The longest overdue first; what has no day comes last. */
export const mostUrgentFirst = (items: readonly HomeItem[]): HomeItem[] =>
  [...items].sort((a, b) => Number(!a.day) - Number(!b.day) || (a.day ?? "").localeCompare(b.day ?? "") || a.name.localeCompare(b.name));

/** Both lists together, or an error: half a list would read as "all caught up". */
export async function loadFollowUps(kinds: readonly FollowUpKind[], organizationId: string, siteId: string, timeZone: string, today: string): Promise<HomeItem[]> {
  const [followUps, range] = await Promise.all([listFollowUps(organizationId, siteId),
    kinds.includes("missed") ? listCalendarRange(organizationId, siteId, addDays(today, -MISSED_DAYS), addDays(today, AHEAD_DAYS), null) : null]);
  return mostUrgentFirst([...(range ? missedItems(range, followUps, timeZone, today) : []),
    ...(kinds.includes("to_book") ? toBookItems(followUps, today) : [])]);
}
