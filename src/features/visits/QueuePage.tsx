import { PageHeader } from "@/components/ui/PageHeader";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { MoreMenu } from "@/components/ui/MoreMenu";
import { SelectField } from "@/components/ui/Field";
import { recordVitalSigns } from "@/features/clinical/api";
import { knownAge, titleCaseName } from "@/features/patients/format";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { markNoShow, type Appointment } from "@/features/appointments/api";
import { addFollowUpCard, listBacklog, stepBack, type BacklogItem } from "@/features/board/api";
import { StageBoard, TicketCard } from "@/features/board/Board";
import { BacklogList } from "@/features/board/Backlog";
import { LabBoard } from "@/features/board/LabBoard";
import {
  BADGE_TONE, BOARDS, gateBadge, labStageOf, oneOf, urgentFirst, VISIT_STAGES, visitMainAction, visitStepsBack, waitingMinutes,
  type BoardKind, type VisitMain, type VisitStage,
} from "@/features/board/stages";
import { listSiteClinicians, listSiteDepartments, loadSites, updateAssignment, type Clinician, type Site, type Visit } from "./api";
import {
  arriveVisit, bookedKey, busyDetail, callInTarget, cancelVisit, closeEarlierVisit, finishServiceVisitCard,
  loadReceptionBoard, mayArrive, moveVisitTo, patientLeft, removeWalkInCard,
  type BoardColumn, type BookedCard, type BoardPatient, type EarlierVisit, type InRoom, type ReceptionBoard, type VisitCard,
} from "./board";
import { drName } from "@/lib/doctor";
import { cardFlowEntry } from "./flow";
import { FlowDialog } from "./FlowDialogs";
import { VitalsDialog } from "./FlowActions";
import { rememberedSite, rememberSite } from "./site";
import type { VitalsDraft } from "./ArrivalDialog";
import { mayCheckIn } from "./services";
import { AreaTexts } from "@/components/AreaTexts";

const WalkInDialog = lazy(() => import("./ArrivalDialog").then((m) => ({ default: m.WalkInDialog })));
const BookedVitalsDialog = lazy(() => import("./ArrivalDialog").then((m) => ({ default: m.BookedVitalsDialog })));
const HistoryDialog = lazy(() => import("./QueueMoveDialogs").then((m) => ({ default: m.HistoryDialog })));
const CancelVisitDialog = lazy(() => import("./QueueMoveDialogs").then((m) => ({ default: m.CancelVisitDialog })));
const BookedAppointmentDialog = lazy(() => import("@/features/appointments/BookedAppointmentDialog")
  .then((m) => ({ default: m.BookedAppointmentDialog })));
const GateDialog = lazy(() => import("@/features/board/GateDialog").then((m) => ({ default: m.GateDialog })));
const ReasonDialog = lazy(() => import("@/features/board/ReasonDialog").then((m) => ({ default: m.ReasonDialog })));
const CloseDialog = lazy(() => import("@/features/board/CloseDialog").then((m) => ({ default: m.CloseDialog })));

/** Live: read again every 5 seconds, and at once when the page comes back into view. */
const REFRESH_MS = 5_000;
/** How long a toast stays. */
const TOAST_MS = 3_000;

/** "Open from earlier days" lists a visit's old column (the server still gives it). */
const COLUMN_TITLE: Record<BoardColumn, TranslationKey> = {
  checked_in: "stage.payment", waiting: "stage.waiting", with_doctor: "stage.with_doctor", after: "stage.with_doctor", done: "stage.done",
};
const MAIN_LABEL: Record<VisitMain, TranslationKey> = {
  payment: "stage.paymentAction", call_in: "board.callIn", close: "close.action", finish: "board.finish",
};

/** Who works the board (the server's private.can_work_board). */
const BOARD_PERMISSIONS = ["queue.manage", "visit.assign", "visit.checkin", "payment.record", "invoice.bill_later",
  "visit.close_clinical", "lab.worklist.read", "pharmacy.dispense"];

const isConflict = (code: TranslationKey) => code === "error.CONFLICT" || code === "error.INVALID_TRANSITION";
/** The tab of an Expected card: a follow-up appointment or card goes to Follow-up, the rest to Consultations. */
const bookedBoard = (b: BookedCard): BoardKind => (b.appointmentType === "follow_up" || b.followUpId ? "follow_up" : "consultation");
/** The tab of a visit: pharmacy and imaging walk-ins stay on Consultations; lab-only visits are on Laboratory. */
const visitTab = (v: VisitCard): BoardKind => (v.board === "follow_up" ? "follow_up" : v.board === "lab" ? "lab" : "consultation");
/** Older links: ?column=checked_in (Today's "Waiting now") opens Waiting for doctor. */
const LEGACY_COLUMN: Record<string, VisitStage> = { checked_in: "waiting", after: "done" };

