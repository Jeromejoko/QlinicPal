import { useCallback, useEffect, useRef, useState } from "react";
import { Link, Navigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { SelectField } from "@/components/ui/Field";
import { siteToday } from "@/features/appointments/api";
import { patientAge, patientName } from "@/features/patients/format";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import {
  CANCEL_REASONS, listQueue, listSiteClinicians, listSiteDepartments, loadSites, moveVisit, updateAssignment,
  type CancelReason, type Clinician, type QueueEntry, type Site, type VisitAction,
} from "./api";
import { closeVisit, NURSE_ONLY_TYPES } from "./closure";
import { EndVisitForm } from "./EndVisitForm";
import { rememberedSite, rememberSite } from "./site";

const REFRESH_MS = 15_000;

/** 03.08 / 03.10: the waiting room of one site, as three columns. No clinical content. */
export function QueuePage() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const has = (p: string) => clinic?.permissions.has(p) ?? false;
  const canSee = has("queue.manage") || has("visit.assign");
  const [sites, setSites] = useState<Site[] | null>(null);
  const [siteId, setSiteId] = useState("");
  const [entries, setEntries] = useState<QueueEntry[] | null>(null);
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

  const refresh = useCallback(async () => {
    if (!organizationId || !siteId) return;
    const request = ++latest.current;
    try {
      const list = await listQueue(organizationId, siteId);
      if (request === latest.current) {
        setEntries(list);
        setError(null);
      }
    } catch (caught) {
      if (request === latest.current) setError(errorMessageKey(caught));
    }
  }, [organizationId, siteId]);

  // Keep the queue fresh: colleagues call patients from other screens.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    void refresh();
    const timer = setInterval(() => { void refresh(); setNow(Date.now()); }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  if (clinic && !canSee) return <Navigate to="/dashboard" replace />;

  const columns: { key: string; title: TranslationKey; empty: TranslationKey; items: QueueEntry[] }[] = [
    { key: "triage", title: "queue.waitingNurse", empty: "queue.emptyWaiting",
      items: entries?.filter((e) => e.status === "checked_in" && e.waitingFor === "triage") ?? [] },
    { key: "doctor", title: "queue.waitingDoctor", empty: "queue.emptyWaiting",
      items: entries?.filter((e) => e.status === "checked_in" && e.waitingFor === "doctor") ?? [] },
    { key: "care", title: "queue.inCare", empty: "queue.emptyCare", items: entries?.filter((e) => e.status === "in_care") ?? [] },
  ];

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
            <Link to="/patients" className="inline-flex min-h-11 items-center rounded-lg bg-brand px-4.5 text-[15px] font-semibold text-white hover:bg-brand-hover">
              {t("queue.newArrival")}
            </Link>
          )}
        </div>
      </div>
      {error && <Alert>{t(error)}</Alert>}
      {notice && <div role="status" className="rounded-lg bg-danger-soft px-4 py-3 text-[15px] text-danger">{t(notice)}</div>}
      {!entries && !error && <p className="text-muted">{t("common.loading")}</p>}
      {entries && organizationId && (
        <div className="grid gap-4 lg:grid-cols-3">
          {columns.map((col) => (
            <section key={col.key} aria-labelledby={`col-${col.key}`} className="flex flex-col gap-3">
              <h2 id={`col-${col.key}`} className="flex items-center justify-between text-sm font-semibold text-muted">
                {t(col.title)} <span className="rounded-full bg-line-soft px-2 py-0.5 text-[13px]">{col.items.length}</span>
              </h2>
              {col.items.length === 0 && <p className="rounded-lg border border-dashed border-line p-4 text-sm text-muted">{t(col.empty)}</p>}
              {col.items.map((entry) => (
                <QueueCard key={entry.id} entry={entry} now={now} organizationId={organizationId} siteId={siteId} has={has}
                  timeZone={sites?.find((s) => s.id === siteId)?.timezone ?? "Africa/Douala"}
                  onChanged={(conflict) => { setNotice(conflict ? "queue.changed" : null); void refresh(); }} />
              ))}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

function QueueCard({ entry, now, organizationId, siteId, timeZone, has, onChanged }: {
  entry: QueueEntry; now: number; organizationId: string; siteId: string; timeZone: string; has: (p: string) => boolean;
  onChanged: (conflict: boolean) => void;
}) {
  const { t, locale } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState<CancelReason>("left_without_being_seen");
  const [assigning, setAssigning] = useState(false);
  const [ending, setEnding] = useState(false);
  const [closingLeftOpen, setClosingLeftOpen] = useState(false);
  const since = entry.status === "in_care" && entry.calledAt ? entry.calledAt : entry.checkedInAt;
  const minutes = Math.max(0, Math.floor((now - new Date(since).getTime()) / 60_000));
  const time = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { timeStyle: "short", timeZone });
  const waiting = entry.status === "checked_in";
  const doctorStep = entry.waitingFor === "doctor";
  // 03.12: a visit still open from an earlier day (site time).
  const arrivedOn = siteToday(timeZone, new Date(entry.checkedInAt));
  const leftOpen = arrivedOn < siteToday(timeZone, new Date(now));
  const canEnd = entry.status === "in_care"
    && (doctorStep ? has("visit.close_clinical") : NURSE_ONLY_TYPES.includes(entry.visitType) && has("triage.record"));
  const canCloseLeftOpen = leftOpen && (has("queue.manage") || has("visit.assign"));

  async function act(action: VisitAction, cancelReason: CancelReason | null = null) {
    setBusy(true);
    setError(null);
    try {
      await moveVisit(organizationId, entry, action, cancelReason, newIdempotencyKey());
      onChanged(false);
    } catch (caught) {
      const code = errorMessageKey(caught);
      if (code === "error.CONFLICT" || code === "error.INVALID_TRANSITION") onChanged(true);
      else setError(code);
      setBusy(false);
    }
  }

  async function closeLeftOpen() {
    setBusy(true);
    setError(null);
    try {
      await closeVisit(organizationId, entry, "left_open", null, newIdempotencyKey());
      onChanged(false);
    } catch (caught) {
      const code = errorMessageKey(caught);
      if (code === "error.CONFLICT" || code === "error.INVALID_TRANSITION") onChanged(true);
      else setError(code);
      setBusy(false);
    }
  }

  const actions: { action: VisitAction; label: TranslationKey; primary?: boolean; allowed: boolean }[] = waiting
    ? [{ action: "call", label: "queue.call", primary: true,
        // D12: the server refuses anyway; the button waits until the visit is paid.
        allowed: has(doctorStep ? "visit.close_clinical" : "triage.record") && !(doctorStep && entry.paymentRequired) }]
    : [
      { action: "send_to_doctor", label: "queue.sendToDoctor", primary: true, allowed: !doctorStep && has("triage.record") },
      { action: "return", label: "queue.return", allowed: has("queue.manage") },
    ];

  return (
    <Card className={`flex flex-col gap-2 p-4 ${entry.priority === "urgent" ? "border-danger" : ""}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col">
          <span className="font-semibold">
            {has("patient.read")
              ? <Link to={`/patients/${entry.patient.id}`} className="hover:underline">{patientName(entry.patient)}</Link>
              : patientName(entry.patient)}
          </span>
          <span className="text-sm text-muted">{t(`patients.sex.${entry.patient.sex}`)} · {patientAge(t, entry.patient)} · {t(`visitType.${entry.visitType}`)}</span>
        </div>
        <span className="font-mono text-2xl font-bold" aria-label={t("queue.ticket", { n: entry.ticketNumber })}>{entry.ticketNumber}</span>
      </div>
      <div className="flex flex-wrap gap-2">
        {leftOpen && (
          <Badge tone="danger">
            {t("queue.since", { date: new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "medium", timeZone: "UTC" })
              .format(new Date(`${arrivedOn}T00:00:00Z`)) })}
          </Badge>
        )}
        {entry.priority === "urgent" && <Badge tone="danger">{t("queue.urgent")}</Badge>}
        {entry.department && <Badge tone="neutral">{entry.department.name}</Badge>}
        {entry.assigned && <Badge tone="brand">{entry.assigned.name}</Badge>}
        {entry.paymentState && (
          <Badge tone={entry.paymentState === "paid" ? "success" : "neutral"}>
            {t(entry.paymentState === "paid" ? "queue.paid" : "queue.unpaid")}
          </Badge>
        )}
      </div>
      {waiting && doctorStep && entry.paymentRequired && (
        <p className="text-[13px] font-semibold text-danger" data-testid="payment-first">{t("queue.payFirst")}</p>
      )}
      {!leftOpen && <p className="text-sm text-muted">
        {waiting
          ? t("queue.waitingSince", { time: time.format(new Date(entry.checkedInAt)), minutes })
          : t("queue.withSince", { name: entry.withName ?? "?", minutes })}
      </p>}
      {error && <p className="text-[13px] text-danger">{t(error)}</p>}

      {cancelling ? (
        <div className="flex flex-col gap-2 rounded-lg bg-canvas p-3">
          <SelectField label={t("queue.cancelReason")} value={reason} onChange={(e) => setReason(e.target.value as CancelReason)}>
            {CANCEL_REASONS.map((r) => <option key={r} value={r}>{t(`cancelReason.${r}`)}</option>)}
          </SelectField>
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" onClick={() => setCancelling(false)}>{t("common.cancel")}</Button>
            <Button variant="danger" size="sm" disabled={busy} onClick={() => void act("cancel", reason)}>{t("queue.confirmCancel")}</Button>
          </div>
        </div>
      ) : ending ? (
        <EndVisitForm entry={entry} organizationId={organizationId} siteId={siteId} timezone={timeZone}
          onDone={(conflict) => { setEnding(false); onChanged(conflict); }} onCancel={() => setEnding(false)} />
      ) : closingLeftOpen ? (
        <div className="flex flex-col gap-2 rounded-lg bg-canvas p-3">
          <p className="text-[15px]">{t("queue.leftOpenExplain")}</p>
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" onClick={() => setClosingLeftOpen(false)}>{t("common.cancel")}</Button>
            <Button variant="danger" size="sm" disabled={busy} onClick={() => void closeLeftOpen()}>{t("queue.confirmLeftOpen")}</Button>
          </div>
        </div>
      ) : assigning ? (
        <AssignForm entry={entry} organizationId={organizationId} siteId={siteId}
          onDone={(conflict) => { setAssigning(false); onChanged(conflict); }} onCancel={() => setAssigning(false)} />
      ) : (
        <div className="flex flex-wrap gap-2 pt-1">
          {actions.filter((a) => a.allowed).map((a) => (
            <Button key={a.action} variant={a.primary ? "primary" : "secondary"} size="sm" disabled={busy} onClick={() => void act(a.action)}>
              {t(a.label)}
            </Button>
          ))}
          {canEnd && <Button size="sm" disabled={busy} onClick={() => setEnding(true)}>{t("queue.close")}</Button>}
          {entry.status === "in_care" && doctorStep && has("visit.close_clinical") && has("clinical.write") && (
            <Link to={`/visits/${entry.id}/notes?start=consultation`}
              className="inline-flex min-h-9 items-center rounded-lg bg-brand px-3 text-[13px] font-semibold text-white hover:bg-brand-hover">
              {t("queue.consultation")}
            </Link>
          )}
          {has("triage.record") && has("patient.read") && (
            <Link to={`/patients/${entry.patient.id}#vitals`}
              className="inline-flex min-h-9 items-center rounded-lg border border-line-strong bg-surface px-3 text-[13px] font-semibold text-ink hover:bg-canvas">
              {t("queue.vitals")}
            </Link>
          )}
          {canCloseLeftOpen && (
            <Button variant="secondary" size="sm" onClick={() => setClosingLeftOpen(true)}>{t("queue.closeLeftOpen")}</Button>
          )}
          {has("visit.assign") && (
            <Button variant="secondary" size="sm" onClick={() => setAssigning(true)}>{t("queue.assign")}</Button>
          )}
          {waiting && has("queue.manage") && (
            <Button variant="secondary" size="sm" onClick={() => setCancelling(true)}>{t("queue.cancel")}</Button>
          )}
        </div>
      )}
    </Card>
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
