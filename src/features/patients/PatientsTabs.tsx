import { NavLink } from "react-router";
import { canReadClinical } from "@/features/clinical/api";
import { useClinic } from "@/lib/clinic-context";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import { canUseSegments } from "./segments-api";

/** The parts of Patients: the list, and chronic follow-up for clinicians (UX restructure PR 5, decision 2). */
export function PatientsTabs() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const p = clinic?.permissions;
  const ops = useI18nArea("ops");
  const tabs = [
    ...(p?.has("patient.read") || p?.has("patient.create") ? [{ to: "/patients", label: t("patients.tabAll") }] : []),
    ...(canReadClinical(p) ? [{ to: "/patients/chronic", label: t("nav.chronic") }] : []),
    // Backlog task 22: owner and clinic admin.
    ...(ops && canUseSegments(p) ? [{ to: "/patients/segments", label: t("seg.tab") }] : []),
  ];
  if (tabs.length < 2) return null;
  return (
    <nav aria-label={t("patients.title")} className="flex gap-1 overflow-x-auto border-b border-line print:hidden">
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