/**
 * The Queue page (docs/feature-specs/03.08d-payment-gate-and-boards.md): three tabs, Consultations, Follow-up and
 * Laboratory, each with today's board and its backlog. Consultations and Follow-up: Expected → Payment → Waiting for
 * doctor → With doctor → Done; Laboratory is the same board as /lab. Every card has one main button and a "…" menu
 * (back one step with a reason, cancel, no-show); there is no drag, and the server checks the order of the stages and
 * who may move a card. `?tab=follow_up|lab`, `?view=backlog`, `?arrive=walk-in`, `?focus=<appointment id>`,
 * `?column=<stage>` (a phone) and `?earlier=mine` are read once.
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
  const me = useMemo(() => (clinic ? { membershipId: clinic.membershipId, isDoctor: clinic.roleKeys.includes("doctor") } : null), [clinic]);
  const [params, setParams] = useSearchParams();
  const tab: BoardKind = oneOf(BOARDS, params.get("tab")) ?? "consultation";
  const view: "board" | "backlog" = params.get("view") === "backlog" ? "backlog" : "board";
  const [sites, setSites] = useState<Site[] | null>(null);
  const [siteId, setSiteId] = useState("");
  const [board, setBoard] = useState<ReceptionBoard | null>(null);
  const [dueToday, setDueToday] = useState<BacklogItem[]>([]);
  const [stage, setStage] = useState<string | null>(() => {
    const c = params.get("column") ?? "";
    return LEGACY_COLUMN[c] ?? oneOf(VISIT_STAGES, c);
  });
  const [showEarlier, setShowEarlier] = useState<"all" | "mine" | null>(() => (params.get("earlier") === "mine" ? "mine" : null));
  const [error, setError] = useState<TranslationKey | null>(null);
  const [toast, setToast] = useState<{ text: string; tone: "ok" | "warn"; at: number } | null>(null);
  const [walkIn, setWalkIn] = useState(false);
  const [focused, setFocused] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const latest = useRef(0);
  const mayPlan = has("appointment.manage") || has("visit.assign");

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
      const [b, due] = await Promise.all([loadReceptionBoard(organizationId, siteId),
        tab === "follow_up" && mayPlan ? listBacklog(organizationId, siteId, "follow_up").then((x) => x.dueToday, () => [])
          : Promise.resolve([] as BacklogItem[])]);
      if (request === latest.current) {
        setBoard(b);
        setDueToday(due);
        setError(null);
        setNow(Date.now());
      }
    } catch (caught) {
      if (request === latest.current) setError(errorMessageKey(caught));
    }
  }, [organizationId, siteId, tab, mayPlan]);

  // Live board: colleagues pay, call in and close from other screens.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    void refresh();
    const timer = setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, REFRESH_MS);
    const back = () => { if (document.visibilityState === "visible") void refresh(); };
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => { clearInterval(timer); window.removeEventListener("focus", back); document.removeEventListener("visibilitychange", back); };
  }, [refresh]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast]);

  const choose = useCallback((next: { tab?: BoardKind; view?: "board" | "backlog" }) => setParams((p) => {
    const tabNext = next.tab ?? tab;
    const viewNext = next.view ?? (next.tab ? "board" : view);
    if (tabNext === "consultation") p.delete("tab"); else p.set("tab", tabNext);
    if (viewNext === "board") p.delete("view"); else p.set("view", viewNext);
    return p;
  }, { replace: true }), [setParams, tab, view]);

  // "Check a patient in" from Today, or "Open in queue" from Today or the calendar (an older "?arrive=<id>" link too).
  const wanted = params.get("focus") ?? params.get("arrive");
  useEffect(() => {
    if (!wanted || !board) return;
    const booked = board.booked.find((b) => b.appointmentId === wanted);
    const visit = [...board.visits, ...board.done].find((v) => v.appointmentId === wanted);
    /* eslint-disable react-hooks/set-state-in-effect -- does what the link asked for, once */
    if (wanted === "walk-in") setWalkIn(true);
    else if (booked || visit) {
      setStage(booked ? "expected" : visit!.stage);
      setFocused(booked ? bookedKey(booked) : visit!.id);
    }
    /* eslint-enable react-hooks/set-state-in-effect */
    setParams((p) => {
      p.delete("arrive"); p.delete("focus");
      const at = booked ? bookedBoard(booked) : visit ? visitTab(visit) : null;
      if (at && at !== "consultation") p.set("tab", at);
      return p;
    }, { replace: true });
  }, [wanted, board, setParams]);
  // ?column= and ?earlier= are read once, at the first render.
  useEffect(() => {
    if (!params.has("column") && !params.has("earlier")) return;
    setParams((p) => { p.delete("column"); p.delete("earlier"); return p; }, { replace: true });
  }, [params, setParams]);

  const say = useCallback((text: string, tone: "ok" | "warn" = "ok") => setToast({ text, tone, at: Date.now() }), []);
  const changed = useCallback((conflict: boolean, text?: string) => {
    if (conflict) say(t("queue.changed"), "warn");
    else if (text) say(text);
    void refresh();
  }, [refresh, say, t]);

  /** Why a request failed, in a few words: the busy doctor, a colleague's change, or the server's reason. */
  const reasonOf = useCallback((caught: unknown) => {
    const busy = busyDetail(caught);
    if (busy) {
      return t("board.doctorBusy", { doctor: drName(t, busy.doctor),
        patient: [busy.ticket, busy.patient ? titleCaseName({ familyName: busy.patient, givenNames: "" }) : null].filter(Boolean).join(" · ") });
    }
    const code = errorMessageKey(caught);
    return isConflict(code) ? t("queue.changed") : t(code);
  }, [t]);

  if (clinic && !canSee) return <Navigate to="/today" replace />;

  const timeZone = board?.timezone ?? sites?.find((s) => s.id === siteId)?.timezone ?? "UTC";
  const mine = board?.earlier.filter((e) => e.mine) ?? [];
  const ctx: CardContext = { organizationId: organizationId ?? "", siteId, timeZone, currency: board?.currency ?? "", has, me,
    inRoom: board?.inRoom ?? [], now, today: board?.today ?? "", billingInUse: board?.billingInUse ?? false, say, reasonOf };
  // Counts on the tabs: what is still open today on each board; Laboratory: every request its board lists (server).
  const openOn = (k: BoardKind): number | null => !board ? null : k === "lab" ? board.labOpen
    : board.booked.filter((b) => bookedBoard(b) === k).length + board.visits.filter((v) => visitTab(v) === k).length
      + (k === "follow_up" ? dueToday.length : 0);

  return (
    <div className="flex flex-col gap-6">
      {/* UAT-38: Check in on the title's line; the site and the intro under it. */}
      <PageHeader title={t("queue.title")}
        action={(mayArrive(has) || (board?.services ?? []).some((s) => s.service !== "consultation" && mayCheckIn(s.service, has))) && siteId
          ? <Button onClick={() => setWalkIn(true)} data-testid="board-check-in">{t("today.action.checkIn")}</Button> : null}>
        {(ops || (sites && sites.length > 1)) && (
          <>
            {ops && <p className="min-w-0 flex-1 basis-64 text-muted">{t("stage.intro")}</p>}
            {sites && sites.length > 1 && (
              <div className="w-full sm:w-56">
                <SelectField label={t("checkin.site")} value={siteId}
                  onChange={(e) => { setSiteId(e.target.value); setBoard(null); if (organizationId) rememberSite(organizationId, e.target.value); }}>
                  {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </SelectField>
              </div>
            )}
          </>
        )}
      </PageHeader>
      {error && <Alert>{t(error)}</Alert>}
      {(!board || !ops) && !error && <p className="text-muted">{t("common.loading")}</p>}
      {board && ops && organizationId && (
        <>
          <div className="flex flex-wrap items-end justify-between gap-3 border-b border-line">
            <div role="tablist" aria-label={t("queue.title")} className="flex flex-wrap gap-1">
              {BOARDS.map((k) => (
                <button key={k} type="button" role="tab" aria-selected={k === tab} onClick={() => choose({ tab: k })}
                  data-testid={`queue-tab-${k}`}
                  className={`-mb-px min-h-11 border-b-4 px-3 text-[15px] font-semibold ${
                    k === tab ? "border-brand text-ink" : "border-transparent text-muted hover:text-ink"}`}>
                  {t(`queue.tab.${k}`)}{openOn(k) !== null && <> <span className="text-[13px] font-medium text-muted">· {openOn(k)}</span></>}
                </button>
              ))}
            </div>
            <div className="mb-2 flex flex-wrap items-center gap-4">
              {mine.length > 0 && (
                <button type="button" onClick={() => setShowEarlier("mine")} data-testid="earlier-mine"
                  className="min-h-11 text-[15px] font-semibold text-brand underline-offset-2 hover:underline">
                  {t("board.myToClose", { n: mine.length })}
                </button>
              )}
              {board.earlier.length > 0 && (
                <button type="button" onClick={() => setShowEarlier("all")} data-testid="earlier-open"
                  className="min-h-11 text-[15px] font-semibold text-brand underline-offset-2 hover:underline">
                  {t("board.earlier", { n: board.earlier.length })}
                </button>
              )}
              <div role="group" aria-label={t("queue.view")} className="flex rounded-full border-2 border-line p-0.5">
                {(["board", "backlog"] as const).map((v) => (
                  <button key={v} type="button" aria-pressed={v === view} onClick={() => choose({ view: v })} data-testid={`queue-view-${v}`}
                    className={`min-h-9 rounded-full px-3 text-sm font-semibold ${v === view ? "bg-ink text-white" : "text-ink"}`}>
                    {t(`queue.view.${v}`)}
                  </button>
                ))}
              </div>
            </div>
          </div>
          {view === "backlog" ? (
            <BacklogList key={`${tab}-${siteId}`} board={tab} organizationId={organizationId} siteId={siteId} timeZone={timeZone} has={has}
              onChanged={(text) => changed(false, text)} />
          ) : tab === "lab" ? (
            has("lab.worklist.read")
              ? <LabBoard organizationId={organizationId} siteId={siteId} timeZone={timeZone} currency={board.currency} has={has} say={say} />
              : <p className="rounded-lg border border-dashed border-line p-4 text-muted">{t("queue.labNoAccess")}</p>
          ) : (
            <VisitBoard kind={tab} board={board} dueToday={tab === "follow_up" ? dueToday : []} ctx={ctx} focused={focused}
              stage={stage} onStage={setStage} onChanged={changed} />
          )}
        </>
      )}
      {toast && (
        <div className="pointer-events-none fixed inset-x-0 bottom-0 z-30 p-4">
          <div key={toast.at} role="status" data-testid="board-toast"
            className={`mx-auto max-w-md rounded-[10px] border-2 px-4 py-3 text-[15px] shadow-lg ${
              toast.tone === "warn" ? "border-danger bg-danger-soft text-danger" : "border-ink bg-surface text-ink"}`}>
            {toast.text}
          </div>
        </div>
      )}
      <Suspense fallback={null}>
        {walkIn && organizationId && siteId && (
          <WalkInDialog organizationId={organizationId} siteId={siteId} has={has} services={board?.services}
            onClose={() => setWalkIn(false)}
            onAdded={(name, sent) => {
              setWalkIn(false);
              if (sent) {
                say(t("svc.sent", { number: sent.label, name, service: t(`svc.name.${sent.service}`) }));
              } else {
                setStage("expected");
                say(t("board.added", { name }));
              }
              void refresh();
            }} />
        )}
        {showEarlier && board && organizationId && (
          <EarlierDialog organizationId={organizationId} visits={showEarlier === "mine" ? mine : board.earlier} mine={showEarlier === "mine"}
            mayClose={has("queue.manage") || has("visit.assign")} onClose={() => setShowEarlier(null)} onChanged={() => void refresh()} />
        )}
      </Suspense>
    </div>
  );
}

