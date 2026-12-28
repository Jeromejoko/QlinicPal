import { useI18n } from "@/lib/i18n/context";
import type { CountStatus, DecisionStatus } from "./moves-api";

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
  !!p && (p.has("stock.read") || p.has("stock.movement.post") || p.has("procurement.manage") || p.has("clinic.settings.manage")
    || p.has("stock.items.medicine"));

/** Backlog task 13: who opens the stock catalogue. The pharmacist (medicines) and the lab technician (lab items) see
 *  only their own kinds; the store, clinic admin and owner see everything. */
export const canSetUpStock = (p: Set<string> | undefined) =>
  !!p && (p.has("procurement.manage") || p.has("clinic.settings.manage") || p.has("stock.items.medicine") || p.has("stock.items.lab"));

/** Badge colour of an adjustment or a count. */
export const STATUS_TONE: Record<DecisionStatus | CountStatus, "brand" | "success" | "neutral" | "danger"> = {
  pending: "brand", open: "neutral", submitted: "brand", approved: "success", rejected: "danger", cancelled: "neutral",
};

/** Purchase orders and the value of stock: the storekeeper, the owner, finance readers. */
export const canReadProcurement = (p: Set<string> | undefined) =>
  !!p && (p.has("procurement.manage") || p.has("clinic.settings.manage") || p.has("finance.reports.read"));
