import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router";
import { MoreHorizontal } from "lucide-react";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { SelectField } from "@/components/ui/Field";
import { useMoney } from "@/features/billing/format";
import { recordVitalSigns } from "@/features/clinical/api";
import type { CurrencyCode } from "@/lib/money";
import { patientAge, patientName } from "@/features/patients/format";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { markNoShow, type Appointment } from "@/features/appointments/api";
import {
  CANCEL_REASONS, leaveQueue, listSiteClinicians, listSiteDepartments, loadSites, moveVisit, updateAssignment,
  type CancelReason, type Clinician, type Site, type Visit, type VisitType,
} from "./api";
import {
  arriveVisit, BOARD_COLUMNS, boardColumns, bookedKey, completeAfterVisit, loadReceptionBoard, mayArrive,
  removeWalkInCard, settleOf, storedDraft, visitTags, type BoardColumn, type BookedCard, type ReceptionBoard, type VisitCard,
} from "./board";
import { cardFlowEntry } from "./flow";
import { NextButton, VitalsDialog } from "./FlowActions";
import { minutesSince, WAIT_CLASS, waitTone } from "./journey";
import { rememberedSite, rememberSite } from "./site";
import type { PayDraft, VitalsDraft } from "./ArrivalDialog";
import { mayCheckIn } from "./services";
import { ServiceLists } from "./ServiceLists";

const WalkInDialog = lazy(() => import("./ArrivalDialog").then((m) => ({ default: m.WalkInDialog })));
const PayDialog = lazy(() => import("./ArrivalDialog").then((m) => ({ default: m.PayDialog })));
const BookedVitalsDialog = lazy(() => import("./ArrivalDialog").then((m) => ({ default: m.BookedVitalsDialog })));
const BookedAppointmentDialog = lazy(() => import("@/features/appointments/BookedAppointmentDialog")
  .then((m) => ({ default: m.BookedAppointmentDialog })));

/** Live: read again every 5 seconds, and at once when the page comes back into view. */
const REFRESH_MS = 5_000;

const COLUMN_TITLE: Record<BoardColumn, TranslationKey> = {
  booked: "board.booked", waiting: "board.waiting", with_doctor: "board.withDoctor", after: "board.after",
};
const COLUMN_EMPTY: Record<BoardColumn, TranslationKey> = {
  booked: "board.emptyBooked", waiting: "board.emptyWaiting", with_doctor: "board.emptyWithDoctor", after: "board.emptyAfter",
};

/** Who works the board (the server's private.can_work_board). */
const BOARD_PERMISSIONS = ["queue.manage", "visit.assign", "visit.checkin", "payment.record", "invoice.bill_later",
  "visit.close_clinical", "lab.worklist.read", "pharmacy.dispense"];

/**
 * Reception queue (docs/feature-specs/reception-queue.md, queue-arrival-controls.md): one board of four columns for
 * today at one site (tabs on a phone): Booked → Waiting for doctor → With doctor → After visit. A Booked card has Pay,
 * Vital signs (optional) and Next; Next is the arrival, with a line number per doctor. No clinical content.
 * `?arrive=walk-in` (from Today) opens "Check a patient in"; `?focus=<appointment id>` (from Today or the calendar)
 * shows that patient's card.
 */