interface CardContext {
  organizationId: string; siteId: string; timeZone: string; currency: string; has: (p: string) => boolean;
  me: { membershipId: string; isDoctor: boolean } | null; inRoom: InRoom[]; now: number; today: string;
  billingInUse: boolean;
  /** A short toast at the bottom of the page (~3 seconds). Cards never show error text themselves. */
  say: (text: string, tone?: "ok" | "warn") => void;
  reasonOf: (caught: unknown) => string;
}
/** After any change; `conflict` when a colleague changed the patient first (the board is read again). */
type OnChanged = (conflict: boolean, notice?: string) => void;

/** Consultations or Follow-up: Expected → Payment → Waiting for doctor → With doctor → Done, urgent first. */
function VisitBoard({ kind, board, dueToday, ctx, focused, stage, onStage, onChanged }: {
  kind: "consultation" | "follow_up"; board: ReceptionBoard; dueToday: BacklogItem[]; ctx: CardContext; focused: string | null;
  stage: string | null; onStage: (s: string) => void; onChanged: OnChanged;
}) {
  const { t } = useI18n();
  const booked = urgentFirst(board.booked.filter((b) => bookedBoard(b) === kind), () => false, (b) => b.startsAt);
  const visits = [...board.visits, ...board.done].filter((v) => visitTab(v) === kind);
  const at = (s: VisitStage) => urgentFirst(visits.filter((v) => v.stage === s), (v) => v.priority === "urgent",
    (v) => (s === "done" ? v.leftAt ?? v.checkedInAt : v.checkedInAt));
  const visitCards = (s: VisitStage) => at(s).map((card) => (
    <VisitTicket key={card.id} card={card} ctx={ctx} focused={focused === card.id} onChanged={onChanged} />
  ));
  return (
    <StageBoard label={t(`queue.tab.${kind}`)} testId={`${kind}-board`} chosen={stage} onChoose={onStage}
      stages={VISIT_STAGES.map((s) => s === "expected"
        ? {
          key: s, title: t("stage.expected"), count: booked.length + dueToday.length, empty: t("board.emptyExpected"),
          cards: <>
            {booked.map((card) => <ExpectedRow key={bookedKey(card)} card={card} ctx={ctx} focused={focused === bookedKey(card)} onChanged={onChanged} />)}
            {dueToday.map((item) => <DueTodayRow key={item.id} item={item} ctx={ctx} onChanged={onChanged} />)}
          </>,
        }
        : { key: s, title: t(`stage.${s}`), count: at(s).length, empty: t(`stage.empty.${s}`), cards: visitCards(s) })} />
  );
}

