import { useI18n } from "@/lib/i18n/context";

/** "2026-11-01" → "November 2026" / "novembre 2026". */
export function useMonthName() {
  const { locale } = useI18n();
  return (period: string) => new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { month: "long", year: "numeric", timeZone: "UTC" })
    .format(new Date(`${period.slice(0, 10)}T12:00:00Z`));
}
