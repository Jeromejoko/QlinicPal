import { Suspense } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router";
import { ScreenErrorBoundary } from "@/components/ScreenErrorBoundary";
import { Button } from "@/components/ui/Button";
import { LanguageSelect } from "@/components/ui/LanguageSelect";
import { Logo } from "@/components/ui/Logo";
import { useLogoUrl } from "@/features/settings/api";
import { useAuth } from "@/lib/auth-context";
import { useClinic } from "@/lib/clinic-context";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { useOnline } from "@/lib/use-online";

/** Menu in roadmap order. Items without a path are shown greyed out until their epic is built. */
/** An item with permissions is shown to people who have at least one of them. */
const MENU: { key: TranslationKey; path?: string; permissions?: string[] }[] = [
  { key: "nav.dashboard", path: "/dashboard" },
  { key: "nav.patients", path: "/patients", permissions: ["patient.read", "patient.create"] },
  { key: "nav.visits", path: "/visits", permissions: ["queue.manage", "visit.assign"] },
  { key: "nav.chronic", path: "/chronic", permissions: ["clinical.write"] },
  { key: "nav.appointments", path: "/appointments", permissions: ["appointment.manage", "visit.assign"] },
  { key: "nav.billing", path: "/billing", permissions: ["invoice.read", "service.catalog.manage", "price.manage"] },
  { key: "nav.lab", path: "/lab", permissions: ["lab.catalog.manage", "lab.worklist.read", "lab.request"] },
  { key: "nav.finance", path: "/finance", permissions: ["cash_session.open", "cash_session.reconcile", "finance.reports.read", "expense.create", "expense.approve", "data.export"] },
  { key: "nav.stock", path: "/stock", permissions: ["stock.read", "stock.movement.post", "procurement.manage"] },
  { key: "nav.reports", path: "/reports", permissions: ["reports.operational.read", "finance.reports.read"] },
  { key: "nav.staff", path: "/staff" },
  { key: "nav.settings", path: "/settings", permissions: ["clinic.settings.manage"] },
];

export function AppShell() {
  const { t } = useI18n();
  const { session, signOut } = useAuth();
  const { clinic, invitations } = useClinic();
  const logoUrl = useLogoUrl(clinic?.logoPath);
  const online = useOnline();
  const { pathname } = useLocation();
  const fullName = (session?.user.user_metadata?.full_name as string | undefined) || session?.user.email;

  return (
    <div className="flex min-h-screen flex-wrap">
      <nav
        aria-label={t("app.name")}
        className="flex w-full flex-col gap-1 border-b border-line bg-surface px-4 pt-4 md:w-60 md:border-r md:border-b-0 md:py-6 print:hidden"
      >
        <div className="px-2 pb-2 md:pb-5">
          <Logo />
        </div>
        {/* Phone: one swipeable row of the built modules. Desktop: the full menu, unbuilt modules greyed out. */}
        <div className="-mx-4 flex gap-1 overflow-x-auto px-4 pb-2 md:mx-0 md:flex-col md:overflow-visible md:px-0 md:pb-0">
          {MENU.filter((item) => !item.permissions || item.permissions.some((p) => clinic?.permissions.has(p))).map((item) =>
            item.path ? (
              <NavLink
                key={item.key}
                to={item.path}
                className={({ isActive }) =>
                  `flex min-h-11 shrink-0 items-center rounded-lg px-3 text-[15px] ${
                    isActive ? "bg-brand-soft font-semibold text-brand-hover" : "text-ink hover:bg-canvas"
                  }`
                }
              >
                {t(item.key)}
              </NavLink>
            ) : (
              <span
                key={item.key}
                aria-disabled="true"
                className="hidden min-h-11 items-center justify-between rounded-lg px-3 text-[15px] text-muted/70 md:flex"
              >
                {t(item.key)}
                <span className="text-[12px]">{t("common.comingSoon")}</span>
              </span>
            ),
          )}
        </div>
      </nav>
      <div className="min-w-0 flex-[999_1_560px]">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-surface px-4 py-3 md:px-8 print:hidden">
          <div className="flex items-center gap-2.5 text-sm text-muted">
            {logoUrl && <img src={logoUrl} alt="" className="size-8 rounded object-contain" />}
            {clinic?.name}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <LanguageSelect />
            <Link to="/account" className="text-sm font-medium text-ink underline-offset-2 hover:underline" title={t("account.title")}>
              {fullName}
            </Link>
            <Button variant="secondary" size="sm" onClick={() => void signOut()}>
              {t("common.signOut")}
            </Button>
          </div>
        </header>
        {!online && (
          // 10.06: said at once, before anyone fills a form that cannot be sent (docs/runbooks/downtime.md).
          <div role="alert" className="border-b border-danger/30 bg-danger-soft px-4 py-2.5 text-sm font-semibold text-danger md:px-8 print:hidden">
            {t("connection.offline")}
          </div>
        )}
        {invitations.length > 0 && (
          <div role="status" className="flex flex-wrap items-center gap-3 border-b border-brand/20 bg-brand-soft px-4 py-2.5 text-sm text-brand-hover md:px-8">
            {t("invitations.banner", { count: invitations.length })}
            <Link to="/invitations" className="font-semibold underline">{t("invitations.view")}</Link>
          </div>
        )}
        <main className="px-4 py-6 md:px-8 md:py-7 print:p-0">
          {/* The menu stays while a screen is fetched the first time (10.07). */}
          <ScreenErrorBoundary resetKey={pathname}>
            <Suspense fallback={<p role="status" className="text-muted">{t("common.loading")}</p>}>
              <Outlet />
            </Suspense>
          </ScreenErrorBoundary>
        </main>
      </div>
    </div>
  );
}
