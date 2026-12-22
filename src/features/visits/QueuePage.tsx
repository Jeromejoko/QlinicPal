import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router";
import { MoreHorizontal } from "lucide-react";
import { Alert } from "@/components/ui/Alert";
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
  arriveVisit, boardColumns, bookedKey, busyDetail, callInTarget, cancelVisit, cardTags, closeEarlierVisit,
  completeAfterVisit, draftReady, finishServiceVisitCard, LEFT_REASONS, loadReceptionBoard, mayArrive, moveVisitTo, NEXT_STOPS,
  mainAction, patientLeft, planMove, previousColumn, queuePositions, removeWalkInCard, setNextStop, settleOf, storedDraft,
  VIEW_COLUMNS, viewOf, type BoardColumn, type MainAction, type ViewColumn, type BookedCard, type BoardPatient, type CardPayTag, type CardTag, type EarlierVisit, type InRoom, type LeftReason,
  type NextStop, type ReceptionBoard, type VisitCard,
} from "./board";
import { drName } from "@/lib/doctor";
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
const MoveToDialog = lazy(() => import("./QueueMoveDialogs").then((m) => ({ default: m.MoveToDialog })));
const HistoryDialog = lazy(() => import("./QueueMoveDialogs").then((m) => ({ default: m.HistoryDialog })));
const CancelVisitDialog = lazy(() => import("./QueueMoveDialogs").then((m) => ({ default: m.CancelVisitDialog })));
const BookedAppointmentDialog = lazy(() => import("@/features/appointments/BookedAppointmentDialog")
  .then((m) => ({ default: m.BookedAppointmentDialog })));

/** Live: read again every 5 seconds, and at once when the page comes back into view. */
const REFRESH_MS = 5_000;
/** How long a toast stays. */
const TOAST_MS = 3_000;

const COLUMN_TITLE: Record<BoardColumn, TranslationKey> = {
  checked_in: "board.checkedIn", waiting: "board.waiting", with_doctor: "board.withDoctor", after: "board.after", done: "board.done",
};

/** The columns shown (UAT-20): Expected first, always there. */
const VIEW_TITLE: Record<ViewColumn, TranslationKey> = {
  expected: "board.expectedCol", checked_in: "board.checkedIn", with_doctor: "board.withDoctor", after: "board.after",
};
const VIEW_EMPTY: Record<ViewColumn, TranslationKey> = {
  expected: "board.emptyExpected", checked_in: "board.emptyCheckedIn", with_doctor: "board.emptyWithDoctor", after: "board.emptyAfter",
};
const MAIN_LABEL: Record<MainAction, TranslationKey> = {
  call_in: "board.callIn", end_visit: "board.endVisit", take_payment: "board.takePayment", finish: "board.finish",
};
/** A drop on a shown column: the server column it moves to (Checked in keeps a patient in the doctor's line). */
const dropTarget = (card: VisitCard, on: ViewColumn | "done"): BoardColumn | null => {
  if (on === "expected") return null;
  if (on === "checked_in") return viewOf(card.column) === "checked_in" ? null : "waiting";
  return on;
};

/** Who works the board (the server's private.can_work_board). */
const BOARD_PERMISSIONS = ["queue.manage", "visit.assign", "visit.checkin", "payment.record", "invoice.bill_later",
  "visit.close_clinical", "lab.worklist.read", "pharmacy.dispense"];

const isConflict = (code: TranslationKey) => code === "error.CONFLICT" || code === "error.INVALID_TRANSITION";

/**
 * Reception queue (docs/feature-specs/03.08c-queue-simplify.md, changed by uat-batch1-queue-board.md): one board for
 * today at one site (tabs on a phone): Expected → Checked in → With doctor → After consultation, and "Done today" under
 * the board. A ticket shows its code, the position in line (Checked in only), the name, sex · age (and the doctor, With
 * doctor only), at most two tags, each a button to the right page, and one main button for the next step (UAT-21).
 * Cards also move by drag and drop or the "…" menu; a move that fails snaps back with a short toast. No clinical
 * content. `?arrive=walk-in` (from Today) opens "Check a patient in"; `?focus=<appointment id>` shows that patient;
 * `?column=checked_in` opens that column (a phone); `?earlier=mine` opens the doctor's own visits to close.
 */
export function QueuePage() {
  return <AreaTexts areas={QUEUE_AREAS}><QueueBoard /></AreaTexts>;
}
const QUEUE_AREAS = ["ops", "queue"] as const;

