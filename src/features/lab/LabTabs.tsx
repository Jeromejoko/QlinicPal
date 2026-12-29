import { PageHeader } from "@/components/ui/PageHeader";
import { TextTabs } from "@/components/ui/TextTabs";
import { Link, useLocation } from "react-router";
import { buttonClass } from "@/components/ui/styles";
import { useClinic } from "@/lib/clinic-context";
import { useI18n } from "@/lib/i18n/context";
import { canSetLabPrices } from "./api";

/** The Laboratory's one main button ("New test") and small links to its parts: requests, catalogue, history. */
export function LabTabs() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const p = clinic?.permissions;
  const { pathname, search } = useLocation();
  const backlog = search.includes("view=backlog");
  const tabs = [
    ...(p?.has("lab.worklist.read") ? [{ to: "/lab", label: t("labx.tabWorklist") }, { to: "/lab?view=backlog", label: t("labx.tabBacklog") }] : []),
    ...(p?.has("lab.catalog.manage") || p?.has("lab.worklist.read") || canSetLabPrices(p)
      ? [{ to: "/lab/catalog", label: t("labx.tabCatalog") }] : []),
    ...(p?.has("lab.worklist.read") ? [{ to: "/lab/history", label: t("labx.tabHistory") }] : []),
  ];
  const isOn = (to: string) => (to === "/lab?view=backlog" ? pathname === "/lab" && backlog : pathname === to && !(to === "/lab" && backlog));
  return (
    <PageHeader className="print:hidden" title={t("lab.title")}
      action={p?.has("lab.walk_in") ? <Link to="/lab/new" className={buttonClass("solid")}>{t("labx.newTest")}</Link> : null}>
      {tabs.length > 1 && <TextTabs label={t("lab.title")} tabs={tabs.map((tab) => ({ ...tab, current: isOn(tab.to) }))} />}
    </PageHeader>
  );
}