/** Scrolls a card asked for by a link into view, once. */
function useFocus(focused: boolean, id: string) {
  useEffect(() => { if (focused) document.getElementById(id)?.scrollIntoView?.({ block: "center", behavior: "smooth" }); }, [focused, id]);
  return id;
}

/** "F · 41 y · Dr Tchoua": what is known, nothing for what is not. */
function useMeta(patient: BoardPatient, doctor: string | null) {
  const { t } = useI18n();
  return [
    patient.sex === "male" || patient.sex === "female" ? t(`board.sex.${patient.sex}`) : null,
    knownAge(t, patient),
    doctor ? drName(t, doctor) : null,
  ].filter(Boolean).join(" · ");
}

function useClock(timeZone: string) {
  const { locale } = useI18n();
  return useMemo(() => {
    const f = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { hour: "2-digit", minute: "2-digit", timeZone });
    return (iso: string) => f.format(new Date(iso));
  }, [locale, timeZone]);
}

/** "12 min" / "1 h 05" */
function useWait() {
  const { t } = useI18n();
  return (minutes: number) => (minutes < 60 ? t("stage.waitMin", { m: minutes })
    : t("stage.waitHour", { h: Math.floor(minutes / 60), m: String(minutes % 60).padStart(2, "0") }));
}

interface MenuItem { key: string; label: TranslationKey; show: boolean; onClick: () => void }

/** A tag that opens the right page (never moves the patient). */
function TagButton({ tone, label, name, testId, onClick }: { tone: string; label: string; name: string; testId: string; onClick: () => void }) {
  const { t } = useI18n();
  return (
    <button type="button" data-testid={testId} aria-label={t("board.tagFor", { tag: label, name })} onClick={onClick}
      className={`inline-block shrink-0 rounded-full px-2.5 py-0.5 text-[13px] font-medium underline-offset-2 hover:underline ${tone}`}>
      {label}
    </button>
  );
}

/** The card's "…" menu (the shared MoreMenu). */
function CardMenu({ name, items }: { name: string; items: MenuItem[] }) {
  const { t } = useI18n();
  const shown = items.filter((m) => m.show);
  if (shown.length === 0) return null;
  return <MoreMenu label={t("queue.more", { name })} title={t("queue.moreShort")}
    items={shown.map((m) => ({ key: m.key, label: t(m.label), onClick: m.onClick }))} />;
}

/**
 * Expected: today's appointments and walk-in cards not yet arrived. "Check in" opens the visit and gives the ticket;
 * it goes to Payment (or straight on when already covered). "Emergency check-in" (with a reason) sends the patient
 * to the doctor at once, to pay later: software never holds an emergency.
 */
