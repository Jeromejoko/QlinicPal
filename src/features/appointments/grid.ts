import type { TranslationKey } from "@/lib/i18n";
import {
  addDays, hhmm, isoDay, siteDate, siteMinutes, weekStart, type GridStatus, type OpeningHours, type RangeAppointment, type WalkIn,
} from "./api";

/** Backlog task 16: shared pieces of the calendar grid (CalendarGrid.tsx). */
export interface GridColumn {
  key: string;
  label: string;
  sub?: string;
  date: string;
  membershipId: string;
  clinicianName: string;
  /** Whose appointments and walk-ins the column shows: its person, everybody (Week, all doctors), or walk-ins nobody has. */
  match?: "person" | "everyone" | "unassigned";
  /** The site is closed that day (opening hours). */
  closed?: boolean;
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

/** Appointments v2: how a walk-in looks on the grid, from its visit's status. */
export function walkInLook(w: WalkIn): { status: GridStatus; label: TranslationKey } {
  return w.status === "clinically_closed" ? { status: "done", label: "cal.done" }
    : w.status === "in_care" ? { status: "checked_in", label: "cal.inCare" }
    : { status: "checked_in", label: "cal.waiting" };
}

/** Month: per day, appointments (not cancelled) plus walk-ins, and the cancelled ones apart. */
export function monthTotals(appointments: RangeAppointment[], walkIns: WalkIn[], timezone: string) {
  const days = new Map<string, { total: number; walkIns: number; cancelled: number }>();
  const at = (date: string) => days.get(date) ?? days.set(date, { total: 0, walkIns: 0, cancelled: 0 }).get(date)!;
  for (const a of appointments) {
    const d = at(siteDate(a.startsAt, timezone));
    if (a.status === "cancelled") d.cancelled += 1; else d.total += 1;
  }
  for (const w of walkIns) {
    const d = at(siteDate(w.checkedInAt, timezone));
    d.total += 1;
    d.walkIns += 1;
  }
  return days;
}

/**
 * Week, all doctors: each person's colour, in the fixed order of the people list (never cycled). From the seventh person on,
 * a neutral "other" colour; the name is always written too (palette checked with the dataviz validator).
 */
export const PERSON_COLOURS = ["border-l-chart-1", "border-l-chart-2", "border-l-chart-3", "border-l-chart-4", "border-l-chart-5",
  "border-l-chart-6"] as const;
export const PERSON_SWATCHES = ["bg-chart-1", "bg-chart-2", "bg-chart-3", "bg-chart-4", "bg-chart-5", "bg-chart-6"] as const;
export const OTHER_COLOUR = "border-l-line-strong";
export const OTHER_SWATCH = "bg-line-strong";
export function personColour(order: string[], membershipId: string | null): number | null {
  const i = membershipId ? order.indexOf(membershipId) : -1;
  return i >= 0 && i < PERSON_COLOURS.length ? i : null;
}

/** Side-by-side lanes for items that overlap in time; each item gets its lane and how many lanes its group needs. */
export function layoutLanes(items: { start: number; end: number }[]): { lane: number; lanes: number }[] {
  const order = items.map((x, i) => ({ ...x, i })).sort((a, b) => a.start - b.start || a.end - b.end);
  const out: { lane: number; lanes: number }[] = items.map(() => ({ lane: 0, lanes: 1 }));
  let group: number[] = [];
  let groupEnd = -1;
  let laneEnds: number[] = [];
  const close = () => { for (const i of group) out[i]!.lanes = laneEnds.length; };
  for (const x of order) {
    if (x.start >= groupEnd) { close(); group = []; laneEnds = []; }
    let lane = laneEnds.findIndex((e) => e <= x.start);
    if (lane < 0) { lane = laneEnds.length; laneEnds.push(x.end); } else laneEnds[lane] = x.end;
    out[x.i]!.lane = lane;
    group.push(x.i);
    groupEnd = Math.max(groupEnd, x.end);
  }
  close();
  return out;
}

/**
 * The hours the grid shows: the site's opening hours on the days shown (07:00-19:00 when not set or closed all those
 * days), stretched to anything placed outside them. Whole hours, at most midnight.
 */
export function hourRange(opening: OpeningHours, dates: string[], starts: number[], ends: number[]): { from: number; to: number } {
  const open = (opening ?? []).filter((o) => dates.some((d) => isoDay(d) === o.day));
  const base = open.length ? [Math.min(...open.map((o) => hhmm(o.start))), Math.max(...open.map((o) => hhmm(o.end)))] : [7 * 60, 19 * 60];
  const from = Math.floor(Math.min(base[0]!, ...starts) / 60) * 60;
  const to = Math.min(24 * 60, Math.ceil(Math.max(base[1]!, ...ends) / 60) * 60);
  return { from, to };
}

/** True when the site has opening hours and is closed on that date. */
export const closedOn = (opening: OpeningHours, date: string) => !!opening && !opening.some((o) => o.day === isoDay(date));
/** The opening block of a date as a grid block (a fresh object), if any. */
export function openingOn(opening: OpeningHours, date: string): { start: string; end: string } | null {
  const o = opening?.find((x) => x.day === isoDay(date));
  return o ? { start: o.start, end: o.end } : null;
}
