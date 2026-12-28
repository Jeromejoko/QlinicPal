import { NavLink } from "react-router";
import { canSeeLabTests, canSeePrices } from "@/features/finance/access";
import { canManageGovReports } from "@/features/dhis2/access";
import { canImportBulk } from "@/features/imports/access";
import { useClinic } from "@/lib/clinic-context";
import { useI18n, useI18nArea } from "@/lib/i18n/context";

/** The parts of Settings. The service price list and the lab test catalogue (moved here in UX restructure PRs 2 and 3) are also open to
 * billing staff (prices, read-only) and the laboratory (tests). */
export function SettingsTabs() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const manage = clinic?.permissions.has("clinic.settings.manage") ?? false;
  const opsText = useI18nArea("ops");
  const tabs = [
    ...(manage ? [{ to: "/settings", label: t("settings.tabClinic") },
      { to: "/settings/departments", label: t("settings.tabDepartments") },
      // Reception flow A: the appointment length and the opening hours.
      ...(opsText ? [{ to: "/settings/appointments", label: t("apptset.tab") }] : []),
      // Backlog task 17: sending settings and the message log.
      ...(opsText ? [{ to: "/settings/messages", label: t("msgset.tab") }] : [])] : []),
    // 02.12 phase 2: bulk import of the paper register (owner and clinic admin).
    ...(opsText && canImportBulk(clinic?.permissions) ? [{ to: "/settings/import", label: t("imp.bulkTab") }] : []),
    // 11.12: government reporting forms and the sites' DHIS2 ids (owner and clinic admin).
    ...(opsText && canManageGovReports(clinic?.permissions) ? [{ to: "/settings/government", label: t("gov.tab") }] : []),
    ...(canSeePrices(clinic?.permissions) ? [{ to: "/settings/services", label: t("billing.tabServices") }] : []),
    ...(canSeeLabTests(clinic?.permissions) ? [{ to: "/settings/lab-tests", label: t("lab.tabTests") }] : []),
    // Screen standard, phase 5: Staff is a part of Settings. Everyone may read who works here, as before.
    { to: "/staff", label: t("nav.staff") },
  ];
  return (
    <nav aria-label={t("settings.title")} className="flex w-full gap-1 overflow-x-auto border-b border-line">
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
