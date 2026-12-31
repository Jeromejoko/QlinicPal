import { addDays, bookUrl, listCalendarRange, siteDate, type CalendarRange } from "@/features/appointments/api";
import { daysBetween } from "@/features/board/calm-list";
import { isCritical } from "@/features/board/stages";
import type { CashSession } from "@/features/finance/cash-api";
import type { Bill } from "@/features/finance/payables-api";
import type { WorklistOrder } from "@/features/lab/orders-api";
import type { LabNotice } from "@/features/messages/notices-api";
import { patientName, titleCaseName } from "@/features/patients/format";
import type { LowStock } from "@/features/stock/purchasing-api";
import { visitsOfDay } from "@/features/today/day";
import type { MyDay } from "@/features/today/my-day";
import type { VisitCard } from "@/features/visits/board";
import { listFollowUps, type FollowUpToBook } from "@/features/visits/closure";
import type { CurrencyCode } from "@/lib/money";
import type { HomeReader } from "./reader";

export type FollowUpKind = "missed" | "to_book" | "note" | "lab_result" | "urgent" | "lab_waiting" | "reorder" | "register" | "bill" | "cash" | "approvals";

/** One thing to follow up: what is wrong, since when, and the page that fixes it. */
export interface HomeItem {
  key: string; kind: FollowUpKind; name: string;
  /** Since when, or due when: the clinic's day (null: no day). */
  day: string | null;
  daysLate: number;
  to: string;
  /** The exact time, for what is counted in hours. */
  at?: string;
  /** Before everything else: a critical result, an urgent patient. */
  first?: boolean;
  /** Said in red. */
  alert?: "critical" | "abnormal" | "urgent" | "out";
  /** More about it: the tests asked for, the site. */
  detail?: string;
  amount?: { minor: number; currency: CurrencyCode };
  stock?: { usable: number; min: number; unit: string };
  count?: number;
}

/** Home shows this many; "See all" opens the rest. */
export const HOME_ROWS = 5;
/** A missed appointment is shown for this many days. */
export const MISSED_DAYS = 7;
/** How far ahead a new appointment is looked for (the server gives at most 42 days at once). */
export const AHEAD_DAYS = 35;
/** A supplier's bill is shown from this many days before it is due. */
export const BILL_DAYS = 7;
/** How far back cash differences nobody checked are looked for. */
export const CASH_DAYS = 30;

/**
 * Appointments missed in the last days, unless the patient came back or has a new appointment since, or the same visit is in the
 * doctors' follow-ups (a missed follow-up goes back there to be booked again).
 */
export function missedItems(range: Pick<CalendarRange, "appointments" | "walkIns">, followUps: readonly FollowUpToBook[], timeZone: string, today: string): HomeItem[] {
  const again = new Set(followUps.map((f) => f.appointmentId));
  // One line for each patient: their last missed appointment.
  const last = new Map(range.appointments.filter((a) => a.status === "no_show").map((a) => [a.patientId, a]));
  return [...last.values()].filter((a) => !again.has(a.id)
    && !range.appointments.some((b) => b.patientId === a.patientId && b.startsAt > a.startsAt && (b.status === "booked" || b.status === "checked_in"))
    && !range.walkIns.some((w) => w.patient.patientNumber === a.patient.patientNumber && w.checkedInAt > a.startsAt))
    .map((a) => {
      const day = siteDate(a.startsAt, timeZone);
      return { key: `missed-${a.id}`, kind: "missed" as const, name: titleCaseName(a.patient), day, daysLate: daysBetween(day, today),
        to: bookUrl({ id: a.patientId, name: patientName(a.patient), patientNumber: a.patient.patientNumber }) };
    });
}

/** Follow-ups still to book. One due today is not here: that patient is in Expected already. */
export const toBookItems = (followUps: readonly FollowUpToBook[], today: string): HomeItem[] => followUps.filter((f) => f.dueOn !== today).map((f) => {
  // "To schedule": the doctor gave no day.
  const day = (f.dueOn as string | null) ?? null;
  return { key: `to_book-${f.id}`, kind: "to_book" as const, name: titleCaseName(f.patient), day,
    daysLate: day ? Math.max(0, daysBetween(day, today)) : 0, to: "/appointments?view=followups" };
});

