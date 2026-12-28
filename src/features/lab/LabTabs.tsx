import { PageHeader } from "@/components/ui/PageHeader";
import { Link, NavLink } from "react-router";
import { buttonClass } from "@/components/ui/styles";
import { useClinic } from "@/lib/clinic-context";
import { useI18n } from "@/lib/i18n/context";
import { canSetLabPrices } from "./api";

/** The Laboratory's one main button ("New test") and small links to its parts: requests, catalogue, history. */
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
    <PageHeader className="print:hidden" title={t("lab.title")}
      action={p?.has("lab.walk_in") ? <Link to="/lab/new" className={buttonClass("solid")}>{t("labx.newTest")}</Link> : null}>
      {tabs.length > 1 && (
        <nav aria-label={t("lab.title")} className="flex flex-wrap gap-x-5">
          {tabs.map((tab) => (
            <NavLink key={tab.to} to={tab.to} end
              className={({ isActive }) =>
                `inline-flex min-h-11 items-center text-sm ${isActive ? "font-semibold text-ink" : "text-brand hover:underline"}`}>
              {tab.label}
            </NavLink>
          ))}
        </nav>
      )}
    </PageHeader>
  );
}
