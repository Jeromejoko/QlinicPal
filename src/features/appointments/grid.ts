import type { TranslationKey } from "@/lib/i18n";
import { addDays, hhmm, siteDate, siteMinutes, weekStart, type GridStatus, type RangeAppointment } from "./api";

/** Backlog task 16: shared pieces of the calendar grid (CalendarGrid.tsx). */
export interface GridColumn {
  key: string;
  label: string;
  sub?: string;
  date: string;
  membershipId: string;
  clinicianName: string;
  blocks: { start: string; end: string }[];
  slotMinutes: number;
  /** Free start times (instants) a click books. */
  free: string[];
}

export const STATUS_CLASS: Record<GridStatus, string> = {
  booked: "border-brand bg-brand-soft text-ink",
  checked_in: "border-success bg-success-soft text-ink",
  done: "border-line-strong bg-canvas text-muted",
  no_show: "border-danger bg-danger-soft text-danger",
  cancelled: "border-dashed border-line-strong bg-surface text-muted line-through",
};
export const statusLabel = (s: GridStatus): TranslationKey => (s === "done" ? "cal.done" : `apptStatus.${s}`);

/** Week columns for one person: their working blocks that day and the free starts between their appointments. */
export function weekColumns(monday: string, person: { membershipId: string; name: string;
  schedule: { slotMinutes: number; blocks: { day: number; start: string; end: string }[] } | null }, appointments: RangeAppointment[],
timezone: string, now: Date, dayLabel: (date: string) => string, siteInstantOf: (date: string, minutes: number) => string): GridColumn[] {
  return Array.from({ length: 7 }, (_, i) => {
    const date = addDays(monday, i);
    const dow = i + 1;
    const slot = person.schedule?.slotMinutes ?? 20;
    const blocks = (person.schedule?.blocks ?? []).filter((b) => b.day === dow).map((b) => ({ start: b.start, end: b.end }))
      .sort((x, y) => x.start.localeCompare(y.start));
    const taken = appointments.filter((a) => a.membershipId === person.membershipId && a.status !== "cancelled"
      && siteDate(a.startsAt, timezone) === date)
      .map((a) => [siteMinutes(a.startsAt, timezone), siteMinutes(a.endsAt, timezone) || 24 * 60] as const);
    const free: string[] = [];
    for (const b of blocks) {
      for (let m = hhmm(b.start); m + slot <= hhmm(b.end); m += slot) {
        const at = siteInstantOf(date, m);
        if (Date.parse(at) <= now.getTime()) continue;
        if (taken.some(([s, e]) => m < e && m + slot > s)) continue;
        free.push(at);
      }
    }
    return { key: date, label: dayLabel(date), date, membershipId: person.membershipId, clinicianName: person.name, blocks,
      slotMinutes: slot, free };
  });
}

export type Span = "day" | "week" | "month";
/** The first and last date a span shows: the day, Monday to Sunday, or the 6 weeks around a month. */
export function spanRange(span: Span, date: string): { from: string; to: string; monday: string; monthFirst: string } {
  const monday = weekStart(date);
  const monthFirst = weekStart(`${date.slice(0, 7)}-01`);
  return span === "week" ? { from: monday, to: addDays(monday, 6), monday, monthFirst }
    : span === "month" ? { from: monthFirst, to: addDays(monthFirst, 41), monday, monthFirst }
    : { from: date, to: date, monday, monthFirst };
}