function ExpectedRow({ card, ctx, focused, onChanged }: { card: BookedCard; ctx: CardContext; focused: boolean; onChanged: OnChanged }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { organizationId, siteId, timeZone, has, now, say, reasonOf } = ctx;
  const domId = useFocus(focused, `card-${bookedKey(card)}`);
  const clock = useClock(timeZone);
  const [vitals, setVitals] = useState<VitalsDraft | null>(null);
  const [dialog, setDialog] = useState<"vitals" | "move" | "cancel" | "no-show" | "no-price" | "emergency" | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef(newIdempotencyKey());
  const name = titleCaseName(card.patient);
  const desk = mayArrive(has);

  async function arrive(emergency: string | null) {
    setDialog(null);
    setBusy(true);
    try {
      const v = await arriveVisit(organizationId, {
        facilityId: siteId, urgent: !!emergency, settle: emergency ? "emergency" : "none", waiveReason: emergency,
        ...(card.appointmentId ? { appointment: { id: card.appointmentId, rowVersion: card.rowVersion } } : { walkInId: card.walkInId! }),
      }, key.current);
      let saved = true;
      if (vitals) {
        try {
          await recordVitalSigns(organizationId, v.visitId, vitals.measures, vitals.note, `${key.current}:vitals`);
        } catch {
          saved = false;
        }
      }
      onChanged(false, saved ? t("board.ticketGiven", { name, ticket: v.serviceLabel ?? "" }) : t("board.vitalsNotSaved", { name }));
    } catch (caught) {
      const code = errorMessageKey(caught);
      key.current = newIdempotencyKey();
      setBusy(false);
      // No price for the service: ask what to do instead of an error. The patient stays in Expected until then.
      if (code === "error.NO_SERVICE_PRICE") setDialog("no-price");
      else if (isConflict(code) || code === "error.APPOINTMENT_CLOSED") onChanged(true);
      else say(t("board.notMoved", { name, reason: reasonOf(caught) }), "warn");
    }
  }
  async function quiet(task: () => Promise<unknown>, then?: () => void) {
    setBusy(true);
    setDialog(null);
    try {
      await task();
      onChanged(false);
      then?.();
    } catch (caught) {
      const code = errorMessageKey(caught);
      setBusy(false);
      if (code === "error.CONFLICT" || code === "error.APPOINTMENT_CLOSED") onChanged(true);
      else say(reasonOf(caught), "warn");
    }
  }
  const noShow = () => markNoShow(organizationId, { id: card.appointmentId, rowVersion: card.rowVersion } as Appointment, newIdempotencyKey());
  const manage = !!card.appointmentId && has("appointment.manage");
  const menu: MenuItem[] = [
    { key: "emergency", label: "stage.emergency", show: desk, onClick: () => setDialog("emergency") },
    { key: "vitals", label: "board.vitals", show: has("triage.record"), onClick: () => setDialog("vitals") },
    { key: "reschedule", label: "qb.reschedule", show: manage, onClick: () => setDialog("move") },
    { key: "cancel-appointment", label: "qb.cancelAppointment", show: manage, onClick: () => setDialog("cancel") },
    { key: "no-show", label: "qb.noShow", show: manage && new Date(card.startsAt).getTime() <= now, onClick: () => setDialog("no-show") },
    { key: "remove", label: "board.remove", show: desk && !!card.walkInId,
      onClick: () => void quiet(() => removeWalkInCard(organizationId, card.walkInId!, newIdempotencyKey())) },
  ];

  return (
    <>
      <TicketCard id={domId} testId="booked-card" focused={focused} busy={busy}
        code={<span data-testid={card.appointmentId ? "booked-time" : "walk-in-chip"}>{card.appointmentId ? clock(card.startsAt) : t("board.walkIn")}</span>}
        name={name} nameTo={has("patient.read") ? `/patients/${card.patient.id}` : null}
        lines={[card.doctorName ? drName(t, card.doctorName) : null]}
        badges={card.labResults ? <Badge tone={card.labResults === "ready" ? "success" : "warning"} data-testid="lab-results">
          {t(`followUp.results.${card.labResults}`)}</Badge> : null}
        menu={<CardMenu name={name} items={menu} />}
        action={desk && (
          <Button size="sm" className="w-full" disabled={busy} data-testid="booked-next" aria-label={t("board.nextFor", { name })}
            onClick={() => (card.priceMissing ? setDialog("no-price") : void arrive(null))}>
            {t("board.next")}
          </Button>
        )} />
      <Suspense fallback={null}>
        {dialog === "emergency" && (
          <ReasonDialog title={t("stage.emergencyTitle", { name })} help={t("stage.emergencyHelp")} confirm={t("stage.emergencyConfirm")}
            testId="emergency-dialog" danger onClose={() => setDialog(null)} onSubmit={(reason) => arrive(reason)} />
        )}
        {dialog === "no-price" && (
          <FlowDialog title={t("board.noPriceTitle", { service: t("svc.name.consultation") })} onClose={() => setDialog(null)}
            testId="no-price-dialog">
            <p className="text-[15px]">{t("board.noPriceHelp", { service: t("svc.name.consultation"), name })}</p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="secondary" size="sm" onClick={() => { void navigate("/settings/services"); }} data-testid="no-price-set">
                {t("board.setPrice")}
              </Button>
              <Button size="sm" disabled={busy} data-testid="no-price-free" onClick={() => setDialog("emergency")}>
                {t("stage.emergency")}
              </Button>
            </div>
          </FlowDialog>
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
            <p className="text-sm text-muted">{t("board.noShowRebookHelp")}</p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="secondary" size="sm" onClick={() => setDialog(null)}>{t("qb.back")}</Button>
              <Button variant="danger" size="sm" disabled={busy} data-testid="no-show-yes" onClick={() => void quiet(noShow)}>
                {t("qb.noShowConfirm")}
              </Button>
              {/* UAT-16: offer to book the patient again, in the same step. */}
              <Button size="sm" disabled={busy} data-testid="no-show-rebook"
                onClick={() => void quiet(noShow, () => {
                  const q = new URLSearchParams({ patient: card.patient.id, name, number: card.patient.patientNumber });
                  void navigate(`/appointments/book?${q.toString()}`);
                })}>
                {t("board.noShowRebook")}
              </Button>
            </div>
          </FlowDialog>
        )}
      </Suspense>
    </>
  );
}