export function QueuePage() {
  const { t } = useI18n();
  const ops = useI18nArea("ops");
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const has = useCallback((p: string) => clinic?.permissions.has(p) ?? false, [clinic]);
  const canSee = BOARD_PERMISSIONS.some(has);
  const [params, setParams] = useSearchParams();
  const [sites, setSites] = useState<Site[] | null>(null);
  const [siteId, setSiteId] = useState("");
  const [board, setBoard] = useState<ReceptionBoard | null>(null);
  const [tab, setTab] = useState<BoardColumn | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [notice, setNotice] = useState<{ text: string; tone: "ok" | "warn" } | null>(null);
  const [walkIn, setWalkIn] = useState(false);
  const [served, setServed] = useState(0);
  const [focused, setFocused] = useState<string | null>(null);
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
      const b = await loadReceptionBoard(organizationId, siteId);
      if (request === latest.current) {
        setBoard(b);
        setError(null);
        setNow(Date.now());
      }
    } catch (caught) {
      if (request === latest.current) setError(errorMessageKey(caught));
    }
  }, [organizationId, siteId]);

  // Live board: colleagues pay, start and end visits from other screens.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    void refresh();
    const timer = setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, REFRESH_MS);
    const back = () => { if (document.visibilityState === "visible") void refresh(); };
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => { clearInterval(timer); window.removeEventListener("focus", back); document.removeEventListener("visibilitychange", back); };
  }, [refresh]);

  // "Check a patient in" from Today, or "Open in queue" from Today or the calendar (an older "?arrive=<id>" link too).
  const wanted = params.get("focus") ?? params.get("arrive");
  useEffect(() => {
    if (!wanted || !board) return;
    const booked = board.booked.find((b) => b.appointmentId === wanted);
    const visit = board.visits.find((v) => v.appointmentId === wanted);
    /* eslint-disable react-hooks/set-state-in-effect -- does what the link asked for, once */
    if (wanted === "walk-in") setWalkIn(true);
    else if (booked || visit) {
      setTab(booked ? "booked" : visit!.column);
      setFocused(booked ? bookedKey(booked) : visit!.id);
    }
    /* eslint-enable react-hooks/set-state-in-effect */
    setParams((p) => { p.delete("arrive"); p.delete("focus"); return p; }, { replace: true });
  }, [wanted, board, setParams]);

  if (clinic && !canSee) return <Navigate to="/today" replace />;

  const timeZone = board?.timezone ?? sites?.find((s) => s.id === siteId)?.timezone ?? "Africa/Douala";
  const columns = board ? boardColumns(board) : null;
  // On a phone one column shows at a time: the one chosen, else the first with someone in it.
  const shown = tab ?? BOARD_COLUMNS.find((c) => (columns?.[c].length ?? 0) > 0) ?? "booked";
  const changed = (conflict: boolean) => {
    setNotice(conflict ? { text: t("queue.changed"), tone: "warn" } : null);
    void refresh();
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[26px] font-bold">{t("queue.title")}</h1>
          {ops && <p className="text-muted">{t("board.intro")}</p>}
        </div>
        <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:flex-wrap sm:items-end">
          {sites && sites.length > 1 && (
            <div className="w-full sm:w-56">
              <SelectField label={t("checkin.site")} value={siteId}
                onChange={(e) => { setSiteId(e.target.value); setBoard(null); if (organizationId) rememberSite(organizationId, e.target.value); }}>
                {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </SelectField>
            </div>
          )}
          {(mayArrive(has) || (board?.services ?? []).some((s) => s.service !== "consultation" && mayCheckIn(s.service, has))) && siteId && (
            <Button onClick={() => setWalkIn(true)} data-testid="board-check-in">{t("today.action.checkIn")}</Button>
          )}
        </div>
      </div>
      {error && <Alert>{t(error)}</Alert>}
      {notice && (
        <div role="status" className={`rounded-lg px-4 py-3 text-[15px] ${notice.tone === "warn" ? "bg-danger-soft text-danger" : "bg-success-soft text-success"}`}>
          {notice.text}
        </div>
      )}
      {(!board || !ops) && !error && <p className="text-muted">{t("common.loading")}</p>}
      {board && columns && ops && organizationId && (
        <>
          <div role="tablist" aria-label={t("queue.title")} className="flex flex-wrap gap-2 lg:hidden">
            {BOARD_COLUMNS.map((c) => (
              <button key={c} type="button" role="tab" aria-selected={c === shown} aria-controls={`col-${c}`}
                onClick={() => setTab(c)}
                className={`min-h-11 shrink-0 rounded-full border-2 px-4 text-[15px] font-semibold ${
                  c === shown ? "border-ink bg-ink text-white" : "border-line bg-surface text-ink hover:border-ink"}`}>
                {t(COLUMN_TITLE[c])} · {columns[c].length}
              </button>
            ))}
          </div>
          <div className="grid gap-4 lg:grid-cols-4">
            {BOARD_COLUMNS.map((c) => (
              <section key={c} id={`col-${c}`} aria-labelledby={`col-${c}-title`} data-testid={`board-col-${c}`}
                className={`${c === shown ? "flex" : "hidden"} flex-col gap-3 lg:flex`}>
                <h2 id={`col-${c}-title`} className="flex items-center justify-between text-sm font-semibold text-muted">
                  {t(COLUMN_TITLE[c])} <span className="rounded-full bg-line-soft px-2 py-0.5 text-[13px]">{columns[c].length}</span>
                </h2>
                {columns[c].length === 0 && <p className="rounded-lg border border-dashed border-line p-4 text-sm text-muted">{t(COLUMN_EMPTY[c])}</p>}
                {columns[c].map((card) => card.kind === "booked"
                  ? <BookedCardView key={bookedKey(card)} card={card} now={now} organizationId={organizationId} siteId={siteId}
                      timeZone={timeZone} currency={board.currency} has={has} focused={focused === bookedKey(card)}
                      onChanged={changed}
                      onArrived={(name, vitalsSaved) => {
                        setNotice(vitalsSaved ? { text: t("board.arrived", { name }), tone: "ok" }
                          : { text: t("board.vitalsNotSaved", { name }), tone: "warn" });
                        void refresh();
                      }} />
                  : <VisitCardView key={card.id} card={card} now={now} organizationId={organizationId} siteId={siteId}
                      timeZone={timeZone} has={has} focused={focused === card.id} onChanged={changed} />)}
              </section>
            ))}
          </div>
          <ServiceLists organizationId={organizationId} siteId={siteId} has={has} refreshKey={served} />
        </>
      )}
      <Suspense fallback={null}>
        {walkIn && organizationId && siteId && (
          <WalkInDialog organizationId={organizationId} siteId={siteId} has={has} services={board?.services}
            onClose={() => setWalkIn(false)}
            onAdded={(name, sent) => {
              setWalkIn(false);
              if (sent) {
                setNotice({ text: t("svc.sent", { number: sent.label, name, service: t(`svc.name.${sent.service}`) }), tone: "ok" });
                setServed((n) => n + 1);
              } else {
                setTab("booked");
                setNotice({ text: t("board.added", { name }), tone: "ok" });
              }
              void refresh();
            }} />
        )}
      </Suspense>
    </div>
  );
}

