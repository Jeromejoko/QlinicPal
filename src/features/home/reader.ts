import { siteDate } from "@/features/appointments/api";
import { listUnpaidInvoices } from "@/features/billing/billing-api";
import { isOlderRequest } from "@/features/board/calm-list";
import { LAB_LISTS, labStageOf, type LabList } from "@/features/board/stages";
import { cashDiscrepancies, getMyCashSession } from "@/features/finance/cash-api";
import { isMyExpenseOf, listExpenses } from "@/features/finance/expenses-api";
import { cashFlow, listBills } from "@/features/finance/payables-api";
import { paymentsToday } from "@/features/finance/trends";
import { listLabHistory, listLabWorklist } from "@/features/lab/orders-api";
import { listMyNotices } from "@/features/messages/notices-api";
import { loadMenuCounts } from "@/features/shell/menu-counts";
import { listPharmacyBoard } from "@/features/stock/pharmacy-board";
import { isOpenOrder, listOrders, loadAlerts } from "@/features/stock/purchasing-api";
import { dayCounts, loadDay } from "@/features/today/day";
import { loadMyDay } from "@/features/today/my-day";

/** Where and for whom Home reads. */
export interface HomeContext {
  organizationId: string; siteId: string; severalSites: boolean; timeZone: string;
  /** The clinic's day, YYYY-MM-DD. */
  today: string; has: (permission: string) => boolean;
  /** This person's membership in the clinic. */
  me: string;
}

/** How soon a batch counts as "expiring soon": what Stock → Alerts shows first. */
export const EXPIRY_DAYS = 90;

/** Each list is asked for at most once per refresh, and only when a number, an action or a follow-up of this person needs it. */
const once = <T,>(load: () => Promise<T>) => {
  let kept: Promise<T> | undefined;
  return () => (kept ??= load());
};

/**
 * What Home may ask. Always the same functions as the page a number opens, so that both say the same. The server checks the person
 * and the site each time.
 */
export function homeReader(c: HomeContext) {
  const { organizationId: org, siteId: site, today } = c;
  const day = once(() => loadDay(org, site, c.has("appointment.manage") || c.has("visit.assign")));
  const worklist = once(() => listLabWorklist(org, site).then((w) =>
    w.orders.filter((o) => !isOlderRequest(o.boardStage, siteDate(o.createdAt, c.timeZone), today))));
  return {
    ...c, day, worklist,
    dayCounts: () => day().then(dayCounts),
    myDay: once(() => loadMyDay(org, site)),
    notices: once(() => listMyNotices(org, site)),
    labList: (list: LabList) => worklist().then((orders) =>
      orders.filter((o) => (LAB_LISTS[list] as readonly string[]).includes(labStageOf(o.boardStage) ?? ""))),
    labDone: once(() => listLabHistory(org, site, { query: "", from: today, to: today, offset: 0 }).then((r) => r.total)),
    toDispense: once(() => listPharmacyBoard(org, site, false, "").then((b) => b.tickets.filter((x) => x.stage === "give"))),
    alerts: once(() => loadAlerts(org, EXPIRY_DAYS)),
    openOrders: once(() => listOrders(org, today, today).then((r) => r.orders.filter((o) => isOpenOrder(o.status)))),
    toCollect: once(() => listUnpaidInvoices(org)),
    payments: once(() => paymentsToday(org, site)),
    myExpenses: once(() => listExpenses(org, site, today, today).then((list) => list.filter((e) => isMyExpenseOf(e, today)))),
    register: once(() => getMyCashSession(org, site).then((r) => r.open)),
    bills: once(() => listBills(org, site, today, today)),
    money: once(() => cashFlow(org, site, today, today).then((f) => ({ currency: f.currency,
      in: f.rows.reduce((n, r) => n + r.inMinor, 0), out: f.rows.reduce((n, r) => n + r.outMinor, 0) }))),
    discrepancies: (from: string) => cashDiscrepancies(org, site, from, today),
    approvals: once(() => loadMenuCounts(org, site).then((m) => m.approvals.billing)),
  };
}
export type HomeReader = ReturnType<typeof homeReader>;

