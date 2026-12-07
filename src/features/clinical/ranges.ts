import type { Measure } from "./api";

/**
 * Usual adult ranges, used only to mark a value "high" or "low" on screen (05.01).
 * They need approval from a Kintsugi clinician; children's ranges come later (TD-071).
 */
export const ADULT_RANGES: Partial<Record<Measure, { low?: number; high?: number }>> = {
  temperature: { low: 36.0, high: 37.5 },
  pulse: { low: 60, high: 100 },
  respiratory_rate: { low: 12, high: 20 },
  systolic: { low: 90, high: 139 },
  diastolic: { low: 60, high: 89 },
  spo2: { low: 95 },
  glucose: { low: 3.9, high: 7.8 },
};

/** Marks are shown from this age on. */
export const ADULT_FROM_YEARS = 16;

export function flag(measure: Measure, value: number | null, ageYears: number | null): "high" | "low" | null {
  if (value === null || ageYears === null || ageYears < ADULT_FROM_YEARS) return null;
  const r = ADULT_RANGES[measure];
  if (!r) return null;
  if (r.high !== undefined && value > r.high) return "high";
  if (r.low !== undefined && value < r.low) return "low";
  return null;
}

/** Body mass index with one decimal, from kg and cm; null without both. */
export function bmi(weightKg: number | null, heightCm: number | null): number | null {
  if (!weightKg || !heightCm) return null;
  const m = heightCm / 100;
  return Math.round((weightKg / (m * m)) * 10) / 10;
}