const nameLink = (has: (p: string) => boolean, id: string, name: string) => has("patient.read")
  ? <Link to={`/patients/${id}`} className="hover:underline">{name}</Link> : name;

/** Scrolls a card asked for by a link into view, once. */
function useFocus(focused: boolean, id: string) {
  useEffect(() => { if (focused) document.getElementById(id)?.scrollIntoView?.({ block: "center", behavior: "smooth" }); }, [focused, id]);
  return id;
}
const FOCUS_RING = "ring-4 ring-brand";

const CHOICE_TONE = { paid: "success", invoiced: "brand", free: "neutral", unpaid: "danger" } as const;

/**
 * Column 1: a booked appointment of today, or a walk-in. Pay (the four choices), Vital signs (optional, held on the card)
 * and Check in. Check in with no payment chosen opens the Pay popup first; vital signs never hold anyone. The "⋯" menu
 * of an appointment (queue-board-buttons.md): Reschedule, Cancel (with a reason), Did not come (once its time is past).
 */
function BookedCardView({ card, now, organizationId, siteId, timeZone, currency, has, focused, onChanged, onArrived }: {
  card: BookedCard; now: number; organizationId: string; siteId: string; timeZone: string; currency: string; has: (p: string) => boolean;
  focused: boolean; onChanged: (conflict: boolean) => void; onArrived: (name: string, vitalsSaved: boolean) => void;
}) {
  const { t, locale } = useI18n();
  const domId = useFocus(focused, `card-${bookedKey(card)}`);
  const money = useMoney();
  const [pay, setPay] = useState<PayDraft | null>(() => storedDraft(card));
  const [vitals, setVitals] = useState<VitalsDraft | null>(null);
  const [urgent, setUrgent] = useState(false);
  const [dialog, setDialog] = useState<"pay" | "next" | "vitals" | "move" | "cancel" | null>(null);
  const [askNoShow, setAskNoShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const key = useRef(newIdempotencyKey());
  const name = patientName(card.patient);
  const desk = mayArrive(has);
  const time = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { hour: "2-digit", minute: "2-digit", timeZone })
    .format(new Date(card.startsAt));

  async function next(draft: PayDraft, isUrgent: boolean, held: VitalsDraft | null) {
    setDialog(null);
    setBusy(true);
    setError(null);
    try {
      const v = await arriveVisit(organizationId, {
        facilityId: siteId, urgent: isUrgent, settle: draft.prepaid ? "none" : settleOf(draft.choice),
        ...(card.appointmentId ? { appointment: { id: card.appointmentId, rowVersion: card.rowVersion } } : { walkInId: card.walkInId! }),
        method: draft.method ?? null, provider: draft.provider ?? null, reference: draft.reference ?? null,
        payerKind: draft.payerKind ?? null, payerName: draft.payerName ?? null, dueOn: draft.dueOn ?? null,
      }, key.current);
      let saved = true;
      if (held) {
        try {
          await recordVitalSigns(organizationId, v.visitId, held.measures, held.note, `${key.current}:vitals`);
        } catch {
          saved = false;
        }
      }
      onArrived(name, saved);
    } catch (caught) {
      const code = errorMessageKey(caught);
      key.current = newIdempotencyKey();
      setBusy(false);
      if (code === "error.CONFLICT" || code === "error.INVALID_TRANSITION" || code === "error.APPOINTMENT_CLOSED") onChanged(true);
      else setError(code);
    }
  }
  async function noShow() {
    if (!card.appointmentId) return;
    setBusy(true);
    setError(null);
    try {
      await markNoShow(organizationId, { id: card.appointmentId, rowVersion: card.rowVersion } as Appointment, newIdempotencyKey());
      onChanged(false);
    } catch (caught) {
      const code = errorMessageKey(caught);
      setBusy(false);
      setAskNoShow(false);
      if (code === "error.CONFLICT" || code === "error.APPOINTMENT_CLOSED") onChanged(true);
      else setError(code);
    }
  }
  // Only what this person may do is listed.
  const manage = !!card.appointmentId && has("appointment.manage");
  const menu = ([
    { key: "reschedule", label: "qb.reschedule", show: manage, onClick: () => setDialog("move") },
    { key: "cancel-appointment", label: "qb.cancelAppointment", show: manage, onClick: () => setDialog("cancel") },
    { key: "no-show", label: "qb.noShow", show: manage && new Date(card.startsAt).getTime() <= now, onClick: () => setAskNoShow(true) },
  ] satisfies MenuItem[]).filter((m) => m.show);
  async function remove() {
    if (!card.walkInId) return;
    setBusy(true);
    try {
      await removeWalkInCard(organizationId, card.walkInId, newIdempotencyKey());
      onChanged(false);
    } catch (caught) {
      setError(errorMessageKey(caught));
      setBusy(false);
    }
  }

  return (
    <Card id={domId} className={`flex flex-col gap-2 p-4 ${focused ? FOCUS_RING : ""}`} data-testid="booked-card">
      <div className="flex items-start gap-3">
        {card.appointmentId
          ? <span className="font-mono text-xl leading-none font-bold" data-testid="booked-time">{time}</span>
          : <Badge tone="neutral" data-testid="walk-in-chip">{t("board.walkIn")}</Badge>}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="min-w-0 font-semibold break-words">{nameLink(has, card.patient.id, name)}</span>
          <span className="text-sm text-muted">{t(`patients.sex.${card.patient.sex}`)} · {patientAge(t, card.patient)}</span>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {card.doctorName && <Badge tone="brand" data-testid="doctor-chip">{card.doctorName}</Badge>}
        {card.appointmentType !== "consultation" && <Badge tone="neutral">{t(`visitType.${card.appointmentType as VisitType}`)}</Badge>}
        {card.incomplete && <Badge tone="warning" data-testid="patient-incomplete">{t("incomplete.badge")}</Badge>}
        {urgent && <Badge tone="danger">{t("queue.urgent")}</Badge>}
        {card.creditMinor > 0 && card.prepaidMinor < card.feeMinor && (
          <span className="flex flex-wrap items-center gap-1" data-testid="booked-credit">
            <Badge tone="success">{t("prepay.board.credit", { amount: money(card.creditMinor, currency as CurrencyCode) })}</Badge>
            <span className="text-[13px] text-muted">{t("prepay.board.creditHelp")}</span>
          </span>
        )}
      </div>
      {error && <p role="alert" className="text-[13px] text-danger">{t(error)}</p>}
      {askNoShow && (
        <div className="flex flex-col gap-2 rounded-lg bg-canvas p-3" data-testid="no-show-confirm">
          <p className="text-[15px]">{t("qb.noShowAsk", { name })}</p>
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" onClick={() => setAskNoShow(false)}>{t("qb.back")}</Button>
            <Button variant="danger" size="sm" disabled={busy} onClick={() => void noShow()} data-testid="no-show-yes">
              {t("qb.noShowConfirm")}
            </Button>
          </div>
        </div>
      )}
      {!desk && !askNoShow && menu.length > 0 && <div className="flex justify-end"><CardMenu name={name} items={menu} /></div>}
      {desk && !askNoShow && (
        <div className="flex flex-wrap items-center gap-2 pt-1" data-testid="booked-controls">
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => setDialog("pay")} data-testid="booked-pay"
            data-choice={pay?.choice ?? ""} aria-label={`${t("board.pay")} · ${name}`}>
            {pay ? <Badge tone={CHOICE_TONE[pay.choice]}>{pay.prepaid ? t("prepay.board.prepaid") : t(`board.choice.${pay.choice}`)}</Badge>
              : t("board.pay")}
          </Button>
          {has("triage.record") && (
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => setDialog("vitals")} data-testid="booked-vitals"
              data-done={vitals ? "true" : "false"} aria-label={`${t("board.vitals")} · ${name}`}>
              {t(vitals ? "board.vitalsTaken" : "board.vitalsNotDone")}
            </Button>
          )}
          <Button size="sm" variant={pay ? "primary" : "secondary"} disabled={busy} data-testid="booked-next"
            aria-label={t("board.nextFor", { name })}
            onClick={() => (pay ? void next(pay, urgent, vitals) : setDialog("next"))}>
            {t("board.next")}
          </Button>
          {card.walkInId && (
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => void remove()} data-testid="walk-in-remove"
              aria-label={t("board.removeFor", { name })}>{t("board.remove")}</Button>
          )}
          {menu.length > 0 && <CardMenu name={name} items={menu} />}
        </div>
      )}
      <Suspense fallback={null}>
        {(dialog === "pay" || dialog === "next") && (
          <PayDialog name={name} organizationId={organizationId} siteId={siteId} timeZone={timeZone} has={has}
            dueMinor={card.feeMinor} currency={currency} next={dialog === "next"} urgent={urgent} vitals={vitals}
            onClose={() => setDialog(null)}
            onChosen={(draft, isUrgent, held) => {
              setPay(draft);
              setUrgent(isUrgent);
              setVitals(held);
              if (dialog === "next") void next(draft, isUrgent, held);
              else setDialog(null);
            }} />
        )}
        {(dialog === "move" || dialog === "cancel") && card.appointmentId && (
          <BookedAppointmentDialog organizationId={organizationId} appointmentId={card.appointmentId} patient={card.patient}
            mode={dialog} title={`${t(dialog === "move" ? "qb.reschedule" : "qb.cancelAppointment")} · ${name}`}
            onClose={() => setDialog(null)} onChanged={() => { setDialog(null); onChanged(false); }} />
        )}
        {dialog === "vitals" && (
          <BookedVitalsDialog name={name} organizationId={organizationId} initial={vitals} onClose={() => setDialog(null)}
            onCapture={(v) => { setVitals(v); setDialog(null); }} />
        )}
      </Suspense>
    </Card>
  );
}

