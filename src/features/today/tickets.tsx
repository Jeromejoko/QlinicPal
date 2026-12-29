import { lazy, Suspense, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { Button } from "@/components/ui/Button";
import { markNoShow, type Appointment } from "@/features/appointments/api";
import { stepBack, type BacklogItem } from "@/features/board/api";
import type { TicketLabel } from "@/features/board/Board";
import { CheckInSheetSlot } from "@/features/board/CheckInSheetSlot";
import {
  allowedOutcomes, gateBadge, labStageOf, mayDecide, visitMainAction, visitStepsBack, waitingMinutes, type VisitMain,
} from "@/features/board/stages";
import { recordVitalSigns } from "@/features/clinical/api";
import { useMoney } from "@/features/billing/format";
import { knownAge, titleCaseName } from "@/features/patients/format";
import type { VitalsDraft } from "@/features/visits/ArrivalDialog";
import {
  bookedKey, callInTarget, cancelVisit, finishServiceVisitCard, mayArrive, moveVisitTo, patientLeft, removeWalkInCard,
  type BoardPatient, type BookedCard, type VisitCard,
} from "@/features/visits/board";
import { payVisit, type Arrived } from "@/features/visits/check-in";
import { useCheckIn, type Arriving } from "@/features/visits/use-check-in";
import { VitalsDialog } from "@/features/visits/FlowActions";
import { cardFlowEntry } from "@/features/visits/flow";
import { FlowDialog } from "@/features/visits/FlowDialogs";
import { drName } from "@/lib/doctor";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import type { CurrencyCode } from "@/lib/money";
import { newIdempotencyKey } from "@/lib/supabase";
import { useClock, useWait } from "./format";
import { dueKey, type OnChanged, type TicketAction, type TicketContext, type TicketView } from "./ticket-view";

const BookedVitalsDialog = lazy(() => import("@/features/visits/ArrivalDialog").then((m) => ({ default: m.BookedVitalsDialog })));
const HistoryDialog = lazy(() => import("@/features/visits/QueueMoveDialogs").then((m) => ({ default: m.HistoryDialog })));
const CancelVisitDialog = lazy(() => import("@/features/visits/QueueMoveDialogs").then((m) => ({ default: m.CancelVisitDialog })));
const BookedAppointmentDialog = lazy(() => import("@/features/appointments/BookedAppointmentDialog")
  .then((m) => ({ default: m.BookedAppointmentDialog })));
const GateDialog = lazy(() => import("@/features/board/GateDialog").then((m) => ({ default: m.GateDialog })));
const ReasonDialog = lazy(() => import("@/features/board/ReasonDialog").then((m) => ({ default: m.ReasonDialog })));
const NextDialog = lazy(() => import("@/features/board/NextDialog").then((m) => ({ default: m.NextDialog })));
const CallInDialog = lazy(() => import("./VisitDialogs").then((m) => ({ default: m.CallInDialog })));
const AssignDialog = lazy(() => import("./VisitDialogs").then((m) => ({ default: m.AssignDialog })));

const isConflict = (code: TranslationKey) => code === "error.CONFLICT" || code === "error.INVALID_TRANSITION";
const MAIN_LABEL: Record<VisitMain, TranslationKey> = {
  payment: "stage.paymentAction", call_in: "today.start", close: "today.finish", finish: "today.finish",
};

type Render = (v: TicketView) => ReactNode;
const show = <T,>(when: boolean, item: T): T[] => (when ? [item] : []);

/** "F · 41 y": what is known, nothing for what is not. */
function useWho() {
  const { t } = useI18n();
  return (p: BoardPatient) => [p.sex === "male" || p.sex === "female" ? t(`board.sex.${p.sex}`) : null, knownAge(t, p), p.patientNumber]
    .filter(Boolean).join(" · ");
}
/** "Consultation · Dr Tchoua" or "Follow-up": the visit type, and whose patient it is. */
function useDetail() {
  const { t } = useI18n();
  return (followUp: boolean, service: string, doctor: string | null) => [
    followUp ? t("today.followUp") : t(`svc.name.${service as "consultation"}`), doctor ? drName(t, doctor) : null].filter(Boolean).join(" · ");
}
function useResultsLabel() {
  const { t } = useI18n();
  return (r: "ready" | "not_ready" | null): TicketLabel[] => (r
    ? [{ key: "results", text: t(`followUp.results.${r}`), tone: r === "ready" ? "ready" : "info", testId: "lab-results" }] : []);
}
/** The check-in of a ticket in Expected, by its button or as an emergency, or settled as Free or an invoice from its page. */
function useTicketCheckIn(ctx: TicketContext, onChanged: OnChanged, saveVitals?: (r: Arrived) => Promise<"saved" | "none" | "failed">) {
  const { t } = useI18n();
  return useCheckIn({
    ...ctx,
    onArrived: async (r, a, paid) => {
      const vitals = await saveVitals?.(r) ?? "none";
      const notice = vitals === "failed" ? t("board.vitalsNotSaved", { name: a.name })
        : r.freeAsked ? t("gate.freeAsked", { name: a.name }) : t(paid ? "board.paidTicketGiven" : "board.ticketGiven", { name: a.name, ticket: r.ticket });
      // With vital signs saved, the visit has started: the server would refuse to take it back.
      onChanged(false, notice, false, r.canUndo && vitals === "none" ? { id: r.visit.id, rowVersion: r.visit.rowVersion, name: a.name } : undefined);
    },
    onFailed: (caught, a) => {
      const code = errorMessageKey(caught);
      if (isConflict(code) || code === "error.APPOINTMENT_CLOSED") onChanged(true);
      else ctx.say(t("board.notMoved", { name: a.name, reason: ctx.reasonOf(caught) }), "warn");
    },
  });
}
/** Vital signs taken before Check in, kept until it is pressed on the ticket or its page. In memory only, never stored. */
const heldVitals = new Map<string, VitalsDraft>();

/**
 * Expected: today's appointments and walk-in cards not yet arrived. "Check in" gives the ticket and the patient is in Waiting;
 * with money owed it asks first, and the patient stays here until it is answered (ADR 0019).
 */
export function ExpectedTicket({ card, ctx, onChanged, children }: { card: BookedCard; ctx: TicketContext; onChanged: OnChanged; children: Render }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { organizationId, timeZone, has, now, say, reasonOf, currency } = ctx;
  const clock = useClock(timeZone);
  const who = useWho();
  const detail = useDetail();
  const results = useResultsLabel();
  const held = `${ctx.me?.membershipId}:${bookedKey(card)}`;
  const [vitals, setVitals] = useState<VitalsDraft | null>(() => heldVitals.get(held) ?? null);
  const [dialog, setDialog] = useState<"vitals" | "move" | "cancel" | "no-show" | null>(null);
  const [working, setBusy] = useState(false);
  const name = titleCaseName(card.patient);
  const desk = mayArrive(has);

  const arrival = useTicketCheckIn(ctx, onChanged, async (r) => {
    if (!vitals) return "none";
    heldVitals.delete(held);
    return recordVitalSigns(organizationId, r.visit.id, vitals.measures, vitals.note, `${r.visit.id}:vitals`).then(() => "saved" as const, () => "failed" as const);
  });
  const busy = working || arrival.busy;
  const arriving: Arriving = { name, visitType: card.appointmentType, reason: card.storedChoice === "invoiced" ? "insurance" : null,
    target: card.appointmentId ? { appointment: { id: card.appointmentId, rowVersion: card.rowVersion } } : { walkInId: card.walkInId! } };
  const mayGive = allowedOutcomes(has, false);

  async function quiet(task: () => Promise<unknown>, then?: () => void) {
    setBusy(true);
    setDialog(null);
    try {
      await task();
      if (then) then(); else onChanged(false);
    } catch (caught) {
      const code = errorMessageKey(caught);
      setBusy(false);
      if (code === "error.CONFLICT" || code === "error.APPOINTMENT_CLOSED") onChanged(true);
      else say(reasonOf(caught), "warn");
    }
  }
  const noShow = () => markNoShow(organizationId, { id: card.appointmentId, rowVersion: card.rowVersion } as Appointment, newIdempotencyKey());
  const manage = !!card.appointmentId && has("appointment.manage");
  const actions: TicketAction[] = [
    ...show(desk, { key: "emergency", label: t("stage.emergency"), onClick: () => arrival.checkIn({ ...arriving, urgent: true }) }),
    ...show(ctx.checkIn && card.feeMinor > card.prepaidMinor && (mayGive.free || mayGive.invoiced),
      { key: "gate", label: t("checkIn.freeOrInvoice"), onClick: () => arrival.settle(arriving, card.feeMinor, currency) }),
    ...show(has("triage.record") && desk, { key: "vitals", label: t("board.vitals"), onClick: () => setDialog("vitals") }),
    ...show(manage, { key: "reschedule", label: t("qb.reschedule"), onClick: () => setDialog("move") }),
    ...show(manage, { key: "cancel-appointment", label: t("qb.cancelAppointment"), onClick: () => setDialog("cancel") }),
    ...show(manage && new Date(card.startsAt).getTime() <= now, { key: "no-show", label: t("qb.noShow"), onClick: () => setDialog("no-show") }),
    ...show(desk && !!card.walkInId, { key: "remove", label: t("board.remove"),
      onClick: () => void quiet(() => removeWalkInCard(organizationId, card.walkInId!, newIdempotencyKey())) }),
  ];

  return children({
    key: bookedKey(card), testId: "booked-card", codeTestId: card.appointmentId ? "booked-time" : "walk-in-chip",
    code: card.appointmentId ? clock(card.startsAt) : t("board.walkIn"), side: card.appointmentId ? t("today.booked") : null,
    name, patientId: card.patient.id, detail: detail(card.appointmentType === "follow_up" || !!card.followUpId, "consultation", card.doctorName),
    labels: results(card.labResults), done: false, busy, step: t("stage.expected"), waiting: null,
    facts: [who(card.patient), ...show(!!vitals, t("board.vitalsKept"))].filter(Boolean),
    main: desk ? { label: t("board.next"), testId: "booked-next", ariaLabel: t("board.nextFor", { name }),
      onClick: () => arrival.checkIn(arriving) } : null,
    actions,
    dialogs: (
      <Suspense fallback={null}>
        {arrival.dialogs}
        {(dialog === "move" || dialog === "cancel") && card.appointmentId && (
          <BookedAppointmentDialog organizationId={organizationId} appointmentId={card.appointmentId} patient={card.patient}
            mode={dialog} title={`${t(dialog === "move" ? "qb.reschedule" : "qb.cancelAppointment")} · ${name}`}
            onClose={() => setDialog(null)} onChanged={() => { setDialog(null); onChanged(false); }} />
        )}
        {dialog === "vitals" && (
          <BookedVitalsDialog name={name} organizationId={organizationId} initial={vitals} onClose={() => setDialog(null)}
            onCapture={(v) => { heldVitals.set(held, v); setVitals(v); setDialog(null); }} />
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
    ),
  });
}

/** A follow-up due today with a day and no time: Check in opens the visit, as for a walk-in. */
export function DueTicket({ item, ctx, onChanged, children }: { item: BacklogItem; ctx: TicketContext; onChanged: OnChanged; children: Render }) {
  const { t } = useI18n();
  const { has } = ctx;
  const detail = useDetail();
  const results = useResultsLabel();
  const arrival = useTicketCheckIn(ctx, onChanged);
  const name = titleCaseName(item.patient);
  const f = item.followUp!;
  const arriving: Arriving = { name, visitType: "follow_up", target: { followUp: { id: f.id, rowVersion: f.rowVersion } } };
  return children({
    key: dueKey(item), testId: "due-follow-up", code: t("today.anyTime"), side: null, name, patientId: item.patient.id,
    detail: detail(true, "consultation", f.doctorName), labels: results(f.labResults), done: false, busy: arrival.busy, step: t("stage.expected"),
    waiting: null, facts: [item.patient.patientNumber, f.note ?? ""].filter(Boolean),
    main: mayArrive(has) ? { label: t("board.next"), testId: "booked-next", ariaLabel: t("board.nextFor", { name }),
      onClick: () => arrival.checkIn(arriving) } : null,
    actions: show(mayArrive(has), { key: "emergency", label: t("stage.emergency"),
      onClick: () => arrival.checkIn({ ...arriving, urgent: true }) }),
    dialogs: arrival.dialogs,
  });
}

type VisitDialog = "vitals" | "pay" | "gate" | "close" | "back" | "assign" | "history" | "cancel" | "left" | "callIn" | null;

/**
 * A visit, in its step. The main button: Start, Finish, or Take payment for those who only take money. Unpaid stays on it until it
 * is settled, and never holds the patient back. Its page has the rest: take payment, free or invoice, back one step (with a reason), left before being seen, cancel, vital signs, assignment,
 * notes, the lab request, the medicines, the bill and the history.
 */
export function VisitTicket({ card, ctx, onChanged, children }: { card: VisitCard; ctx: TicketContext; onChanged: OnChanged; children: Render }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { organizationId, siteId, timeZone, currency, has, me, inRoom, now, today, say, reasonOf } = ctx;
  const clock = useClock(timeZone);
  const wait = useWait();
  const who = useWho();
  const detail = useDetail();
  const money = useMoney();
  const results = useResultsLabel();
  const [dialog, setDialog] = useState<VisitDialog>(null);
  const [busy, setBusy] = useState(false);
  const name = titleCaseName(card.patient);
  const done = card.stage === "done";
  const early = card.stage === "payment" || card.stage === "waiting";
  // To pay is still a step on a database older than ADR 0019 (TD-334).
  const old = card.stage === "payment";
  const owed = card.unpaidMinor ?? 0;
  const main = visitMainAction({ stage: card.stage, service: card.service, waiver: card.waiver, status: card.status, unpaid: owed > 0 }, has);
  const badge = gateBadge(card.gateOutcome, card.waiver, card.gatePrepaid);
  const lab = card.labStage ? labStageOf(card.labStage) : null;

  // Who writes the consultation opens its page (screen standard, phase 3): from Start, and from Finish.
  const writes = has("clinical.read") && has("clinical.write") && has("visit.close_clinical") && has("clinical.sign");
  const notesPath = `/visits/${card.id}/notes?start=consultation`;

  async function run(task: () => Promise<unknown>, notice?: string, then?: () => void) {
    setDialog(null);
    setBusy(true);
    try {
      await task();
      if (then) { then(); return; }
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
    void run(() => moveVisitTo(organizationId, card, "with_doctor", "menu", target.membershipId, newIdempotencyKey()), undefined,
      writes && target.membershipId === me?.membershipId ? () => void navigate(notesPath) : undefined);
  }
  const onMain = () => {
    switch (main) {
      case "payment": setDialog(old ? "gate" : "pay"); return;
      case "call_in": callIn(null); return;
      case "close":
        if (writes) void navigate(`${notesPath}&finish=1`);
        else setDialog("close");
        return;
      case "finish":
        if (!card.settled) { say(t("board.notMoved", { name, reason: t("board.finishWhen") }), "warn"); return; }
        void run(() => finishServiceVisitCard(organizationId, card, newIdempotencyKey()));
    }
  };

  const desk = mayArrive(has);
  const closedToday = !!card.leftAt && card.ticketDate === today;
  const billed = card.billTag !== "none" || card.paidMinor > 0;
  const actions: TicketAction[] = [
    ...show(owed > 0 && main !== "payment" && card.waiver !== "pending" && has("payment.record"),
      { key: "pay", label: t("stage.paymentAction"), onClick: () => setDialog("pay") }),
    // Nobody said yet why it is not paid (from To pay, or Free was refused).
    ...show(owed > 0 && !card.gateOutcome && card.waiver !== "pending" && (allowedOutcomes(has, false).free || allowedOutcomes(has, false).invoiced),
      { key: "gate", label: t("checkIn.freeOrInvoice"), onClick: () => setDialog("gate") }),
    // Free, invoice, or emergency pay later, for those who do not take money themselves (ADR 0011).
    ...show(old && main !== "payment" && card.service === "consultation" && mayDecide(card.waiver, has, false),
      { key: "gate", label: t("gate.others"), onClick: () => setDialog("gate") }),
    ...show(visitStepsBack({ stage: card.stage, service: card.service, status: card.status, leftReason: card.leftReason, closedToday })
      && (card.stage === "done" ? has("visit.close_clinical") : has("visit.close_clinical") || has("queue.manage") || has("visit.assign")),
    { key: "back", label: t("stage.back"), onClick: () => setDialog("back") }),
    ...show(!done && has("triage.record"), { key: "vitals", label: t("board.vitals"), onClick: () => setDialog("vitals") }),
    ...show(early && has("visit.assign"), { key: "assign", label: t("queue.assign"), onClick: () => setDialog("assign") }),
    ...show(card.stage === "with_doctor" && has("clinical.write") && has("visit.close_clinical"),
      { key: "notes", label: t("board.notes"), to: notesPath }),
    ...show(!!card.labOrderId && has("lab.worklist.read"), { key: "lab", label: t("today.openLab"), to: `/lab/orders/${card.labOrderId}` }),
    ...show(!done && (!!card.rxNoteId && !card.medsDone || card.service === "pharmacy") && has("pharmacy.dispense"),
      { key: "pharmacy", label: t("board.tag.pharmacy"), to: card.rxNoteId ? `/pharmacy/rx/${card.rxNoteId}` : "/pharmacy" }),
    ...show(billed && (has("payment.record") || has("invoice.read")),
      { key: "bill", label: t("stage.bill"), to: `/finance/invoices/visits/${card.id}` }),
    { key: "history", label: t("board.history"), onClick: () => setDialog("history") },
    // Sent for tests: already seen, so neither "left before being seen" nor cancelled.
    ...show(early && !card.sentForTests && (has("queue.manage") || has("visit.assign") || desk), { key: "left", label: t("stage.noShow"), onClick: () => setDialog("left") }),
    ...show(early && !card.sentForTests && has("queue.manage"), { key: "cancel", label: t("board.cancelVisit"), danger: true, onClick: () => setDialog("cancel") }),
  ];
  const doctor = card.stage === "with_doctor" ? card.withName ?? card.assigned?.name ?? null : card.assigned?.name ?? null;
  const since = card.stage === "with_doctor" ? card.calledAt ?? card.checkedInAt : card.checkedInAt;
  const waited = wait(waitingMinutes(since, now));
  const labels: TicketLabel[] = [
    ...(card.labWait === "at_lab" ? [{ key: "at-lab", text: t("stage.atLab"), tone: "info", testId: "lab-wait" } as TicketLabel]
      : card.labWait === "results_ready" ? [{ key: "at-lab", text: t("followUp.results.ready"), tone: "ready", testId: "lab-wait" } as TicketLabel]
        : results(card.labResults)),
    ...show<TicketLabel>(owed > 0, { key: "unpaid", text: t("checkIn.unpaid"), tone: "due", testId: "badge-unpaid" }),
    // Paid is the usual case and is not said on a ticket (ADR 0019); an older database does not say what is unpaid.
    ...(badge && (card.unpaidMinor === null || badge === "free_requested") ? [{ key: "gate", text: t(`gate.badge.${badge}`), tone: badge === "nothing_due" ? "plain" : "info", testId: "gate-badge" } as TicketLabel] : []),
    ...show<TicketLabel>(card.stale && !done, { key: "stale", text: t("stage.stale"), tone: "info" }),
  ];

  return children({
    key: card.id, testId: "queue-card", code: card.serviceLabel, name, patientId: card.patient.id, done, busy, labels,
    signals: show(card.priority === "urgent", { key: "urgent" as const, text: t("stage.urgent"), testId: "badge-urgent" }),
    side: done ? clock(card.leftAt ?? card.closedAt ?? card.checkedInAt) : waited,
    detail: detail(card.board === "follow_up", card.service, doctor), step: t(`stage.${card.stage}`),
    waiting: old && !main ? t("stage.waitingPayment") : null,
    facts: [who(card.patient),
      [card.appointmentAt ? t("stage.appointmentAt", { time: clock(card.appointmentAt) }) : null,
        t("stage.arrivedAt", { time: clock(card.checkedInAt) })].filter(Boolean).join(" · "),
      ...(owed > 0 ? [t("gate.due", { amount: money(owed, (card.currency || currency) as CurrencyCode) })]
        : badge && card.unpaidMinor !== null && badge !== "free_requested" ? [t(`gate.badge.${badge}`)] : []),
      ...show(early && card.service === "consultation", t(card.hasVitals ? "board.tag.vitalsDone" : "board.tag.vitalsDue")),
      ...(lab && lab !== "done" ? [t("stage.labTag", { stage: t(`lab.stage.${lab}`) })] : []),
    ].filter(Boolean),
    main: main ? { label: t(MAIN_LABEL[main]), testId: "card-main", ariaLabel: `${t(MAIN_LABEL[main])} · ${name}`, onClick: onMain } : null,
    actions,
    dialogs: (
      <Suspense fallback={null}>
        {dialog === "pay" && (
          <CheckInSheetSlot name={name} what={{ label: t("checkin.type"), text: t(`visitType.${card.visitType}` as TranslationKey) }} dueMinor={owed}
            currency={card.currency || currency} organizationId={organizationId} siteId={siteId} mayPay freeAsked={false} reason={null} onlyPay
            onClose={() => setDialog(null)}
            submit={async (c, key) => {
              await payVisit(organizationId, card.id, c.payment!, key);
              setDialog(null);
              onChanged(false, t("gate.decided", { name }));
            }} />
        )}
        {dialog === "gate" && (
          <GateDialog name={name} target={{ visitId: card.id }} organizationId={organizationId} siteId={siteId} timeZone={timeZone}
            only={old ? undefined : ["free", "invoiced"]} dueMinor={old ? card.dueMinor : owed} currency={card.currency || currency} has={has} onClose={() => setDialog(null)}
            onDecided={(r) => { setDialog(null); onChanged(false, r.requested ? t("gate.freeAsked", { name }) : t("gate.decided", { name })); }} />
        )}
        {dialog === "close" && (
          <NextDialog code={card.serviceLabel} name={name} visit={card} organizationId={organizationId} siteId={siteId} timeZone={timeZone}
            doctorId={card.withMembershipId ?? card.doctorId} note={null} testsToday={!!card.labStage} testsPending={!!card.labStage && card.labStage !== "done"}
            allergyMatch={false} onAddTest={null} onClose={() => setDialog(null)} onConflict={() => { setDialog(null); onChanged(true); }}
            onDone={(r) => { setDialog(null); onChanged(false, t(r.next === "tests_today" ? "next.sent" : "close.done", { name })); }} />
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
            onPick={(membershipId) => { setDialog(null); callIn(membershipId); }} />
        )}
        {dialog === "vitals" && <VitalsDialog entry={cardFlowEntry(card)} organizationId={organizationId} onClose={() => setDialog(null)}
          onChanged={() => { setDialog(null); onChanged(false, undefined, true); }} />}
        {dialog === "history" && (
          <HistoryDialog name={name} organizationId={organizationId} visitId={card.id} timeZone={timeZone} onClose={() => setDialog(null)} />
        )}
        {dialog === "cancel" && (
          <CancelVisitDialog name={name} busy={false} onClose={() => setDialog(null)}
            onConfirm={(reason) => void run(() => cancelVisit(organizationId, card, reason, newIdempotencyKey()))} />
        )}
        {dialog === "assign" && (
          <AssignDialog card={card} name={name} organizationId={organizationId} siteId={siteId} onClose={() => setDialog(null)}
            onDone={(conflict) => { setDialog(null); onChanged(conflict, undefined, true); }} />
        )}
      </Suspense>
    ),
  });
}
