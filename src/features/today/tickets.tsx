import { lazy, Suspense, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { Button } from "@/components/ui/Button";
import { markNoShow, type Appointment } from "@/features/appointments/api";
import { addFollowUpCard, stepBack, type BacklogItem } from "@/features/board/api";
import type { TicketLabel } from "@/features/board/Board";
import {
  gateBadge, labStageOf, mayDecide, visitMainAction, visitStepsBack, waitingMinutes, type VisitMain,
} from "@/features/board/stages";
import { recordVitalSigns } from "@/features/clinical/api";
import { knownAge, titleCaseName } from "@/features/patients/format";
import type { VitalsDraft } from "@/features/visits/ArrivalDialog";
import {
  arriveVisit, bookedKey, callInTarget, cancelVisit, finishServiceVisitCard, mayArrive, moveVisitTo, patientLeft, removeWalkInCard,
  type BoardPatient, type BookedCard, type VisitCard,
} from "@/features/visits/board";
import { VitalsDialog } from "@/features/visits/FlowActions";
import { cardFlowEntry } from "@/features/visits/flow";
import { FlowDialog } from "@/features/visits/FlowDialogs";
import { drName } from "@/lib/doctor";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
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
/** "Emergency check-in": why, then to the doctor at once, to pay later. Software never holds an emergency. */
function EmergencyDialog({ name, onClose, onSubmit }: { name: string; onClose: () => void; onSubmit: (reason: string) => Promise<void> }) {
  const { t } = useI18n();
  return (
    <ReasonDialog title={t("stage.emergencyTitle", { name })} help={t("stage.emergencyHelp")} confirm={t("stage.emergencyConfirm")}
      testId="emergency-dialog" danger onClose={onClose} onSubmit={onSubmit} />
  );
}

/** Vital signs taken before Check in, kept until it is pressed on the ticket or its page. In memory only, never stored. */
const heldVitals = new Map<string, VitalsDraft>();

/**
 * Expected: today's appointments and walk-in cards not yet arrived. "Check in" opens the visit and gives the ticket;
 * it goes to To pay (or straight on when already covered).
 */
export function ExpectedTicket({ card, ctx, onChanged, children }: { card: BookedCard; ctx: TicketContext; onChanged: OnChanged; children: Render }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { organizationId, siteId, timeZone, has, now, say, reasonOf } = ctx;
  const clock = useClock(timeZone);
  const who = useWho();
  const detail = useDetail();
  const results = useResultsLabel();
  const held = `${ctx.me?.membershipId}:${bookedKey(card)}`;
  const [vitals, setVitals] = useState<VitalsDraft | null>(() => heldVitals.get(held) ?? null);
  const [dialog, setDialog] = useState<"vitals" | "move" | "cancel" | "no-show" | "no-price" | "emergency" | null>(null);
  const [busy, setBusy] = useState(false);
  const [key, setKey] = useState(newIdempotencyKey);
  const name = titleCaseName(card.patient);
  const desk = mayArrive(has);

  async function arrive(emergency: string | null) {
    setDialog(null);
    setBusy(true);
    try {
      const v = await arriveVisit(organizationId, {
        facilityId: siteId, urgent: !!emergency, settle: emergency ? "emergency" : "none", waiveReason: emergency,
        ...(card.appointmentId ? { appointment: { id: card.appointmentId, rowVersion: card.rowVersion } } : { walkInId: card.walkInId! }),
      }, key);
      let saved = true;
      if (vitals) {
        try {
          await recordVitalSigns(organizationId, v.visitId, vitals.measures, vitals.note, `${key}:vitals`);
        } catch {
          saved = false;
        }
        heldVitals.delete(held);
      }
      onChanged(false, saved ? t("board.ticketGiven", { name, ticket: v.serviceLabel ?? "" }) : t("board.vitalsNotSaved", { name }));
    } catch (caught) {
      const code = errorMessageKey(caught);
      setKey(newIdempotencyKey());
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
    ...show(desk, { key: "emergency", label: t("stage.emergency"), onClick: () => setDialog("emergency") }),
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
      onClick: () => (card.priceMissing ? setDialog("no-price") : void arrive(null)) } : null,
    actions,
    dialogs: (
      <Suspense fallback={null}>
        {dialog === "emergency" && <EmergencyDialog name={name} onClose={() => setDialog(null)} onSubmit={(reason) => arrive(reason)} />}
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

/** A follow-up due today with a day and no time: Check in makes its card and opens the visit, as for a walk-in. */
export function DueTicket({ item, ctx, onChanged, children }: { item: BacklogItem; ctx: TicketContext; onChanged: OnChanged; children: Render }) {
  const { t } = useI18n();
  const { organizationId, siteId, has, say, reasonOf } = ctx;
  const detail = useDetail();
  const results = useResultsLabel();
  const [busy, setBusy] = useState(false);
  const [emergency, setEmergency] = useState(false);
  const name = titleCaseName(item.patient);
  const f = item.followUp!;
  const [key, setKey] = useState(newIdempotencyKey);

  async function arrive(reason: string | null) {
    setEmergency(false);
    setBusy(true);
    try {
      const card = await addFollowUpCard(organizationId, f, `${key}:card`);
      const v = await arriveVisit(organizationId, { facilityId: siteId, walkInId: card.walkInId, urgent: !!reason,
        settle: reason ? "emergency" : "none", waiveReason: reason }, key);
      onChanged(false, t("board.ticketGiven", { name, ticket: v.serviceLabel ?? "" }));
    } catch (caught) {
      setBusy(false);
      setKey(newIdempotencyKey());
      if (isConflict(errorMessageKey(caught))) onChanged(true);
      else say(t("board.notMoved", { name, reason: reasonOf(caught) }), "warn");
    }
  }
  return children({
    key: dueKey(item), testId: "due-follow-up", code: t("today.anyTime"), side: null, name, patientId: item.patient.id,
    detail: detail(true, "consultation", f.doctorName), labels: results(f.labResults), done: false, busy, step: t("stage.expected"),
    waiting: null, facts: [item.patient.patientNumber, f.note ?? ""].filter(Boolean),
    main: mayArrive(has) ? { label: t("board.next"), testId: "booked-next", ariaLabel: t("board.nextFor", { name }),
      onClick: () => void arrive(null) } : null,
    actions: show(mayArrive(has), { key: "emergency", label: t("stage.emergency"), onClick: () => setEmergency(true) }),
    dialogs: (
      <Suspense fallback={null}>
        {emergency && <EmergencyDialog name={name} onClose={() => setEmergency(false)} onSubmit={(reason) => arrive(reason)} />}
      </Suspense>
    ),
  });
}

type VisitDialog = "vitals" | "gate" | "close" | "back" | "assign" | "history" | "cancel" | "left" | "callIn" | null;

/**
 * A visit, in its step. The main button: Take payment (for those who take money), Start, Finish. Its page has the rest:
 * free, invoice or emergency, back one step (with a reason), left before being seen, cancel, vital signs, assignment,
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
  const results = useResultsLabel();
  const [dialog, setDialog] = useState<VisitDialog>(null);
  const [busy, setBusy] = useState(false);
  const name = titleCaseName(card.patient);
  const done = card.stage === "done";
  const early = card.stage === "payment" || card.stage === "waiting";
  const main = visitMainAction({ stage: card.stage, service: card.service, waiver: card.waiver, status: card.status }, has);
  const badge = gateBadge(card.gateOutcome, card.waiver);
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
      case "payment": setDialog("gate"); return;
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
    // Free, invoice, or emergency pay later, for those who do not take money themselves (ADR 0011).
    ...show(card.stage === "payment" && main !== "payment" && card.service === "consultation" && mayDecide(card.waiver, has, false),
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
      { key: "pharmacy", label: t("board.tag.pharmacy"), to: card.rxNoteId ? `/pharmacy?tab=queue&note=${card.rxNoteId}` : "/pharmacy?tab=queue" }),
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
    ...show<TicketLabel>(card.priority === "urgent", { key: "urgent", text: t("stage.urgent"), tone: "alert", testId: "badge-urgent" }),
    ...(card.labWait === "at_lab" ? [{ key: "at-lab", text: t("stage.atLab"), tone: "info", testId: "lab-wait" } as TicketLabel]
      : card.labWait === "results_ready" ? [{ key: "at-lab", text: t("followUp.results.ready"), tone: "ready", testId: "lab-wait" } as TicketLabel]
        : results(card.labResults)),
    ...(badge ? [{ key: "gate", text: t(`gate.badge.${badge}`), tone: "info", testId: "gate-badge" } as TicketLabel] : []),
    ...show<TicketLabel>(card.stale && !done, { key: "stale", text: t("stage.stale"), tone: "info" }),
  ];

  return children({
    key: card.id, testId: "queue-card", code: card.serviceLabel, name, patientId: card.patient.id, done, busy, labels,
    side: done ? clock(card.leftAt ?? card.closedAt ?? card.checkedInAt) : waited,
    detail: detail(card.board === "follow_up", card.service, doctor), step: t(`stage.${card.stage}`),
    waiting: card.stage === "payment" && !main ? t("stage.waitingPayment") : null,
    facts: [who(card.patient),
      [card.appointmentAt ? t("stage.appointmentAt", { time: clock(card.appointmentAt) }) : null,
        t("stage.arrivedAt", { time: clock(card.checkedInAt) })].filter(Boolean).join(" · "),
      ...show(early && card.service === "consultation", t(card.hasVitals ? "board.tag.vitalsDone" : "board.tag.vitalsDue")),
      ...(lab && lab !== "done" ? [t("stage.labTag", { stage: t(`lab.stage.${lab}`) })] : []),
    ].filter(Boolean),
    main: main ? { label: t(MAIN_LABEL[main]), testId: "card-main", ariaLabel: `${t(MAIN_LABEL[main])} · ${name}`, onClick: onMain } : null,
    actions,
    dialogs: (
      <Suspense fallback={null}>
        {dialog === "gate" && (
          <GateDialog name={name} target={{ visitId: card.id }} organizationId={organizationId} siteId={siteId} timeZone={timeZone}
            dueMinor={card.dueMinor} currency={card.currency || currency} has={has} onClose={() => setDialog(null)}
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