const whole = (minor: number, currency: CurrencyCode) => ({ minor, currency });

/** My notes still to sign, once the patient has gone. */
export const noteItems = (notes: MyDay["notes"], today: string): HomeItem[] => notes.map((n) => ({ key: `note-${n.noteId}`, kind: "note",
  name: titleCaseName({ familyName: n.familyName ?? "", givenNames: n.givenNames ?? "" }), day: n.day, daysLate: daysBetween(n.day, today), to: `/visits/${n.visitId}/notes` }));

/** Results I asked for and have not seen yet. */
export const resultItems = (lab: readonly LabNotice[], timeZone: string): HomeItem[] => lab.filter((n) => n.isNew).map((n) => ({ key: `lab-${n.orderId}`,
  kind: "lab_result", name: n.patientName ?? n.orderNumber, day: siteDate(n.at, timeZone), daysLate: 0, at: n.at, to: `/lab/orders/${n.orderId}/report`,
  ...(n.flag ? { alert: n.flag } : {}), first: n.flag === "critical" }));

/** Urgent patients who still wait. */
export const urgentItems = (visits: readonly VisitCard[], timeZone: string): HomeItem[] => visits.filter((v) => v.stage === "waiting" && v.priority === "urgent")
  .map((v) => ({ key: `urgent-${v.id}`, kind: "urgent", name: titleCaseName(v.patient), day: siteDate(v.checkedInAt, timeZone), daysLate: 0, at: v.checkedInAt,
    alert: "urgent", first: true, to: `/today/tickets/${v.id}` }));

/** Requests on the board without a result, in the order of the board: critical, urgent, then the oldest. */
export const labWaitingItems = (orders: readonly WorklistOrder[], timeZone: string): HomeItem[] => orders.map((o) => ({ key: `order-${o.id}`, kind: "lab_waiting",
  name: titleCaseName(o), day: siteDate(o.createdAt, timeZone), daysLate: 0, at: o.createdAt, to: `/lab/orders/${o.id}`,
  detail: o.items.filter((i) => i.status !== "cancelled").map((i) => i.testName).join(", "),
  ...(isCritical(o) ? { alert: "critical", first: true } : o.urgent ? { alert: "urgent", first: true } : {}) }));

/** At or under the minimum, with nothing on its way. */
export const reorderItems = (low: readonly LowStock[], to: string, severalSites: boolean): HomeItem[] => low.filter((x) => x.onOrder <= 0).map((x) => ({
  key: `stock-${x.itemId}-${x.facilityId}`, kind: "reorder", name: x.itemName, day: null, daysLate: 0, to, stock: { usable: x.usable, min: x.minLevel, unit: x.unit },
  ...(x.usable <= 0 ? { alert: "out" } : {}), ...(severalSites ? { detail: x.siteName } : {}) }));

/** A cash register opened on an earlier day and never closed. */
export const registerItems = (open: readonly CashSession[], today: string, to: (s: CashSession) => string): HomeItem[] =>
  open.map((s) => ({ s, day: siteDate(s.openedAt, s.timezone) })).filter(({ day }) => day < today)
    .map(({ s, day }) => ({ key: `register-${s.id}`, kind: "register", name: s.mine ? "" : s.cashierName, day, daysLate: daysBetween(day, today), to: to(s) }));

/** Approved supplier bills that are late or due within a week. */
export const billItems = (bills: readonly Bill[], today: string): HomeItem[] =>
  bills.filter((b) => (b.status === "approved" || b.status === "partially_paid") && b.dueDate <= addDays(today, BILL_DAYS))
    .map((b) => ({ key: `bill-${b.id}`, kind: "bill", name: b.supplierName, day: b.dueDate, daysLate: Math.max(0, daysBetween(b.dueDate, today)),
      amount: whole(b.dueMinor, b.currency), to: `/finance/suppliers?site=${b.facilityId}` }));

/** Closed registers whose count did not match, not checked yet. */
export const cashItems = (sessions: readonly CashSession[]): HomeItem[] => sessions.filter((s) => s.status === "closed" && !!s.differenceMinor).map((s) => ({
  key: `cash-${s.id}`, kind: "cash", name: s.cashierName, day: siteDate(s.closedAt ?? s.openedAt, s.timezone), daysLate: 0,
  amount: whole(s.differenceMinor!, s.currency), to: `/finance/sessions/${s.id}` }));

