import { NavLink } from "react-router";
import { useClinic } from "@/lib/clinic-context";
import { useI18n } from "@/lib/i18n/context";
import { canViewBilling } from "./billing-api";

/** The parts of Billing. The desk is for cashiers and owners; prices are for everyone in billing. */
export function BillingTabs() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const tabs = [
    ...(canViewBilling(clinic?.permissions) ? [{ to: "/billing", label: t("billing.tabDesk") }] : []),
    { to: "/billing/services", label: t("billing.tabServices") },
  ];
  return (
    <nav aria-label={t("nav.billing")} className="flex gap-1 overflow-x-auto border-b border-line print:hidden">
      {tabs.map((tab) => (
        <NavLink key={tab.to} to={tab.to} end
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
