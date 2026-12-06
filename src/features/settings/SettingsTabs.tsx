import { NavLink } from "react-router";
import { useI18n } from "@/lib/i18n/context";

/** The parts of Settings. */
export function SettingsTabs() {
  const { t } = useI18n();
  const tabs = [
    { to: "/settings", label: t("settings.tabClinic") },
    { to: "/settings/departments", label: t("settings.tabDepartments") },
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
