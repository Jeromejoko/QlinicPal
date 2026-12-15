import { useCallback, useEffect, useRef, useState } from "react";
import { Link, Navigate, useNavigate } from "react-router";
import { MoreHorizontal } from "lucide-react";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { buttonClass } from "@/components/ui/styles";
import { Card } from "@/components/ui/Card";
import { SelectField } from "@/components/ui/Field";
import { listSchedules } from "@/features/appointments/api";
import { patientAge, patientName } from "@/features/patients/format";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import {
  CANCEL_REASONS, leaveQueue, listQueue, listSiteClinicians, listSiteDepartments, loadSites, moveVisit, updateAssignment,
  type CancelReason, type Clinician, type QueueEntry, type Site, type VisitAction,
} from "./api";
import { closeVisit, NURSE_ONLY_TYPES } from "./closure";
import { EndVisitForm } from "./EndVisitForm";
import { afterStep, afterStepLink, minutesSince, QUEUE_COLUMNS, splitByDay, WAIT_CLASS, waitTone, type QueueColumn } from "./journey";
import { rememberedSite, rememberSite } from "./site";

const REFRESH_MS = 15_000;

const COLUMN_TITLE: Record<QueueColumn, TranslationKey> = {
  waiting_nurse: "queue.waitingNurse", waiting_doctor: "queue.waitingDoctor", being_seen: "queue.inCare",
  after_doctor: "queue.afterDoctor",
};
const COLUMN_EMPTY: Record<QueueColumn, TranslationKey> = {
  waiting_nurse: "queue.emptyWaiting", waiting_doctor: "queue.emptyWaiting", being_seen: "queue.emptyCare",
  after_doctor: "queue.emptyAfter",
};

/** How many doctors can be booked at the site (doctors with hours there); every doctor of the site when hours can't be read. */
async function bookableDoctors(organizationId: string, siteId: string): Promise<number> {
  try {
    const people = await listSchedules(organizationId, siteId);
    return people.filter((p) => p.roles.includes("doctor") && (p.schedule?.blocks.length ?? 0) > 0).length;
  } catch {
    const people = await listSiteClinicians(organizationId, siteId);
    return people.filter((p) => p.roles.includes("doctor")).length;
  }
}

/**
 * 03.08 / 03.10 + queue v2 (docs/feature-specs/queue-v2.md): the waiting room of one site, in four columns (tabs on a
 * phone), one main button per card. Visits from an earlier day are listed apart. No clinical content.
 */
