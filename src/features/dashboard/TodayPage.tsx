import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { Bell } from "lucide-react";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { SelectField } from "@/components/ui/Field";
import { buttonClass, cardClass } from "@/components/ui/styles";
import { bookUrl, canSeeAppointments, getDayCalendar } from "@/features/appointments/api";
import { listBillingVisits } from "@/features/billing/billing-api";
import { useMoney } from "@/features/billing/format";
import { canReadClinical, listChronicDue } from "@/features/clinical/api";
import { canViewBilling } from "@/features/finance/access";
import { listLabWorklist } from "@/features/lab/orders-api";
import { patientName } from "@/features/patients/format";
import { allowedReports, type ReportKind } from "@/features/reports/api";
import { listQueue, loadSites, type Site } from "@/features/visits/api";
import { useAuth } from "@/lib/auth-context";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { SetupChecklist } from "./SetupChecklist";
import { APPROVAL_KINDS, loadDashboard, loadTrends, type ApprovalKind, type DashboardSummary, type Pair, type TodayTrends } from "./api";
import { todayRole, type TodayRole } from "./role";
import { greetingFor, labRequests, recentActivity, todaysPatients, trendOf, type Chip, type LabChip, type Sources } from "./today-model";

/** The local day (YYYY-MM-DD) of a moment at a site. */
const dayOf = (timeZone: string, at: Date = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(at);

const APPROVAL_LINKS: Record<ApprovalKind, string> = {
  billing: "/finance/invoices?view=approvals", expenses: "/finance/expenses", supplier_bills: "/finance/suppliers",
  stock_adjustments: "/stock/adjustments", stock_counts: "/stock/counts", cash_sessions: "/finance/sessions",
};
const CHIP_TONE: Record<Chip | LabChip, "brand" | "success" | "neutral" | "danger"> = {
  expected: "neutral", waiting: "neutral", consult: "brand", lab: "brand", pay: "danger", done: "success",
  toCollect: "neutral", inProgress: "brand", toValidate: "danger",
};
const LIST_SIZE = 8;

/** A number on Today; without `to` it is plain text (the person may not open its page). */
type Card = { label: string; count: number; value?: string; trend: number | null; trendText?: string; to?: string; alert?: boolean };
type BellItem = { label: string; count: number; to: string };
type T = ReturnType<typeof useI18n>["t"];

/**
 * Today (UX restructure PR 6, Today layout): a greeting with the role's one main action, at most four numbers with
 * yesterday's comparison (zeros are left out), today's patients with where each one is, what happened recently, and a
 * bell with what waits for this person. The server returns only what the person may see; every number and row links
 * to its page. The activity is made from the lists already loaded, so nothing new is read for it.
 */
export function TodayPage() {
  const { t, locale } = useI18n();
  const { clinic } = useClinic();
  const { session } = useAuth();
  const money = useMoney();
  const p = clinic?.permissions;
  const organizationId = clinic?.organizationId;
  const role = todayRole(p);
  const [sites, setSites] = useState<Site[]>([]);
  const [siteId, setSiteId] = useState("");
  const [data, setData] = useState<DashboardSummary | null>(null);
  const [trends, setTrends] = useState<TodayTrends>({});
  const [chronicDue, setChronicDue] = useState<number | null>(null);
  const [sources, setSources] = useState<Sources | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  // The lists need one site: the chosen one, else the first.
  const site = sites.find((s) => s.id === siteId) ?? sites[0];
  const listSite = site?.id ?? "";
  const zone = site?.timezone ?? "Africa/Douala";

  useEffect(() => {
    if (organizationId) loadSites(organizationId).then(setSites, () => setSites([]));
  }, [organizationId]);

  useEffect(() => {
    if (!organizationId) return;
    let live = true;
    loadDashboard(organizationId, siteId || null).then((r) => { if (live) { setData(r); setError(null); } },
      (caught: unknown) => live && setError(errorMessageKey(caught)));
    loadTrends(organizationId, siteId || null).then((r) => live && setTrends(r), () => live && setTrends({}));
    return () => { live = false; };
  }, [organizationId, siteId]);

  // Doctors see how many chronic patients are due (overdue or today) in the bell. Audited with the count only.
  useEffect(() => {
    if (!organizationId || !listSite || role !== "doctor" || !canReadClinical(p)) return;
    let live = true;
    listChronicDue(organizationId, listSite, 0).then((r) => live && setChronicDue(r.length), () => live && setChronicDue(null));
    return () => { live = false; };
  }, [organizationId, listSite, role, p]);

  // The lists' raw rows, each only when the person may see it; they are turned into text while rendering.
  useEffect(() => {
    if (!organizationId || !listSite || role === "stock" || role === "member") return;
    let live = true;
    const may = (k: string) => !!p?.has(k);
    const want = <R,>(ok: boolean, load: () => Promise<R>) => (ok ? load() : Promise.resolve(undefined));
    Promise.all([
      want(role !== "lab" && role !== "cashier" && (may("queue.manage") || may("visit.assign")), () => listQueue(organizationId, listSite)),
      want((role === "reception" || role === "nurse" || role === "manager") && canSeeAppointments(p),
        () => getDayCalendar(organizationId, listSite, dayOf(zone)).then((c) => c.appointments)),
      want(may("lab.worklist.read"), () => listLabWorklist(organizationId, listSite).then((w) => w.orders)),
      want(role !== "lab" && role !== "doctor" && role !== "nurse" && canViewBilling(p), () => listBillingVisits(organizationId, listSite)),
    ]).then(([queue, appointments, lab, billing]) => { if (live) setSources({ queue, appointments, lab, billing }); },
      (caught: unknown) => { if (live) setError(errorMessageKey(caught)); });
    return () => { live = false; };
  }, [organizationId, listSite, zone, role, p]);

  const has = (k: string) => !!p?.has(k);
  const intl = locale === "fr" ? "fr-CM" : "en-GB";
  const time = new Intl.DateTimeFormat(intl, { timeStyle: "short", timeZone: zone });
  const hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: zone }).format(new Date()));
  const firstName = ((session?.user.user_metadata?.full_name as string | undefined) ?? "").trim().split(/\s+/)[0] ?? "";
  const greeting = t(`today.greeting.${greetingFor(hour)}`);
  const date = new Intl.DateTimeFormat(intl, { dateStyle: "full", timeZone: zone }).format(new Date());
  const siteLabel = !siteId && sites.length > 1 ? t("dash.allSites") : site?.name ?? "";

  const today = dayOf(zone);
  const primary = PRIMARY(role, has);
  // The owner's numbers open their report for today, when the person may read it (backlog task 4).
  const reports = allowedReports(p);
  const reportLink = (kind: ReportKind) => reports.includes(kind)
    ? `/reports?${new URLSearchParams({ report: kind, from: today, to: today, ...(siteId ? { site: siteId } : {}) })}` : undefined;
  const cards = data ? numbers(role, data, trends, sources, t, money, reportLink).filter((c) => c.count > 0).slice(0, 4) : [];
  const bell = data ? bellItems(role, data, chronicDue, t).filter((b) => b.count > 0) : [];
  const waiting = bell.reduce((a, b) => a + b.count, 0);
  const patients = sources && role !== "lab" ? todaysPatients(sources, role) : null;
  const lab = sources && role === "lab" ? labRequests(sources.lab ?? []) : null;
  const shown = patients ?? lab ?? [];
  const activity = sources ? recentActivity(sources, (iso) => dayOf(zone, new Date(iso)) === today) : [];
  const schedule = canSeeAppointments(p) && role !== "lab" && role !== "cashier"
    ? { to: "/appointments", label: t("today.schedule") }
    : { to: role === "lab" ? "/lab" : role === "cashier" ? "/finance/invoices" : "/visits", label: t("today.seeAll") };
  const patientLink = (id: string) => (has("patient.read") ? `/patients/${id}` : schedule.to);
  const listTitle = t(lab ? "today.labList" : "today.patients");

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-card border-2 border-ink bg-brand-soft p-5">
        <div>
          <h1>
            <span className="block text-sm font-semibold text-brand">{t("nav.today")}</span>
            <span className="block text-[26px] font-bold">{firstName ? t("today.greetingName", { greeting, name: firstName }) : greeting}</span>
          </h1>
          <p className="text-muted">{siteLabel ? t("today.date", { date, site: siteLabel }) : date}</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          {sites.length > 1 && (
            <div className="w-56">
              <SelectField label={t("checkin.site")} value={siteId} onChange={(e) => { setSiteId(e.target.value); setSources(null); }}>
                <option value="">{t("dash.allSites")}</option>
                {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </SelectField>
            </div>
          )}
          {waiting > 0 && <BellMenu count={waiting} items={bell} />}
          {/* Owners also run the front desk (ADR 0006): checking in is the main button, registering stays one click away. */}
          {role === "manager" && has("patient.create") && (
            <Link to="/patients/new" className={buttonClass("secondary")}>{t("patients.register")}</Link>
          )}
          {primary && <Link to={primary.to} className={buttonClass("primary")}>{t(primary.label)}</Link>}
        </div>
      </section>

      {clinic?.permissions.has("clinic.settings.manage") && organizationId && <SetupChecklist organizationId={organizationId} />}
      {error && <Alert>{t(error)}</Alert>}

      {cards.length > 0 && (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-testid="today-numbers" aria-label={t("today.numbers")}>
          {cards.map((c) => (
            <li key={c.label}>
              <NumberCard to={c.to}>
                <span className="text-sm text-muted">{c.label}</span>
                {/* The comparison line keeps its height when empty, so the numbers line up. */}
                <span className="mt-auto flex flex-col">
                  <span className={`text-2xl font-semibold ${c.alert ? "text-danger" : ""}`}>{c.value ?? String(c.count)}</span>
                  <span className="min-h-5 text-[13px] text-muted">
                    {c.trend !== null && (
                      <span data-testid="today-trend">
                        {c.trend === 0 ? t("today.trend.same")
                          : t(c.trend > 0 ? "today.trend.up" : "today.trend.down", { n: c.trendText ?? String(Math.abs(c.trend)) })}
                      </span>
                    )}
                  </span>
                </span>
              </NumberCard>
            </li>
          ))}
        </ul>
      )}

      {(patients || lab) && (
        <div className="grid gap-6 lg:grid-cols-3">
          <section className={`${cardClass} flex flex-col gap-2 p-5 lg:col-span-2`} aria-label={listTitle}>
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-lg font-bold">{listTitle}</h2>
              <div className="flex flex-wrap items-center gap-3">
                {/* UX plan PR 1: booking stays one click away from where people land. */}
                {!lab && has("appointment.manage") && (
                  <Link to={bookUrl()} className={buttonClass("secondary")}>{t("book.button")}</Link>
                )}
                <Link to={schedule.to} className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:underline">
                  {schedule.label}
                </Link>
              </div>
            </div>
            {shown.length === 0 && <p className="text-muted">{t(lab ? "today.labEmpty" : "today.patientsEmpty")}</p>}
            {patients && patients.length > 0 && (
              <ul className="divide-y divide-line-soft" data-testid="today-list">
                {patients.slice(0, LIST_SIZE).map((r) => (
                  <li key={r.key}>
                    <Link to={patientLink(r.patientId)} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 py-2 hover:text-brand-hover">
                      <span className="w-14 text-sm text-muted">{time.format(new Date(r.at))}</span>
                      <span className="font-semibold">{r.ticket !== null ? `${r.ticket} · ` : ""}{patientName(r)}</span>
                      <Badge tone={CHIP_TONE[r.chip]}>{t(`today.chip.${r.chip}`)}</Badge>
                      {r.urgent && <Badge tone="danger">{t("queue.urgent")}</Badge>}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            {lab && lab.length > 0 && (
              <ul className="divide-y divide-line-soft" data-testid="today-list">
                {lab.slice(0, LIST_SIZE).map((r) => (
                  <li key={r.key}>
                    <Link to={`/lab/orders/${r.key}`} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 py-2 hover:text-brand-hover">
                      <span className="font-semibold">{r.orderNumber} · {patientName(r)}</span>
                      <span className="text-sm text-muted">{t("today.tests", { n: r.tests })}</span>
                      <Badge tone={CHIP_TONE[r.chip]}>{t(`today.chip.${r.chip}`)}</Badge>
                      {r.urgent && <Badge tone="danger">{t("queue.urgent")}</Badge>}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            {shown.length > LIST_SIZE && <p className="text-sm text-muted">{t("today.more", { n: shown.length - LIST_SIZE })}</p>}
          </section>

          <section className={`${cardClass} flex flex-col gap-2 p-5`} aria-label={t("today.activity")}>
            <h2 className="text-lg font-bold">{t("today.activity")}</h2>
            {activity.length === 0 ? <p className="text-muted">{t("today.activityEmpty")}</p> : (
              <ol className="flex flex-col gap-3" data-testid="today-activity">
                {activity.map((a) => (
                  <li key={a.key} className="flex gap-3">
                    <span className="w-12 shrink-0 text-sm text-muted">{time.format(new Date(a.at))}</span>
                    <span>{t(`today.activity.${a.kind}`, { name: patientName(a), number: a.number ?? "" })}</span>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

/** One of Today's numbers: a link to its page, or plain text when the person may not open it. */
function NumberCard({ to, children }: { to?: string; children: ReactNode }) {
  const box = "flex h-full flex-col gap-1 rounded-card border-2 border-ink bg-surface p-4";
  return to ? <Link to={to} className={`${box} hover:border-brand`}>{children}</Link> : <div className={box}>{children}</div>;
}

/** The bell: how many things wait for this person, and the list once opened. */
function BellMenu({ count, items }: { count: number; items: BellItem[] }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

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
    <div ref={box} className="relative" data-testid="today-bell">
      <button type="button" aria-expanded={open} aria-haspopup="true" aria-label={t("today.bell", { n: count })}
        onClick={() => setOpen(!open)} className={`${buttonClass("secondary")} gap-2`}>
        <Bell aria-hidden className="size-5" />
        <span aria-hidden className="rounded-full bg-danger px-2 text-[13px] font-semibold text-surface">{count}</span>
      </button>
      {open && (
        <div className="absolute right-0 z-20 mt-1 w-72 rounded-card border-2 border-ink bg-surface p-3 shadow-lg">
          <p className="px-2 pb-1 font-bold">{t("today.decisions")}</p>
          <ul className="divide-y divide-line-soft">
            {items.map((b) => (
              <li key={b.to + b.label}>
                <Link to={b.to} onClick={() => setOpen(false)} className="flex min-h-11 items-center justify-between gap-3 px-2 hover:text-brand-hover">
                  <span>{b.label}</span>
                  <span className="font-semibold text-danger">{b.count}</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** The role's one main action; none when the person may not use it. */
function PRIMARY(role: TodayRole, has: (k: string) => boolean): { label: TranslationKey; to: string } | null {
  switch (role) {
    // Today is a working screen: checking a patient in comes first; Reports is in the menu (backlog tasks 2 and 3).
    case "manager": return has("visit.checkin") ? { label: "today.action.checkIn", to: "/visits" } : null;
    case "reception": return has("visit.checkin") ? { label: "today.action.checkIn", to: "/visits" } : null;
    case "doctor": return has("queue.manage") || has("visit.assign") ? { label: "today.action.callNext", to: "/visits" } : null;
    case "nurse": return { label: "today.action.vitals", to: "/visits" };
    case "lab": return { label: "today.action.worklist", to: "/lab" };
    case "cashier": return { label: "today.action.cashier", to: has("cash_session.open") ? "/finance/cash" : "/finance/invoices" };
    case "stock": return has("stock.movement.post") ? { label: "stock.tabMove", to: "/stock/move" } : null;
    default: return null;
  }
}

/** The role's numbers, in order; the page drops zeros and keeps the first four. */
function numbers(role: TodayRole, d: DashboardSummary, tr: TodayTrends, src: Sources | null, t: T,
  money: ReturnType<typeof useMoney>, reportLink: (kind: ReportKind) => string | undefined): Card[] {
  const count = (label: string, pair: Pair | undefined, fallback: number, to: string | undefined, alert = false): Card =>
    ({ label, count: pair?.today ?? fallback, trend: trendOf(pair), to, alert });
  const now = (label: string, n: number, to: string, alert = false): Card => ({ label, count: n, trend: null, to, alert });
  const received = (label: string, to: string | undefined): Card[] => {
    const m = tr.money;
    if (!m) return [];
    const diff = trendOf(m.received);
    return [{ label, count: m.received.today, value: money(m.received.today, m.currency), trend: diff,
      trendText: diff === null ? undefined : money(Math.abs(diff), m.currency), to }];
  };
  switch (role) {
    case "manager": {
      const m = d.management;
      return [
        count(t("dash.visitsToday"), tr.visits, m?.visitsToday ?? 0, reportLink("volume")),
        ...(tr.money?.scope === "site" ? received(t("dash.receivedToday"), reportLink("revenue")) : []),
        count(t("dash.patientsToday"), tr.newPatients, m?.patientsToday ?? 0, reportLink("volume")),
        count(t("dash.labTestsToday"), tr.labTests, m?.labTestsToday ?? 0, reportLink("laboratory")),
        ...(m?.stock ? [now(t("dash.lowStock"), m.stock.low, "/stock/alerts", true)] : []),
      ];
    }
    case "reception": {
      const r = d.reception;
      return [
        count(t("today.card.appointments"), tr.appointments, 0, "/appointments"),
        count(t("today.card.checkedIn"), tr.visits, 0, "/visits"),
        now(t("today.card.waitingNow"), (r?.waitingTriage ?? 0) + (r?.waitingDoctor ?? 0), "/visits"),
        count(t("today.card.noShows"), tr.noShows, r?.appointments.noShow ?? 0, "/appointments", true),
      ];
    }
    case "doctor": {
      const c = d.clinical;
      return [
        now(t("dash.waitingDoctor"), c?.waitingDoctor ?? 0, "/visits"),
        now(t("today.card.withMe"), c?.myInCare ?? 0, "/visits"),
        now(t("dash.myLabReady"), c?.myLabReady ?? 0, "/visits"),
        now(t("today.card.notesToSign"), c?.myUnsignedNotes ?? 0, "/visits", true),
      ];
    }
    case "nurse": {
      const r = d.reception;
      return [
        now(t("today.card.waitingVitals"), r?.waitingTriage ?? 0, "/visits"),
        now(t("dash.waitingDoctor"), r?.waitingDoctor ?? 0, "/visits"),
        now(t("dash.urgentWaiting"), r?.urgentWaiting ?? 0, "/visits", true),
        count(t("today.card.vitalsDone"), tr.vitals, 0, "/visits"),
      ];
    }
    case "lab": {
      const l = d.lab;
      return [
        now(t("today.card.toCollect"), l?.waitingSample ?? 0, "/lab"),
        now(t("today.card.toEnter"), l?.waitingResult ?? 0, "/lab"),
        now(t("today.card.toValidate"), l?.waitingValidation ?? 0, "/lab"),
        count(t("today.card.validated"), tr.labValidated, l?.validatedToday ?? 0, "/lab"),
      ];
    }
    case "cashier": {
      const b = src?.billing ?? [];
      return [
        now(t("today.card.toPay"), b.filter((x) => x.visitStatus !== "cancelled" && x.dueMinor > 0).length, "/finance/invoices"),
        ...received(t(tr.money?.scope === "mine" ? "today.card.receivedMine" : "dash.receivedToday"), "/finance/cash"),
        count(t("today.card.payments"), tr.money?.payments, 0, "/finance/invoices/receipts"),
        now(t("today.card.paid"), b.filter((x) => x.visitStatus === "clinically_closed" && x.billingState === "paid").length,
          "/finance/invoices"),
      ];
    }
    case "stock": {
      const s = d.management?.stock;
      return s ? [now(t("dash.lowStock"), s.low, "/stock/alerts", true), now(t("dash.expiring"), s.expiring, "/stock/alerts", true)] : [];
    }
    default: return [];
  }
}

/** What waits for this person: decisions to take, and the urgent things of their role. */
function bellItems(role: TodayRole, d: DashboardSummary, chronicDue: number | null, t: T): BellItem[] {
  const out: BellItem[] = [];
  if ((role === "reception" || role === "nurse") && d.reception) out.push({ label: t("today.bell.urgent"), count: d.reception.urgentWaiting, to: "/visits" });
  if (role === "doctor" && d.clinical) out.push({ label: t("today.bell.notes"), count: d.clinical.myUnsignedNotes, to: "/visits" });
  if (role === "doctor" && chronicDue !== null) out.push({ label: t("dash.chronicDue"), count: chronicDue, to: "/patients/chronic" });
  if (role === "lab" && d.lab) out.push({ label: t("today.bell.labUrgent"), count: d.lab.urgentOpen, to: "/lab" });
  for (const k of APPROVAL_KINDS) out.push({ label: t(`dash.approval.${k}`), count: d.approvals[k] ?? 0, to: APPROVAL_LINKS[k] });
  return out;
}
