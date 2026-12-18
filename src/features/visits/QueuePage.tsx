import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router";
import { MoreHorizontal } from "lucide-react";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { SelectField } from "@/components/ui/Field";
import { recordVitalSigns } from "@/features/clinical/api";
import { knownAge, titleCaseName } from "@/features/patients/format";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { markNoShow, type Appointment } from "@/features/appointments/api";
import { listSiteClinicians, listSiteDepartments, loadSites, updateAssignment, type Clinician, type Site, type Visit } from "./api";
import {
  arriveVisit, BOARD_COLUMNS, boardColumns, bookedKey, draftReady, callInTarget, completeAfterVisit, finishServiceVisitCard, LEFT_REASONS,
  loadReceptionBoard, mayArrive, NEXT_STOPS, patientLeft, paymentChip, positionKey, queuePositions, removeWalkInCard, setNextStop,
  settleOf, startVisit, statusChip, storedDraft, unpaidBeforeService, type BoardColumn, type BookedCard, type BoardPatient,
  type InRoom, type LeftReason, type NextStop, type PaymentChip, type ReceptionBoard, type VisitCard,
} from "./board";
import { cardFlowEntry } from "./flow";
import { FlowDialog } from "./FlowDialogs";
import { PaymentDialog, VitalsDialog } from "./FlowActions";
import { rememberedSite, rememberSite } from "./site";
import type { PayDraft, VitalsDraft } from "./ArrivalDialog";
import { mayCheckIn } from "./services";
import { AreaTexts } from "@/components/AreaTexts";

const WalkInDialog = lazy(() => import("./ArrivalDialog").then((m) => ({ default: m.WalkInDialog })));
const PayDialog = lazy(() => import("./ArrivalDialog").then((m) => ({ default: m.PayDialog })));
const BookedVitalsDialog = lazy(() => import("./ArrivalDialog").then((m) => ({ default: m.BookedVitalsDialog })));
const FinishDialog = lazy(() => import("./FlowDialogs").then((m) => ({ default: m.FinishDialog })));
const BookedAppointmentDialog = lazy(() => import("@/features/appointments/BookedAppointmentDialog")
  .then((m) => ({ default: m.BookedAppointmentDialog })));

/** Live: read again every 5 seconds, and at once when the page comes back into view. */
const REFRESH_MS = 5_000;

const COLUMN_TITLE: Record<BoardColumn, TranslationKey> = {
  booked: "board.booked", waiting: "board.waiting", with_doctor: "board.withDoctor", after: "board.after", done: "board.done",
};
const COLUMN_EMPTY: Record<BoardColumn, TranslationKey> = {
  booked: "board.emptyBooked", waiting: "board.emptyWaiting", with_doctor: "board.emptyWithDoctor", after: "board.emptyAfter",
  done: "board.emptyDone",
};

/** Who works the board (the server's private.can_work_board). */
const BOARD_PERMISSIONS = ["queue.manage", "visit.assign", "visit.checkin", "payment.record", "invoice.bill_later",
  "visit.close_clinical", "lab.worklist.read", "pharmacy.dispense"];

const isConflict = (code: TranslationKey) => code === "error.CONFLICT" || code === "error.INVALID_TRANSITION";

/**
 * Reception queue (docs/feature-specs/03.08-queue-fixes.md): one board for today at one site (tabs on a phone):
 * Checked in → Waiting → With doctor → After consultation → Done (collapsed, with today's count). Every card has the
 * same height and the same four rows: ticket and status; name and "F · 41 y · Dr X"; payment and vitals; one main
 * button and "…". No clinical content. `?arrive=walk-in` (from Today) opens "Check a patient in"; `?focus=<appointment
 * id>` shows that patient's card.
 */
export function QueuePage() {
  return <AreaTexts areas={QUEUE_AREAS}><QueueBoard /></AreaTexts>;
}
const QUEUE_AREAS = ["ops", "queue"] as const;

