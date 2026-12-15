import { Link, NavLink } from "react-router";
import { buttonClass } from "@/components/ui/styles";
import { useClinic } from "@/lib/clinic-context";
import { useI18n } from "@/lib/i18n/context";
import { canSetLabPrices } from "./api";

/** Lab redesign: the Laboratory's parts (worklist, catalogue, history) and the "+ New test" button, always shown. */
export function LabTabs() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const p = clinic?.permissions;
  const tabs = [
    ...(p?.has("lab.worklist.read") ? [{ to: "/lab", label: t("labx.tabWorklist") }] : []),
    ...(p?.has("lab.catalog.manage") || p?.has("lab.worklist.read") || canSetLabPrices(p)
      ? [{ to: "/lab/catalog", label: t("labx.tabCatalog") }] : []),
    ...(p?.has("lab.worklist.read") ? [{ to: "/lab/history", label: t("labx.tabHistory") }] : []),
  ];
  return (
    <div className="flex flex-col gap-3 print:hidden">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">{t("lab.title")}</h1>
        {p?.has("lab.walk_in") && <Link to="/lab/new" className={buttonClass("primary", "md")}>{t("labx.newTest")}</Link>}
      </div>
      {tabs.length > 1 && (
        <nav aria-label={t("lab.title")} className="flex gap-1 overflow-x-auto border-b border-line">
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
      )}
    </div>
  );
}