type Panel = "cancel" | "assign" | "leave" | null;
type Dialog = "settle" | "vitals" | null;
const asVisit = (c: VisitCard) => ({ id: c.id, rowVersion: c.rowVersion }) as Visit;

/** Columns 2-4: a visit of today, with the doctor's tag; Vitals (optional) and Start, End visit, or the after-visit tags. */
function VisitCardView({ card, now, organizationId, siteId, timeZone, has, focused, onChanged }: {
  card: VisitCard; now: number; organizationId: string; siteId: string; timeZone: string; has: (p: string) => boolean;
  focused: boolean; onChanged: (conflict: boolean) => void;
}) {
  const { t, locale } = useI18n();
  const domId = useFocus(focused, `card-${card.id}`);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [reason, setReason] = useState<CancelReason>("left_without_being_seen");
  const flow = cardFlowEntry(card);
  const name = patientName(card.patient);
  const open = card.column !== "after";
  const minutes = minutesSince(card.checkedInAt, now);

  async function run(task: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await task();
      setPanel(null);
      onChanged(false);
    } catch (caught) {
      const code = errorMessageKey(caught);
      if (code === "error.CONFLICT" || code === "error.INVALID_TRANSITION") onChanged(true);
      else setError(code);
    }
    setBusy(false);
  }
  async function cancelVisit() {
    // Someone with the doctor goes back to waiting first: only a waiting visit can be cancelled.
    const visit = card.status === "in_care" ? await moveVisit(organizationId, asVisit(card), "return", null, newIdempotencyKey()) : asVisit(card);
    await moveVisit(organizationId, visit, "cancel", reason, newIdempotencyKey());
  }
  // Only what this person may do is listed.
  const menu = ([
    { key: "assign", label: "queue.assign", show: open && has("visit.assign"), onClick: () => setPanel("assign") },
    { key: "left", label: "queue.patientLeft", show: open ? has("queue.manage") : has("queue.manage") || has("visit.assign"),
      onClick: () => setPanel(open ? "cancel" : "leave") },
  ] satisfies MenuItem[]).filter((m) => m.show);
  const done = () => { setDialog(null); onChanged(false); };
  const tags = visitTags(card);
  const unpaid = card.payTag === "to_pay" && mayArrive(has);
  const vitalsTime = card.vitalsAt && new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB",
    { hour: "2-digit", minute: "2-digit", timeZone }).format(new Date(card.vitalsAt));

  return (
    <Card id={domId} className={`flex flex-col gap-2 p-4 ${card.priority === "urgent" ? "border-danger" : ""} ${focused ? FOCUS_RING : ""}`}
      data-testid="queue-card">
      <div className="flex items-start gap-3">
        {card.serviceLabel ? (
          <span className="flex flex-col items-start gap-1">
            <span className="font-mono text-2xl leading-none font-bold" data-testid="queue-number">{card.serviceLabel}</span>
            {card.lineNumber !== null && (
              <span className="rounded-full bg-line-soft px-2 font-mono text-[13px] font-semibold"
                aria-label={t("board.line", { n: card.lineNumber })} data-testid="queue-line">#{card.lineNumber}</span>
            )}
          </span>
        ) : card.lineNumber !== null ? (
          <span className="font-mono text-3xl leading-none font-bold" aria-label={t("board.line", { n: card.lineNumber })}
            data-testid="queue-line">#{card.lineNumber}</span>
        ) : (
          <span className="font-mono text-3xl leading-none font-bold" aria-label={t("queue.ticket", { n: card.ticketNumber })}
            data-testid="queue-ticket">{card.ticketNumber}</span>
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="min-w-0 font-semibold break-words">{nameLink(has, card.patient.id, name)}</span>
          <span className="text-sm text-muted">
            {t(`patients.sex.${card.patient.sex}`)} · {patientAge(t, card.patient)}
            {card.column === "waiting" && <> · <span className={WAIT_CLASS[waitTone(minutes)]} data-testid="queue-wait"
              data-tone={waitTone(minutes)}>{t("queue.waitMin", { n: minutes })}</span></>}
          </span>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {card.priority === "urgent" && <Badge tone="danger">{t("queue.urgent")}</Badge>}
        {(card.withName ?? card.assigned?.name) && (
          <Badge tone="brand" data-testid="doctor-chip">{card.column === "with_doctor" ? card.withName ?? card.assigned?.name : card.assigned?.name ?? card.withName}</Badge>
        )}
        {card.column === "with_doctor" && <Badge tone="warning" data-testid="in-progress">{t("board.inProgress")}</Badge>}
        {card.visitType !== "consultation" && <Badge tone="neutral">{t(`visitType.${card.visitType as VisitType}`)}</Badge>}
        {card.department && <Badge tone="neutral">{card.department.name}</Badge>}
        {open && (card.hasVitals
          ? <Badge tone="success" data-testid="tag-vitals">{vitalsTime ? t("qb.vitalsAt", { time: vitalsTime }) : t("board.vitalsTaken")}</Badge>
          : <Badge tone="danger" data-testid="tag-vitals">{t("qb.vitalsMissing")}</Badge>)}
        {tags.map((tag) => (
          <Badge key={tag} tone={TAG_TONE[tag]} data-testid={`tag-${tag}`}>{t(`board.tag.${tag}`)}</Badge>
        ))}
        {card.feeMissing && card.column !== "after" && (has("service.catalog.manage")
          ? <Link to="/settings/services" className="text-[13px] font-semibold text-warning underline" data-testid="fee-missing">{t("flow.setFee")}</Link>
          : <span className="text-[13px] font-semibold text-warning" data-testid="fee-missing">{t("flow.setFee")}</span>)}
      </div>
      {card.column === "with_doctor" && card.waitingFor === "doctor" && has("visit.close_clinical") && has("clinical.write") && (
        <Link to={`/visits/${card.id}/notes?start=consultation`} className="text-sm font-semibold text-brand-hover underline">
          {t("queue.consultation")}
        </Link>
      )}
      {card.column === "after" && (
        <AfterTags card={card} has={has} busy={busy}
          onDone={() => void run(() => completeAfterVisit(organizationId, card, newIdempotencyKey()))} />
      )}
      {error && <p role="alert" className="text-[13px] text-danger">{t(error)}</p>}

      {panel === "cancel" ? (
        <div className="flex flex-col gap-2 rounded-lg bg-canvas p-3">
          <SelectField label={t("queue.cancelReason")} value={reason} onChange={(e) => setReason(e.target.value as CancelReason)}>
            {CANCEL_REASONS.map((r) => <option key={r} value={r}>{t(`cancelReason.${r}`)}</option>)}
          </SelectField>
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" onClick={() => setPanel(null)}>{t("common.cancel")}</Button>
            <Button variant="danger" size="sm" disabled={busy} onClick={() => void run(cancelVisit)}>{t("queue.confirmCancel")}</Button>
          </div>
        </div>
      ) : panel === "leave" ? (
        <div className="flex flex-col gap-2 rounded-lg bg-canvas p-3">
          <p className="text-[15px]">{t("queue.leaveExplain")}</p>
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" onClick={() => setPanel(null)}>{t("common.cancel")}</Button>
            <Button variant="danger" size="sm" disabled={busy}
              onClick={() => void run(() => leaveQueue(organizationId, asVisit(card), "left", newIdempotencyKey()))}>
              {t("queue.confirmLeave")}
            </Button>
          </div>
        </div>
      ) : panel === "assign" ? (
        <AssignForm card={card} organizationId={organizationId} siteId={siteId}
          onDone={(conflict) => { setPanel(null); onChanged(conflict); }} onCancel={() => setPanel(null)} />
      ) : (open || menu.length > 0 || unpaid) && (
        <div className="flex flex-wrap items-center gap-2 pt-1" data-testid="card-actions">
          {unpaid && (
            <Button variant="danger" size="sm" onClick={() => setDialog("settle")} data-testid="visit-pay"
              aria-label={t("board.settleTitle", { name })}>{t("board.pay")}</Button>
          )}
          {card.column === "waiting" && has("triage.record") && (
            <Button variant="secondary" size="sm" onClick={() => setDialog("vitals")} data-testid="board-vitals"
              aria-label={`${t("qb.doVitals")} · ${name}`}>{t("qb.doVitals")}</Button>
          )}
          <div className="flex flex-1 [&>button]:w-full">
            <NextButton entry={flow} organizationId={organizationId} siteId={siteId} timeZone={timeZone} has={has} onChanged={onChanged} />
          </div>
          {menu.length > 0 && <CardMenu name={name} items={menu} />}
        </div>
      )}
      <Suspense fallback={null}>
        {dialog === "settle" && (
          <PayDialog name={name} organizationId={organizationId} siteId={siteId} timeZone={timeZone} has={has} visitId={card.id}
            dueMinor={card.dueMinor} currency={card.currency} onClose={() => setDialog(null)} onSettled={done} />
        )}
        {dialog === "vitals" && <VitalsDialog entry={flow} organizationId={organizationId} onClose={() => setDialog(null)} onChanged={done} />}
      </Suspense>
    </Card>
  );
}

/**
 * Column 4, "Lab & meds" (finish-visit.md): each tag with its number and whether its work is complete (the lab's tests
 * finished, the signed prescription given out). One Done, only once every tag is complete; "Patient left" stays in ⋯.
 */
function AfterTags({ card, has, busy, onDone }: {
  card: VisitCard; has: (p: string) => boolean; busy: boolean; onDone: () => void;
}) {
  const { t } = useI18n();
  const rows = [
    card.afterLab && { tag: "lab" as const, ready: card.labDone,
      text: t(card.labDone ? "fin.labReady" : "fin.labWaiting", { number: card.afterLabLabel ?? "" }),
      link: card.labOrderId && has("lab.worklist.read") ? `/lab/orders/${card.labOrderId}` : null },
    card.afterPharmacy && { tag: "pharmacy" as const, ready: card.medsDone,
      text: t(card.medsDone ? "fin.medsReady" : "fin.medsWaiting", { number: card.afterPharmacyLabel ?? "" }),
      link: has("pharmacy.dispense") ? "/pharmacy" : null },
  ].filter((x) => !!x);
  if (rows.length === 0) return null;
  const complete = rows.every((x) => x.ready);
  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-col gap-2" data-testid="after-tags">
        {rows.map((x) => (
          <li key={x.tag} className="flex items-center gap-2 rounded-lg bg-canvas px-3 py-2" data-testid={`tag-${x.tag}`}>
            <Badge tone={x.ready ? "success" : "warning"}>{x.ready ? "✓" : "…"}</Badge>
            {x.link ? <Link to={x.link} className="font-semibold text-brand-hover underline">{x.text}</Link>
              : <span className="font-semibold">{x.text}</span>}
          </li>
        ))}
      </ul>
      <Button size="sm" disabled={busy || !complete} onClick={onDone} data-testid="after-done"
        aria-label={t("fin.doneFor", { name: patientName(card.patient) })}>{t("fin.done")}</Button>
      {!complete && <p className="text-[13px] text-muted">{t("fin.doneWhen")}</p>}
    </div>
  );
}

