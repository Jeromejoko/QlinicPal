import { labFirst, urgentFirst } from "@/features/board/stages";
import { mayArrive, type VisitCard } from "@/features/visits/board";
import { isMine } from "@/features/today/my-day";
import { visitsOfDay } from "@/features/today/day";
import type { TranslationKey } from "@/lib/i18n";
import type { CurrencyCode } from "@/lib/money";
import type { FollowUpKind } from "./follow-ups";
import type { HomeReader } from "./reader";
import type { HomeRole } from "./roles";

type Has = (permission: string) => boolean;
/** A count, or an amount of money. */
export type HomeValue = number | { minor: number; currency: CurrencyCode };

/** A number, how it is read, and the page or filtered list it opens: the same count there. */
interface HomeNumber { label: TranslationKey; /** An amount: its card needs more room. */ money?: true; to: string | ((c: { siteId: string; today: string }) => string); read: (r: HomeReader) => Promise<HomeValue> }

const onToday = (r: HomeReader, stage: VisitCard["stage"]) => r.day().then((d) => visitsOfDay(d.board).filter((v) => v.stage === stage));
const flow = (c: { siteId: string; today: string }) => `/finance/reports?view=cashflow&from=${c.today}&to=${c.today}&site=${c.siteId}`;

export const NUMBERS = {
  // Reception and the clinic's day
  expected: { label: "stage.expected", to: "/today?column=expected", read: (r) => r.dayCounts().then((c) => c.expected) },
  waiting: { label: "stage.waiting", to: "/today?column=waiting", read: (r) => r.dayCounts().then((c) => c.waiting) },
  unpaid: { label: "checkIn.unpaid", to: "/today?column=waiting&owing=unpaid", read: (r) => r.dayCounts().then((c) => c.unpaid) },
  with_doctor: { label: "stage.with_doctor", to: "/today?column=with_doctor", read: (r) => onToday(r, "with_doctor").then((l) => l.length) },
  done: { label: "stage.done", to: "/today?column=done", read: (r) => onToday(r, "done").then((l) => l.length) },
  patients_today: { label: "home.n.patients_today", to: "/today", read: (r) => r.day().then((d) => visitsOfDay(d.board).length) },
  // Doctor
  waiting_for_me: { label: "home.n.waiting_for_me", to: "/today?column=waiting&mine=1",
    read: (r) => onToday(r, "waiting").then((l) => l.filter((v) => isMine(v, r.me, null)).length) },
  to_review: { label: "home.n.to_review", to: "/lab/confirm", read: (r) => r.notices().then((n) => n?.labToConfirm ?? 0) },
  seen: { label: "home.n.seen", to: "/today?column=done&mine=1",
    read: async (r) => { const [list, mine] = await Promise.all([onToday(r, "done"), r.myDay()]); return list.filter((v) => isMine(v, r.me, mine?.seen ?? null)).length; } },
  // Laboratory
  lab_to_do: { label: "home.n.lab_to_do", to: "/lab?column=requested", read: (r) => r.labList("requested").then((l) => l.length) },
  lab_in_progress: { label: "home.n.lab_in_progress", to: "/lab?column=in_lab", read: (r) => r.labList("in_lab").then((l) => l.length) },
  lab_done: { label: "stage.done", to: (c) => `/lab/history?from=${c.today}&to=${c.today}`, read: (r) => r.labDone() },
  // Pharmacy and stock
  to_dispense: { label: "home.n.to_dispense", to: "/pharmacy?column=give", read: (r) => r.toDispense().then((l) => l.length) },
  low_stock: { label: "home.n.low_stock", to: "/stock/alerts?show=low", read: (r) => r.alerts().then((a) => a.low.length) },
  expiring: { label: "home.n.expiring", to: "/stock/alerts?show=expiring", read: (r) => r.alerts().then((a) => a.expiring.length) },
  open_orders: { label: "home.n.open_orders", to: "/stock/orders?show=open", read: (r) => r.openOrders().then((l) => l.length) },
  // Money. The cashier gets counts, never the day's total (07.05).
  to_collect: { label: "home.n.to_collect", to: "/finance/invoices?view=unpaid", read: (r) => r.toCollect().then((l) => l.length) },
  payments: { label: "home.n.payments", to: "/finance/cash", read: (r) => r.payments() },
  my_expenses: { label: "home.n.my_expenses", to: (c) => `/finance/expenses?mine=1&from=${c.today}&to=${c.today}&site=${c.siteId}`,
    read: (r) => r.myExpenses().then((l) => l.length) },
  money_in: { label: "home.n.money_in", money: true, to: flow, read: (r) => r.money().then((m) => ({ minor: m.in, currency: m.currency })) },
  money_out: { label: "home.n.money_out", money: true, to: flow, read: (r) => r.money().then((m) => ({ minor: m.out, currency: m.currency })) },
} satisfies Record<string, HomeNumber>;
export type NumberKey = keyof typeof NUMBERS;
export const isMoney = (key: NumberKey) => "money" in NUMBERS[key];

