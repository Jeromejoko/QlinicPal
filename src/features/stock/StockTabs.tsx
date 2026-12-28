import { useEffect, useRef, useState } from "react";
import { NavLink, useLocation } from "react-router";
import { ChevronDown } from "lucide-react";
import { Count } from "@/components/ui/Count";
import { pageCount, useMenuCounts } from "@/features/shell/menu-counts";
import { useClinic } from "@/lib/clinic-context";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { canReadProcurement, canSeeStock, canSetUpStock } from "./helpers";

type Tab = { to: string; label: TranslationKey; end?: boolean };

const tabClass = (active: boolean) =>
  `-mb-px flex min-h-11 shrink-0 items-center gap-1 border-b-2 px-3 text-[15px] ${
    active ? "border-brand font-semibold text-brand-hover" : "border-transparent text-muted hover:text-ink"
  }`;

/** The tabs of Stock the person may open: the three of every day first, the rest under "More" (UX restructure PR 4). */
function stockTabs(p: Set<string> | undefined): { main: Tab[]; more: Tab[] } {
  const adjust = !!p?.has("stock.adjust.request") || !!p?.has("stock.adjust.approve");
  const main: Tab[] = [
    { to: "/stock", label: "stock.tabOnHand", end: true },
    ...(canReadProcurement(p) ? [{ to: "/stock/orders", label: "stock.tabOrders" as const }] : []),
    ...(adjust ? [{ to: "/stock/counts", label: "stock.tabCounts" as const }] : []),
  ];
  const more: Tab[] = [
    ...(canSeeStock(p) ? [{ to: "/stock/alerts", label: "stock.tabAlerts" as const }] : []),
    ...(p?.has("stock.movement.post") ? [{ to: "/stock/move", label: "stock.tabMove" as const }] : []),
    { to: "/stock/movements", label: "stock.tabMovements" },
    ...(adjust ? [{ to: "/stock/adjustments", label: "stock.tabAdjustments" as const }] : []),
    ...(p?.has("stock.read") ? [{ to: "/stock/consumption", label: "stock.tabConsumption" as const }] : []),
    ...(p?.has("stock.read") || p?.has("lab.catalog.manage") || p?.has("procurement.manage")
      ? [{ to: "/stock/reagents", label: "stock.tabReagents" as const }] : []),
    ...(canReadProcurement(p) ? [{ to: "/stock/value", label: "stock.tabValue" as const }] : []),
    ...(canSetUpStock(p) ? [{ to: "/stock/setup", label: "stock.tabSetup" as const }] : []),
  ];
  return { main, more };
}

export function StockTabs() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const { pathname } = useLocation();
  const { main, more } = stockTabs(clinic?.permissions);
  const { counts } = useMenuCounts();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const current = more.find((tab) => pathname === tab.to || pathname.startsWith(`${tab.to}/`));

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", close); };
  }, [open]);

  return (
    <nav aria-label={t("nav.stock")} className="flex w-full flex-wrap items-end gap-1 border-b border-line print:hidden">
      {main.map((tab) => (
        <NavLink key={tab.to} to={tab.to} end={tab.end} className={({ isActive }) => tabClass(isActive)}>
          {t(tab.label)}<Count n={pageCount(counts, tab.to)} />
        </NavLink>
      ))}
      {more.length > 0 && (
        <div ref={box} className="relative">
          {/* The page you are on, when it is one of the others, is named on the button. */}
          <button type="button" aria-expanded={open} aria-haspopup="true" onClick={() => setOpen(!open)} className={tabClass(!!current)}>
            {current ? `${t("stock.tabMore")} · ${t(current.label)}` : t("stock.tabMore")}
            <Count n={more.reduce((sum, tab) => sum + pageCount(counts, tab.to), 0)} />
            <ChevronDown aria-hidden className="size-4" />
          </button>
          {open && (
            <ul className="absolute left-0 z-20 mt-1 flex min-w-56 flex-col rounded-card border-2 border-ink bg-surface p-1.5 shadow-lg">
              {more.map((tab) => (
                <li key={tab.to}>
                  <NavLink to={tab.to} onClick={() => setOpen(false)}
                    className={({ isActive }) => `flex min-h-11 items-center rounded-[10px] px-3 text-[15px] ${
                      isActive ? "bg-brand-soft font-semibold text-brand-hover" : "text-ink hover:bg-canvas"}`}>
                    {t(tab.label)}<Count n={pageCount(counts, tab.to)} className="ml-auto pl-3" />
                  </NavLink>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </nav>
  );
}
