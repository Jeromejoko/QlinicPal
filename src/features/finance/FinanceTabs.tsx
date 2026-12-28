import { Link, NavLink, useLocation } from "react-router";
import { Count } from "@/components/ui/Count";
import { pageCount, useMenuCounts } from "@/features/shell/menu-counts";
import { useClinic } from "@/lib/clinic-context";
import { useI18n } from "@/lib/i18n/context";
import { financeSections } from "./sections";

const tabClass = ({ isActive }: { isActive: boolean }) =>
  `-mb-px flex min-h-11 shrink-0 items-center gap-1.5 border-b-2 px-3 text-[15px] ${
    isActive ? "border-brand font-semibold text-brand-hover" : "border-transparent text-muted hover:text-ink"
  }`;
const subClass = ({ isActive }: { isActive: boolean }) =>
  `flex min-h-10 shrink-0 items-center gap-1.5 rounded-lg px-4 text-[15px] font-semibold ${
    isActive ? "bg-brand-soft text-brand-hover" : "text-muted hover:bg-canvas"
  }`;

/**
 * Finance in four parts (UX restructure PR 2): Cashier · Invoices & balances · Expenses & bills · Revenue.
 * A part is shown when the person may open at least one of its pages; a part with several pages shows them as a
 * second row. The server still checks every action.
 */
export function FinanceTabs() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const { pathname } = useLocation();
  const { counts } = useMenuCounts();
  const sections = financeSections(clinic?.permissions);
  const current = sections.find((s) => s.prefixes.some((p) => pathname === p || pathname.startsWith(`${p}/`)));
  return (
    <div className="flex w-full flex-col gap-3 print:hidden">
      <nav aria-label={t("nav.finance")} className="flex gap-1 overflow-x-auto border-b border-line">
        {sections.map((s) => (
          <NavLink key={s.key} to={s.pages[0]?.to ?? "/finance"} className={() => tabClass({ isActive: s === current })}
            aria-current={s === current ? "page" : undefined}>
            {t(s.label)}<Count n={s.pages.reduce((sum, p) => sum + pageCount(counts, p.to), 0)} />
          </NavLink>
        ))}
      </nav>
      {current && (current.pages.length > 1 || current.key === "invoices") && (
        <div className="flex flex-wrap items-center gap-2">
          {current.pages.length > 1 && (
            <nav aria-label={t(current.label)} className="flex flex-wrap gap-2">
              {current.pages.map((p) => <NavLink key={p.to} to={p.to} end className={subClass}>
                {t(p.label)}<Count n={pageCount(counts, p.to)} />
              </NavLink>)}
            </nav>
          )}
          {/* The price list moved to Settings; cashiers still reach it from here. */}
          {current.key === "invoices" && (
            <Link to="/settings/services" className="ml-auto inline-flex min-h-10 items-center text-sm font-semibold text-brand hover:underline">
              {t("finance.priceList")}
            </Link>
          )}
        </div>
      )}
    </div>
  );
}
