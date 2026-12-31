import {
  CalendarDays, ChartColumn, FlaskConical, House, LayoutDashboard, Package, Pill, Settings, Users, Wallet, type LucideIcon,
} from "lucide-react";
import { canSeeAppointments } from "@/features/appointments/access";
import { canChangeSettings, canSeeLabTests, canSeePrices, settingsHome } from "@/features/finance/access";
import { financeHome } from "@/features/finance/sections";
import { homeRole } from "@/features/home/roles";
import { canOpenReportsMenu } from "@/features/reports/access";
import type { TranslationKey } from "@/lib/i18n";
import { financeCount, stockCount, type MenuCounts } from "./menu-counts";

type Permissions = Set<string> | undefined;
type Roles = readonly string[] | undefined;
const any = (...keys: string[]) => (p: Permissions) => keys.some((k) => p?.has(k));

/** Who works with the day's patients: reception, cashier, nurse, doctor, manager. The laboratory and the pharmacy have
 *  their own board and start there (ADR 0015). */
export const canSeeToday = any("queue.manage", "visit.assign", "visit.checkin", "payment.record", "invoice.bill_later", "visit.close_clinical");

export interface MenuItem {
  key: TranslationKey; path: string; icon: LucideIcon; show: (p: Permissions, roles?: Roles) => boolean;
  /** The page it opens, when that depends on the person: straight there, since a second hop could undo a quick click. */
  to?: (p: Permissions) => string | null;
  /** Other addresses that belong to this item. */
  also?: string[];
  /** What waits for the person there. */
  count?: (c: MenuCounts) => number;
}

/**
 * The menu (screen standard, phase 5): two groups. Each person sees only their own pages. The server still checks every
 * action: hiding an item is for clarity, not for security.
 */
export const MENU: { key: TranslationKey; items: MenuItem[] }[] = [
  { key: "menu.group.patients", items: [
    // 09.15: for the roles that have a Home; the others start on their first page below.
    { key: "nav.home", path: "/home", icon: House, show: (_p, roles) => homeRole(roles) !== null },
    { key: "nav.today", path: "/today", icon: LayoutDashboard, show: canSeeToday },
    { key: "nav.appointments", path: "/appointments", icon: CalendarDays, show: canSeeAppointments },
    { key: "nav.patients", path: "/patients", icon: Users, show: any("patient.read", "patient.create") },
    // Lab prices alone opens the catalogue.
    { key: "nav.lab", path: "/lab", icon: FlaskConical, show: any("lab.worklist.read", "lab.price.manage"),
      to: (p) => (p?.has("lab.worklist.read") ? "/lab" : "/lab/catalog") },
    { key: "nav.pharmacy", path: "/pharmacy", icon: Pill, show: any("pharmacy.dispense"), count: (c) => c.toGive },
  ] },
  { key: "menu.group.clinic", items: [
    { key: "menu.stock", path: "/stock", icon: Package, show: any("stock.read", "stock.movement.post", "procurement.manage", "stock.items.medicine"),
      count: stockCount },
    { key: "menu.finance", path: "/finance", icon: Wallet, show: (p) => financeHome(p) !== null, to: financeHome,
      count: financeCount },
    // For the people who run the clinic; others with a report about their own work open /reports by its address.
    { key: "nav.reports", path: "/reports", icon: ChartColumn, show: canOpenReportsMenu },
    { key: "nav.settings", path: "/settings", icon: Settings, show: canChangeSettings, to: settingsHome, also: ["/staff"] },
  ] },
];

export const linkOf = (i: MenuItem, p: Permissions) => i.to?.(p) ?? i.path;

/** Where a person starts: the first item of their menu, Home for the roles that have one. */
export function homeFor(p: Permissions, roles?: Roles): string {
  const first = MENU.flatMap((g) => g.items).find((i) => i.show(p, roles));
  return first ? linkOf(first, p) : "/today";
}

/** The lists a person may only read, under their name (ADR 0015); whoever has Settings finds them there. */
export function readOnlyLists(p: Permissions): { key: TranslationKey; path: string }[] {
  if (!p || canChangeSettings(p)) return [];
  return [
    ...(canSeePrices(p) ? [{ key: "billing.tabServices" as const, path: "/settings/services" }] : []),
    ...(canSeeLabTests(p) ? [{ key: "lab.tabTests" as const, path: "/settings/lab-tests" }] : []),
    { key: "nav.staff" as const, path: "/staff" },
  ];
}
