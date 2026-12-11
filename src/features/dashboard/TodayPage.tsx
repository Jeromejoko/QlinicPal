import { useEffect, useState } from "react";
import { Link } from "react-router";
import { ChevronDown } from "lucide-react";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { SelectField } from "@/components/ui/Field";
import { buttonClass, cardClass } from "@/components/ui/styles";
import { bookUrl } from "@/features/appointments/api";
import { listBillingVisits, type DeskVisit } from "@/features/billing/billing-api";
import { useMoney } from "@/features/billing/format";
import { canReadClinical, listChronicDue } from "@/features/clinical/api";
import { canViewBilling } from "@/features/finance/access";
import { financeStatement } from "@/features/finance/payables-api";
import { listLabWorklist, type WorklistOrder } from "@/features/lab/orders-api";
import { patientName } from "@/features/patients/format";
import { listQueue, loadSites, type QueueEntry, type Site } from "@/features/visits/api";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import type { CurrencyCode } from "@/lib/money";
import { SetupChecklist } from "./SetupChecklist";
import { APPROVAL_KINDS, loadDashboard, type ApprovalKind, type DashboardSummary } from "./api";
import { todayRole, type TodayRole } from "./role";

const dayIn = (timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());

const APPROVAL_LINKS: Record<ApprovalKind, string> = {
  billing: "/finance/invoices?view=approvals", expenses: "/finance/expenses", supplier_bills: "/finance/suppliers",
  stock_adjustments: "/stock/adjustments", stock_counts: "/stock/counts", cash_sessions: "/finance/sessions",
};

type Action = { label: TranslationKey; to: string; allowed: boolean };
type Tile = { label: string; value: string; to: string; alert?: boolean };
type Row = { key: string; to: string; title: string; detail: string; urgent: boolean };
type Raw = { kind: "queue"; items: QueueEntry[] } | { kind: "lab"; items: WorklistOrder[] } | { kind: "billing"; items: DeskVisit[] }
  | { kind: "none" };
const LIST_SIZE = 8;

/**
 * Today (UX restructure PR 6), where people land: three actions for their role, at most four numbers, their live list,
 * and "Needs your decision", shown only when something waits and closed until opened. The server returns only what
 * the person may see; every number and row links to its page.
 */
