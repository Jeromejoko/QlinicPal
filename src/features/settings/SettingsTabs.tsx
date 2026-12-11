import { NavLink } from "react-router";
import { canSeePrices } from "@/features/finance/access";
import { useClinic } from "@/lib/clinic-context";
import { useI18n } from "@/lib/i18n/context";

/** The parts of Settings. The service price list (moved here from Billing) is also open, read-only, to billing staff. */
export function SettingsTabs() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const manage = clinic?.permissions.has("clinic.settings.manage") ?? false;
  const tabs = [
    ...(manage ? [{ to: "/settings", label: t("settings.tabClinic") },
      { to: "/settings/departments", label: t("settings.tabDepartments") }] : []),
    ...(canSeePrices(clinic?.permissions) ? [{ to: "/settings/services", label: t("billing.tabServices") }] : []),
  ];
  return (
    <nav aria-label={t("settings.title")} className="flex gap-1 overflow-x-auto border-b border-line">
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
