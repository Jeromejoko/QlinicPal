import { NavLink } from "react-router";
import { useClinic } from "@/lib/clinic-context";
import { useI18n } from "@/lib/i18n/context";
import { canOverseeCash } from "./cash-api";

/** The parts of Finance: my register (cashier); every register and the discrepancies (owner). */
export function FinanceTabs() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const tabs = [
    ...(clinic?.permissions.has("cash_session.open") ? [{ to: "/finance/cash", label: t("cash.tabMine") }] : []),
    ...(canOverseeCash(clinic?.permissions) ? [
      { to: "/finance/sessions", label: t("cash.tabSessions") },
      { to: "/finance/discrepancies", label: t("cash.tabDiscrepancies") },
    ] : []),
  ];
  return (
    <nav aria-label={t("nav.finance")} className="flex gap-1 overflow-x-auto border-b border-line print:hidden">
      {tabs.map((tab) => (
        <NavLink key={tab.to} to={tab.to}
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

