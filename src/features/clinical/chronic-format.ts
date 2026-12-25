import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import type { ChronicFollowup } from "./api";

/** Dates of the chronic follow-up: YYYY-MM-DD days (site dates) and timestamps. */
export function useDates() {
  const { locale } = useI18n();
  const fmt = locale === "fr" ? "fr-CM" : "en-GB";
  return {
    day: (d: string) => new Intl.DateTimeFormat(fmt, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${d.slice(0, 10)}T00:00:00Z`)),
    when: (iso: string) => new Intl.DateTimeFormat(fmt, { dateStyle: "medium" }).format(new Date(iso)),
    num: (n: number, d = 0) => new Intl.NumberFormat(fmt, { minimumFractionDigits: d, maximumFractionDigits: d }).format(n),
  };
}

export function programmeName(t: (k: TranslationKey) => string, f: Pick<ChronicFollowup, "programme" | "otherName">) {
  return f.programme === "other" && f.otherName ? f.otherName : t(`chronic.programme.${f.programme}`);
}


/** Follow-up due (05.15, UAT-30): "Overdue only", then due within 7, 14, 30 or 60 days. */
export const FOLLOWUP_WINDOWS = [0, 7, 14, 30, 60] as const;
