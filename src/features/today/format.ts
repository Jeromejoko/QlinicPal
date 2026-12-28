import { useMemo } from "react";
import { useI18n } from "@/lib/i18n/context";

/** The time of day at the site: "09:05". */
export function useClock(timeZone: string) {
  const { locale } = useI18n();
  return useMemo(() => {
    const f = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { hour: "2-digit", minute: "2-digit", timeZone });
    return (iso: string) => f.format(new Date(iso));
  }, [locale, timeZone]);
}
/** "12 min" / "1 h 05" */
export function useWait() {
  const { t } = useI18n();
  return (minutes: number) => (minutes < 60 ? t("stage.waitMin", { m: minutes })
    : t("stage.waitHour", { h: Math.floor(minutes / 60), m: String(minutes % 60).padStart(2, "0") }));
}