/** A follow-up due today with a day and no time: Check in makes its card and opens the visit, as for a walk-in. */
function DueTodayRow({ item, ctx, onChanged }: { item: BacklogItem; ctx: CardContext; onChanged: OnChanged }) {
  const { t } = useI18n();
  const { organizationId, siteId, has, say, reasonOf } = ctx;
  const [busy, setBusy] = useState(false);
  const [emergency, setEmergency] = useState(false);
  const name = titleCaseName(item.patient);
  const f = item.followUp!;
  const key = useRef(newIdempotencyKey());

  async function arrive(reason: string | null) {
    setEmergency(false);
    setBusy(true);
    try {
      const card = await addFollowUpCard(organizationId, f, `${key.current}:card`);
      const v = await arriveVisit(organizationId, { facilityId: siteId, walkInId: card.walkInId, urgent: !!reason,
        settle: reason ? "emergency" : "none", waiveReason: reason }, key.current);
      onChanged(false, t("board.ticketGiven", { name, ticket: v.serviceLabel ?? "" }));
    } catch (caught) {
      setBusy(false);
      key.current = newIdempotencyKey();
      if (isConflict(errorMessageKey(caught))) onChanged(true);
      else say(t("board.notMoved", { name, reason: reasonOf(caught) }), "warn");
    }
  }
  return (
    <>
      <TicketCard testId="due-follow-up" busy={busy} code={t("stage.followUpToday")} name={name}
        nameTo={has("patient.read") ? `/patients/${item.patient.id}` : null}
        lines={[f.doctorName ? drName(t, f.doctorName) : null, f.note]}
        badges={f.labResults ? <Badge tone={f.labResults === "ready" ? "success" : "warning"} data-testid="lab-results">
          {t(`followUp.results.${f.labResults}`)}</Badge> : null}
        menu={<CardMenu name={name} items={[{ key: "emergency", label: "stage.emergency", show: mayArrive(has), onClick: () => setEmergency(true) }]} />}
        action={mayArrive(has) && (
          <Button size="sm" className="w-full" disabled={busy} data-testid="booked-next" aria-label={t("board.nextFor", { name })}
            onClick={() => void arrive(null)}>{t("board.next")}</Button>
        )} />
      <Suspense fallback={null}>
        {emergency && (
          <ReasonDialog title={t("stage.emergencyTitle", { name })} help={t("stage.emergencyHelp")} confirm={t("stage.emergencyConfirm")}
            testId="emergency-dialog" danger onClose={() => setEmergency(false)} onSubmit={(reason) => arrive(reason)} />
        )}
      </Suspense>
    </>
  );
}

type VisitDialog = "vitals" | "gate" | "close" | "back" | "assign" | "history" | "cancel" | "left" | "callIn" | null;
const asVisit = (c: VisitCard) => ({ id: c.id, rowVersion: c.rowVersion }) as Visit;

/**
 * A visit on the board, in its stage. The main button: Payment (the gate), Call in, Close consultation, or Finish for a
 * pharmacy or imaging walk-in. The "…" menu: back one step (with a reason), no-show (left before being seen), cancel,
 * vital signs, assignment, notes, the bill and the history. Badges: Urgent, the gate's decision, vital signs, the lab
 * request's stage and, for a follow-up, whether its lab results are ready.
 */
