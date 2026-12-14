import { isoDay } from "@/features/finance/helpers";

/** 09.13: quick periods. Dates are calendar days (YYYY-MM-DD); the server reads them in each site's timezone. */
export type Preset = "today" | "last7" | "thisMonth" | "lastMonth" | "thisYear";
export const PRESETS: Preset[] = ["today", "last7", "thisMonth", "lastMonth", "thisYear"];
export const MAX_DAYS = 366;

export function presetRange(preset: Preset, now = new Date()): { from: string; to: string } {
  const y = now.getFullYear();
  const m = now.getMonth();
  const today = isoDay(now);
  switch (preset) {
    case "today": return { from: today, to: today };
    case "last7": return { from: isoDay(new Date(y, m, now.getDate() - 6)), to: today };
    case "thisMonth": return { from: isoDay(new Date(y, m, 1)), to: today };
    case "lastMonth": return { from: isoDay(new Date(y, m - 1, 1)), to: isoDay(new Date(y, m, 0)) };
    case "thisYear": return { from: isoDay(new Date(y, 0, 1)), to: today };
  }
}

/** Days between two calendar dates (to - from), or null when either is not a date. */
export function daysBetween(from: string, to: string): number | null {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.round((b - a) / 86400000);
}

/** The translation key of what is wrong with a period, or null when it can be asked for. */
export function periodProblem(from: string, to: string): "reports.badDates" | "reports.tooLong" | null {
  const days = daysBetween(from, to);
  if (days === null || days < 0) return "reports.badDates";
  if (days > MAX_DAYS) return "reports.tooLong";
  return null;
}

/** Backlog task 21: the period just before, of the same length (for "change vs previous period"). */
export function previousRange(from: string, to: string): { from: string; to: string } | null {
  const days = daysBetween(from, to);
  if (days === null || days < 0) return null;
  const shift = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
  return { from: shift(from, -(days + 1)), to: shift(from, -1) };
}
