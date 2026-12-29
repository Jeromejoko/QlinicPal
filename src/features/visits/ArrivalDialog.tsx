import { useEffect, useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { SelectField, TextField } from "@/components/ui/Field";
import { PatientPicker, type ChosenPatient } from "@/features/appointments/Pickers";
import { setAppointmentPayment, type Appointment, type AppointmentPayChoice } from "@/features/appointments/api";
import { useMoney } from "@/features/billing/format";
import type { Measures } from "@/features/clinical/api";
import { VitalsForm } from "@/features/clinical/VitalsSection";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import type { CurrencyCode } from "@/lib/money";
import { newIdempotencyKey } from "@/lib/supabase";
import type { VisitStage } from "@/features/board/stages";
import { addWalkInCard, arriveVisit, listWaiverApprovers, mayArrive, PAY_CHOICES, payChoices, requestVisitWaiver, settleVisit,
  type Arrival, type BookedCard, type PayChoice } from "./board";
import { EmergencyDialog, NoPriceDialog } from "./CheckInDialogs";
import { checkInService, desk, mayCheckIn, type OtherService, type QueueService, type ServiceSetting } from "./services";
import { BillLaterForm, FlowDialog, TakePaymentForm } from "./FlowDialogs";
import { takeVisitPayment, type FlowState, type QuickMethod } from "./flow";

/**
 * Queue arrival controls (docs/feature-specs/queue-arrival-controls.md): the popups of the Booked card and of an
 * unpaid card. Downloaded the first time one opens.
 */

/** What the desk chose on a Booked card, held on the card until Next. */
export interface PayDraft {
  choice: PayChoice;
  method?: QuickMethod; provider?: string | null; reference?: string | null;
  payerKind?: string | null; payerName?: string | null; dueOn?: string | null;
  /** Paid in advance (or by the patient's credit): Next sends nothing to pay, the server uses the money. */
  prepaid?: boolean;
  /** Waive: the reason and the person asked to approve it (empty until chosen in the popup). */
  waiveReason?: string | null; waiveApprover?: string | null;
}

export interface VitalsDraft { measures: Measures; note: string }

/** A FlowState for the forms when nothing was sent yet (the choice is held until Next). */
const HELD: FlowState = { journey: "waiting_doctor", payTag: null, dueMinor: 0, hasVitals: false, paymentRequired: false };

/**
 * "Check in": find or register the patient, who gets a ticket at once: To pay, or Waiting when nothing is due (ADR 0016).
 * Someone expected today is checked in on their own appointment, so nobody is on the board twice. With no price linked, the
 * patient stays in Expected and the person chooses what to do.
 */
export function WalkInDialog({ organizationId, siteId, has, services = [], booked = [], onClose, onAdded, onExpected }: {
  organizationId: string; siteId: string; has: (p: string) => boolean;
  /** The clinic's services that are on (queue-services.md); Consultation only when empty. */
  services?: ServiceSetting[];
  /** Who is expected today at this site. */
  booked?: BookedCard[];
  onClose: () => void;
  /** Checked in with this ticket; `service` when the patient went straight to Lab, Pharmacy or Imaging, else its step. */
  onAdded: (name: string, ticket: string, to: { service: OtherService } | { stage: VisitStage }) => void;
  /** Closed without checking in a patient who now waits in Expected (no price). */
  onExpected: () => void;
}) {
  const { t } = useI18n();
  useI18nArea("queue"); // its error messages (03.08), downloaded in the background
  const ops = useI18nArea("ops");
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const choices = services.filter((s) => s.enabled && mayCheckIn(s.service, has));
  const [service, setService] = useState<QueueService>(() => (desk(has) ? "consultation" : choices[0]?.service ?? "consultation"));
  const [urgent, setUrgent] = useState(false);
  const [waiting, setWaiting] = useState<{ arrival: Pick<Arrival, "appointment" | "walkInId">; name: string; visitType: string } | null>(null);
  const [emergency, setEmergency] = useState(false);

  async function arrive(w: NonNullable<typeof waiting>, reason: string | null) {
    const v = await arriveVisit(organizationId, { facilityId: siteId, urgent: !!reason, settle: reason ? "emergency" : "none",
      waiveReason: reason, ...w.arrival }, newIdempotencyKey());
    onAdded(w.name, v.serviceLabel ?? "", { stage: v.stage });
  }
  async function add(patient: ChosenPatient) {
    setBusy(true);
    setError(null);
    try {
      if (service === "consultation") {
        const card = booked.filter((b) => b.patient.id === patient.id).sort((a, b) => a.startsAt.localeCompare(b.startsAt))[0];
        const arrival = card?.appointmentId ? { appointment: { id: card.appointmentId, rowVersion: card.rowVersion } }
          : { walkInId: card?.walkInId ?? await addWalkInCard(organizationId, siteId, patient.id, newIdempotencyKey()) };
        const w = { arrival, name: patient.name, visitType: card?.appointmentType ?? "consultation" };
        try {
          await arrive(w, null);
        } catch (caught) {
          if (errorMessageKey(caught) !== "error.NO_SERVICE_PRICE") throw caught;
          setWaiting(w);
        }
      } else {
        const v = await checkInService(organizationId, siteId, patient.id, service, urgent, newIdempotencyKey());
        onAdded(patient.name, v.label, { service });
      }
    } catch (caught) {
      setError(errorMessageKey(caught));
      setBusy(false);
    }
  }

  if (waiting && emergency) {
    return <EmergencyDialog name={waiting.name} onClose={onExpected} onSubmit={(reason) => arrive(waiting, reason)} />;
  }
  if (waiting) {
    return <NoPriceDialog name={waiting.name} visitType={waiting.visitType} has={has} onEmergency={() => setEmergency(true)} onClose={onExpected} />;
  }
  return (
    <FlowDialog title={ops ? t("arrive.title") : ""} onClose={onClose} testId="walk-in-dialog" wide
      footer={<Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>}>
      {!ops ? <p className="text-muted">{t("common.loading")}</p> : (
        <>
          {choices.length > 1 && (
            <fieldset className="flex flex-col gap-2" data-testid="service-choice">
              <legend className="mb-1 font-semibold">{t("svc.which")}</legend>
              {/* UAT-07: the services in equal widths, on one row (2 × 2 on a phone). */}
              <div className={`grid grid-cols-2 gap-2 ${choices.length >= 4 ? "sm:grid-cols-4" : choices.length === 3 ? "sm:grid-cols-3" : ""}`}
                data-testid="service-grid">
                {choices.map((s) => (
                  <label key={s.service} className={`flex min-h-14 min-w-0 cursor-pointer flex-col items-center justify-center rounded-lg border px-2 py-1 text-center text-[15px] leading-tight has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-brand ${
                    service === s.service ? "border-brand bg-brand-soft font-semibold" : "border-line hover:border-ink"}`}>
                    <input type="radio" name="walk-in-service" className="sr-only" value={s.service} checked={service === s.service}
                      onChange={() => setService(s.service)} data-testid={`service-${s.service}`} />
                    <span className="max-w-full">{t(`svc.name.${s.service}`)}</span>
                    <span className="font-mono text-sm text-muted">{s.prefix}</span>
                  </label>
                ))}
              </div>
              <p className="text-sm text-muted">{t(service === "consultation" ? "svc.consultHelp" : "svc.directHelp")}</p>
              {service !== "consultation" && (
                <label className="flex min-h-11 items-center gap-2 text-[15px]">
                  <input type="checkbox" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} className="size-4 accent-brand" />
                  {t("checkin.urgent")}
                </label>
              )}
            </fieldset>
          )}
          <p className="text-sm text-muted">{t("arrive.find")}</p>
          {error && <Alert>{t(error)}</Alert>}
          {busy ? <p className="text-muted">{t("common.loading")}</p> : (
            <PatientPicker organizationId={organizationId} registerAt={has("patient.create") ? siteId : null} autoFocus
              onChoose={(p) => void add(p)} />
          )}
        </>
      )}
    </FlowDialog>
  );
}

