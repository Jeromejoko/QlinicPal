import { rememberedSite, rememberSite } from "@/features/visits/site";
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { SelectField } from "@/components/ui/Field";
import { buttonClass, cardClass } from "@/components/ui/styles";
import { bookUrl } from "@/features/appointments/api";
import { useMoney } from "@/features/billing/format";
import { listLabToConfirm, listLabWorklist } from "@/features/lab/orders-api";
import { patientName } from "@/features/patients/format";
import { useLogoUrl } from "@/features/settings/api";
import { loadSites, type Site } from "@/features/visits/api";
import { useAuth } from "@/lib/auth-context";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { SetupChecklist } from "./SetupChecklist";
import { NextButton, PayTagBadge } from "@/features/visits/FlowActions";
import { APPROVAL_KINDS, boardFlowEntry, loadDashboard, loadTodayBoard, type ApprovalKind, type BoardRow, type DashboardSummary, type TodayBoard } from "./api";
import { WAIT_CLASS } from "@/features/visits/journey";
import { mayArrive } from "@/features/visits/board";
import { drName } from "@/lib/doctor";
import {
  greetingFor, greetingName, labRequests, nextStep, rowStatus, sortRows, waitMinutes, waitTone, type LabChip, type LabRow,
  type Status,
} from "./today-model";

/** How often the board, the lab list and the activity are read again (UAT-13: also when the tab comes back). */
const REFRESH_MS = 5_000;

const APPROVAL_LINKS: Record<ApprovalKind, string> = {
  billing: "/finance/invoices?view=approvals", expenses: "/finance/expenses", supplier_bills: "/finance/suppliers",
  stock_adjustments: "/stock/adjustments", stock_counts: "/stock/counts", cash_sessions: "/finance/sessions",
};
const STATUS_TONE: Record<Status | LabChip, "brand" | "success" | "neutral" | "danger" | "warning"> = {
  expected: "neutral", waiting_nurse: "warning", waiting_doctor: "warning", being_seen: "brand", after_doctor: "brand",
  done: "success", toPay: "danger", toCollect: "neutral", inProgress: "brand", toValidate: "danger",
};

interface Tile { key: string; label: string; value: string; sub?: string; to?: string; alert?: boolean; money?: boolean }
interface ActionItem { key: string; label: string; count: number; to: string }

/**
 * Today v2 (docs/feature-specs/today-v2.md): the clinic and site with a greeting and the two front-desk actions, one row
 * of today's numbers, every patient of the day in time order with their one next step, what needs action, and today's
 * activity. Everything comes from today_board for the chosen site and is read again every 30 seconds; the server
 * returns only the sections the person may see, so a person with several roles sees the union.
 */