const TAG_TONE = { unpaid: "danger", invoiced: "brand", free: "neutral" } as const;

interface MenuItem { key: string; label: TranslationKey; show: boolean; onClick: () => void }

/** The card's "⋯" menu. Closes on Escape or a click outside. */
function CardMenu({ name, items }: { name: string; items: MenuItem[] }) {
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
        <ul role="menu" className="absolute right-0 z-20 mt-1 flex min-w-60 flex-col rounded-card border-2 border-ink bg-surface p-1.5 shadow-lg">
          {items.map((item) => (
            <li key={item.key}>
              <button type="button" role="menuitem" className={itemClass} data-testid={`menu-${item.key}`}
                onClick={() => { setOpen(false); item.onClick(); }}>{t(item.label)}</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function AssignForm({ card, organizationId, siteId, onDone, onCancel }: {
  card: VisitCard; organizationId: string; siteId: string; onDone: (conflict: boolean) => void; onCancel: () => void;
}) {
  const { t } = useI18n();
  const [urgent, setUrgent] = useState(card.priority === "urgent");
  const [departmentId, setDepartmentId] = useState(card.department?.id ?? "");
  const [assigned, setAssigned] = useState(card.assigned?.membershipId ?? "");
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
      await updateAssignment(organizationId, asVisit(card), { urgent, departmentId: departmentId || null, assignedMembershipId: assigned || null },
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