export function TodayPage() {
  const { t, locale } = useI18n();
  const { clinic } = useClinic();
  const money = useMoney();
  const p = clinic?.permissions;
  const organizationId = clinic?.organizationId;
  const role = todayRole(p);
  const [sites, setSites] = useState<Site[]>([]);
  const [siteId, setSiteId] = useState("");
  const [data, setData] = useState<DashboardSummary | null>(null);
  const [chronicDue, setChronicDue] = useState<number | null>(null);
  const [received, setReceived] = useState<{ minor: number; currency: CurrencyCode } | null>(null);
  const [raw, setRaw] = useState<Raw | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  // The lists need one site: the chosen one, else the first.
  const listSite = siteId || sites[0]?.id || "";

  useEffect(() => {
    if (organizationId) loadSites(organizationId).then(setSites, () => setSites([]));
  }, [organizationId]);

  useEffect(() => {
    if (!organizationId) return;
    let live = true;
    loadDashboard(organizationId, siteId || null).then((r) => { if (live) { setData(r); setError(null); } },
      (caught: unknown) => live && setError(errorMessageKey(caught)));
    if (role === "manager" && p?.has("finance.reports.read")) {
      const zone = sites.find((s) => s.id === siteId)?.timezone ?? sites[0]?.timezone;
      if (zone) {
        const today = dayIn(zone);
        financeStatement(organizationId, siteId || null, today, today)
          .then((s) => live && setReceived({ minor: s.receivedMinor, currency: s.currency }), () => live && setReceived(null));
      }
    }
    return () => { live = false; };
  }, [organizationId, siteId, sites, role, p]);

  // Decision 2: doctors see how many chronic patients are due (overdue or today). Audited with the count only.
  useEffect(() => {
    if (!organizationId || !listSite || role !== "doctor" || !canReadClinical(p)) return;
    let live = true;
    listChronicDue(organizationId, listSite, 0).then((r) => live && setChronicDue(r.length), () => live && setChronicDue(null));
    return () => { live = false; };
  }, [organizationId, listSite, role, p]);

  // The list's raw rows; they are turned into text while rendering, so the request runs only when the site or role changes.
  useEffect(() => {
    if (!organizationId || !listSite) return;
    let live = true;
    const done = (r: Raw) => { if (live) setRaw(r); };
    const fail = (caught: unknown) => { if (live) setError(errorMessageKey(caught)); };
    if ((role === "reception" || role === "doctor") && (p?.has("queue.manage") || p?.has("visit.assign"))) {
      listQueue(organizationId, listSite).then((items) => done({ kind: "queue", items }), fail);
    } else if (role === "lab" && p?.has("lab.worklist.read")) {
      listLabWorklist(organizationId, listSite).then((w) => done({ kind: "lab", items: w.orders }), fail);
    } else if (role === "cashier" && canViewBilling(p)) {
      listBillingVisits(organizationId, listSite).then((items) => done({ kind: "billing", items }), fail);
    } else {
      done({ kind: "none" });
    }
    return () => { live = false; };
  }, [organizationId, listSite, role, p]);

  const time = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { timeStyle: "short" });
  const rows: Row[] | null = !raw ? null
    : raw.kind === "queue" ? raw.items
      .filter((v) => v.status === "checked_in" || v.status === "in_care")
      .filter((v) => role !== "doctor" || v.waitingFor === "doctor" || v.status === "in_care")
      .map((v) => ({ key: v.id, to: "/visits", urgent: v.priority === "urgent", title: `${v.ticketNumber} · ${patientName(v.patient)}`,
        detail: `${t(v.status === "in_care" ? "queue.inCare" : v.waitingFor === "doctor" ? "queue.waitingDoctor" : "queue.waitingNurse")} · ${time.format(new Date(v.checkedInAt))}` }))
    : raw.kind === "lab" ? raw.items.map((o) => ({ key: o.id, to: `/lab/orders/${o.id}`, urgent: o.urgent,
      title: `${o.orderNumber} · ${patientName(o)}`, detail: t("today.tests", { n: o.items.length }) }))
    : raw.kind === "billing" ? raw.items.filter((x) => x.billingState !== "paid").map((x) => ({ key: x.visitId,
      to: `/finance/invoices/visits/${x.visitId}`, urgent: x.priority === "urgent", title: `${x.ticketNumber} · ${patientName(x.patient)}`,
      detail: `${t(`billingState.${x.billingState}`)}${x.dueMinor > 0 ? ` · ${money(x.dueMinor, x.currency)}` : ""}` }))
    : [];

  const has = (k: string) => !!p?.has(k);
  const actions = ACTIONS(role, has).filter((a) => a.allowed).slice(0, 3);
  const tiles = data ? numbers(role, data, t, chronicDue, received ? money(received.minor, received.currency) : null, has) : [];
  const approvals = data ? APPROVAL_KINDS.filter((k) => (data.approvals[k] ?? 0) > 0) : [];
  const waiting = approvals.reduce((a, k) => a + (data?.approvals[k] ?? 0), 0);
  const list = LIST[role];

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[26px] font-bold">{t("nav.today")}</h1>
          <p className="text-muted">{t("today.intro")}</p>
        </div>
        {sites.length > 1 && (
          <div className="w-60">
            <SelectField label={t("checkin.site")} value={siteId} onChange={(e) => { setSiteId(e.target.value); setRaw(null); }}>
              <option value="">{t("dash.allSites")}</option>
              {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </SelectField>
          </div>
        )}
      </div>

      {actions.length > 0 && (
        <div className="flex flex-wrap gap-2" role="group" aria-label={t("today.actions")}>
          {actions.map((a, i) => (
            <Link key={a.to} to={a.to} className={buttonClass(i === 0 ? "primary" : "secondary")}>{t(a.label)}</Link>
          ))}
        </div>
      )}

      {clinic?.permissions.has("clinic.settings.manage") && organizationId && <SetupChecklist organizationId={organizationId} />}
      {error && <Alert>{t(error)}</Alert>}

      {tiles.length > 0 && (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-testid="today-numbers" aria-label={t("today.numbers")}>
          {tiles.map((tile) => (
            <li key={tile.label}>
              <Link to={tile.to} className="flex h-full flex-col rounded-card border-2 border-ink bg-surface p-4 hover:border-brand">
                <span className="text-sm text-muted">{tile.label}</span>
                <span className={`mt-auto pt-1 text-2xl font-semibold ${tile.alert ? "text-danger" : ""}`}>{tile.value}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}

      {list && rows && (
        <section className={`${cardClass} flex flex-col gap-2 p-5`} aria-label={t(list.title)}>
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-lg font-bold">{t(list.title)}</h2>
            <Link to={list.all} className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:underline">{t("today.seeAll")}</Link>
          </div>
          {rows.length === 0 ? <p className="text-muted">{t(list.empty)}</p> : (
            <ul className="divide-y divide-line-soft" data-testid="today-list">
              {rows.slice(0, LIST_SIZE).map((r) => (
                <li key={r.key}>
                  <Link to={r.to} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 py-2 hover:text-brand-hover">
                    <span className="font-semibold">{r.title}</span>
                    {r.urgent && <Badge tone="danger">{t("queue.urgent")}</Badge>}
                    <span className="text-sm text-muted">{r.detail}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {rows.length > LIST_SIZE && <p className="text-sm text-muted">{t("today.more", { n: rows.length - LIST_SIZE })}</p>}
        </section>
      )}

      {data && approvals.length > 0 && (
        // Shown only when something waits; closed until opened, so the day's work comes first.
        <details className={`${cardClass} group p-5`} data-testid="today-decisions">
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 text-lg font-bold">
            <span>{t("today.decisions")} <Badge tone="danger">{waiting}</Badge></span>
            <ChevronDown aria-hidden className="size-5 transition-transform group-open:rotate-180" />
          </summary>
          <ul className="mt-2 divide-y divide-line-soft">
            {approvals.map((k) => (
              <li key={k}>
                <Link to={APPROVAL_LINKS[k]} className="flex min-h-11 items-center justify-between gap-3 py-2 hover:text-brand-hover">
                  <span>{t(`dash.approval.${k}`)}</span>
                  <span className="font-semibold text-danger">{data.approvals[k]}</span>
                </Link>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/** The three actions of each role, in order; those the person may not use are left out. */
function ACTIONS(role: TodayRole, has: (k: string) => boolean): Action[] {
  switch (role) {
    case "reception": return [
      { label: "today.action.checkIn", to: "/visits", allowed: has("visit.checkin") },
      { label: "patients.register", to: "/patients/new", allowed: has("patient.create") },
      { label: "book.button", to: bookUrl(), allowed: has("appointment.manage") },
    ];
    case "doctor": return [
      { label: "today.action.queue", to: "/visits", allowed: has("queue.manage") || has("visit.assign") },
      { label: "today.action.patients", to: "/patients", allowed: has("patient.read") },
      { label: "nav.chronic", to: "/patients/chronic", allowed: has("clinical.read") && has("clinical.write") },
    ];
    case "lab": return [
      { label: "today.action.worklist", to: "/lab", allowed: has("lab.worklist.read") },
      { label: "lab.tabTests", to: "/settings/lab-tests", allowed: true },
      { label: "stock.tabReagents", to: "/stock/reagents", allowed: has("stock.read") || has("lab.catalog.manage") },
    ];
    case "cashier": return [
      { label: "today.action.register", to: "/finance/cash", allowed: has("cash_session.open") },
      { label: "finance.tabInvoices", to: "/finance/invoices", allowed: true },
      { label: "today.action.expense", to: "/finance/expenses", allowed: has("expense.create") },
    ];
    case "stock": return [
      { label: "stock.tabMove", to: "/stock/move", allowed: has("stock.movement.post") },
      { label: "nav.pharmacy", to: "/pharmacy", allowed: has("stock.read") || has("stock.movement.post") },
      { label: "stock.tabOrders", to: "/stock/orders", allowed: has("procurement.manage") },
    ];
    case "manager": return [
      { label: "finance.tabRevenue", to: "/finance/reports", allowed: has("finance.reports.read") || has("data.export") },
      { label: "nav.reports", to: "/reports", allowed: has("reports.operational.read") || has("finance.reports.read") },
      { label: "nav.staff", to: "/staff", allowed: true },
    ];
    default: return [];
  }
}

/** At most four numbers per role, each linking to where the work is. */
function numbers(role: TodayRole, d: DashboardSummary, t: ReturnType<typeof useI18n>["t"], chronicDue: number | null,
  receivedToday: string | null, has: (k: string) => boolean): Tile[] {
  const c = String;
  const out: Tile[] = [];
  if (role === "reception" && d.reception) {
    const r = d.reception;
    out.push({ label: t("dash.waitingTriage"), value: c(r.waitingTriage), to: "/visits" },
      { label: t("dash.waitingDoctor"), value: c(r.waitingDoctor), to: "/visits" },
      { label: t("dash.urgentWaiting"), value: c(r.urgentWaiting), to: "/visits", alert: r.urgentWaiting > 0 },
      { label: t("dash.apptToCome"), value: c(r.appointments.toCome), to: "/appointments" });
  } else if (role === "doctor" && d.clinical) {
    const k = d.clinical;
    out.push({ label: t("dash.waitingDoctor"), value: c(k.waitingDoctor), to: "/visits" },
      { label: t("dash.myUnsignedNotes"), value: c(k.myUnsignedNotes), to: "/visits", alert: k.myUnsignedNotes > 0 },
      { label: t("dash.myLabReady"), value: c(k.myLabReady), to: "/visits" });
    if (chronicDue !== null) out.push({ label: t("dash.chronicDue"), value: c(chronicDue), to: "/patients/chronic", alert: chronicDue > 0 });
  } else if (role === "lab" && d.lab) {
    const l = d.lab;
    out.push({ label: t("dash.waitingSample"), value: c(l.waitingSample), to: "/lab" },
      { label: t("dash.waitingResult"), value: c(l.waitingResult), to: "/lab" },
      { label: t("dash.waitingValidation"), value: c(l.waitingValidation), to: "/lab" },
      { label: t("dash.urgentOpen"), value: c(l.urgentOpen), to: "/lab", alert: l.urgentOpen > 0 });
  } else if (role === "manager" && d.management) {
    const m = d.management;
    out.push({ label: t("dash.visitsToday"), value: c(m.visitsToday), to: "/visits" },
      { label: t("dash.patientsToday"), value: c(m.patientsToday), to: "/patients" });
    if (receivedToday !== null) out.push({ label: t("dash.receivedToday"), value: receivedToday, to: "/finance/reports" });
    else out.push({ label: t("dash.labTestsToday"), value: c(m.labTestsToday), to: has("lab.worklist.read") ? "/lab" : "/reports" });
    if (m.stock) out.push({ label: t("dash.lowStock"), value: c(m.stock.low), to: "/stock/alerts", alert: m.stock.low > 0 });
    else out.push({ label: t("dash.noShowsMonth"), value: c(m.noShowsMonth), to: "/appointments" });
  } else if (role === "stock" && d.management?.stock) {
    const s = d.management.stock;
    out.push({ label: t("dash.lowStock"), value: c(s.low), to: "/stock/alerts", alert: s.low > 0 },
      { label: t("dash.expiring"), value: c(s.expiring), to: "/stock/alerts", alert: s.expiring > 0 });
  }
  return out.slice(0, 4);
}

const LIST: Record<TodayRole, { title: TranslationKey; empty: TranslationKey; all: string } | null> = {
  reception: { title: "today.list.queue", empty: "today.list.queueEmpty", all: "/visits" },
  doctor: { title: "today.list.doctor", empty: "today.list.queueEmpty", all: "/visits" },
  lab: { title: "today.list.lab", empty: "today.list.labEmpty", all: "/lab" },
  cashier: { title: "today.list.billing", empty: "today.list.billingEmpty", all: "/finance/invoices" },
  stock: null,
  manager: null,
  member: null,
};