function VisitTicket({ card, ctx, focused, onChanged }: { card: VisitCard; ctx: CardContext; focused: boolean; onChanged: OnChanged }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { organizationId, siteId, timeZone, currency, has, me, inRoom, now, today, say, reasonOf } = ctx;
  const domId = useFocus(focused, `card-${card.id}`);
  const clock = useClock(timeZone);
  const wait = useWait();
  const [dialog, setDialog] = useState<VisitDialog>(null);
  const [busy, setBusy] = useState(false);
  const name = titleCaseName(card.patient);
  const done = card.stage === "done";
  const meta = useMeta(card.patient, card.stage === "with_doctor" ? card.withName ?? card.assigned?.name ?? null
    : card.assigned?.name ?? null);
  const main = visitMainAction({ stage: card.stage, service: card.service, waiver: card.waiver, status: card.status }, has);
  const badge = gateBadge(card.gateOutcome, card.waiver);
  const lab = card.labStage ? labStageOf(card.labStage) : null;

  async function run(task: () => Promise<unknown>, notice?: string) {
    setDialog(null);
    setBusy(true);
    try {
      await task();
      onChanged(false, notice);
    } catch (caught) {
      const code = errorMessageKey(caught);
      if (isConflict(code)) onChanged(true);
      else say(t("board.notMoved", { name, reason: reasonOf(caught) }), "warn");
    }
    setBusy(false);
  }
  function callIn(doctor: string | null) {
    const target = doctor ? { membershipId: doctor, busyWith: null } : callInTarget(card, me, inRoom);
    if (target.busyWith) {
      say(t("board.notMoved", { name, reason: t("board.doctorBusy", { doctor: drName(t, target.busyWith.name), patient: target.busyWith.ticket }) }), "warn");
      return;
    }
    if (!target.membershipId) { setDialog("callIn"); return; }
    void run(() => moveVisitTo(organizationId, card, "with_doctor", "menu", target.membershipId, newIdempotencyKey()));
  }
  const onMain = () => {
    switch (main) {
      case "payment": setDialog("gate"); return;
      case "call_in": callIn(null); return;
      case "close": setDialog("close"); return;
      case "finish":
        if (!card.settled) { say(t("board.notMoved", { name, reason: t("board.finishWhen") }), "warn"); return; }
        void run(() => finishServiceVisitCard(organizationId, card, newIdempotencyKey()));
    }
  };

  const desk = mayArrive(has);
  const closedToday = !!card.leftAt && card.ticketDate === today;
  const paidSome = card.billTag === "paid" || card.billTag === "partly_paid" || card.paidMinor > 0;
  const menu: MenuItem[] = [
    { key: "back", label: "stage.back", onClick: () => setDialog("back"),
      show: visitStepsBack({ stage: card.stage, service: card.service, status: card.status, leftReason: card.leftReason, closedToday })
        && (card.stage === "done" ? has("visit.close_clinical") : has("visit.close_clinical") || has("queue.manage") || has("visit.assign")) },
    { key: "left", label: "stage.noShow", onClick: () => setDialog("left"),
      show: (card.stage === "payment" || card.stage === "waiting") && (has("queue.manage") || has("visit.assign") || desk) },
    { key: "cancel", label: "board.cancelVisit", onClick: () => setDialog("cancel"),
      show: (card.stage === "payment" || card.stage === "waiting") && has("queue.manage") },
    { key: "vitals", label: "board.vitals", show: !done && has("triage.record"), onClick: () => setDialog("vitals") },
    { key: "assign", label: "queue.assign", show: (card.stage === "payment" || card.stage === "waiting") && has("visit.assign"),
      onClick: () => setDialog("assign") },
    { key: "notes", label: "board.notes", show: card.stage === "with_doctor" && has("clinical.write") && has("visit.close_clinical"),
      onClick: () => { void navigate(`/visits/${card.id}/notes?start=consultation`); } },
    { key: "bill", label: "stage.bill", show: (paidSome || card.billTag !== "none") && (has("payment.record") || has("invoice.read")),
      onClick: () => { void navigate(`/finance/invoices/visits/${card.id}`); } },
    { key: "history", label: "board.history", show: true, onClick: () => setDialog("history") },
  ];
  const since = card.stage === "with_doctor" ? card.calledAt ?? card.checkedInAt : card.checkedInAt;

  return (
    <>
      <TicketCard id={domId} testId="queue-card" done={done} focused={focused} busy={busy} urgent={card.priority === "urgent"}
        code={card.serviceLabel} name={name} nameTo={has("patient.read") ? `/patients/${card.patient.id}` : null}
        lines={[
          [card.appointmentAt ? t("stage.appointmentAt", { time: clock(card.appointmentAt) }) : null,
            t("stage.arrivedAt", { time: clock(card.checkedInAt) }),
            !done ? wait(waitingMinutes(since, now)) : null].filter(Boolean).join(" · "),
          meta,
        ]}
        badges={<>
          {card.priority === "urgent" && <Badge tone="danger" data-testid="badge-urgent">{t("stage.urgent")}</Badge>}
          {badge && <Badge tone={BADGE_TONE[badge]} data-testid="gate-badge">{t(`gate.badge.${badge}`)}</Badge>}
          {/* Each tag is a button to the right place: the vital signs (the form for whoever may record them), the medicines. */}
          {(card.stage === "payment" || card.stage === "waiting") && card.service === "consultation" && (
            <TagButton tone={card.hasVitals ? "bg-success-soft text-success" : "bg-vitals-soft text-vitals"} testId="tag-vitals" name={name}
              label={t(card.hasVitals ? "board.tag.vitalsDone" : "board.tag.vitalsDue")}
              onClick={!card.hasVitals && has("triage.record") ? () => setDialog("vitals")
                : () => { void navigate(`/patients/${card.patient.id}#vitals`); }} />
          )}
          {!done && (card.rxNoteId && !card.medsDone || card.service === "pharmacy") && (
            <TagButton tone="bg-pharmacy-soft text-pharmacy" testId="tag-pharmacy" name={name} label={t("board.tag.pharmacy")}
              onClick={() => { void navigate(card.rxNoteId ? `/pharmacy?tab=queue&note=${card.rxNoteId}` : "/pharmacy?tab=queue"); }} />
          )}
          {lab && lab !== "done" && (
            <Link to={card.labOrderId ? `/lab/orders/${card.labOrderId}` : "/visits?tab=lab"} data-testid="tag-lab"
              className="inline-block rounded-full bg-lab-soft px-2.5 py-0.5 text-[13px] font-medium text-lab hover:underline">
              {t("stage.labTag", { stage: t(`lab.stage.${lab}`) })}
            </Link>
          )}
          {card.labResults && <Badge tone={card.labResults === "ready" ? "success" : "warning"} data-testid="lab-results">
            {t(`followUp.results.${card.labResults}`)}</Badge>}
          {card.stale && !done && <Badge tone="warning">{t("stage.stale")}</Badge>}
        </>}
        menu={<CardMenu name={name} items={menu} />}
        action={main && !busy && (
          <Button size="sm" className="w-full" onClick={onMain} data-testid="card-main" aria-label={`${t(MAIN_LABEL[main])} · ${name}`}>
            {t(MAIN_LABEL[main])}
          </Button>
        )} />
      <Suspense fallback={null}>
        {dialog === "gate" && (
          <GateDialog name={name} target={{ visitId: card.id }} organizationId={organizationId} siteId={siteId} timeZone={timeZone}
            dueMinor={card.dueMinor} currency={card.currency || currency} has={has} onClose={() => setDialog(null)}
            onDecided={(r) => { setDialog(null); onChanged(false, r.requested ? t("gate.freeAsked", { name }) : t("gate.decided", { name })); }} />
        )}
        {dialog === "close" && (
          <CloseDialog name={name} visit={card} organizationId={organizationId} siteId={siteId} timeZone={timeZone}
            currency={card.currency || currency} doctorId={card.withMembershipId ?? card.doctorId} hasOpenLab={!!card.labStage}
            onClose={() => setDialog(null)}
            onClosed={(r) => { setDialog(null); onChanged(r.conflict, r.conflict ? undefined : t("close.done", { name })); }} />
        )}
        {dialog === "back" && (
          <ReasonDialog title={t("stage.backTitle", { name })} help={t("stage.backHelp")} confirm={t("stage.back")}
            onClose={() => setDialog(null)}
            onSubmit={async (reason) => {
              try {
                await stepBack(organizationId, { visitId: card.id, rowVersion: card.rowVersion }, reason, newIdempotencyKey());
              } catch (caught) {
                // A colleague changed the patient first: say so and read the board again.
                if (!isConflict(errorMessageKey(caught))) throw caught;
                setDialog(null);
                onChanged(true);
                return;
              }
              setDialog(null);
              onChanged(false, t("stage.wentBack", { name }));
            }} />
        )}
        {dialog === "left" && (
          <FlowDialog title={t("stage.noShowTitle", { name })} onClose={() => setDialog(null)} testId="left-dialog">
            <p className="text-[15px]">{t("board.leftHelp.left_before_seen")}</p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="secondary" size="sm" onClick={() => setDialog(null)}>{t("qb.back")}</Button>
              <Button variant="danger" size="sm" data-testid="choice-left_before_seen"
                onClick={() => void run(() => patientLeft(organizationId, card, "left_before_seen", newIdempotencyKey()))}>
                {t("stage.noShow")}
              </Button>
            </div>
          </FlowDialog>
        )}
        {dialog === "callIn" && (
          <CallInDialog name={name} organizationId={organizationId} siteId={siteId} inRoom={inRoom} onClose={() => setDialog(null)}
            onPick={(doctor) => { setDialog(null); callIn(doctor); }} />
        )}
        {dialog === "vitals" && <VitalsDialog entry={cardFlowEntry(card)} organizationId={organizationId} onClose={() => setDialog(null)}
          onChanged={() => { setDialog(null); onChanged(false); }} />}
        {dialog === "history" && (
          <HistoryDialog name={name} organizationId={organizationId} visitId={card.id} timeZone={timeZone} onClose={() => setDialog(null)} />
        )}
        {dialog === "cancel" && (
          <CancelVisitDialog name={name} busy={false} onClose={() => setDialog(null)}
            onConfirm={(reason) => void run(() => cancelVisit(organizationId, card, reason, newIdempotencyKey()))} />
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

/** "Open from earlier days": visits never closed, off today's board. Close each one; any bill stays due in Finance. */
function EarlierDialog({ organizationId, visits, mine, mayClose, onClose, onChanged }: {
  organizationId: string; visits: EarlierVisit[]; mine: boolean; mayClose: boolean; onClose: () => void; onChanged: () => void;
}) {
  const { t, locale } = useI18n();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [closed, setClosed] = useState<string[]>([]);
  const day = new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  const left = visits.filter((v) => !closed.includes(v.id));
  async function close(v: EarlierVisit) {
    setBusy(v.id);
    setError(null);
    try {
      await closeEarlierVisit(organizationId, v, newIdempotencyKey());
      setClosed((c) => [...c, v.id]);
      onChanged();
    } catch (caught) {
      setError(errorMessageKey(caught));
      onChanged();
    }
    setBusy(null);
  }
  return (
    <FlowDialog title={t(mine ? "board.myToCloseTitle" : "board.earlierTitle")} onClose={onClose} testId="earlier-dialog">
      <p className="text-sm text-muted">{t(mine ? "board.myToCloseHelp" : "board.earlierHelp")}</p>
      {error && <Alert>{t(error)}</Alert>}
      {left.length === 0 && <p className="text-muted">{t("board.earlierEmpty")}</p>}
      <ul className="flex flex-col gap-2">
        {left.map((v) => {
          const name = titleCaseName(v);
          return (
            <li key={v.id} className="flex items-center gap-3 rounded-[10px] border-2 border-line px-3 py-2" data-testid="earlier-visit">
              <span className="shrink-0 font-mono text-lg font-bold">{v.serviceLabel}</span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-semibold">{name}</span>
                <span className="text-sm text-muted">
                  {[day.format(new Date(`${v.ticketDate}T12:00:00Z`)), t(COLUMN_TITLE[v.column]), !mine && v.withName ? drName(t, v.withName) : null]
                    .filter(Boolean).join(" · ")}
                </span>
              </span>
              {mayClose && (
                <Button size="sm" variant="secondary" disabled={busy !== null} onClick={() => void close(v)} data-testid="earlier-close"
                  aria-label={t("board.earlierCloseFor", { ticket: v.serviceLabel, name })}>
                  {t("board.earlierClose")}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      <div><Button variant="secondary" size="sm" onClick={onClose}>{t("qb.back")}</Button></div>
    </FlowDialog>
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
                  <span className="font-semibold">{drName(t, d.name)}</span>
                  {busy && <span className="text-sm text-muted">{t("board.busy", { doctor: drName(t, d.name), ticket: busy.ticket })}</span>}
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
