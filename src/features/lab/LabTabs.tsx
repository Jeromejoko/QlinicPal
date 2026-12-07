import { NavLink } from "react-router";
import { useClinic } from "@/lib/clinic-context";
import { useI18n } from "@/lib/i18n/context";

/** The parts of the laboratory. The worklist is for the lab; the catalogue for everyone who sees the menu; revenue for the owner. */
export function LabTabs() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const tabs = [
    ...(clinic?.permissions.has("lab.worklist.read") ? [{ to: "/lab", label: t("lab.tabWorklist") }] : []),
    { to: "/lab/tests", label: t("lab.tabTests") },
    ...(clinic?.permissions.has("finance.reports.read") ? [{ to: "/lab/revenue", label: t("lab.tabRevenue") }] : []),
  ];
  if (tabs.length < 2) return null;
  return (
    <nav aria-label={t("nav.lab")} className="flex gap-1 overflow-x-auto border-b border-line print:hidden">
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
