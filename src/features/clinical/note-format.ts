import type { useI18n } from "@/lib/i18n/context";
import type { Certificate, VitalsSet } from "./notes-api";

type T = ReturnType<typeof useI18n>["t"];

const shortDate = (iso: string) => {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
};

/** "Sick leave · 3 days from 07/12/2026", "Fitness · playing football", "Attendance". */
export function certificateLine(t: T, c: Certificate): string {
  const head = t(`notes.cert.kind.${c.kind}`);
  if (c.kind === "sick_leave") return `${head} · ${t("notes.cert.daysFrom", { n: c.days ?? 0, date: shortDate(c.start_on ?? "") })}`;
  if (c.kind === "fitness") return `${head} · ${c.purpose ?? ""}`;
  return head;
}

/** "Temperature 38.5 °C · Pulse 92/min · …" (05.10). */
export function vitalsText(t: T, locale: string, v: Omit<VitalsSet, "recorded_at">): string {
  const parts: string[] = [];
  const num = (n: number) => new Intl.NumberFormat(locale === "fr" ? "fr-CM" : "en-GB", { maximumFractionDigits: 1 }).format(n);
  if (v.temperature != null) parts.push(`${t("vitals.temperature")} ${num(v.temperature)} ${t("vitals.unit.celsius")}`);
  if (v.pulse != null) parts.push(`${t("vitals.pulse")} ${v.pulse}${t("vitals.unit.perMinute")}`);
  if (v.systolic != null) parts.push(`${t("vitals.bp")} ${v.systolic}/${v.diastolic} ${t("vitals.unit.mmhg")}`);
  if (v.respiratory_rate != null) parts.push(`${t("vitals.respiratory_rate")} ${v.respiratory_rate}${t("vitals.unit.perMinute")}`);
  if (v.spo2 != null) parts.push(`${t("vitals.spo2")} ${v.spo2} ${t("vitals.unit.percent")}`);
  if (v.weight != null) parts.push(`${t("vitals.weight")} ${num(v.weight)} ${t("vitals.unit.kg")}`);
  if (v.height != null) parts.push(`${t("vitals.height")} ${v.height} ${t("vitals.unit.cm")}`);
  if (v.glucose != null) parts.push(`${t("vitals.glucose")} ${num(v.glucose)} ${t("vitals.unit.mmol")}`);
  if (v.pain != null) parts.push(`${t("vitals.pain")} ${v.pain}${t("vitals.unit.outOf10")}`);
  return parts.join(" · ");
}

export const PART_TITLE = { complaint: "notes.part.complaint", history: "notes.part.history", examination: "notes.part.examination",
  assessment: "notes.part.assessment", plan: "notes.part.plan" } as const;