export function QueuePage() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const has = (p: string) => clinic?.permissions.has(p) ?? false;
  const canSee = has("queue.manage") || has("visit.assign");
  const [sites, setSites] = useState<Site[] | null>(null);
  const [siteId, setSiteId] = useState("");
  const [entries, setEntries] = useState<QueueEntry[] | null>(null);
  const [doctors, setDoctors] = useState(0);
  const [tab, setTab] = useState<QueueColumn | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [notice, setNotice] = useState<TranslationKey | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const latest = useRef(0);

  useEffect(() => {
    if (!organizationId || !canSee) return;
    loadSites(organizationId).then((list) => {
      setSites(list);
      setSiteId(rememberedSite(organizationId, list));
    }, (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, canSee]);

  useEffect(() => {
    if (!organizationId || !siteId) return;
    bookableDoctors(organizationId, siteId).then(setDoctors, () => setDoctors(0));
  }, [organizationId, siteId]);

  const refresh = useCallback(async () => {
    if (!organizationId || !siteId) return;
    const request = ++latest.current;
    try {
      const list = await listQueue(organizationId, siteId);
      if (request === latest.current) {
        setEntries(list);
        setError(null);
        setNow(Date.now());
      }
    } catch (caught) {
      if (request === latest.current) setError(errorMessageKey(caught));
    }
  }, [organizationId, siteId]);

  // Keep the queue fresh: colleagues call patients from other screens.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    void refresh();
    const timer = setInterval(() => { void refresh(); }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  if (clinic && !canSee) return <Navigate to="/today" replace />;

  const timeZone = sites?.find((s) => s.id === siteId)?.timezone ?? "Africa/Douala";
  const { columns, earlier } = splitByDay(entries ?? []);
  // On a phone one column shows at a time: the one chosen, else the first with someone in it.
  const shown = tab ?? QUEUE_COLUMNS.find((c) => columns[c].length > 0) ?? "waiting_nurse";
  const card = (entry: QueueEntry) => (
    <QueueCard key={entry.id} entry={entry} now={now} organizationId={organizationId!} siteId={siteId} has={has}
      timeZone={timeZone} showDoctor={doctors >= 2}
      onChanged={(conflict) => { setNotice(conflict ? "queue.changed" : null); void refresh(); }} />
  );

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[26px] font-bold">{t("queue.title")}</h1>
          <p className="text-muted">{t("queue.intro")}</p>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          {sites && sites.length > 1 && (
            <div className="w-56">
              <SelectField label={t("checkin.site")} value={siteId}
                onChange={(e) => { setSiteId(e.target.value); setEntries(null); if (organizationId) rememberSite(organizationId, e.target.value); }}>
                {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </SelectField>
            </div>
          )}
          {has("visit.checkin") && (
            <Link to="/patients" className={buttonClass("primary", "md")}>
              {t("queue.newArrival")}
            </Link>
          )}
        </div>
      </div>
      {error && <Alert>{t(error)}</Alert>}
      {notice && <div role="status" className="rounded-lg bg-danger-soft px-4 py-3 text-[15px] text-danger">{t(notice)}</div>}
      {!entries && !error && <p className="text-muted">{t("common.loading")}</p>}
      {entries && organizationId && (
        <>
          {earlier.length > 0 && (
            <details className="rounded-card border-2 border-warning bg-warning-soft/40 p-4" data-testid="earlier-visits">
              <summary className="min-h-11 cursor-pointer content-center font-semibold">
                {t("queue.earlier", { count: earlier.length })}
              </summary>
              <p className="mb-3 text-sm text-muted">{t("queue.earlierIntro")}</p>
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">{earlier.map(card)}</div>
            </details>
          )}
          <div role="tablist" aria-label={t("queue.title")} className="flex flex-wrap gap-2 lg:hidden">
            {QUEUE_COLUMNS.map((c) => (
              <button key={c} type="button" role="tab" aria-selected={c === shown} aria-controls={`col-${c}`}
                onClick={() => setTab(c)}
                className={`min-h-11 shrink-0 rounded-full border-2 px-4 text-[15px] font-semibold ${
                  c === shown ? "border-ink bg-ink text-white" : "border-line bg-surface text-ink hover:border-ink"}`}>
                {t(COLUMN_TITLE[c])} · {columns[c].length}
              </button>
            ))}
          </div>
          <div className="grid gap-4 lg:grid-cols-4">
            {QUEUE_COLUMNS.map((c) => (
              <section key={c} id={`col-${c}`} aria-labelledby={`col-${c}-title`} data-testid={`queue-col-${c}`}
                className={`${c === shown ? "flex" : "hidden"} flex-col gap-3 lg:flex`}>
                <h2 id={`col-${c}-title`} className="flex items-center justify-between text-sm font-semibold text-muted">
                  {t(COLUMN_TITLE[c])} <span className="rounded-full bg-line-soft px-2 py-0.5 text-[13px]">{columns[c].length}</span>
                </h2>
                {columns[c].length === 0 && <p className="rounded-lg border border-dashed border-line p-4 text-sm text-muted">{t(COLUMN_EMPTY[c])}</p>}
                {columns[c].map(card)}
              </section>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

type Panel = "cancel" | "end" | "assign" | "leftOpen" | "leave" | "unpaid" | null;

function QueueCard({ entry, now, organizationId, siteId, timeZone, has, showDoctor, onChanged }: {
  entry: QueueEntry; now: number; organizationId: string; siteId: string; timeZone: string; has: (p: string) => boolean;
  showDoctor: boolean; onChanged: (conflict: boolean) => void;
}) {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [reason, setReason] = useState<CancelReason>("left_without_being_seen");
  const minutes = minutesSince(entry.checkedInAt, now);
  const doctorStep = entry.waitingFor === "doctor";
  const open = entry.status === "checked_in" || entry.status === "in_care";
  const after = entry.journey === "after_doctor";
  const step = after ? afterStep(entry) : null;
  const stepTo = step ? afterStepLink(step, { ...entry, visitId: entry.id }, has) : null;
  const callBlocked = doctorStep && entry.paymentRequired;
  const unpaid = entry.paymentState === "unpaid" || entry.toPay;
  const manager = has("queue.manage") || has("visit.assign");
  const canEnd = entry.status === "in_care"
    && (doctorStep ? has("visit.close_clinical") : NURSE_ONLY_TYPES.includes(entry.visitType) && has("triage.record"));

  async function run(task: () => Promise<unknown>, then?: () => void) {
    setBusy(true);
    setError(null);
    try {
      await task();
      if (then) then(); else onChanged(false);
    } catch (caught) {
      const code = errorMessageKey(caught);
      if (code === "error.CONFLICT" || code === "error.INVALID_TRANSITION") onChanged(true);
      else setError(code);
      setBusy(false);
    }
  }
  const act = (action: VisitAction, cancelReason: CancelReason | null = null, then?: () => void) =>
    run(() => moveVisit(organizationId, entry, action, cancelReason, newIdempotencyKey()), then);

  // The "⋯" menu: everything the person may do that isn't the main button.
  const menu: { key: string; label: TranslationKey; onClick?: () => void; to?: string }[] = [];
  if (entry.journey !== "waiting_nurse" && open && has("triage.record") && has("patient.read")) {
    menu.push({ key: "vitals", label: "queue.vitals", to: `/patients/${entry.patient.id}#vitals` });
  }
  if (open && has("visit.assign")) menu.push({ key: "assign", label: "queue.assign", onClick: () => setPanel("assign") });
  if (entry.status === "in_care" && entry.journey === "being_seen" && has("queue.manage")) {
    menu.push({ key: "return", label: "queue.return", onClick: () => void act("return") });
  }
  if (entry.status === "checked_in" && has("queue.manage")) {
    menu.push({ key: "left", label: "queue.patientLeft", onClick: () => setPanel("cancel") });
  } else if (entry.status === "clinically_closed" && manager) {
    menu.push({ key: "left", label: "queue.patientLeft", onClick: () => setPanel("leave") });
  }
  if (entry.earlier && open && manager) {
    menu.push({ key: "unpaid", label: "queue.closeUnpaid", onClick: () => setPanel("leftOpen") });
  } else if (entry.status === "clinically_closed" && unpaid && manager) {
    menu.push({ key: "unpaid", label: "queue.closeUnpaid", onClick: () => setPanel("unpaid") });
  }

  const name = patientName(entry.patient);
  const arrived = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "medium", timeStyle: "short", timeZone })
    .format(new Date(entry.checkedInAt));

  return (
    <Card className={`flex flex-col gap-2 p-4 ${entry.priority === "urgent" ? "border-danger" : ""}`} data-testid="queue-card">
      <div className="flex items-start gap-3">
        <span className="font-mono text-3xl leading-none font-bold" aria-label={t("queue.ticket", { n: entry.ticketNumber })}
          data-testid="queue-ticket">{entry.ticketNumber}</span>
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="font-semibold break-words">
            {has("patient.read")
              ? <Link to={`/patients/${entry.patient.id}`} className="hover:underline">{name}</Link>
              : name}
          </span>
          <span className="text-sm text-muted">{t(`patients.sex.${entry.patient.sex}`)} · {patientAge(t, entry.patient)}</span>
        </div>
        {menu.length > 0 && <CardMenu name={name} items={menu} />}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {entry.earlier
          ? <span className="text-sm font-semibold text-danger" data-testid="queue-arrived">{t("queue.arrivedOn", { date: arrived })}</span>
          : <span className={`text-sm ${WAIT_CLASS[waitTone(minutes)]}`} data-testid="queue-wait" data-tone={waitTone(minutes)}>
            {t("queue.waitMin", { n: minutes })}
          </span>}
        {entry.paymentState && (
          <Badge tone={entry.paymentState === "paid" ? "success" : "neutral"}>
            {t(entry.paymentState === "paid" ? "queue.paid" : "queue.unpaid")}
          </Badge>
        )}
        {entry.priority === "urgent" && <Badge tone="danger">{t("queue.urgent")}</Badge>}
        {entry.visitType !== "consultation" && <Badge tone="neutral">{t(`visitType.${entry.visitType}`)}</Badge>}
        {entry.department && <Badge tone="neutral">{entry.department.name}</Badge>}
        {showDoctor && entry.assigned && <Badge tone="brand" data-testid="doctor-chip">{entry.assigned.name}</Badge>}
      </div>
      {entry.journey === "being_seen" && entry.withName && <p className="text-sm text-muted">{t("queue.with", { name: entry.withName })}</p>}
      {after && step && !stepTo && <p className="text-sm text-muted">{t(`queue.next.${step}`)}</p>}
      {entry.journey === "waiting_doctor" && callBlocked && (
        <p className="text-[13px] font-semibold text-danger" data-testid="payment-first">
          {t("queue.payFirstReason")}{" "}
          {has("payment.record") && <Link to={`/finance/invoices/visits/${entry.id}`} className="underline">{t("today.next.takePayment")}</Link>}
        </p>
      )}
      {error && <p className="text-[13px] text-danger">{t(error)}</p>}

      {panel === "cancel" ? (
        <div className="flex flex-col gap-2 rounded-lg bg-canvas p-3">
          <SelectField label={t("queue.cancelReason")} value={reason} onChange={(e) => setReason(e.target.value as CancelReason)}>
            {CANCEL_REASONS.map((r) => <option key={r} value={r}>{t(`cancelReason.${r}`)}</option>)}
          </SelectField>
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" onClick={() => setPanel(null)}>{t("common.cancel")}</Button>
            <Button variant="danger" size="sm" disabled={busy} onClick={() => void act("cancel", reason)}>{t("queue.confirmCancel")}</Button>
          </div>
        </div>
      ) : panel === "end" ? (
        <EndVisitForm entry={entry} organizationId={organizationId} siteId={siteId} timezone={timeZone}
          onDone={(conflict) => { setPanel(null); onChanged(conflict); }} onCancel={() => setPanel(null)} />
      ) : panel === "leftOpen" || panel === "leave" || panel === "unpaid" ? (
        <div className="flex flex-col gap-2 rounded-lg bg-canvas p-3">
          <p className="text-[15px]">{t(panel === "leftOpen" ? "queue.leftOpenExplain" : panel === "leave" ? "queue.leaveExplain" : "queue.unpaidExplain")}</p>
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" onClick={() => setPanel(null)}>{t("common.cancel")}</Button>
            <Button variant="danger" size="sm" disabled={busy} onClick={() => void run(() => panel === "leftOpen"
              ? closeVisit(organizationId, entry, "left_open", null, newIdempotencyKey())
              : leaveQueue(organizationId, entry, panel === "leave" ? "left" : "unpaid", newIdempotencyKey()))}>
              {t(panel === "leave" ? "queue.confirmLeave" : "queue.confirmClose")}
            </Button>
          </div>
        </div>
      ) : panel === "assign" ? (
        <AssignForm entry={entry} organizationId={organizationId} siteId={siteId}
          onDone={(conflict) => { setPanel(null); onChanged(conflict); }} onCancel={() => setPanel(null)} />
      ) : (
        <div className="flex flex-wrap gap-2 pt-1">
          {entry.journey === "waiting_nurse" && has("triage.record") && (
            <Button size="sm" disabled={busy}
              onClick={() => void act("call", null, has("patient.read") ? () => navigate(`/patients/${entry.patient.id}#vitals`) : undefined)}>
              {t("queue.vitals")}
            </Button>
          )}
          {entry.journey === "waiting_doctor" && has("visit.close_clinical") && (
            <Button size="sm" disabled={busy || callBlocked} onClick={() => void act("call")}>{t("queue.call")}</Button>
          )}
          {entry.journey === "being_seen" && doctorStep && has("visit.close_clinical") && has("clinical.write") && (
            <Link to={`/visits/${entry.id}/notes?start=consultation`} className={buttonClass("primary", "sm")}>{t("queue.consultation")}</Link>
          )}
          {entry.journey === "being_seen" && !doctorStep && has("triage.record") && (
            <Button size="sm" disabled={busy} onClick={() => void act("send_to_doctor")}>{t("queue.sendToDoctor")}</Button>
          )}
          {entry.journey === "being_seen" && canEnd && (
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => setPanel("end")}>{t("queue.close")}</Button>
          )}
          {step && stepTo && <Link to={stepTo} className={buttonClass("primary", "sm")}>{t(`today.next.${step}`)}</Link>}
        </div>
      )}
    </Card>
  );
}

/** The card's "⋯" menu. Closes on Escape or a click outside. */
function CardMenu({ name, items }: { name: string; items: { key: string; label: TranslationKey; onClick?: () => void; to?: string }[] }) {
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

  const itemClass = "flex min-h-11 w-full items-center rounded-[10px] px-3 text-left text-[15px] text-ink hover:bg-canvas";
  return (
    <div ref={box} className="relative">
      <button type="button" aria-expanded={open} aria-haspopup="true" aria-label={t("queue.more", { name })} title={t("queue.moreShort")}
        onClick={() => setOpen(!open)}
        className="flex size-11 items-center justify-center rounded-[10px] border-2 border-line text-ink hover:border-ink">
        <MoreHorizontal aria-hidden className="size-5" />
      </button>
      {open && (
        <ul className="absolute right-0 z-20 mt-1 flex min-w-60 flex-col rounded-card border-2 border-ink bg-surface p-1.5 shadow-lg">
          {items.map((item) => (
            <li key={item.key}>
              {item.to
                ? <Link to={item.to} className={itemClass} onClick={() => setOpen(false)}>{t(item.label)}</Link>
                : <button type="button" className={itemClass} onClick={() => { setOpen(false); item.onClick?.(); }}>{t(item.label)}</button>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function AssignForm({ entry, organizationId, siteId, onDone, onCancel }: {
  entry: QueueEntry; organizationId: string; siteId: string; onDone: (conflict: boolean) => void; onCancel: () => void;
}) {
  const { t } = useI18n();
  const [urgent, setUrgent] = useState(entry.priority === "urgent");
  const [departmentId, setDepartmentId] = useState(entry.department?.id ?? "");
  const [assigned, setAssigned] = useState(entry.assigned?.membershipId ?? "");
  const [departments, setDepartments] = useState<{ id: string; name: string }[]>([]);
  const [clinicians, setClinicians] = useState<Clinician[]>([]);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    Promise.all([listSiteDepartments(organizationId, siteId), listSiteClinicians(organizationId, siteId)])
      .then(([d, c]) => { setDepartments(d); setClinicians(c); }, (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, siteId]);

  async function save() {
    setBusy(true);
    try {
      await updateAssignment(organizationId, entry, { urgent, departmentId: departmentId || null, assignedMembershipId: assigned || null },
        newIdempotencyKey());
      onDone(false);
    } catch (caught) {
      const code = errorMessageKey(caught);
      if (code === "error.CONFLICT") onDone(true);
      else { setError(code); setBusy(false); }
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg bg-canvas p-3">
      {error && <p className="text-[13px] text-danger">{t(error)}</p>}
      <label className="flex min-h-11 items-center gap-2 text-[15px]">
        <input type="checkbox" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} className="size-4 accent-brand" />
        {t("checkin.urgent")}
      </label>
      {departments.length > 0 && (
        <SelectField label={t("checkin.department")} value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
          <option value="">{t("checkin.none")}</option>
          {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </SelectField>
      )}
      <SelectField label={t("checkin.clinician")} value={assigned} onChange={(e) => setAssigned(e.target.value)}>
        <option value="">{t("checkin.anyone")}</option>
        {clinicians.map((c) => <option key={c.membershipId} value={c.membershipId}>{c.name}</option>)}
      </SelectField>
      <div className="flex gap-2">
        <Button variant="secondary" size="sm" onClick={onCancel}>{t("common.cancel")}</Button>
        <Button size="sm" disabled={busy} onClick={() => void save()}>{t("common.save")}</Button>
      </div>
    </div>
  );
}