type Step = "list" | "paid" | "invoiced" | "waived" | "vitals";

/**
 * The check-in popup (03.08-queue-fixes.md). On a Checked-in card the choice is held on the card and sent at Check in:
 * Pay now (cash or Mobile Money, the cashier only), Invoice, Waive (a reason and an approver) or Unpaid. With `next`,
 * Check in was pressed without a choice: vital signs can be added here (optional) and Check in goes on as soon as a
 * choice is made. On an unpaid visit (`visitId`) the payment is settled at once: Pay now, Invoice or Waive.
 */
export function PayDialog(props: {
  name: string; organizationId: string; siteId: string; timeZone: string; has: (p: string) => boolean;
  dueMinor: number; currency: string; onClose: () => void;
  /** The service and its price at check-in ("Consultation · 5 000 FCFA"); `priceMissing` when it has none. */
  service?: string | null; priceMissing?: boolean; initial?: PayDraft | null;
} & (
  | { visitId: string; onSettled: () => void }
  | { visitId?: undefined; next: boolean; urgent: boolean; vitals: VitalsDraft | null;
      onChosen: (draft: PayDraft, urgent: boolean, vitals: VitalsDraft | null) => void }
)) {
  const { name, organizationId, siteId, timeZone, has, dueMinor, currency, onClose } = props;
  const { t } = useI18n();
  useI18nArea("queue"); // its error messages (03.08), downloaded in the background
  const ops = useI18nArea("ops");
  const billing = useI18nArea("billing");
  const money = useMoney();
  const [step, setStep] = useState<Step>(props.initial?.choice === "waived" ? "waived" : "list");
  const [urgent, setUrgent] = useState(props.visitId === undefined ? props.urgent : false);
  const [vitals, setVitals] = useState<VitalsDraft | null>(props.visitId === undefined ? props.vitals : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const allowed = payChoices(has);
  const settling = props.visitId !== undefined;
  const choices = PAY_CHOICES.filter((c) => !(settling && c === "unpaid"));

  const choose = (draft: PayDraft) => {
    if (props.visitId === undefined) props.onChosen(draft, urgent, vitals);
  };
  async function waive(reason: string, approver: string) {
    if (props.visitId === undefined) return choose({ choice: "waived", waiveReason: reason, waiveApprover: approver });
    setBusy(true);
    setError(null);
    try {
      await requestVisitWaiver(organizationId, props.visitId, reason, approver, newIdempotencyKey());
      props.onSettled();
    } catch (caught) {
      setError(errorMessageKey(caught));
      setBusy(false);
    }
  }
  const pick = (c: PayChoice) => {
    setError(null);
    if (c === "paid" || c === "invoiced" || c === "waived") setStep(c);
    else choose({ choice: "unpaid" });
  };
  const pay = (method: QuickMethod, provider: string | null, reference: string | null, key: string): Promise<FlowState> =>
    props.visitId !== undefined ? takeVisitPayment(organizationId, props.visitId, method, provider, reference, key)
      : (choose({ choice: "paid", method, provider, reference }), Promise.resolve(HELD));
  const bill = (kind: string, payer: string | null, dueOn: string | null, key: string): Promise<FlowState> =>
    props.visitId !== undefined ? settleVisit(organizationId, props.visitId, "bill", { kind, name: payer, dueOn }, key)
      : (choose({ choice: "invoiced", payerKind: kind, payerName: payer, dueOn }), Promise.resolve(HELD));
  const done = () => { if (props.visitId !== undefined) props.onSettled(); };

  const title = !ops ? "" : settling ? t("board.settleTitle", { name })
    : props.next ? t("board.nextTitle", { name }) : t("board.payFor", { name });
  if (!ops || !billing) {
    return <FlowDialog title={title} onClose={onClose} testId="pay-dialog"><p className="text-muted">{t("common.loading")}</p></FlowDialog>;
  }
  const useLabel = settling ? undefined : t("board.useChoice");

  return (
    <FlowDialog title={title} onClose={onClose} testId="pay-dialog">
      {error && <Alert>{t(error)}</Alert>}
      {step === "paid" ? (
        <TakePaymentForm organizationId={organizationId} siteId={siteId} dueMinor={dueMinor} currency={currency}
          submit={pay} onPaid={done} onCancel={() => setStep("list")} submitLabel={useLabel} />
      ) : step === "invoiced" ? (
        <BillLaterForm timeZone={timeZone} submit={bill} onBilled={done} onCancel={() => setStep("list")} />
      ) : step === "waived" ? (
        <WaiveForm organizationId={organizationId} siteId={siteId} busy={busy} initial={props.initial ?? null}
          onSubmit={(reason, approver) => void waive(reason, approver)} onCancel={() => setStep("list")} />
      ) : step === "vitals" ? (
        <VitalsForm organizationId={organizationId} initial={vitals ?? undefined}
          onCapture={(measures, note) => { setVitals({ measures, note }); setStep("list"); }} onCancel={() => setStep("list")} />
      ) : (
        <div className="flex flex-col gap-3">
          {props.service ? (
            <p className="text-lg font-bold" data-testid="pay-amount">
              {t("board.price", { service: props.service, amount: money(dueMinor, currency as CurrencyCode) })}
            </p>
          ) : dueMinor > 0 && (
            <p className="text-lg font-bold" data-testid="pay-amount">{money(dueMinor, currency as CurrencyCode)}</p>
          )}
          {props.priceMissing && <Alert>{t("board.priceMissing")}</Alert>}
          {!settling && props.next && <p className="text-sm text-muted">{t("board.nextHelp")}</p>}
          {!settling && props.next && has("triage.record") && (
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" size="sm" onClick={() => setStep("vitals")} data-testid="pay-vitals">
                {t("board.vitalsOptional")}
              </Button>
              {vitals && <span className="text-sm text-success" data-testid="pay-vitals-kept">{t("board.vitalsKept")}</span>}
            </div>
          )}
          <ul className="flex flex-col gap-2" aria-label={t("board.pay")}>
            {choices.map((c) => (
              <li key={c}>
                <button type="button" disabled={!allowed[c] || busy} onClick={() => pick(c)} data-testid={`pay-choice-${c}`}
                  className={`flex min-h-11 w-full flex-col items-start rounded-lg border px-3 py-2 text-left disabled:opacity-50 ${
                    c === "unpaid" ? "border-danger-soft hover:border-danger" : "border-line hover:border-ink"}`}>
                  <span className={`font-semibold ${c === "unpaid" ? "text-danger" : ""}`}>{t(`board.choice.${c}`)}</span>
                  <span className="text-sm text-muted">
                    {allowed[c] ? t(`board.choiceHelp.${c}`) : t("gate.askCashier")}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {!settling && (
            <label className="flex min-h-11 items-center gap-2 text-[15px]">
              <input type="checkbox" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} className="size-4 accent-brand"
                data-testid="pay-urgent" />
              {t("checkin.urgent")}
            </label>
          )}
          <div><Button variant="secondary" size="sm" onClick={onClose}>{t("common.cancel")}</Button></div>
        </div>
      )}
    </FlowDialog>
  );
}

const PREPAY_CHOICES: readonly AppointmentPayChoice[] = ["paid", "invoiced", "free"];

/**
 * "Take payment" on a future appointment (docs/feature-specs/appointment-prepay.md): Paid now (cash or Mobile Money,
 * the cashier only, a receipt), Invoiced to a payer, or Free. Stored on the appointment; on the day the Booked card
 * shows it already chosen.
 */
export function AppointmentPayDialog({ name, organizationId, siteId, timeZone, has, appointment, currency, onClose, onSaved }: {
  name: string; organizationId: string; siteId: string; timeZone: string; has: (p: string) => boolean;
  appointment: Appointment; currency: string; onClose: () => void; onSaved: (a: Appointment) => void;
}) {
  const { t } = useI18n();
  useI18nArea("queue"); // its error messages (03.08), downloaded in the background
  const ops = useI18nArea("ops");
  const billing = useI18nArea("billing");
  const money = useMoney();
  const [step, setStep] = useState<"list" | "paid" | "invoiced">("list");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  // Free before the day stays an appointment choice; at check-in it becomes a waiver to approve.
  const allowed: Record<AppointmentPayChoice, boolean> = { ...payChoices(has), free: mayArrive(has) };
  const paid = appointment.payChoice === "paid";

  async function free() {
    setBusy(true);
    setError(null);
    try {
      onSaved(await setAppointmentPayment(organizationId, appointment, { choice: "free" }, newIdempotencyKey()));
    } catch (caught) {
      setError(errorMessageKey(caught));
      setBusy(false);
    }
  }
  const pay = async (method: QuickMethod, provider: string | null, reference: string | null, key: string): Promise<FlowState> => {
    onSaved(await setAppointmentPayment(organizationId, appointment, { choice: "paid", method, provider, reference }, key));
    return HELD;
  };
  const bill = async (kind: string, payer: string | null, dueOn: string | null, key: string): Promise<FlowState> => {
    onSaved(await setAppointmentPayment(organizationId, appointment,
      { choice: "invoiced", payerKind: kind, payerName: payer, dueOn }, key));
    return HELD;
  };

  const title = ops ? t("prepay.title", { name }) : "";
  if (!ops || !billing) {
    return <FlowDialog title={title} onClose={onClose} testId="prepay-dialog"><p className="text-muted">{t("common.loading")}</p></FlowDialog>;
  }
  return (
    <FlowDialog title={title} onClose={onClose} testId="prepay-dialog">
      {error && <Alert>{t(error)}</Alert>}
      {step === "paid" ? (
        <TakePaymentForm organizationId={organizationId} siteId={siteId} dueMinor={appointment.feeMinor} currency={currency}
          submit={pay} onPaid={() => undefined} onCancel={() => setStep("list")} />
      ) : step === "invoiced" ? (
        <BillLaterForm timeZone={timeZone} submit={bill} onBilled={() => undefined} onCancel={() => setStep("list")} />
      ) : (
        <div className="flex flex-col gap-3">
          {appointment.feeMinor > 0 && (
            <p className="text-lg font-bold" data-testid="prepay-amount">{money(appointment.feeMinor, currency as CurrencyCode)}</p>
          )}
          <p className="text-sm text-muted">{t("prepay.help")}</p>
          <ul className="flex flex-col gap-2" aria-label={t("prepay.status")}>
            {PREPAY_CHOICES.map((c) => {
              const can = allowed[c] && !paid && !(c === "paid" && appointment.feeMinor === 0);
              return (
                <li key={c}>
                  <button type="button" disabled={!can || busy} data-testid={`prepay-choice-${c}`}
                    onClick={() => { setError(null); if (c === "free") void free(); else setStep(c); }}
                    className={`flex min-h-11 w-full flex-col items-start rounded-lg border px-3 py-2 text-left disabled:opacity-50 ${
                      appointment.payChoice === c ? "border-brand" : "border-line hover:border-ink"}`}>
                    <span className="font-semibold">{t(`prepay.choice.${c}`)}</span>
                    <span className="text-sm text-muted">
                      {c === "paid" && appointment.feeMinor === 0 ? t("error.NO_VISIT_FEE")
                        : allowed[c] ? t(`prepay.choiceHelp.${c}`) : t("gate.askCashier")}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          <div><Button variant="secondary" size="sm" onClick={onClose}>{t("common.cancel")}</Button></div>
        </div>
      )}
    </FlowDialog>
  );
}

/** "Vital signs" on a Booked card: the measures are held on the card, and saved to the visit at Next. */
export function BookedVitalsDialog({ name, organizationId, initial, onCapture, onClose }: {
  name: string; organizationId: string; initial: VitalsDraft | null; onCapture: (v: VitalsDraft) => void; onClose: () => void;
}) {
  const { t } = useI18n();
  const ops = useI18nArea("ops");
  return (
    <FlowDialog title={ops ? t("board.vitalsFor", { name }) : ""} onClose={onClose} testId="vitals-dialog">
      <VitalsForm organizationId={organizationId} initial={initial ?? undefined}
        onCapture={(measures, note) => onCapture({ measures, note })} onCancel={onClose} />
    </FlowDialog>
  );
}

/**
 * Waive (03.08-queue-fixes.md): a reason (required) and the person asked to approve it: someone else here who approves
 * discounts. They confirm in Finance → Approvals; meanwhile the card shows "Waiver pending".
 */
export function WaiveForm({ organizationId, siteId, busy, initial, onSubmit, onCancel }: {
  organizationId: string; siteId: string; busy: boolean; initial: PayDraft | null;
  onSubmit: (reason: string, approverId: string) => void; onCancel: () => void;
}) {
  const { t } = useI18n();
  const [approvers, setApprovers] = useState<{ userId: string; name: string }[] | null>(null);
  const [reason, setReason] = useState(initial?.waiveReason ?? "");
  const [approver, setApprover] = useState(initial?.waiveApprover ?? "");
  const [error, setError] = useState<TranslationKey | null>(null);

  useEffect(() => {
    listWaiverApprovers(organizationId, siteId).then((list) => {
      setApprovers(list);
      setApprover((current) => current || (list.length === 1 ? list[0]!.userId : ""));
    }, (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, siteId]);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (reason.trim().length < 3) return setError("error.WAIVER_REASON_REQUIRED");
    if (!approver) return setError("error.WAIVER_APPROVER_REQUIRED");
    onSubmit(reason.trim(), approver);
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3" data-testid="waive-form">
      <p className="text-sm text-muted">{t("board.waiveHelp")}</p>
      {error && <p role="alert" className="text-[13px] text-danger">{t(error)}</p>}
      <TextField label={t("board.waiveReason")} value={reason} maxLength={300} required
        onChange={(e) => setReason(e.target.value)} data-testid="waive-reason" />
      {approvers === null ? <p className="text-muted">{t("common.loading")}</p> : approvers.length === 0 ? (
        <Alert>{t("board.noApprover")}</Alert>
      ) : (
        <SelectField label={t("board.waiveApprover")} value={approver} required onChange={(e) => setApprover(e.target.value)}
          data-testid="waive-approver">
          <option value="">{t("board.pickApprover")}</option>
          {approvers.map((a) => <option key={a.userId} value={a.userId}>{a.name}</option>)}
        </SelectField>
      )}
      <div className="flex gap-2">
        <Button variant="secondary" size="sm" onClick={onCancel}>{t("common.cancel")}</Button>
        <Button type="submit" size="sm" disabled={busy || !approvers?.length} data-testid="waive-send">{t("board.waiveSend")}</Button>
      </div>
    </form>
  );
}