/** A move waiting on a dialog: the card shows in the column it was dropped on until it is saved or dropped. */
type PendingMove = { card: VisitCard; via: "menu" | "drag"; step: "sendOn" | "callIn" | "left" };

function QueueBoard() {
  const { t } = useI18n();
  const ops = useI18nArea("ops");
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const has = useCallback((p: string) => clinic?.permissions.has(p) ?? false, [clinic]);
  const canSee = BOARD_PERMISSIONS.some(has);
  const me = useMemo(() => (clinic ? { membershipId: clinic.membershipId, isDoctor: clinic.roleKeys.includes("doctor") } : null), [clinic]);
  const [params, setParams] = useSearchParams();
  const [sites, setSites] = useState<Site[] | null>(null);
  const [siteId, setSiteId] = useState("");
  const [board, setBoard] = useState<ReceptionBoard | null>(null);
  const [tab, setTab] = useState<ViewColumn | null>(() => {
    const c = params.get("column");
    return (VIEW_COLUMNS as readonly string[]).includes(c ?? "") ? c as ViewColumn : null;
  });
  const [showDone, setShowDone] = useState(false);
  const [showEarlier, setShowEarlier] = useState<"all" | "mine" | null>(() => (params.get("earlier") === "mine" ? "mine" : null));
  const [error, setError] = useState<TranslationKey | null>(null);
  const [toast, setToast] = useState<{ text: string; tone: "ok" | "warn"; at: number } | null>(null);
  const [walkIn, setWalkIn] = useState(false);
  const [focused, setFocused] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const latest = useRef(0);
  // A card dropped on a column shows there while the move is saved; it snaps back if the move fails.
  const [placed, setPlaced] = useState<ReadonlyMap<string, BoardColumn>>(() => new Map());
  const [pending, setPending] = useState<PendingMove | null>(null);
  const [dropOn, setDropOn] = useState<ViewColumn | "done" | null>(null);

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

  // Live board: colleagues pay, call in and send on from other screens; positions recalculate each time.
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

  // "Check a patient in" from Today, or "Open in queue" from Today or the calendar (an older "?arrive=<id>" link too).
  const wanted = params.get("focus") ?? params.get("arrive");
  useEffect(() => {
    if (!wanted || !board) return;
    const booked = board.booked.find((b) => b.appointmentId === wanted);
    const visit = board.visits.find((v) => v.appointmentId === wanted);
    /* eslint-disable react-hooks/set-state-in-effect -- does what the link asked for, once */
    if (wanted === "walk-in") setWalkIn(true);
    else if (booked || visit) {
      const at = booked ? "expected" : viewOf(visit!.column);
      if (at === "done") setShowDone(true); else setTab(at);
      setFocused(booked ? bookedKey(booked) : visit!.id);
    }
    /* eslint-enable react-hooks/set-state-in-effect */
    setParams((p) => { p.delete("arrive"); p.delete("focus"); return p; }, { replace: true });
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

  const place = (id: string, to: BoardColumn | null) => setPlaced((m) => {
    const next = new Map(m);
    if (to) next.set(id, to); else next.delete(id);
    return next;
  });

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

  /** Saves a move; the card snaps back to its column with a toast if it fails, and the board is read again either way. */
  const save = useCallback(async (card: VisitCard, task: () => Promise<unknown>) => {
    try {
      await task();
      await refresh();
    } catch (caught) {
      say(t("board.notMoved", { name: titleCaseName(card.patient), reason: reasonOf(caught) }), "warn");
      void refresh();
    } finally {
      place(card.id, null);
    }
  }, [refresh, reasonOf, say, t]);

  /** Move to…, Move back and a drop all come here: the same rules as the server's (planMove). */
  const move = useCallback((card: VisitCard, to: BoardColumn, via: "menu" | "drag") => {
    if (!organizationId || !board) return;
    const plan = planMove(card, to);
    if (!plan) return;
    const name = titleCaseName(card.patient);
    const refuse = (reason: string) => say(t("board.notMoved", { name, reason }), "warn");
    if (plan.kind === "refused") { refuse(t(`board.refused.${plan.reason}`)); return; }
    place(card.id, to);
    switch (plan.kind) {
      case "send_on": setPending({ card, via, step: "sendOn" }); return;
      case "left": setPending({ card, via, step: "left" }); return;
      case "finish":
        if (!card.settled) { place(card.id, null); refuse(t("board.finishWhen")); return; }
        void save(card, () => (card.service !== "consultation" || card.status === "checked_in"
          ? finishServiceVisitCard(organizationId, card, newIdempotencyKey())
          : completeAfterVisit(organizationId, card, newIdempotencyKey())));
        return;
      case "move": {
        let doctor: string | null = null;
        if (plan.to === "with_doctor" && card.column !== "after") {
          const target = callInTarget(card, me, board.inRoom);
          if (target.busyWith) {
            place(card.id, null);
            refuse(t("board.doctorBusy", { doctor: drName(t, target.busyWith.name), patient: target.busyWith.ticket }));
            return;
          }
          if (!target.membershipId) { setPending({ card, via, step: "callIn" }); return; }
          doctor = target.membershipId;
        }
        void save(card, () => moveVisitTo(organizationId, card, plan.to, via, doctor, newIdempotencyKey()));
      }
    }
  }, [organizationId, board, me, save, say, t]);

  const leave = useCallback((card: VisitCard, via: "menu" | "drag") => {
    place(card.id, "done");
    setPending({ card, via, step: "left" });
  }, []);

  /** A dialog behind a move was closed without saving: the card goes back. */
  const dropPending = () => { if (pending) place(pending.card.id, null); setPending(null); };

  if (clinic && !canSee) return <Navigate to="/today" replace />;

  const timeZone = board?.timezone ?? sites?.find((s) => s.id === siteId)?.timezone ?? "UTC";
  const columns = board ? boardColumns(board, placed) : null;
  const positions = columns ? queuePositions([...columns.checked_in, ...columns.waiting].map((v) => ({ ...v, column: placed.get(v.id) ?? v.column }))) : new Map<string, number>();
  // The shown columns: Checked in holds the server's checked_in and waiting, in line order.
  const inLine = columns ? [...columns.checked_in, ...columns.waiting]
    .sort((a, b) => a.service.localeCompare(b.service) || (positions.get(a.id) ?? 0) - (positions.get(b.id) ?? 0)) : [];
  const shownCount = (c: ViewColumn) => (c === "expected" ? board?.booked.length ?? 0 : c === "checked_in" ? inLine.length : columns?.[c].length ?? 0);
  // On a phone one column shows at a time: the one chosen, else the first with someone in it.
  const shown = tab ?? VIEW_COLUMNS.find((c) => shownCount(c) > 0) ?? "expected";
  const mine = board?.earlier.filter((e) => e.mine) ?? [];
  const ctx: CardContext = { organizationId: organizationId ?? "", siteId, timeZone, currency: board?.currency ?? "", has, me,
    inRoom: board?.inRoom ?? [], now, positions, billingInUse: board?.billingInUse ?? false, move, leave, say, reasonOf, placed };
  const dropProps = (c: ViewColumn | "done") => ({
    onDragOver: (e: DragEvent) => {
      if (c === "expected" || !e.dataTransfer.types.includes(DRAG_TYPE)) return;
      e.preventDefault();
      if (dropOn !== c) setDropOn(c);
    },
    onDragLeave: (e: DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropOn(null); },
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      setDropOn(null);
      const id = e.dataTransfer.getData(DRAG_TYPE);
      const card = board?.visits.find((v) => v.id === id);
      const to = card ? dropTarget(card, c) : null;
      if (card && to) move(card, to, "drag");
    },
  });
  const pendingName = pending ? titleCaseName(pending.card.patient) : "";
  // The board refreshes while a move's dialog is open: save with the card as it is now, not as it was when dropped.
  const latestOf = (card: VisitCard) => board?.visits.find((v) => v.id === card.id) ?? card;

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
      {(!board || !ops) && !error && <p className="text-muted">{t("common.loading")}</p>}
      {board && columns && ops && organizationId && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="hidden text-sm text-muted lg:block">{t("board.dragHint")}</p>
            <div className="flex flex-wrap gap-4">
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
            </div>
          </div>
          <div role="tablist" aria-label={t("queue.title")} className="flex flex-wrap gap-2 lg:hidden">
            {VIEW_COLUMNS.map((c) => (
              <button key={c} type="button" role="tab" aria-selected={c === shown} aria-controls={`col-${c}`}
                onClick={() => setTab(c)} data-testid={`board-tab-${c}`}
                className={`min-h-11 shrink-0 rounded-full border-2 px-4 text-[15px] font-semibold ${
                  c === shown ? "border-ink bg-ink text-white" : "border-line bg-surface text-ink hover:border-ink"}`}>
                {t(VIEW_TITLE[c])} · {shownCount(c)}
              </button>
            ))}
          </div>
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:overflow-x-auto lg:pb-2" data-testid="board-columns">
            {VIEW_COLUMNS.map((c) => {
              const cards = c === "expected" ? [] : c === "checked_in" ? inLine : columns[c];
              return (
                <section key={c} id={`col-${c}`} aria-labelledby={`col-${c}-title`} data-testid={`board-col-${c}`} {...dropProps(c)}
                  className={`${c === shown ? "flex" : "hidden"} min-w-0 flex-col gap-3 rounded-card lg:flex lg:w-72 lg:shrink-0 ${
                    dropOn === c ? "ring-2 ring-brand ring-offset-2" : ""}`}>
                  <h2 id={`col-${c}-title`} className="flex min-h-8 items-center justify-between gap-2 text-sm font-semibold text-muted">
                    <span className="truncate">{t(VIEW_TITLE[c])}</span>
                    <span className="shrink-0 rounded-full bg-brand-soft px-2 py-0.5 text-[13px] font-semibold text-brand-hover"
                      data-testid={`board-count-${c}`}>{shownCount(c)}</span>
                  </h2>
                  <div className="flex flex-col gap-3">
                    {shownCount(c) === 0 && <p className="rounded-lg border border-dashed border-line p-4 text-sm text-muted">{t(VIEW_EMPTY[c])}</p>}
                    {c === "expected" && <ExpectedList booked={board.booked} ctx={ctx} focused={focused} onChanged={changed} />}
                    {cards.map((card) => (
                      <VisitCardView key={card.id} card={card} column={placed.get(card.id) ?? card.column} ctx={ctx}
                        focused={focused === card.id} onChanged={changed} />
                    ))}
                  </div>
                </section>
              );
            })}
          </div>
          <section aria-labelledby="col-done-title" data-testid="board-col-done" {...dropProps("done")}
            className={`flex flex-col gap-3 rounded-card ${dropOn === "done" ? "ring-2 ring-brand ring-offset-2" : ""}`}>
            <h2 id="col-done-title" className="text-sm font-semibold text-muted">
              <button type="button" onClick={() => setShowDone(!showDone)} aria-expanded={showDone} data-testid="done-toggle"
                className="flex min-h-11 items-center gap-2 rounded-md text-left hover:text-ink">
                <span>{t("board.doneToday", { n: columns.done.length })}</span>
                <span className="text-[13px] font-medium underline">{showDone ? t("board.hideDone") : t("board.doneShow")}</span>
              </button>
            </h2>
            {showDone && (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {columns.done.length === 0 && <p className="rounded-lg border border-dashed border-line p-4 text-sm text-muted">{t("board.emptyDone")}</p>}
                {columns.done.map((card) => (
                  <VisitCardView key={card.id} card={card} column="done" ctx={ctx} focused={focused === card.id} onChanged={changed} />
                ))}
              </div>
            )}
          </section>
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
                setTab("expected");
                say(t("board.added", { name }));
              }
              void refresh();
            }} />
        )}
        {showEarlier && board && organizationId && (
          <EarlierDialog organizationId={organizationId} visits={showEarlier === "mine" ? mine : board.earlier} mine={showEarlier === "mine"}
            mayClose={has("queue.manage") || has("visit.assign")} onClose={() => setShowEarlier(null)} onChanged={() => void refresh()} />
        )}
        {pending?.step === "sendOn" && organizationId && (
          <FinishDialog entry={cardFlowEntry(latestOf(pending.card))} organizationId={organizationId} siteId={siteId} timeZone={timeZone}
            onClose={dropPending}
            onChanged={(conflict) => {
              const id = pending.card.id;
              setPending(null);
              if (conflict) say(t("queue.changed"), "warn");
              void refresh().finally(() => place(id, null));
            }} />
        )}
        {pending?.step === "callIn" && organizationId && board && (
          <CallInDialog name={pendingName} organizationId={organizationId} siteId={siteId} inRoom={board.inRoom} onClose={dropPending}
            onPick={(doctor) => {
              const card = latestOf(pending.card);
              const { via } = pending;
              setPending(null);
              void save(card, () => moveVisitTo(organizationId, card, "with_doctor", via, doctor, newIdempotencyKey()));
            }} />
        )}
        {pending?.step === "left" && organizationId && (
          <ChoiceDialog title={t("board.leftTitle", { name: pendingName })} legend={t("board.leftWhy")} testId="left-dialog"
            choices={LEFT_REASONS.filter((r) => (pending.card.column === "after" ? r !== "left_before_seen" : r === "left_before_seen"))
              .map((r) => ({ value: r, label: t(`board.left.${r}`), hint: t(`board.leftHelp.${r}`) }))}
            onClose={dropPending}
            onPick={(r) => {
              const card = latestOf(pending.card);
              setPending(null);
              void save(card, () => patientLeft(organizationId, card, r as LeftReason, newIdempotencyKey()));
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
  move: (card: VisitCard, to: BoardColumn, via: "menu" | "drag") => void;
  /** Patient left: asks why, then the card goes to Done (back where it was if that fails or is closed). */
  leave: (card: VisitCard, via: "menu" | "drag") => void;
  /** A short toast at the bottom of the page (~3 seconds). Cards never show error text themselves. */
  say: (text: string, tone?: "ok" | "warn") => void;
  reasonOf: (caught: unknown) => string;
  placed: ReadonlyMap<string, BoardColumn>;
}
const DRAG_TYPE = "application/x-qlinicpal-visit";
/** After any change; `conflict` when a colleague changed the patient first (the board is read again). */
type OnChanged = (conflict: boolean, notice?: string) => void;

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

const TAG_CLASS = "inline-block shrink-0 rounded-full px-2.5 py-0.5 text-[13px] font-medium underline-offset-2 hover:underline";
const PAY_TONE: Record<CardPayTag, string> = {
  paid: "bg-success-soft text-success", waived: "bg-waived-soft text-waived", invoiced: "bg-brand-soft text-brand-hover",
  partly_paid: "bg-partly-soft text-partly", unpaid: "bg-danger-soft text-danger", waiver_pending: "bg-danger-soft text-danger",
};

/** A tag: a soft pill that is a real button. */
function Tag({ tone, label, name, testId, onClick }: { tone: string; label: string; name: string; testId: string; onClick: () => void }) {
  const { t } = useI18n();
  return (
    <button type="button" className={`${TAG_CLASS} ${tone}`} data-testid={testId} aria-label={t("board.tagFor", { tag: label, name })}
      onClick={(e) => { e.stopPropagation(); onClick(); }}>
      {label}
    </button>
  );
}

/**
 * The ticket every column shares: 1. the code, and the position badge in Checked in; 2. the name; 3. sex · age (and
 * the doctor, With doctor only); 4. at most two tags; 5. the one main button for the next step (UAT-21).
 */
function Ticket({ id, testId, done, focused, saving, ticket, position, name, nameTo, meta, tags, menu, action, onDragStart }: {
  id: string; testId: string; done: boolean; focused: boolean; saving: boolean; ticket: string; position: number | null;
  name: string; nameTo: string | null; meta: string; tags: ReactNode; menu: ReactNode; action?: ReactNode;
  onDragStart?: (e: DragEvent) => void;
}) {
  const { t } = useI18n();
  return (
    <Card id={id} data-testid={testId} draggable={onDragStart ? true : undefined} onDragStart={onDragStart} aria-busy={saving || undefined}
      className={`flex flex-col gap-1 px-4 py-3.5 ${onDragStart ? "lg:cursor-grab" : ""} ${done ? "border-done-line" : ""} ${
        focused ? "ring-4 ring-brand" : ""} ${saving ? "opacity-70" : ""}`}>
      <div className="flex min-w-0 items-center justify-between gap-2">
        <span className={`shrink-0 font-mono text-2xl leading-none font-bold whitespace-nowrap ${done ? "text-done-ink" : ""}`}
          data-testid="queue-number">{ticket}</span>
        <span className="flex shrink-0 items-center gap-1">
          {position !== null && (
            <span className="flex size-7 items-center justify-center rounded-full bg-brand-soft text-[13px] font-bold text-brand-hover"
              aria-label={t("board.posAria", { n: position })} title={t("board.posAria", { n: position })} data-testid="queue-position">
              {position}
            </span>
          )}
          {menu}
        </span>
      </div>
      <span className={`truncate text-base font-semibold ${done ? "text-muted" : ""}`} title={name} data-testid="card-name">
        {nameTo ? <Link to={nameTo} className="hover:underline">{name}</Link> : name}
      </span>
      {meta && <span className="truncate text-sm text-muted" title={meta} data-testid="card-meta">{meta}</span>}
      {tags && <div className="mt-1 flex min-w-0 flex-wrap items-center gap-1.5">{tags}</div>}
      {action && <div className="mt-2 flex">{action}</div>}
    </Card>
  );
}

/**
 * Expected (UAT-20): today's appointments by time and walk-ins not yet arrived, the board's first column. "Check in"
 * gives the ticket (the check-in popup unless a complete choice is already held) and the patient joins Checked in.
 */
function ExpectedList({ booked, ctx, focused, onChanged }: {
  booked: BookedCard[]; ctx: CardContext; focused: string | null; onChanged: OnChanged;
}) {
  if (booked.length === 0) return null;
  return (
    <ul className="flex flex-col gap-2" data-testid="expected">
      {booked.map((card) => (
        <li key={bookedKey(card)}><ExpectedRow card={card} ctx={ctx} focused={focused === bookedKey(card)} onChanged={onChanged} /></li>
      ))}
    </ul>
  );
}

function ExpectedRow({ card, ctx, focused, onChanged }: { card: BookedCard; ctx: CardContext; focused: boolean; onChanged: OnChanged }) {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const { organizationId, siteId, timeZone, currency, has, now, say, reasonOf } = ctx;
  const domId = useFocus(focused, `card-${bookedKey(card)}`);
  const [pay, setPay] = useState<PayDraft | null>(() => storedDraft(card));
  const [vitals, setVitals] = useState<VitalsDraft | null>(null);
  const [urgent, setUrgent] = useState(false);
  const [dialog, setDialog] = useState<"pay" | "next" | "vitals" | "move" | "cancel" | "no-show" | "no-price" | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef(newIdempotencyKey());
  const name = titleCaseName(card.patient);
  const desk = mayArrive(has);
  const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", timeZone }).format(new Date(card.startsAt));

  async function next(draft: PayDraft, isUrgent: boolean, held: VitalsDraft | null) {
    setDialog(null);
    setBusy(true);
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
  function checkIn() {
    if (card.priceMissing && !urgent) setDialog("no-price");
    else if (draftReady(pay)) void next(pay, urgent, vitals);
    else setDialog("next");
  }
  const noShow = () => markNoShow(organizationId, { id: card.appointmentId, rowVersion: card.rowVersion } as Appointment, newIdempotencyKey());
  // Only what this person may do is listed.
  const manage = !!card.appointmentId && has("appointment.manage");
  const menu = ([
    { key: "pay", label: "board.pay", show: desk, onClick: () => setDialog("pay") },
    { key: "vitals", label: "board.vitals", show: has("triage.record"), onClick: () => setDialog("vitals") },
    { key: "reschedule", label: "qb.reschedule", show: manage, onClick: () => setDialog("move") },
    { key: "cancel-appointment", label: "qb.cancelAppointment", show: manage, onClick: () => setDialog("cancel") },
    { key: "no-show", label: "qb.noShow", show: manage && new Date(card.startsAt).getTime() <= now, onClick: () => setDialog("no-show") },
    { key: "remove", label: "board.remove", show: desk && !!card.walkInId,
      onClick: () => void quiet(() => removeWalkInCard(organizationId, card.walkInId!, newIdempotencyKey())) },
  ] satisfies MenuItem[]).filter((m) => m.show);

  return (
    <>
      <div id={domId} data-testid="booked-card"
        className={`flex flex-col gap-2 rounded-[10px] border-2 border-line bg-surface px-3 py-2 ${focused ? "ring-4 ring-brand" : ""}`}>
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate font-semibold" title={name} data-testid="card-name">
              {has("patient.read") ? <Link to={`/patients/${card.patient.id}`} className="hover:underline">{name}</Link> : name}
            </span>
            <span className="truncate text-sm text-muted" data-testid={card.appointmentId ? "booked-time" : "walk-in-chip"}>
              {card.appointmentId ? time : t("board.walkIn")}
            </span>
          </div>
          {menu.length > 0 && <div className="my-1"><CardMenu name={name} items={menu} /></div>}
        </div>
        {desk && (
          <Button size="sm" disabled={busy} data-testid="booked-next" aria-label={t("board.nextFor", { name })} onClick={checkIn}>
            {t("board.next")}
          </Button>
        )}
      </div>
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
        {dialog === "no-price" && (
          <FlowDialog title={t("board.noPriceTitle", { service: t("svc.name.consultation") })} onClose={() => setDialog(null)}
            testId="no-price-dialog">
            <p className="text-[15px]">{t("board.noPriceHelp", { service: t("svc.name.consultation"), name })}</p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="secondary" size="sm" onClick={() => { void navigate("/settings/services"); }} data-testid="no-price-set">
                {t("board.setPrice")}
              </Button>
              <Button size="sm" disabled={busy} data-testid="no-price-free"
                onClick={() => { setUrgent(true); void next({ choice: "unpaid" }, true, vitals); }}>
                {t("board.checkInFree")}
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
              <Button variant="danger" size="sm" disabled={busy} data-testid="no-show-yes"
                onClick={() => void quiet(noShow)}>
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

type VisitDialog = "vitals" | "pay" | "waive" | "move" | "assign" | "moveTo" | "history" | "cancel" | null;
const asVisit = (c: VisitCard) => ({ id: c.id, rowVersion: c.rowVersion }) as Visit;

/**
 * A visit with its ticket, in the column the server puts it (or where it was just dropped, while that is saved). The
 * "…" menu has Move back, Move to…, the payment and assignment actions, Cancel visit and History at every width; on
 * the wide board the card can also be dragged to another column, which runs the same plan as Move to….
 */
function VisitCardView({ card, column, ctx, focused, onChanged }: {
  card: VisitCard; column: BoardColumn; ctx: CardContext; focused: boolean; onChanged: OnChanged;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { organizationId, siteId, timeZone, has, positions, move, leave, say, reasonOf, placed, billingInUse } = ctx;
  const domId = useFocus(focused, `card-${card.id}`);
  const [dialog, setDialog] = useState<VisitDialog>(null);
  const flow = cardFlowEntry(card);
  const name = titleCaseName(card.patient);
  const shownAt = { ...card, column };
  // The doctor's name only on a With doctor card.
  const meta = useMeta(card.patient, column === "with_doctor" ? card.withName ?? card.assigned?.name ?? null : null);
  const desk = mayArrive(has);
  const serviceVisit = card.status === "checked_in" && card.column === "after";
  const done = column === "done";
  const saving = placed.has(card.id);

  async function run(task: () => Promise<unknown>, notice?: string) {
    setDialog(null);
    try {
      await task();
      onChanged(false, notice);
    } catch (caught) {
      const code = errorMessageKey(caught);
      if (isConflict(code)) onChanged(true);
      else say(reasonOf(caught), "warn");
    }
  }

  // Row 4: the tags, each a button to the right page.
  const payTag = (tag: CardPayTag) => {
    const owes = (tag === "unpaid" || tag === "partly_paid") && has("payment.record") && card.dueMinor > 0;
    return owes ? () => setDialog("pay") : () => { void navigate(`/finance/invoices/visits/${card.id}`); };
  };
  const tagNode = (tag: CardTag) => {
    switch (tag.kind) {
      case "pay":
        return <Tag key="pay" tone={PAY_TONE[tag.tag]} label={t(`board.bill.${tag.tag}`)} name={name} testId="pay-chip" onClick={payTag(tag.tag)} />;
      case "vitals":
        return tag.done
          ? <Tag key="vitals" tone="bg-success-soft text-success" label={t("board.tag.vitalsDone")} name={name} testId="tag-vitals"
              onClick={() => { void navigate(`/patients/${card.patient.id}#vitals`); }} />
          : <Tag key="vitals" tone="bg-vitals-soft text-vitals" label={t("board.tag.vitalsDue")} name={name} testId="tag-vitals"
              onClick={has("triage.record") ? () => setDialog("vitals") : () => { void navigate(`/patients/${card.patient.id}#vitals`); }} />;
      case "lab":
        return <Tag key="lab" tone="bg-lab-soft text-lab" label={t("board.tag.lab")} name={name} testId="tag-lab"
          onClick={() => { void navigate(card.labOrderId ? `/lab/orders/${card.labOrderId}` : "/lab"); }} />;
      case "pharmacy":
        return <Tag key="pharmacy" tone="bg-pharmacy-soft text-pharmacy" label={t("board.tag.pharmacy")} name={name} testId="tag-pharmacy"
          onClick={() => { void navigate(card.rxNoteId ? `/pharmacy?tab=queue&note=${card.rxNoteId}` : "/pharmacy?tab=queue"); }} />;
    }
  };
  const tags = cardTags(shownAt, billingInUse);
  // The one main button (UAT-21): the same move as the menu or a drop.
  const main = done || saving ? null : mainAction(card, has);
  const onMain = () => {
    switch (main) {
      case "call_in": move(card, "with_doctor", "menu"); return;
      case "end_visit": move(card, "after", "menu"); return;
      case "take_payment": setDialog("pay"); return;
      case "finish": move(card, "done", "menu");
    }
  };

  // "…": the moves on every card and at every width, then only what this person may do here.
  const open = !done;
  const owes = !card.settled && card.waiver !== "pending";
  const paidSome = card.billTag === "paid" || card.billTag === "partly_paid" || card.paidMinor > 0;
  const menu = ([
    { key: "move-back", label: "board.moveBack", show: open && viewOf(card.column) !== "checked_in",
      onClick: () => move(card, previousColumn(card), "menu") },
    { key: "move-to", label: "board.moveTo", show: open, onClick: () => setDialog("moveTo") },
    { key: "notes", label: "board.notes", show: card.column === "with_doctor" && has("clinical.write") && has("visit.close_clinical"),
      onClick: () => { void navigate(`/visits/${card.id}/notes?start=consultation`); } },
    { key: "pay", label: "board.markPaid", show: open && owes && has("payment.record") && card.dueMinor > 0,
      onClick: () => setDialog("pay") },
    // Money taken is never deleted: Mark unpaid opens the bill, where a refund or a void is asked for and approved.
    { key: "unpaid", label: "board.markUnpaid", show: paidSome && (has("payment.record") || has("invoice.read")),
      onClick: () => { void navigate(`/finance/invoices/visits/${card.id}`); } },
    { key: "waive", label: "board.waive", show: open && owes && desk, onClick: () => setDialog("waive") },
    { key: "assign", label: "queue.assign", show: (card.column === "waiting" || card.column === "checked_in") && has("visit.assign"),
      onClick: () => setDialog("assign") },
    { key: "move", label: "board.moveStop", show: card.column === "after" && !serviceVisit, onClick: () => setDialog("move") },
    { key: "left", label: "board.patientLeft", show: (card.column === "waiting" || card.column === "checked_in"
      || (card.column === "after" && !serviceVisit)) && (has("queue.manage") || has("visit.assign") || desk),
      onClick: () => leave(card, "menu") },
    { key: "cancel", label: "board.cancelVisit", show: (card.column === "waiting" || card.column === "checked_in") && has("queue.manage"),
      onClick: () => setDialog("cancel") },
    { key: "history", label: "board.history", show: true, onClick: () => setDialog("history") },
  ] satisfies MenuItem[]).filter((m) => m.show);

  return (
    <>
      <Ticket id={domId} testId="queue-card" done={done} focused={focused} saving={saving} ticket={card.serviceLabel}
        position={viewOf(column) === "checked_in" ? positions.get(card.id) ?? null : null}
        name={name} nameTo={has("patient.read") ? `/patients/${card.patient.id}` : null} meta={meta}
        tags={tags.length > 0 ? tags.map(tagNode) : null}
        menu={<CardMenu name={name} items={menu} />}
        action={main && (
          <Button size="sm" className="w-full" onClick={onMain} data-testid="card-main" aria-label={`${t(MAIN_LABEL[main])} · ${name}`}>
            {t(MAIN_LABEL[main])}
          </Button>
        )}
        onDragStart={open && !saving ? (e) => { e.dataTransfer.setData(DRAG_TYPE, card.id); e.dataTransfer.effectAllowed = "move"; } : undefined} />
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
        {dialog === "move" && (
          <ChoiceDialog title={t("board.moveTitle", { name })} legend={t("board.sendTo")} testId="move-dialog"
            choices={NEXT_STOPS.filter((s) => s !== card.nextStop).map((s) => ({ value: s, label: t(`board.stop.${s}`) }))}
            onClose={() => setDialog(null)}
            onPick={(s) => void run(() => setNextStop(organizationId, card, s as NextStop, newIdempotencyKey()))} />
        )}
        {dialog === "moveTo" && (
          <MoveToDialog name={name} card={card} onClose={() => setDialog(null)}
            onPick={(to) => { setDialog(null); move(card, to, "menu"); }} />
        )}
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
  const [place, setPlace] = useState<{ top?: number; bottom?: number; right: number; maxHeight: number }>({ top: 0, right: 0, maxHeight: 0 });
  const box = useRef<HTMLDivElement>(null);

  // The menu opens over the page: under the button, or above it when there is more room there (a card low on a phone
  // screen); it scrolls when even that is too short.
  function toggle() {
    const r = box.current?.getBoundingClientRect();
    if (r) {
      const below = window.innerHeight - r.bottom - 12;
      const above = r.top - 12;
      const right = Math.max(8, window.innerWidth - r.right);
      setPlace(below >= Math.min(above, 360)
        ? { top: r.bottom + 4, right, maxHeight: below }
        : { bottom: window.innerHeight - r.top + 4, right, maxHeight: above });
    }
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
        className="flex size-11 items-center justify-center rounded-[10px] text-muted hover:bg-canvas hover:text-ink">
        <MoreHorizontal aria-hidden className="size-5" />
      </button>
      {open && (
        <ul role="menu" style={{ top: place.top, bottom: place.bottom, right: place.right, maxHeight: place.maxHeight }}
          className="fixed z-30 flex min-w-60 flex-col overflow-y-auto rounded-card border-2 border-ink bg-surface p-1.5 shadow-lg">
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
