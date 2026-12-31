import { lazy, Suspense } from "react";
import { Link, Outlet, useLocation } from "react-router";
import { Search } from "lucide-react";
import { ScreenErrorBoundary } from "@/components/ScreenErrorBoundary";
import { BrandMark } from "@/components/ui/BrandMark";
import { Count } from "@/components/ui/Count";
import { NoticeBell } from "@/features/messages/NoticeBell";
import { useLogoUrl } from "@/features/settings/api";
import { useClinic } from "@/lib/clinic-context";
import { useI18n } from "@/lib/i18n/context";
import { useOnline } from "@/lib/use-online";
import { homeFor, linkOf, MENU } from "./menu";
import { useMenuCounts } from "./menu-counts";
import { MenuCountsProvider } from "./MenuCountsProvider";
import { NameMenu } from "./NameMenu";

const under = (pathname: string, path: string) => pathname === path || pathname.startsWith(`${path}/`);

/** UAT-52: the top bar's patient search (TopBarSearch.tsx), downloaded just after the page; meanwhile its empty box. */
const TopBarSearch = lazy(() => import("./TopBarSearch"));
function PatientSearch({ organizationId }: { organizationId: string }) {
  const { t } = useI18n();
  return (
    <Suspense fallback={(
      <div className="relative hidden w-full max-w-sm md:block">
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted" />
        <input type="search" disabled aria-label={t("shell.patientSearch")} placeholder={t("shell.patientSearchPlaceholder")}
          className="min-h-10 w-full rounded-full border border-line bg-canvas pr-4 pl-10 text-sm" />
      </div>
    )}>
      <TopBarSearch organizationId={organizationId} />
    </Suspense>
  );
}

/** The menu: Patients, then Clinic, each with the pages this person may open and what waits for them there. */
function Menu({ pathname }: { pathname: string }) {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const { counts } = useMenuCounts();
  const logoUrl = useLogoUrl(clinic?.logoPath);
  const groups = MENU.map((g) => ({ ...g, items: g.items.filter((i) => i.show(clinic?.permissions, clinic?.roleKeys)) })).filter((g) => g.items.length > 0);
  return (
    <nav
      aria-label={t("app.name")}
      className="flex w-full flex-col gap-1 border-b border-line bg-menu px-4 pt-4 md:sticky md:top-0 md:h-screen md:w-60 md:overflow-y-auto md:border-r md:border-b-0 md:py-5 print:hidden"
    >
      {/* The clinic first: its logo (or the QlinicPal mark) and its name. */}
      <Link to={homeFor(clinic?.permissions, clinic?.roleKeys)} className="flex min-h-11 min-w-0 items-center gap-2.5 px-2 pb-2 md:pb-4">
        {logoUrl ? <img src={logoUrl} alt="" className="size-8 shrink-0 rounded object-contain" />
          : <BrandMark />}
        {/* Long clinic names wrap to two lines; the full name shows on hover. */}
        <span className="line-clamp-2 break-words text-lg leading-tight font-extrabold tracking-tight text-ink" title={clinic?.name}
          data-testid="shell-clinic">{clinic?.name ?? t("app.name")}</span>
      </Link>
      {/* Phone: one swipeable row of every item. Desktop: one column, in two groups. */}
      <div className="-mx-4 flex gap-1 overflow-x-auto px-4 pb-2 md:mx-0 md:flex-col md:gap-6 md:overflow-visible md:px-0 md:pb-0">
        {groups.map((g) => (
          <div key={g.key} role="group" aria-label={t(g.key)} className="flex shrink-0 gap-1 md:flex-col md:gap-0.5">
            <span aria-hidden className="hidden px-3 pb-1.5 text-[13px] text-muted md:block">{t(g.key)}</span>
            {g.items.map((item) => {
              const here = [item.path, ...(item.also ?? [])].some((p) => under(pathname, p));
              return (
                <Link key={item.key} to={linkOf(item, clinic?.permissions)} aria-current={here ? "page" : undefined}
                  className={`flex min-h-11 shrink-0 items-center gap-2.5 rounded-[10px] px-3 text-[15px] font-semibold whitespace-nowrap text-ink md:whitespace-normal ${
                    here ? "bg-menu-selected" : "hover:bg-line-soft"}`}>
                  <item.icon aria-hidden className="size-4 shrink-0" />
                  {t(item.key)}
                  <Count n={item.count?.(counts) ?? 0} className="ml-auto" />
                </Link>
              );
            })}
          </div>
        ))}
      </div>
    </nav>
  );
}

export function AppShell() {
  const { t } = useI18n();
  const { clinic, invitations } = useClinic();
  const online = useOnline();
  const { pathname } = useLocation();
  const canSearch = (clinic?.permissions.has("patient.read") ?? false) && pathname !== "/patients";
  return (
    <MenuCountsProvider pathname={pathname}>
    <div className="flex min-h-screen flex-wrap max-md:content-start">
      <Menu pathname={pathname} />
      <div className="min-w-0 flex-[999_1_560px]">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-surface px-4 py-3 md:px-8 print:hidden">
          <div className="flex min-w-0 flex-1 items-center">{canSearch && clinic && <PatientSearch organizationId={clinic.organizationId} />}</div>
          <div className="flex flex-wrap items-center gap-3">
            <NoticeBell />
            <NameMenu />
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
    </MenuCountsProvider>
  );
}
