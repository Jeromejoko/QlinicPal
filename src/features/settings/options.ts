import type { CurrencyCode } from "@/lib/money";

/** Currencies a clinic can work in (must match the database check in the 01.03 migration). */
export const CURRENCIES: CurrencyCode[] = ["XAF", "XOF", "NGN", "GHS", "KES", "USD", "EUR"];

/** African time zones, Central Africa first. A site's current zone is always offered even if not listed. */
export const TIMEZONES = [
  "Africa/Douala", "Africa/Libreville", "Africa/Brazzaville", "Africa/Kinshasa", "Africa/Lubumbashi",
  "Africa/Bangui", "Africa/Ndjamena", "Africa/Malabo", "Africa/Lagos", "Africa/Porto-Novo", "Africa/Niamey",
  "Africa/Abidjan", "Africa/Accra", "Africa/Dakar", "Africa/Bamako", "Africa/Ouagadougou", "Africa/Lome",
  "Africa/Conakry", "Africa/Nairobi", "Africa/Kampala", "Africa/Kigali", "Africa/Dar_es_Salaam",
  "Africa/Addis_Ababa", "Africa/Johannesburg", "Africa/Cairo", "Africa/Casablanca", "Africa/Tunis", "Africa/Algiers",
];

/** "Africa/Dar_es_Salaam" -> "Dar es Salaam (UTC+03:00)". */
export function timezoneLabel(zone: string, now = new Date()): string {
  const city = zone.split("/").pop()!.replace(/_/g, " ");
  try {
    const part = new Intl.DateTimeFormat("en", { timeZone: zone, timeZoneName: "longOffset" })
      .formatToParts(now)
      .find((p) => p.type === "timeZoneName")?.value;
    const offset = part === "GMT" ? "UTC+00:00" : part?.replace("GMT", "UTC");
    return offset ? `${city} (${offset})` : city;
  } catch {
    return city;
  }
}