/** An action opens the page that does it: `next` finds the one patient, request or ticket to start with, else the list (`to`). */
interface HomeAction { label: TranslationKey; to: string; show: (has: Has) => boolean; next?: (r: HomeReader) => Promise<string | null> }
const any = (...keys: string[]) => (has: Has) => keys.some(has);

/** The next patient: urgent, then the longest waiting. Someone still at the lab is not ready. */
const nextPatient = async (r: HomeReader, keep: (v: VisitCard) => boolean) => {
  const list = (await onToday(r, "waiting")).filter((v) => v.labWait !== "at_lab" && v.service === "consultation" && keep(v));
  const first = urgentFirst(list, (v) => v.priority === "urgent", (v) => v.checkedInAt)[0];
  return first ? `/today/tickets/${first.id}` : null;
};

/** Hidden without the permission; the server checks it again. */
export const ACTIONS = {
  check_in: { label: "board.next", to: "/today?arrive=walk-in", show: mayArrive },
  book: { label: "appt.bookFor", to: "/appointments/book", show: any("appointment.manage") },
  consultation: { label: "home.a.consultation", to: "/today?column=waiting&mine=1", show: any("visit.close_clinical"),
    next: async (r) => await nextPatient(r, (v) => v.assigned?.membershipId === r.me) ?? nextPatient(r, (v) => !v.assigned) },
  vitals: { label: "home.a.vitals", to: "/today?column=waiting", show: any("triage.record"), next: (r) => nextPatient(r, (v) => !v.hasVitals) },
  result: { label: "home.a.result", to: "/lab?column=in_lab", show: any("lab.result.enter"),
    next: (r) => r.worklist().then((l) => { const o = labFirst(l.filter((x) => x.boardStage === "enter_result"))[0]; return o ? `/lab/orders/${o.id}` : null; }) },
  dispense: { label: "home.a.dispense", to: "/pharmacy?column=give", show: any("pharmacy.dispense"),
    next: (r) => r.toDispense().then((l) => { const x = urgentFirst(l, (i) => i.urgent, (i) => i.at)[0];
      return x ? (x.kind === "rx" ? `/pharmacy/rx/${x.id}` : `/pharmacy/sales/${x.id}`) : null; }) },
  payment: { label: "stage.paymentAction", to: "/finance/invoices?view=unpaid", show: any("payment.record") },
  expense: { label: "home.a.expense", to: "/finance/expenses/new", show: any("expense.create") },
  receive: { label: "home.a.receive", to: "/stock/move", show: any("stock.movement.post") },
  approvals: { label: "home.a.approvals", to: "/finance/invoices?view=approvals", show: any("discount.approve", "refund.issue", "invoice.void") },
  lab_prices: { label: "home.a.lab_prices", to: "/lab/catalog", show: any("lab.price.manage") },
  import: { label: "home.a.import", to: "/settings/import", show: (has) => has("patient.import_bulk") && has("patient.create") && has("patient.read") },
} satisfies Record<string, HomeAction>;
export type ActionKey = keyof typeof ACTIONS;

