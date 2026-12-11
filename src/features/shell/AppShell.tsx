import { Suspense, useState, type FormEvent } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router";
import {
  CalendarDays, ChartColumn, FlaskConical, HeartPulse, LayoutDashboard, Package, Pill, Search, Settings, Stethoscope,
  UserCog, Users, Wallet, type LucideIcon,
} from "lucide-react";
import { ScreenErrorBoundary } from "@/components/ScreenErrorBoundary";
import { Button } from "@/components/ui/Button";
import { LanguageSelect } from "@/components/ui/LanguageSelect";
import { settingsHome } from "@/features/finance/access";
import { financeHome } from "@/features/finance/sections";
import { useLogoUrl } from "@/features/settings/api";
import { useAuth } from "@/lib/auth-context";
import { useClinic } from "@/lib/clinic-context";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { useOnline } from "@/lib/use-online";

type Item = {
  key: TranslationKey; path: string; icon: LucideIcon; permissions?: string[];
  /** In place of permissions, for an item whose rule is more than "one of these". */
  show?: (permissions: Set<string> | undefined) => boolean;
};

/**
 * The menu in the order of a patient's journey, in four groups (ADR 0005, from the approved prototype).
 * An item with permissions is shown to people who have at least one of them; a group with nothing to show is hidden.
 * The server still checks every action: hiding a menu item is for clarity, not for security.
 */
const MENU: { key: TranslationKey; items: Item[] }[] = [
  { key: "menu.group.clinical", items: [
    { key: "nav.dashboard", path: "/dashboard", icon: LayoutDashboard },
    { key: "nav.appointments", path: "/appointments", icon: CalendarDays, permissions: ["appointment.manage", "visit.assign"] },
    { key: "menu.visits", path: "/visits", icon: Stethoscope, permissions: ["queue.manage", "visit.assign"] },
    { key: "nav.patients", path: "/patients", icon: Users, permissions: ["patient.read", "patient.create"] },
    { key: "nav.chronic", path: "/chronic", icon: HeartPulse, permissions: ["clinical.write"] },
  ] },
  { key: "menu.group.ancillary", items: [
    // The worklist only; the test catalogue is in Settings and lab revenue in Finance (UX restructure PR 3).
    { key: "nav.lab", path: "/lab", icon: FlaskConical, permissions: ["lab.worklist.read"] },
    // Pharmacy: stock at the pharmacy and "Give out to a patient" (UX restructure PR 4); Stock is the inventory.
    { key: "nav.pharmacy", path: "/pharmacy", icon: Pill, permissions: ["stock.read", "stock.movement.post"] },
    { key: "menu.stock", path: "/stock", icon: Package, permissions: ["stock.read", "stock.movement.post", "procurement.manage"] },
  ] },
  { key: "menu.group.financials", items: [
    // Finance holds Billing, Cashier, Finance and Expenses (UX restructure PR 2): shown when one of its parts is open to the person.
    { key: "menu.finance", path: "/finance", icon: Wallet, show: (p) => financeHome(p) !== null },
  ] },
  { key: "menu.group.management", items: [
    { key: "nav.reports", path: "/reports", icon: ChartColumn, permissions: ["reports.operational.read", "finance.reports.read"] },
    { key: "nav.staff", path: "/staff", icon: UserCog },
    // Billing staff open Settings for the service price list only, the laboratory for its test catalogue.
    { key: "nav.settings", path: "/settings", icon: Settings, show: (p) => settingsHome(p) !== null },
  ] },
];

const linkClass = ({ isActive }: { isActive: boolean }) =>
  `flex min-h-11 shrink-0 items-center gap-2.5 whitespace-nowrap rounded-[10px] px-3 text-[15px] font-semibold md:whitespace-normal ${
    isActive ? "bg-ink text-white" : "text-ink/85 hover:bg-brand-soft"
  }`;

/** Search patients from any screen; opens the patient list with the search filled in. Not shown on that list itself. */
function PatientSearch() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const q = text.trim();
    void navigate(q ? `/patients?q=${encodeURIComponent(q)}` : "/patients");
    setText("");
  };
  return (
    <form role="search" onSubmit={submit} className="relative hidden w-full max-w-sm md:block">
      <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted" />
      <input type="search" value={text} onChange={(e) => setText(e.target.value)} aria-label={t("shell.patientSearch")}
        placeholder={t("shell.patientSearchPlaceholder")}
        className="min-h-10 w-full rounded-full border-2 border-line bg-canvas pr-4 pl-10 text-sm text-ink focus:border-ink focus:outline-2 focus:outline-offset-1 focus:outline-brand" />
    </form>
  );
}

export function AppShell() {
  const { t } = useI18n();
  const { session, signOut } = useAuth();
  const { clinic, invitations } = useClinic();
  const logoUrl = useLogoUrl(clinic?.logoPath);
  const online = useOnline();
  const { pathname } = useLocation();
  const fullName = (session?.user.user_metadata?.full_name as string | undefined) || session?.user.email;
  const allowed = (item: Item) => item.show ? item.show(clinic?.permissions)
    : !item.permissions || item.permissions.some((p) => clinic?.permissions.has(p));
  const groups = MENU.map((g) => ({ ...g, items: g.items.filter(allowed) })).filter((g) => g.items.length > 0);
  const canSearch = (clinic?.permissions.has("patient.read") ?? false) && pathname !== "/patients";
  return (
    <div className="flex min-h-screen flex-wrap">
      <nav
        aria-label={t("app.name")}
        className="flex w-full flex-col gap-1 border-b border-line bg-surface px-4 pt-4 md:sticky md:top-0 md:h-screen md:w-60 md:overflow-y-auto md:border-r-2 md:border-b-0 md:border-ink md:py-5 print:hidden"
      >
        {/* The clinic first: its logo (or the QlinicPal mark) and its name. */}
        <Link to="/dashboard" className="flex min-h-11 min-w-0 items-center gap-2.5 px-2 pb-2 md:pb-4">
          {logoUrl ? <img src={logoUrl} alt="" className="size-8 shrink-0 rounded object-contain" />
            : <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-brand text-base font-bold text-white">Q</span>}
          <span className="truncate text-lg font-extrabold tracking-tight text-ink" data-testid="shell-clinic">{clinic?.name ?? t("app.name")}</span>
        </Link>
        {/* Phone: one swipeable row of every item. Desktop: the groups, one under the other. */}
        <div className="-mx-4 flex gap-1 overflow-x-auto px-4 pb-2 md:mx-0 md:flex-col md:gap-5 md:overflow-visible md:px-0 md:pb-0">
          {groups.map((group) => (
            <div key={group.key} role="group" aria-label={t(group.key)} className="contents md:flex md:flex-col md:gap-0.5">
              <p aria-hidden="true" className="hidden px-3 pb-1 text-xs font-bold tracking-wider text-muted uppercase md:block">{t(group.key)}</p>
              {group.items.map((item) => (
                <NavLink key={item.key} to={item.path} className={linkClass}>
                  <item.icon aria-hidden className="size-4 shrink-0" />
                  {t(item.key)}
                </NavLink>
              ))}
            </div>
          ))}
        </div>
      </nav>
      <div className="min-w-0 flex-[999_1_560px]">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b-2 border-ink bg-surface px-4 py-3 md:px-8 print:hidden">
          <div className="flex min-w-0 flex-1 items-center">{canSearch && <PatientSearch />}</div>
          <div className="flex flex-wrap items-center gap-3">
            <LanguageSelect />
            <Link to="/account" className="text-sm font-semibold text-ink underline-offset-2 hover:underline" title={t("account.title")}>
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