function QueueBoard() {
  const { t } = useI18n();
  const ops = useI18nArea("ops");
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const has = useCallback((p: string) => clinic?.permissions.has(p) ?? false, [clinic]);
  const canSee = BOARD_PERMISSIONS.some(has);
  const me = clinic ? { membershipId: clinic.membershipId, isDoctor: clinic.roleKeys.includes("doctor") } : null;
  const [params, setParams] = useSearchParams();
  const [sites, setSites] = useState<Site[] | null>(null);
  const [siteId, setSiteId] = useState("");
  const [board, setBoard] = useState<ReceptionBoard | null>(null);
  const [tab, setTab] = useState<BoardColumn | null>(null);
  const [showDone, setShowDone] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [notice, setNotice] = useState<{ text: string; tone: "ok" | "warn" } | null>(null);
  const [walkIn, setWalkIn] = useState(false);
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

  // Live board: colleagues pay, call in and send on from other screens; positions and minutes recalculate each time.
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

  const changed = useCallback((conflict: boolean, text?: string) => {
    setNotice(conflict ? { text: t("queue.changed"), tone: "warn" } : text ? { text, tone: "ok" } : null);
    void refresh();
  }, [refresh, t]);

  if (clinic && !canSee) return <Navigate to="/today" replace />;

  const timeZone = board?.timezone ?? sites?.find((s) => s.id === siteId)?.timezone ?? "UTC";
  const columns = board ? boardColumns(board) : null;
  const positions = board ? queuePositions(board.visits) : new Map<string, number>();
  const open = BOARD_COLUMNS.filter((c) => c !== "done");
  // On a phone one column shows at a time: the one chosen, else the first with someone in it.
  const shown = tab ?? open.find((c) => (columns?.[c].length ?? 0) > 0) ?? "booked";
  const ctx: CardContext | null = board && organizationId
    ? { organizationId, siteId, timeZone, currency: board.currency, has, me, inRoom: board.inRoom, now, positions,
        billingInUse: board.billingInUse }
    : null;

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
      {board && columns && ops && ctx && (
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
          <div className="flex flex-col gap-4 lg:flex-row">
            {BOARD_COLUMNS.map((c) => {
              const collapsed = c === "done" && !showDone;
              return (
                <section key={c} id={`col-${c}`} aria-labelledby={`col-${c}-title`} data-testid={`board-col-${c}`}
                  className={`${c === shown ? "flex" : "hidden"} min-w-0 flex-col gap-3 lg:flex ${collapsed ? "lg:w-36 lg:flex-none" : "lg:flex-1"}`}>
                  <h2 id={`col-${c}-title`} className="flex items-center justify-between gap-2 text-sm font-semibold text-muted">
                    <span className="truncate">{t(COLUMN_TITLE[c])}</span>
                    <span className="rounded-full bg-line-soft px-2 py-0.5 text-[13px]" data-testid={`board-count-${c}`}>{columns[c].length}</span>
                  </h2>
                  {c === "done" && (
                    <Button variant="secondary" size="sm" onClick={() => setShowDone(!showDone)} aria-expanded={showDone}
                      className="hidden lg:inline-flex" data-testid="done-toggle">
                      {showDone ? t("board.hideDone") : t("board.doneCount", { n: columns.done.length })}
                    </Button>
                  )}
                  <div className={`flex flex-col gap-3 ${collapsed ? "lg:hidden" : ""}`}>
                    {columns[c].length === 0 && <p className="rounded-lg border border-dashed border-line p-4 text-sm text-muted">{t(COLUMN_EMPTY[c])}</p>}
                    {columns[c].map((card) => card.kind === "booked"
                      ? <BookedCardView key={bookedKey(card)} card={card} ctx={ctx} focused={focused === bookedKey(card)} onChanged={changed} />
                      : <VisitCardView key={card.id} card={card} ctx={ctx} focused={focused === card.id} onChanged={changed} />)}
                  </div>
                </section>
              );
            })}
          </div>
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

interface CardContext {
  organizationId: string; siteId: string; timeZone: string; currency: string; has: (p: string) => boolean;
  me: { membershipId: string; isDoctor: boolean } | null; inRoom: InRoom[]; now: number; positions: Map<string, number>;
  billingInUse: boolean;
}
/** After any change; `conflict` when a colleague changed the patient first (the board is read again). */
type OnChanged = (conflict: boolean, notice?: string) => void;

/** Scrolls a card asked for by a link into view, once. */
function useFocus(focused: boolean, id: string) {
  useEffect(() => { if (focused) document.getElementById(id)?.scrollIntoView?.({ block: "center", behavior: "smooth" }); }, [focused, id]);
  return id;
}

const CHIP_TONE: Record<PaymentChip, "danger" | "success" | "neutral" | "warning" | "brand"> = {
  unpaid: "danger", paid: "success", waived: "neutral", waiver_pending: "warning", invoiced: "brand",
};

/** "F · 41 y · Dr Tchoua": what is known, nothing for what is not. */
function useMeta(patient: BoardPatient, doctor: string | null) {
  const { t } = useI18n();
  return [
    patient.sex === "male" || patient.sex === "female" ? t(`board.sex.${patient.sex}`) : null,
    knownAge(t, patient),
    doctor ? t("board.dr", { name: doctor }) : null,
  ].filter(Boolean).join(" · ");
}

/**
 * The card frame every column shares: a fixed height and the same four rows, each cut short rather than growing.
 * 1. ticket + one status chip; 2. name + "F · 41 y · Dr X"; 3. at most two chips; 4. one main button + "…".
 */
function BoardCard({ id, testId, urgent, focused, ticket, ticketTestId, status, name, nameTo, meta, chips, action, menu, error }: {
  id: string; testId: string; urgent: boolean; focused: boolean; ticket: ReactNode; ticketTestId: string; status: ReactNode;
  name: string; nameTo: string | null; meta: string; chips: ReactNode; action: ReactNode; menu: ReactNode; error: TranslationKey | null;
}) {
  const { t } = useI18n();
  return (
    <Card id={id} data-testid={testId}
      className={`relative grid h-44 grid-rows-[auto_auto_1.75rem_2.75rem] gap-1.5 overflow-hidden p-3 ${urgent ? "border-danger" : ""} ${focused ? "ring-4 ring-brand" : ""}`}>
      <div className="flex min-w-0 items-center justify-between gap-2">
        <span className="truncate font-mono text-2xl leading-none font-bold" data-testid={ticketTestId}>{ticket}</span>
        <span className="shrink-0">{status}</span>
      </div>
      <div className="flex min-w-0 flex-col">
        <span className="truncate font-semibold" title={name} data-testid="card-name">
          {nameTo ? <Link to={nameTo} className="hover:underline">{name}</Link> : name}
        </span>
        <span className="truncate text-sm text-muted" data-testid="card-meta">{meta}</span>
      </div>
      <div className="flex min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap">{chips}</div>
      <div className="flex min-w-0 items-center gap-2">
        <div className="flex min-w-0 flex-1 [&>*]:w-full [&>*]:truncate">{action}</div>
        {menu}
      </div>
      {error && (
        <p role="alert" className="absolute inset-x-0 bottom-0 truncate bg-danger-soft px-3 py-1 text-[13px] text-danger" title={t(error)}>
          {t(error)}
        </p>
      )}
    </Card>
  );
}

/**
 * Checked in: a booked appointment of today, or a walk-in at the desk, still without a ticket. "Check in" opens the
 * check-in popup (service and price, Pay now / Unpaid / Invoice / Waive, urgent, optional vital signs) unless a complete
 * choice is already held; the patient then gets the ticket and goes to Waiting.
 */
function BookedCardView({ card, ctx, focused, onChanged }: { card: BookedCard; ctx: CardContext; focused: boolean; onChanged: OnChanged }) {
  const { t, locale } = useI18n();
  const { organizationId, siteId, timeZone, currency, has, now } = ctx;
  const domId = useFocus(focused, `card-${bookedKey(card)}`);
  const [pay, setPay] = useState<PayDraft | null>(() => storedDraft(card));
  const [vitals, setVitals] = useState<VitalsDraft | null>(null);
  const [urgent, setUrgent] = useState(false);
  const [dialog, setDialog] = useState<"pay" | "next" | "vitals" | "move" | "cancel" | "no-show" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const key = useRef(newIdempotencyKey());
  const name = titleCaseName(card.patient);
  const meta = useMeta(card.patient, card.doctorName);
  const desk = mayArrive(has);
  const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", timeZone }).format(new Date(card.startsAt));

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
        waiveReason: draft.waiveReason ?? null, waiveApprover: draft.waiveApprover ?? null,
      }, key.current);
      let saved = true;
      if (held) {
        try {
          await recordVitalSigns(organizationId, v.visitId, held.measures, held.note, `${key.current}:vitals`);
        } catch {
          saved = false;
        }
      }
      onChanged(false, saved ? t("board.ticketGiven", { name, ticket: v.serviceLabel ?? "" }) : t("board.vitalsNotSaved", { name }));
    } catch (caught) {
      const code = errorMessageKey(caught);
      key.current = newIdempotencyKey();
      setBusy(false);
      if (isConflict(code) || code === "error.APPOINTMENT_CLOSED") onChanged(true);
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
      setDialog(null);
      if (code === "error.CONFLICT" || code === "error.APPOINTMENT_CLOSED") onChanged(true);
      else setError(code);
    }
  }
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
  // Only what this person may do is listed.
  const manage = !!card.appointmentId && has("appointment.manage");
  const menu = ([
    { key: "pay", label: "board.pay", show: desk, onClick: () => setDialog("pay") },
    { key: "vitals", label: "board.vitals", show: has("triage.record"), onClick: () => setDialog("vitals") },
    { key: "reschedule", label: "qb.reschedule", show: manage, onClick: () => setDialog("move") },
    { key: "cancel-appointment", label: "qb.cancelAppointment", show: manage, onClick: () => setDialog("cancel") },
    { key: "no-show", label: "qb.noShow", show: manage && new Date(card.startsAt).getTime() <= now, onClick: () => setDialog("no-show") },
    { key: "remove", label: "board.remove", show: desk && !!card.walkInId, onClick: () => void remove() },
  ] satisfies MenuItem[]).filter((m) => m.show);

  const chip = pay?.prepaid ? <Badge tone="success" data-testid="booked-choice">{t("prepay.board.prepaid")}</Badge>
    : pay ? <Badge tone={pay.choice === "unpaid" ? "danger" : pay.choice === "paid" ? "success" : "brand"} data-testid="booked-choice">
        {t(`board.choice.${pay.choice}`)}</Badge>
    : card.priceMissing ? <Badge tone="warning" data-testid="price-missing">{t("board.noPrice")}</Badge>
    : card.incomplete ? <Badge tone="warning" data-testid="patient-incomplete">{t("incomplete.badge")}</Badge> : null;

  return (
    <>
      <BoardCard id={domId} testId="booked-card" urgent={urgent} focused={focused}
        ticket={card.appointmentId ? time : t("board.walkIn")} ticketTestId={card.appointmentId ? "booked-time" : "walk-in-chip"}
        status={urgent ? <Badge tone="danger">{t("queue.urgent")}</Badge> : null}
        name={name} nameTo={has("patient.read") ? `/patients/${card.patient.id}` : null} meta={meta}
        chips={<>{chip}{has("triage.record") && <VitalsChip done={!!vitals} onClick={() => setDialog("vitals")} />}</>}
        action={desk ? (
          <Button size="sm" disabled={busy} data-testid="booked-next" aria-label={t("board.nextFor", { name })}
            onClick={() => (draftReady(pay) ? void next(pay, urgent, vitals) : setDialog("next"))}>
            {t("board.next")}
          </Button>
        ) : null}
        menu={menu.length > 0 ? <CardMenu name={name} items={menu} /> : null}
        error={error} />
      <Suspense fallback={null}>
        {(dialog === "pay" || dialog === "next") && (
          <PayDialog name={name} organizationId={organizationId} siteId={siteId} timeZone={timeZone} has={has}
            dueMinor={card.feeMinor} currency={currency} next={dialog === "next"} urgent={urgent} vitals={vitals}
            service={t("svc.name.consultation")} priceMissing={card.priceMissing} initial={pay}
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
        {dialog === "no-show" && (
          <FlowDialog title={t("qb.noShow")} onClose={() => setDialog(null)} testId="no-show-confirm">
            <p className="text-[15px]">{t("qb.noShowAsk", { name })}</p>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" size="sm" onClick={() => setDialog(null)}>{t("qb.back")}</Button>
              <Button variant="danger" size="sm" disabled={busy} onClick={() => void noShow()} data-testid="no-show-yes">
                {t("qb.noShowConfirm")}
              </Button>
            </div>
          </FlowDialog>
        )}
      </Suspense>
    </>
  );
}

/** "Vitals due" (opens the quick form when this person may record them) or "Vitals done". Never holds anyone. */
function VitalsChip({ done, onClick }: { done: boolean; onClick: (() => void) | null }) {
  const { t } = useI18n();
  if (done) return <Badge tone="success" data-testid="tag-vitals">{t("board.vitalsDone")}</Badge>;
  return onClick ? (
    <button type="button" onClick={onClick} data-testid="tag-vitals"
      className="inline-block shrink-0 rounded-full bg-warning-soft px-2.5 py-0.5 text-[13px] font-medium text-warning underline-offset-2 hover:underline">
      {t("board.vitalsDue")}
    </button>
  ) : <Badge tone="warning" data-testid="tag-vitals">{t("board.vitalsDue")}</Badge>;
}

type VisitDialog = "vitals" | "pay" | "waive" | "callIn" | "sendOn" | "left" | "move" | "assign" | null;
const asVisit = (c: VisitCard) => ({ id: c.id, rowVersion: c.rowVersion }) as Visit;

/** Waiting, With doctor, After consultation and Done: a visit of today with its ticket. */
function VisitCardView({ card, ctx, focused, onChanged }: { card: VisitCard; ctx: CardContext; focused: boolean; onChanged: OnChanged }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { organizationId, siteId, timeZone, has, me, inRoom, now, positions, billingInUse } = ctx;
  const domId = useFocus(focused, `card-${card.id}`);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [dialog, setDialog] = useState<VisitDialog>(null);
  const flow = cardFlowEntry(card);
  const name = titleCaseName(card.patient);
  const doctorName = card.column === "with_doctor" ? card.withName ?? card.assigned?.name ?? null : card.assigned?.name ?? card.withName;
  const meta = useMeta(card.patient, doctorName);
  const status = statusChip(card, positions, now);
  const desk = mayArrive(has);
  const serviceVisit = card.status === "checked_in" && card.column === "after";

  async function run(task: () => Promise<unknown>, notice?: string) {
    setDialog(null);
    setBusy(true);
    setError(null);
    try {
      await task();
      onChanged(false, notice);
    } catch (caught) {
      const code = errorMessageKey(caught);
      if (isConflict(code)) onChanged(true);
      else setError(code);
    }
    setBusy(false);
  }

  // Row 1: the status chip.
  const statusNode = status.kind === "position"
    ? <Badge tone="brand" data-testid="queue-position">{t(positionKey(status.n), { n: status.n })}</Badge>
    : status.kind === "in_room" ? <Badge tone="warning" data-testid="in-room">{t("board.inRoom", { n: status.minutes })}</Badge>
    : status.kind === "stop" ? <Badge tone="neutral" data-testid={`stop-${status.stop}`}>{t(`board.stop.${status.stop}`)}</Badge>
    : status.kind === "left" && status.reason ? <Badge tone="neutral" data-testid="left-reason">{t(`board.left.${status.reason}`)}</Badge>
    : card.priority === "urgent" ? <Badge tone="danger">{t("queue.urgent")}</Badge> : null;

  // Row 3: payment (Unpaid — send to cashier before Lab or Pharmacy) and vital signs while the patient is seen.
  const chip = billingInUse || card.waiver ? paymentChip(card) : null;
  const gated = unpaidBeforeService(card);
  const chips = (
    <>
      {gated ? <Badge tone="danger" data-testid="pay-chip">{t("board.chip.unpaidCashier")}</Badge>
        : chip && <Badge tone={CHIP_TONE[chip]} data-testid="pay-chip">{t(`board.chip.${chip}`)}</Badge>}
      {(card.column === "waiting" || card.column === "with_doctor") && (
        <VitalsChip done={card.hasVitals} onClick={card.column === "waiting" && has("triage.record") ? () => setDialog("vitals") : null} />
      )}
    </>
  );

  // Row 4: one main button per column.
  const target = callInTarget(card, me, inRoom);
  const mayCall = has("visit.close_clinical") || has("triage.record") || desk;
  let action: ReactNode = null;
  if (card.column === "waiting" && mayCall) {
    action = target.busyWith ? (
      <Button size="sm" variant="secondary" disabled data-testid="call-in" title={t("board.busy", { name: target.busyWith.name, ticket: target.busyWith.ticket })}>
        {t("board.busy", { name: target.busyWith.name, ticket: target.busyWith.ticket })}
      </Button>
    ) : (
      <Button size="sm" disabled={busy} data-testid="call-in" aria-label={t("board.callInFor", { name })}
        onClick={() => (target.membershipId ? void run(() => startVisit(organizationId, card, newIdempotencyKey(), target.membershipId))
          : setDialog("callIn"))}>
        {t("board.callIn")}
      </Button>
    );
  } else if (card.column === "with_doctor" && (has("visit.close_clinical") || has("triage.record"))) {
    action = <Button size="sm" disabled={busy} data-testid="send-on" aria-label={`${t("board.sendOn")} · ${name}`}
      onClick={() => setDialog("sendOn")}>{t("board.sendOn")}</Button>;
  } else if (card.column === "after") {
    const mayFinish = serviceVisit ? true : has("queue.manage") || has("visit.assign") || desk || has("lab.worklist.read") || has("pharmacy.dispense");
    if (mayFinish) {
      action = <Button size="sm" disabled={busy || !card.settled} data-testid="after-done" title={card.settled ? undefined : t("board.finishWhen")}
        aria-label={t("board.finishFor", { name })}
        onClick={() => void run(() => (serviceVisit ? finishServiceVisitCard(organizationId, card, newIdempotencyKey())
          : completeAfterVisit(organizationId, card, newIdempotencyKey())))}>
        {t("board.finish")}
      </Button>;
    }
  }

  // "…": only what this person may do here.
  const owes = !card.settled && card.waiver !== "pending";
  const menu = ([
    { key: "notes", label: "board.notes", show: card.column === "with_doctor" && has("clinical.write") && has("visit.close_clinical"),
      onClick: () => { void navigate(`/visits/${card.id}/notes?start=consultation`); } },
    { key: "pay", label: "board.takePayment", show: card.column !== "done" && owes && has("payment.record") && card.dueMinor > 0,
      onClick: () => setDialog("pay") },
    { key: "waive", label: "board.waive", show: card.column !== "done" && owes && desk, onClick: () => setDialog("waive") },
    { key: "assign", label: "queue.assign", show: card.column === "waiting" && has("visit.assign"), onClick: () => setDialog("assign") },
    { key: "move", label: "board.moveStop", show: card.column === "after" && !serviceVisit, onClick: () => setDialog("move") },
    { key: "left", label: "board.patientLeft", show: (card.column === "waiting" || (card.column === "after" && !serviceVisit))
      && (has("queue.manage") || has("visit.assign") || desk), onClick: () => setDialog("left") },
  ] satisfies MenuItem[]).filter((m) => m.show);

  return (
    <>
      <BoardCard id={domId} testId="queue-card" urgent={card.priority === "urgent"} focused={focused}
        ticket={card.serviceLabel ?? card.ticketNumber} ticketTestId="queue-number" status={statusNode}
        name={name} nameTo={has("patient.read") ? `/patients/${card.patient.id}` : null} meta={meta} chips={chips}
        action={action} menu={menu.length > 0 ? <CardMenu name={name} items={menu} /> : null} error={error} />
      <Suspense fallback={null}>
        {dialog === "vitals" && <VitalsDialog entry={flow} organizationId={organizationId} onClose={() => setDialog(null)}
          onChanged={() => { setDialog(null); onChanged(false); }} />}
        {dialog === "pay" && <PaymentDialog entry={flow} organizationId={organizationId} siteId={siteId} onClose={() => setDialog(null)}
          onChanged={() => { setDialog(null); onChanged(false); }} />}
        {dialog === "waive" && (
          <PayDialog name={name} organizationId={organizationId} siteId={siteId} timeZone={timeZone} has={has} visitId={card.id}
            dueMinor={card.dueMinor} currency={card.currency} initial={{ choice: "waived" }} onClose={() => setDialog(null)}
            onSettled={() => { setDialog(null); onChanged(false, t("board.waiveAsked", { name })); }} />
        )}
        {dialog === "sendOn" && <FinishDialog entry={flow} organizationId={organizationId} siteId={siteId} timeZone={timeZone}
          onClose={() => setDialog(null)} onChanged={(conflict) => { setDialog(null); onChanged(conflict); }} />}
        {dialog === "callIn" && (
          <CallInDialog name={name} organizationId={organizationId} siteId={siteId} inRoom={inRoom} onClose={() => setDialog(null)}
            onPick={(doctor) => void run(() => startVisit(organizationId, card, newIdempotencyKey(), doctor))} />
        )}
        {dialog === "left" && (
          <ChoiceDialog title={t("board.leftTitle", { name })} legend={t("board.leftWhy")} testId="left-dialog"
            choices={LEFT_REASONS.filter((r) => (card.column === "waiting" ? r === "left_before_seen" : r !== "left_before_seen"))
              .map((r) => ({ value: r, label: t(`board.left.${r}`), hint: t(`board.leftHelp.${r}`) }))}
            onClose={() => setDialog(null)}
            onPick={(r) => void run(() => patientLeft(organizationId, card, r as LeftReason, newIdempotencyKey()))} />
        )}
        {dialog === "move" && (
          <ChoiceDialog title={t("board.moveTitle", { name })} legend={t("board.sendTo")} testId="move-dialog"
            choices={NEXT_STOPS.filter((s) => s !== card.nextStop).map((s) => ({ value: s, label: t(`board.stop.${s}`) }))}
            onClose={() => setDialog(null)}
            onPick={(s) => void run(() => setNextStop(organizationId, card, s as NextStop, newIdempotencyKey()))} />
        )}
        {dialog === "assign" && (
          <FlowDialog title={`${t("queue.assign")} · ${name}`} onClose={() => setDialog(null)} testId="assign-dialog">
            <AssignForm card={card} organizationId={organizationId} siteId={siteId}
              onDone={(conflict) => { setDialog(null); onChanged(conflict); }} onCancel={() => setDialog(null)} />
          </FlowDialog>
        )}
      </Suspense>
    </>
  );
}

/** "Call in" without a doctor: pick one. A doctor who already has a patient shows "Dr X is with C-001". */
function CallInDialog({ name, organizationId, siteId, inRoom, onPick, onClose }: {
  name: string; organizationId: string; siteId: string; inRoom: InRoom[]; onPick: (membershipId: string) => void; onClose: () => void;
}) {
  const { t } = useI18n();
  const [doctors, setDoctors] = useState<Clinician[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  useEffect(() => {
    listSiteClinicians(organizationId, siteId).then((list) => setDoctors(list.filter((c) => c.roles.includes("doctor"))),
      (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, siteId]);
  return (
    <FlowDialog title={t("board.callInTitle", { name })} onClose={onClose} testId="call-in-dialog">
      <p className="text-sm text-muted">{t("board.pickDoctor")}</p>
      {error && <Alert>{t(error)}</Alert>}
      {doctors === null ? <p className="text-muted">{t("common.loading")}</p> : (
        <ul className="flex flex-col gap-2">
          {doctors.map((d) => {
            const busy = inRoom.find((r) => r.membershipId === d.membershipId);
            return (
              <li key={d.membershipId}>
                <button type="button" disabled={!!busy} onClick={() => onPick(d.membershipId)} data-testid="call-in-doctor"
                  className="flex min-h-11 w-full flex-col items-start rounded-lg border-2 border-line px-3 py-2 text-left hover:border-ink disabled:opacity-50">
                  <span className="font-semibold">{t("board.dr", { name: d.name })}</span>
                  {busy && <span className="text-sm text-muted">{t("board.busy", { name: d.name, ticket: busy.ticket })}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <div><Button variant="secondary" size="sm" onClick={onClose}>{t("common.cancel")}</Button></div>
    </FlowDialog>
  );
}

/** A short list of choices, one tap each (Patient left, Move to another stop). */
function ChoiceDialog({ title, legend, choices, testId, onPick, onClose }: {
  title: string; legend: string; choices: { value: string; label: string; hint?: string }[]; testId: string;
  onPick: (value: string) => void; onClose: () => void;
}) {
  const { t } = useI18n();
  return (
    <FlowDialog title={title} onClose={onClose} testId={testId}>
      <p className="text-sm font-semibold">{legend}</p>
      <ul className="flex flex-col gap-2">
        {choices.map((c) => (
          <li key={c.value}>
            <button type="button" onClick={() => onPick(c.value)} data-testid={`choice-${c.value}`}
              className="flex min-h-11 w-full flex-col items-start rounded-lg border-2 border-line px-3 py-2 text-left hover:border-ink">
              <span className="font-semibold">{c.label}</span>
              {c.hint && <span className="text-sm text-muted">{c.hint}</span>}
            </button>
          </li>
        ))}
      </ul>
      <div><Button variant="secondary" size="sm" onClick={onClose}>{t("common.cancel")}</Button></div>
    </FlowDialog>
  );
}

interface MenuItem { key: string; label: TranslationKey; show: boolean; onClick: () => void }

/** The card's "…" menu. Closes on Escape or a click outside. */
function CardMenu({ name, items }: { name: string; items: MenuItem[] }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<{ top: number; right: number }>({ top: 0, right: 0 });
  const box = useRef<HTMLDivElement>(null);

  // The card cuts off anything that overflows, so the menu opens over the page, under the button.
  function toggle() {
    const r = box.current?.getBoundingClientRect();
    if (r) setPlace({ top: r.bottom + 4, right: Math.max(8, window.innerWidth - r.right) });
    setOpen(!open);
  }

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
    <div ref={box} className="relative shrink-0">
      <button type="button" aria-expanded={open} aria-haspopup="true" aria-label={t("queue.more", { name })} title={t("queue.moreShort")}
        onClick={toggle} data-testid="card-menu"
        className="flex size-11 items-center justify-center rounded-[10px] border-2 border-line text-ink hover:border-ink">
        <MoreHorizontal aria-hidden className="size-5" />
      </button>
      {open && (
        <ul role="menu" style={{ top: place.top, right: place.right }}
          className="fixed z-30 flex min-w-60 flex-col rounded-card border-2 border-ink bg-surface p-1.5 shadow-lg">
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
    <div className="flex flex-col gap-3">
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
