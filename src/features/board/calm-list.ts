import { addDays } from "@/features/appointments/api";
import type { Locale } from "@/lib/i18n";
import { labStageOf } from "./stages";

/**
 * The rules of the calm lists (docs/feature-specs/calm-lists.md): which group a row is in, how late it is and how its date
 * is written. Days are YYYY-MM-DD at the site. Pure, unit-tested (tests/unit/calm-list.test.ts).
 */
export const FOLLOW_UP_GROUPS = ["overdue", "week", "later", "no_date"] as const;
export type FollowUpGroup = (typeof FOLLOW_UP_GROUPS)[number];
export const LAB_BACKLOG_GROUPS = ["over_week", "last_week"] as const;
export type LabBacklogGroup = (typeof LAB_BACKLOG_GROUPS)[number];

/** A closed list shows this many rows, then "Show more" adds a page of them. */
export const FIRST_ROWS = 5;
export const MORE_ROWS = 20;

/** Whole days from one day to another. */
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/** The Sunday that ends the week of a day (itself, on a Sunday). */
export const endOfWeek = (day: string) => addDays(day, (7 - new Date(`${day}T00:00:00Z`).getUTCDay()) % 7);

/** This week: today through Sunday. */
export function followUpGroup(day: string | null, today: string): FollowUpGroup {
  if (!day) return "no_date";
  if (day < today) return "overdue";
  return day <= endOfWeek(today) ? "week" : "later";
}

/** Seven days ago is still in the last 7 days. */
export const labBacklogGroup = (day: string, today: string): LabBacklogGroup => (daysBetween(day, today) > 7 ? "over_week" : "last_week");

/** A lab request of an earlier day, still not checked in: it is in Backlog only, never also on the board. */
export const isOlderRequest = (boardStage: string | null, day: string, today: string) => labStageOf(boardStage) === "requested" && day < today;

/** The rows by group, in the order of the groups; empty groups are left out. */
export function groupRows<T, G extends string>(rows: T[], order: readonly G[], groupOf: (row: T) => G): { group: G; rows: T[] }[] {
  return order.map((group) => ({ group, rows: rows.filter((r) => groupOf(r) === group) })).filter((g) => g.rows.length > 0);
}

/** By day, then by time; a day without a time comes after the times of that day. */
export function byDayAndTime<T extends { day: string | null; startsAt: string | null }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => (a.day ?? "").localeCompare(b.day ?? "")
    || Number(!a.startsAt) - Number(!b.startsAt) || (a.startsAt ?? "").localeCompare(b.startsAt ?? ""));
}

/** "Tue 29 Dec", and "Wed 29 Dec 2027" when it is not this year. */
export function dayText(day: string, today: string, locale: Locale, weekday: "short" | "long" = "short"): string {
  return new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", {
    weekday, day: "numeric", month: weekday, timeZone: "UTC", ...(day.slice(0, 4) !== today.slice(0, 4) ? { year: "numeric" } : {}),
  }).format(new Date(`${day}T12:00:00Z`)).replace(",", "");
}
