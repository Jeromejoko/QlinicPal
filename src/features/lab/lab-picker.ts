import { useI18n } from "@/lib/i18n/context";
import { format, money, type CurrencyCode } from "@/lib/money";
import type { LabTest } from "./api";

const fold = (v: string) => v.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/**
 * UAT-51: the tests to offer. Before typing, the most ordered (last 90 days); while typing, the tests whose name or
 * code matches. Tests already chosen are left out, so a test is never chosen twice.
 */
export function rankLabTests(tests: LabTest[], query: string, exclude: string[], limit = 8): LabTest[] {
  const q = fold(query.trim());
  const open = tests.filter((x) => !x.archived && !exclude.includes(x.id));
  if (!q) {
    return [...open].sort((a, b) => b.recentOrders - a.recentOrders || a.name.localeCompare(b.name)).slice(0, limit);
  }
  const hits = open.filter((x) => fold(`${x.name} ${x.code ?? ""}`).includes(q));
  // Names that start with what was typed come first.
  return hits.sort((a, b) => Number(!fold(a.name).startsWith(q)) - Number(!fold(b.name).startsWith(q)) || a.name.localeCompare(b.name))
    .slice(0, limit);
}

/** A test's price as shown in the lab: "Free" for 0, "No price yet" when it has none. */
export function useLabPrice(currency: CurrencyCode) {
  const { t, locale } = useI18n();
  const fmt = locale === "fr" ? "fr-CM" : "en-CM";
  return (x: LabTest) => x.amountMinor === null ? t("picker.noPrice")
    : x.amountMinor === 0 ? t("lab.tests.free") : format(money(x.amountMinor, x.currency ?? currency), fmt);
}
