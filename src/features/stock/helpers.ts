import { useI18n } from "@/lib/i18n/context";

/** Quantities in the reader's language: up to 3 decimals, grouped thousands. */
export function useQuantity() {
  const { locale } = useI18n();
  const format = new Intl.NumberFormat(locale === "fr" ? "fr-CM" : "en-GB", { maximumFractionDigits: 3 });
  return (n: number, unit?: string) => (unit ? `${format.format(n)} ${unit}` : format.format(n));
}

/** A calendar date (YYYY-MM-DD) in the reader's language. */
export function useDay() {
  const { locale } = useI18n();
  const format = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "medium", timeZone: "UTC" });
  return (iso: string) => format.format(new Date(`${iso}T00:00:00Z`));
}

export const canSeeStock = (p: Set<string> | undefined) =>
  !!p && (p.has("stock.read") || p.has("stock.movement.post") || p.has("procurement.manage") || p.has("clinic.settings.manage"));