const time = (i: HomeItem) => i.at ?? i.day ?? "";
/** What cannot wait, then the oldest; what has no day comes last, and there what has run out comes first. */
export const mostUrgentFirst = (items: readonly HomeItem[]): HomeItem[] =>
  [...items].sort((a, b) => Number(!!b.first) - Number(!!a.first) || Number(b.first && b.alert === "critical") - Number(a.first && a.alert === "critical")
    || Number(!a.day) - Number(!b.day) || (a.day ?? "").localeCompare(b.day ?? "") || time(a).localeCompare(time(b))
    || Number(b.alert === "out") - Number(a.alert === "out") || a.name.localeCompare(b.name));

type Has = (permission: string) => boolean;
interface FollowUpList { show: (has: Has) => boolean; /** Null: this database cannot say yet. */ read: (r: HomeReader) => Promise<HomeItem[] | null> }
const appointments = (has: Has) => has("appointment.manage") || has("visit.assign");
const toBook = (r: HomeReader) => listFollowUps(r.organizationId, r.siteId);

/** How each list is read. Hidden from who may not see it; the server checks again. */
export const FOLLOW_UPS: Record<FollowUpKind, FollowUpList> = {
  missed: { show: appointments, read: async (r) => {
    const [followUps, range] = await Promise.all([toBook(r),
      listCalendarRange(r.organizationId, r.siteId, addDays(r.today, -MISSED_DAYS), addDays(r.today, AHEAD_DAYS), null)]);
    return missedItems(range, followUps, r.timeZone, r.today);
  } },
  to_book: { show: appointments, read: (r) => toBook(r).then((list) => toBookItems(list, r.today)) },
  note: { show: (has) => has("clinical.write"), read: (r) => r.myDay().then((d) => d && noteItems(d.notes, r.today)) },
  lab_result: { show: (has) => has("lab.result.read"), read: (r) => r.notices().then((n) => resultItems(n?.lab ?? [], r.timeZone)) },
  urgent: { show: () => true, read: (r) => r.day().then((d) => urgentItems(visitsOfDay(d.board), r.timeZone)) },
  lab_waiting: { show: (has) => has("lab.worklist.read"),
    read: async (r) => labWaitingItems((await Promise.all([r.labList("requested"), r.labList("in_lab")])).flat(), r.timeZone) },
  reorder: { show: () => true, read: (r) => r.alerts().then((a) =>
    reorderItems(a.low, r.has("procurement.manage") ? "/stock/orders" : "/stock/alerts?show=low", r.severalSites)) },
  register: { show: (has) => has("cash_session.open"), read: (r) => r.register().then((s) => registerItems(s ? [s] : [], r.today, () => "/finance/cash")) },
  bill: { show: (has) => has("expense.create"), read: (r) => r.bills().then((b) => billItems(b, r.today)) },
  cash: { show: (has) => has("cash_session.reconcile"), read: (r) => r.discrepancies(addDays(r.today, -CASH_DAYS)).then((d) =>
    [...cashItems(d.differences), ...registerItems(d.leftOpen, r.today, (s) => (s.mine ? "/finance/cash" : `/finance/sessions/${s.id}`))]) },
  approvals: { show: () => true, read: (r) => r.approvals().then((n) => (n > 0 ? [{ key: "approvals", kind: "approvals", name: "", day: null, daysLate: 0, count: n,
    to: "/finance/invoices?view=approvals" } satisfies HomeItem] : [])) },
};

/** All the lists together, or an error: half a list would read as "all caught up". `partial`: the database cannot give one of them yet. */
export async function loadFollowUps(kinds: readonly FollowUpKind[], r: HomeReader): Promise<{ items: HomeItem[]; partial: boolean }> {
  const lists = await Promise.all(kinds.map((k) => FOLLOW_UPS[k].read(r)));
  // The same thing can be in the lists of two roles, such as an owner's own register: once is enough.
  const items = new Map(lists.flatMap((l) => l ?? []).reverse().map((i) => [i.key, i]));
  return { items: mostUrgentFirst([...items.values()]), partial: lists.includes(null) };
}
