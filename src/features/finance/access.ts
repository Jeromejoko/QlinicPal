import { canImportBulk } from "@/features/imports/access";
// Who may open which part of Finance, the price list and the lab test catalogue. No imports: the menu uses these on every screen.

/** The billing view (cashier, owner; the clinic admin read-only, task 23). Reception's invoice.read only shows "paid / not paid" in the queue. */
export const canViewBilling = (permissions: Set<string> | undefined) =>
  !!permissions?.has("invoice.read") &&
  (permissions.has("invoice.create") || permissions.has("payment.record") || permissions.has("invoice.void")
    || permissions.has("discount.approve") || permissions.has("clinic.settings.manage"));

/** Who may open the service price list (Settings → Services and prices): those who keep it, and billing staff, read-only. */
export const canSeePrices = (p: Set<string> | undefined) =>
  !!p && (p.has("service.catalog.manage") || p.has("price.manage") || p.has("invoice.read"));

/** The owner's view of registers (all cashiers). */
export const canOverseeCash = (permissions: Set<string> | undefined) =>
  !!permissions?.has("cash_session.reconcile") || !!permissions?.has("finance.reports.read");

export const canUseExpenses = (p: Set<string> | undefined) =>
  !!p && (p.has("expense.create") || p.has("expense.approve") || p.has("finance.reports.read"));

/** Who may open the lab test catalogue (Settings → Lab tests): the laboratory and owner keep it, doctors read it. */
export const canSeeLabTests = (p: Set<string> | undefined) =>
  !!p && ["lab.catalog.manage", "lab.worklist.read", "lab.request"].some((k) => p.has(k));

/**
 * /settings for the person: the clinic settings, else the price list (billing staff), else the lab test catalogue
 * (the lab keeps it, doctors read it); null when Settings has nothing for them.
 */
export function settingsHome(p: Set<string> | undefined): string | null {
  if (p?.has("clinic.settings.manage")) return "/settings";
  if (canSeePrices(p)) return "/settings/services";
  if (canSeeLabTests(p)) return "/settings/lab-tests";
  // UAT-28: bulk import lives in Settings (the Register import role).
  if (canImportBulk(p)) return "/settings/import";
  if (p?.has("staff.manage")) return "/staff";
  return null;
}

/** Who has Settings in the menu: whoever can change something there. The others find what they may read under their name (ADR 0015). */
export const canChangeSettings = (p: Set<string> | undefined) => !!p && (canImportBulk(p)
  || ["clinic.settings.manage", "staff.manage", "service.catalog.manage", "price.manage", "lab.catalog.manage", "lab.price.manage",
    "report.government.manage"].some((k) => p.has(k)));
