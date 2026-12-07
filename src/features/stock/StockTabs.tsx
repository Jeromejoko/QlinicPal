import { NavLink } from "react-router";
import { useClinic } from "@/lib/clinic-context";
import { useI18n } from "@/lib/i18n/context";
import { canReadProcurement, canSeeStock } from "./helpers";

/** The parts of Stock: on hand, alerts, in and out, movements, adjustments, counts, consumption, lab reagents, orders, value, the catalogue. */
export function StockTabs() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const p = clinic?.permissions;
  const tabs = [
    { to: "/stock", label: t("stock.tabOnHand"), end: true },
    ...(canSeeStock(p) ? [{ to: "/stock/alerts", label: t("stock.tabAlerts"), end: false }] : []),
    ...(p?.has("stock.movement.post") ? [{ to: "/stock/move", label: t("stock.tabMove"), end: false }] : []),
    { to: "/stock/movements", label: t("stock.tabMovements"), end: false },
    ...(p?.has("stock.adjust.request") || p?.has("stock.adjust.approve") ? [
      { to: "/stock/adjustments", label: t("stock.tabAdjustments"), end: false },
      { to: "/stock/counts", label: t("stock.tabCounts"), end: false }] : []),
    ...(p?.has("stock.read") ? [{ to: "/stock/consumption", label: t("stock.tabConsumption"), end: false }] : []),
    ...(p?.has("stock.read") || p?.has("lab.catalog.manage") || p?.has("procurement.manage")
      ? [{ to: "/stock/reagents", label: t("stock.tabReagents"), end: false }] : []),
    ...(canReadProcurement(p) ? [{ to: "/stock/orders", label: t("stock.tabOrders"), end: false },
      { to: "/stock/value", label: t("stock.tabValue"), end: false }] : []),
    ...(p?.has("procurement.manage") || p?.has("clinic.settings.manage") ? [{ to: "/stock/setup", label: t("stock.tabSetup"), end: false }] : []),
  ];
  return (
    <nav aria-label={t("nav.stock")} className="flex gap-1 overflow-x-auto border-b border-line print:hidden">
      {tabs.map((tab) => (
        <NavLink key={tab.to} to={tab.to} end={tab.end}
          className={({ isActive }) =>
            `-mb-px flex min-h-11 shrink-0 items-center border-b-2 px-3 text-[15px] ${
              isActive ? "border-brand font-semibold text-brand-hover" : "border-transparent text-muted hover:text-ink"
            }`}>
          {tab.label}
        </NavLink>
      ))}
    </nav>
  );
}