export function TodayPage() {
  const { t, locale } = useI18n();
  const { clinic } = useClinic();
  const { session } = useAuth();
  const money = useMoney();
  const logoUrl = useLogoUrl(clinic?.logoPath);
  const p = clinic?.permissions;
  const has = (k: string) => !!p?.has(k);
  const organizationId = clinic?.organizationId;
  const [sites, setSites] = useState<Site[]>([]);
  const [siteId, setSiteId] = useState("");
  const [board, setBoard] = useState<TodayBoard | null>(null);
  const [reload, setReload] = useState(0);
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [lab, setLab] = useState<LabRow[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [now, setNow] = useState(() => new Date());
  const site = sites.find((s) => s.id === siteId) ?? sites[0];
  const facility = site?.id ?? "";
  const zone = board?.site.timezone ?? site?.timezone ?? "Africa/Douala";
  const canLab = has("lab.worklist.read");
  const confirmsLab = has("lab.result.confirm_abnormal");
  const [labToConfirm, setLabToConfirm] = useState(0);

  useEffect(() => {
    // The same site as the Queue and Finance: the one this device works at.
    if (organizationId) loadSites(organizationId).then((list) => { setSites(list); setSiteId(rememberedSite(organizationId, list)); },
      () => setSites([]));
  }, [organizationId]);

  // The clock, and the wait times, move on their own.
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  // Approvals and the doctor's results to read: once per site.
  useEffect(() => {
    if (!organizationId || !facility) return;
    let live = true;
    loadDashboard(organizationId, facility).then((r) => live && setSummary(r), () => live && setSummary(null));
    return () => { live = false; };
  }, [organizationId, facility]);

  // The board (and the lab's list) now and every 30 seconds.
  useEffect(() => {
    if (!organizationId || !facility) return;
    let live = true;
    const read = () => {
      loadTodayBoard(organizationId, facility).then((b) => { if (live) { setBoard(b); setError(null); } },
        (caught: unknown) => live && setError(errorMessageKey(caught)));
      if (canLab) listLabWorklist(organizationId, facility).then((w) => live && setLab(labRequests(w.orders)), () => undefined);
      // UAT-46: lab results that wait for a doctor.
      if (confirmsLab) listLabToConfirm(organizationId, facility).then((o) => live && setLabToConfirm(o.length), () => undefined);
    };
    read();
    const id = window.setInterval(read, REFRESH_MS);
    const onFocus = () => { if (document.visibilityState === "visible") read(); };
    document.addEventListener("visibilitychange", onFocus);
    return () => { live = false; window.clearInterval(id); document.removeEventListener("visibilitychange", onFocus); };
  }, [organizationId, facility, canLab, confirmsLab, reload]);

  const intl = locale === "fr" ? "fr-CM" : "en-GB";
  const time = new Intl.DateTimeFormat(intl, { hour: "2-digit", minute: "2-digit", timeZone: zone });
  const hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: zone }).format(now));
  const greeting = t(`today.greeting.${greetingFor(hour)}`);
  const isDoctor = !!clinic?.roleKeys.includes("doctor");
  const name = greetingName(session?.user.user_metadata?.full_name as string | undefined, isDoctor, (n) => drName(t, n));
  const date = new Intl.DateTimeFormat(intl, { weekday: "long", day: "numeric", month: "long", timeZone: zone }).format(now);
  const branch = board?.site.name ?? site?.name ?? "";

  const tiles = board ? boardTiles(board, t, money, has) : [];
  const rows = board?.list ? sortRows(board.list, isDoctor) : null;
  const actions = needsAction(board, summary, t, labToConfirm);
  const scheduleTo = has("appointment.manage") || has("appointment.read") ? "/appointments" : "/visits";

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-4 rounded-card border-2 border-ink bg-brand-soft p-5" data-testid="today-header">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            {logoUrl && <img src={logoUrl} alt="" className="size-12 shrink-0 rounded-lg bg-surface object-contain" />}
            <div className="min-w-0">
              <p className="font-bold break-words" data-testid="today-clinic">{clinic?.name}</p>
              {branch && <p className="text-sm text-muted" data-testid="today-branch">{branch}</p>}
            </div>
          </div>
          <p className="text-sm text-muted sm:text-right">
            <span className="block first-letter:uppercase">{date}</span>
            <time className="block text-2xl font-bold text-ink" data-testid="today-clock">{time.format(now)}</time>
          </p>
        </div>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h1>
            <span className="block text-sm font-semibold text-brand">{t("nav.today")}</span>
            <span className="block text-[26px] font-bold" data-testid="today-greeting">
              {name ? t("today.greetingName", { greeting, name }) : greeting}
            </span>
          </h1>
          <div className="flex w-full flex-col gap-2 md:ml-auto md:w-auto md:flex-row md:flex-wrap md:items-end md:justify-end"
            data-testid="today-actions">
            {sites.length > 1 && (
              <div className="w-full md:w-56">
                <SelectField label={t("today.siteLabel")} value={facility}
                  onChange={(e) => { setSiteId(e.target.value); if (organizationId) rememberSite(organizationId, e.target.value); setBoard(null); setLab(null); }}>
                  {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </SelectField>
              </div>
            )}
            {/* Below md the three stack full width with the main action on top; from md they sit in a row, main action last. */}
            {has("patient.create") && (
              <Link to="/patients/new" className={`${buttonClass("secondary")} order-2 w-full md:order-none md:w-auto`}>
                {t("patients.register")}
              </Link>
            )}
            {has("appointment.manage") && (
              <Link to={bookUrl()} className={`${buttonClass("secondary")} order-3 w-full md:order-none md:w-auto`}>
                {t("book.button")}
              </Link>
            )}
            {mayArrive(has) && (
              <Link to={CHECK_IN_TO} className={`${buttonClass("primary")} order-1 w-full md:order-none md:w-auto`}>
                {t("today.action.checkIn")}
              </Link>
            )}
          </div>
        </div>
      </header>

      {error && <Alert>{t(error)}</Alert>}

      {tiles.length > 0 && (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:auto-cols-fr lg:grid-flow-col lg:grid-cols-none" data-testid="today-numbers"
          aria-label={t("today.numbers")}>
          {tiles.map((c) => (
            <li key={c.key} data-testid={`tile-${c.key}`}>
              <TileBox to={c.to}>
                <span className="text-sm text-muted">{c.label}</span>
                <span className={`mt-auto font-semibold ${c.money ? "text-lg" : "text-2xl"} ${c.alert ? "text-danger" : ""}`}>{c.value}</span>
                <span className="min-h-5 text-[13px] text-muted">{c.sub}</span>
              </TileBox>
            </li>
          ))}
        </ul>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex min-w-0 flex-col gap-6">
          {rows && (
            <section className={`${cardClass} flex flex-col gap-2 p-5`} aria-label={t("today.patients")}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-lg font-bold">{t("today.patients")}</h2>
                <Link to={scheduleTo} className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:underline">
                  {t("today.schedule")}
                </Link>
              </div>
              {rows.length === 0 ? <EmptyPatients t={t} canBook={has("appointment.manage")} canCheckIn={mayArrive(has)} /> : (
                <PatientList rows={rows} now={now} time={time} has={has}
                  organizationId={organizationId!} siteId={facility} timeZone={zone} onChanged={() => setReload((n) => n + 1)} />
              )}
            </section>
          )}
          {lab && <LabList rows={lab} />}
        </div>

        <div className="flex min-w-0 flex-col gap-6">
          <section className={`${cardClass} flex flex-col gap-2 p-5`} aria-label={t("today.needs")} data-testid="today-needs">
            <h2 className="text-lg font-bold">{t("today.needs")}</h2>
            {actions.length === 0 ? <p className="text-success">{t("today.needs.allClear")}</p> : (
              <ul className="divide-y divide-line-soft">
                {actions.map((a) => (
                  <li key={a.key}>
                    <Link to={a.to} className="flex min-h-11 items-center justify-between gap-3 hover:text-brand-hover">
                      <span>{a.label}</span>
                      <span className="rounded-full bg-danger-soft px-2.5 text-sm font-semibold text-danger">{a.count}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            {has("clinic.settings.manage") && organizationId && <SetupChecklist organizationId={organizationId} compact />}
          </section>

          {board && (
            <section className={`${cardClass} flex flex-col gap-2 p-5`} aria-label={t("today.activity")}>
              <h2 className="text-lg font-bold">{t("today.activity")}</h2>
              {board.activity.length === 0 ? <p className="text-muted">{t("today.activityEmpty")}</p> : (
                <ol className="flex flex-col gap-3" data-testid="today-activity">
                  {board.activity.map((a, i) => (
                    <li key={`${a.at}-${a.kind}-${i}`} className="flex gap-3">
                      <span className="w-12 shrink-0 text-sm text-muted">{time.format(new Date(a.at))}</span>
                      <span>{t(`today.activity.${a.kind}`, { name: patientName(a) })}</span>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

/** A number tile: a link to its page, or plain text when the person may not open it. */
function TileBox({ to, children }: { to?: string; children: ReactNode }) {
  const box = "flex h-full min-h-28 flex-col gap-1 rounded-card border-2 border-ink bg-surface p-4";
  return to ? <Link to={to} className={`${box} hover:border-brand`}>{children}</Link> : <div className={box}>{children}</div>;
}

type T = ReturnType<typeof useI18n>["t"];

/** "Check a patient in" opens its popup on the queue board (reception-queue.md): find the patient, then take payment. */
const CHECK_IN_TO = "/visits?arrive=walk-in";

const inlineLink = "font-semibold text-brand underline hover:text-brand-hover";

/**
 * "No patient yet today." followed by the actions this person may take, as links in the sentence: both, one or none.
 * The sentence comes from a translation with {book} and {walkIn} slots so each language keeps its own word order.
 */
function EmptyPatients({ t, canBook, canCheckIn }: { t: T; canBook: boolean; canCheckIn: boolean }) {
  const book = <Link key="book" to={bookUrl()} className={inlineLink}>{t("today.empty.book")}</Link>;
  const walkIn = (label: string) => <Link key="walkIn" to={CHECK_IN_TO} className={inlineLink}>{label}</Link>;
  let rest: ReactNode = null;
  if (canBook && canCheckIn) {
    rest = t("today.empty.both").split(/(\{book\}|\{walkIn\})/).map((part) =>
      part === "{book}" ? book : part === "{walkIn}" ? walkIn(t("today.empty.walkIn")) : part);
  } else if (canBook) {
    rest = <>{book}.</>;
  } else if (canCheckIn) {
    rest = <>{walkIn(t("today.empty.walkInAlone"))}.</>;
  }
  return (
    <p className="text-muted" data-testid="today-patients-empty">
      {t("today.patientsEmpty")}{rest && <> {rest}</>}
    </p>
  );
}

/** The tiles the board holds, in a fixed order; a tile is missing when the person may not see it. */
function boardTiles(b: TodayBoard, t: T, money: ReturnType<typeof useMoney>, has: (k: string) => boolean): Tile[] {
  const queue = has("queue.manage") || has("visit.assign") || has("visit.checkin");
  const out: Tile[] = [];
  if (b.patients) out.push({ key: "patients", label: t("today.tile.patients"), value: `${b.patients.seen} / ${b.patients.booked}`,
    sub: t("today.tile.patientsSub"), to: queue ? "/visits" : undefined });
  if (b.waiting) out.push({ key: "waiting", label: t("today.tile.waiting"), value: String(b.waiting.count),
    sub: b.waiting.count > 0 ? t("today.tile.waitingSub", { n: b.waiting.longestMinutes }) : undefined,
    // UAT-23: the count is the board's Checked in column, and the tile opens it.
    to: queue ? "/visits?column=checked_in" : undefined });
  if (b.toPay) {
    const p = b.toPay;
    out.push({ key: "toPay", label: t("today.tile.toPay"), value: String(p.count),
      sub: p.olderCount > 0
        ? t("today.tile.toPaySplit", { total: money(p.dueMinor, p.currency), today: p.todayCount, older: p.olderCount,
            olderDue: money(p.olderMinor, p.currency) })
        : money(p.dueMinor, p.currency),
      to: "/finance/invoices?view=unpaid" });
  }
  if (b.revenue) {
    const c = b.revenue.currency;
    out.push({ key: "revenue", label: t("today.tile.revenue"), value: money(b.revenue.totalMinor, c), money: true,
      sub: t("today.tile.revenueSub", { cash: money(b.revenue.cashMinor, c), mobile: money(b.revenue.mobileMinor, c) }), to: "/finance" });
  }
  if (b.labPending !== undefined) out.push({ key: "lab", label: t("today.tile.lab"), value: String(b.labPending),
    to: has("lab.worklist.read") ? "/lab" : undefined });
  if (b.pharmacy?.hasPharmacy) out.push({ key: "pharmacy", label: t("today.tile.pharmacy"), value: String(b.pharmacy.toDispense), to: "/pharmacy" });
  if (b.stockLow !== undefined) out.push({ key: "stock", label: t("today.tile.stock"), value: String(b.stockLow), alert: b.stockLow > 0,
    to: "/stock/alerts" });
  return out;
}

/** What waits for this person, with counts; only what is above zero. */
function needsAction(b: TodayBoard | null, d: DashboardSummary | null, t: T, labToConfirm: number): ActionItem[] {
  const out: ActionItem[] = [];
  out.push({ key: "labConfirm", label: t("today.needs.labConfirm"), count: labToConfirm, to: "/lab/confirm" });
  for (const k of APPROVAL_KINDS) out.push({ key: k, label: t(`today.approval.${k}`), count: d?.approvals[k] ?? 0, to: APPROVAL_LINKS[k] });
  out.push({ key: "labReview", label: t("today.needs.labReview"), count: d?.clinical?.myLabReady ?? 0, to: "/visits" });
  out.push({ key: "myToClose", label: t("today.needs.myToClose"), count: b?.myToClose ?? 0, to: "/visits?earlier=mine" });
  if (b?.pharmacy?.hasPharmacy) out.push({ key: "dispense", label: t("today.needs.dispense"), count: b.pharmacy.toDispense, to: "/pharmacy" });
  out.push({ key: "stock", label: t("today.needs.stock"), count: b?.stockLow ?? 0, to: "/stock/alerts" });
  return out.filter((a) => a.count > 0);
}

/** Today's patients: a table on a computer, one card per patient on a phone. */
function PatientList({ rows, now, time, has, organizationId, siteId, timeZone, onChanged }: { rows: BoardRow[]; now: Date;
  time: Intl.DateTimeFormat; has: (k: string) => boolean; organizationId: string; siteId: string; timeZone: string;
  onChanged: () => void }) {
  const { t } = useI18n();
  const clock = (iso: string | null) => (iso ? time.format(new Date(iso)) : "–");
  const cols = "md:grid md:grid-cols-[3rem_3rem_2rem_minmax(0,1fr)_3.5rem_10rem_10rem] md:items-center md:gap-2";
  return (
    <div role="table" aria-label={t("today.patients")} data-testid="today-list">
      <div role="row" className={`hidden border-b border-line pb-2 text-[13px] font-semibold text-muted ${cols}`}>
        {(["appointment", "arrived", "ticket", "patient", "wait", "status", "next"] as const).map((c) => (
          <span key={c} role="columnheader">{t(`today.col.${c}`)}</span>
        ))}
      </div>
      <ul className="divide-y divide-line-soft">
        {rows.map((r) => {
          const status = rowStatus(r);
          const step = nextStep(r);
          // A booked patient arrives by paying: "Take payment" opens on the board (reception-queue.md).
          const checkIn = step === "checkIn" && mayArrive(has) ? `/visits?${new URLSearchParams({ focus: r.id })}` : null;
          const wait = waitMinutes(r, now);
          const name = patientName(r);
          return (
            <li key={r.id} role="row" data-testid="today-row" className={`flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 ${cols}`}>
              <span role="cell" className="text-sm text-muted">
                <span className="md:hidden">{t("today.col.appointment")} </span>{clock(r.appointmentAt)}
              </span>
              <span role="cell" className="text-sm text-muted">
                <span className="md:hidden">· {t("today.col.arrived")} </span>{clock(r.checkedInAt)}
              </span>
              <span role="cell" className="text-sm font-semibold" data-testid="today-ticket">{r.ticket !== null ? `#${r.ticket}` : ""}</span>
              <span role="cell" className="order-first w-full min-w-0 font-semibold md:order-none md:w-auto">
                {has("patient.read")
                  ? <Link to={`/patients/${r.patientId}`} className="hover:text-brand-hover hover:underline">{name}</Link> : name}
                {r.urgent && <> <Badge tone="danger">{t("queue.urgent")}</Badge></>}
                {r.mine && <> <Badge tone="brand">{t("today.mine")}</Badge></>}
              </span>
              <span role="cell" className={`text-sm ${WAIT_CLASS[waitTone(wait)]}`} data-testid="today-wait">
                {wait !== null ? t("today.waitMin", { n: wait }) : ""}
              </span>
              <span role="cell" className="flex flex-wrap gap-1">
                <Badge tone={STATUS_TONE[status]} data-testid="today-status">{t(`today.chip.${status}`)}</Badge>
                <PayTagBadge tag={r.payTag} dueMinor={r.dueMinor} currency={r.currency} />
              </span>
              <span role="cell" className="ml-auto md:ml-0">
                {checkIn && <Link to={checkIn} className={buttonClass("secondary", "sm")}>{t("today.next.openInQueue")}</Link>}
                {step === "flow" && (
                  <span className="flex flex-wrap items-center gap-1">
                    <NextButton entry={boardFlowEntry(r)} organizationId={organizationId} siteId={siteId} timeZone={timeZone} has={has}
                      onChanged={onChanged} />
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** The lab's open requests at the site. */
function LabList({ rows }: { rows: LabRow[] }) {
  const { t } = useI18n();
  return (
    <section className={`${cardClass} flex flex-col gap-2 p-5`} aria-label={t("today.labList")}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-bold">{t("today.labList")}</h2>
        <Link to="/lab" className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:underline">{t("today.seeAll")}</Link>
      </div>
      {rows.length === 0 ? <p className="text-muted">{t("today.labEmpty")}</p> : (
        <ul className="divide-y divide-line-soft" data-testid="today-lab-list">
          {rows.slice(0, 10).map((r) => (
            <li key={r.key}>
              <Link to={`/lab/orders/${r.key}`} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 py-2 hover:text-brand-hover">
                <span className="font-semibold">{r.orderNumber} · {patientName(r)}</span>
                <span className="text-sm text-muted">{t("today.tests", { n: r.tests })}</span>
                <Badge tone={STATUS_TONE[r.chip]}>{t(`today.chip.${r.chip}`)}</Badge>
                {r.urgent && <Badge tone="danger">{t("queue.urgent")}</Badge>}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
