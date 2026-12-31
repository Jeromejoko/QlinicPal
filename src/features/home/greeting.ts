import { siteTime } from "@/features/appointments/api";
import type { Locale, TranslationKey } from "@/lib/i18n";

/** Morning until noon, afternoon until 18:00, then evening: by the clinic's clock, not the device's. */
export function greetingKey(now: Date, timeZone: string): TranslationKey {
  const hour = Number(siteTime(now.toISOString(), timeZone).slice(0, 2));
  return hour < 12 ? "home.morning" : hour < 18 ? "home.afternoon" : "home.evening";
}

/** "Thursday 31 December 2026" / "Jeudi 31 décembre 2026", the clinic's day. */
export function longDate(now: Date, timeZone: string, locale: Locale): string {
  const text = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone })
    .format(now).replace(",", "");
  return text.charAt(0).toUpperCase() + text.slice(1);
}