export interface HomeSetup {
  /** Three, in order; none for an add-on role. */
  numbers: readonly NumberKey[];
  /** The main one first, then two beside it; the rest are under "More". */
  actions: readonly ActionKey[];
  followUps: readonly FollowUpKind[];
}
const approver: HomeSetup = { numbers: [], actions: ["approvals"], followUps: ["approvals"] };

/** One layout for every role: a role is only a row here. */
export const SETUPS: Record<HomeRole, HomeSetup> = {
  receptionist: { numbers: ["expected", "waiting", "unpaid"], actions: ["check_in", "book"], followUps: ["missed", "to_book"] },
  doctor: { numbers: ["waiting_for_me", "to_review", "seen"], actions: ["consultation"], followUps: ["note", "lab_result"] },
  nurse: { numbers: ["waiting", "with_doctor", "done"], actions: ["vitals"], followUps: ["urgent"] },
  lab_technician: { numbers: ["lab_to_do", "lab_in_progress", "lab_done"], actions: ["result"], followUps: ["lab_waiting"] },
  pharmacist: { numbers: ["to_dispense", "low_stock", "expiring"], actions: ["dispense"], followUps: ["reorder"] },
  inventory_officer: { numbers: ["low_stock", "expiring", "open_orders"], actions: ["receive"], followUps: ["reorder"] },
  cashier: { numbers: ["to_collect", "payments", "my_expenses"], actions: ["payment", "expense"], followUps: ["register", "bill"] },
  owner: { numbers: ["patients_today", "money_in", "money_out"], actions: ["expense"], followUps: ["bill", "cash", "reorder"] },
  clinic_admin: { numbers: ["patients_today", "expected", "low_stock"], actions: ["check_in"], followUps: ["missed", "to_book"] },
  // Roles added to another one. Alone they have one page.
  discount_approver: approver,
  refund_approver: approver,
  lab_payments: { numbers: [], actions: [], followUps: [] },
  lab_prices: { numbers: [], actions: ["lab_prices"], followUps: [] },
  register_import: { numbers: [], actions: ["import"], followUps: [] },
};

const unique = <T,>(list: readonly T[]) => [...new Set(list)];
/** What comes first in each list, then what comes second, and so on. */
const inTurn = <T,>(lists: readonly (readonly T[])[]) =>
  unique(Array.from({ length: Math.max(0, ...lists.map((l) => l.length)) }, (_, i) => lists.flatMap((l) => l.slice(i, i + 1))).flat());

/**
 * One Home for someone with several roles, the main role first. Three numbers still: the main role's first two, then the first new one
 * of the next role. The main action is the main role's; then comes the main action of each other role. Everything to follow up is kept.
 */
export function setupFor(roles: readonly HomeRole[]): HomeSetup | null {
  const setups = roles.map((r) => SETUPS[r]);
  if (setups.length === 0) return null;
  const [lead = [], ...others] = setups.map((s) => s.numbers).filter((n) => n.length > 0);
  const first = lead.slice(0, 2);
  const other = others.flat().find((n) => !lead.includes(n));
  return { numbers: other ? [...first, other] : lead, actions: inTurn(setups.map((s) => s.actions)), followUps: unique(setups.flatMap((s) => s.followUps)) };
}

/** The actions this person may use, split as they are shown. */
export function splitActions(keys: readonly ActionKey[], has: Has) {
  const [main, ...others] = keys.filter((k) => ACTIONS[k].show(has));
  return { main: main ?? null, beside: others.slice(0, 2), more: others.slice(2) };
}
