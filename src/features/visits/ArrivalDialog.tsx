import { useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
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
import { addWalkInCard, PAY_CHOICES, payChoices, settleVisit, type PayChoice } from "./board";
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
}
export interface VitalsDraft { measures: Measures; note: string }

/** A FlowState for the forms when nothing was sent yet (the choice is held until Next). */
const HELD: FlowState = { journey: "waiting_doctor", payTag: null, dueMinor: 0, hasVitals: false, paymentRequired: false };

/** "Check a patient in": find or register the walk-in; their card goes on "Booked" with the same controls. */
export function WalkInDialog({ organizationId, siteId, has, services = [], onClose, onAdded }: {
  organizationId: string; siteId: string; has: (p: string) => boolean;
  /** The clinic's services that are on (queue-services.md); Consultation only when empty. */
  services?: ServiceSetting[];
  onClose: () => void;
  /** `label` is the service number (L-001…) when the patient went straight to Lab, Pharmacy or Imaging. */
  onAdded: (name: string, sent?: { service: OtherService; label: string }) => void;
}) {
  const { t } = useI18n();
  const ops = useI18nArea("ops");
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const choices = services.filter((s) => s.enabled && mayCheckIn(s.service, has));
  const [service, setService] = useState<QueueService>(() => (desk(has) ? "consultation" : choices[0]?.service ?? "consultation"));
  const [urgent, setUrgent] = useState(false);

  async function add(patient: ChosenPatient) {
    setBusy(true);
    setError(null);
    try {
      if (service === "consultation") {
        await addWalkInCard(organizationId, siteId, patient.id, newIdempotencyKey());
        onAdded(patient.name);
      } else {
        const v = await checkInService(organizationId, siteId, patient.id, service, urgent, newIdempotencyKey());
        onAdded(patient.name, { service, label: v.label });
      }
    } catch (caught) {
      setError(errorMessageKey(caught));
      setBusy(false);
    }
  }

  return (
    <FlowDialog title={ops ? t("arrive.title") : ""} onClose={onClose} testId="walk-in-dialog">
      {!ops ? <p className="text-muted">{t("common.loading")}</p> : (
        <>
          {choices.length > 1 && (
            <fieldset className="flex flex-col gap-2" data-testid="service-choice">
              <legend className="mb-1 font-semibold">{t("svc.which")}</legend>
              <div className="flex flex-wrap gap-2">
                {choices.map((s) => (
                  <label key={s.service} className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-full border-2 px-4 text-[15px] ${
                    service === s.service ? "border-brand bg-brand-soft font-semibold" : "border-line"}`}>
                    <input type="radio" name="walk-in-service" className="sr-only" value={s.service} checked={service === s.service}
                      onChange={() => setService(s.service)} data-testid={`service-${s.service}`} />
                    {t(`svc.name.${s.service}`)} <span className="font-mono text-sm text-muted">{s.prefix}</span>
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
            <PatientPicker organizationId={organizationId} registerAt={has("patient.create") ? siteId : null} onChoose={(p) => void add(p)} />
          )}
          <div><Button variant="secondary" size="sm" onClick={onClose}>{t("common.cancel")}</Button></div>
        </>
      )}
    </FlowDialog>
  );
}

type Step = "list" | "paid" | "invoiced" | "vitals";

/**
 * The Pay popup. On a Booked card (`hold`) the choice is held on the card and sent at Next: Pay now (cash or Mobile
 * Money, the cashier only), Invoice, Free or Unpaid. With `next`, Next was pressed without a choice: vital signs can be
 * added here (optional) and Next goes on as soon as a choice is made. On an unpaid visit (`visitId`) the payment is
 * settled at once: Pay now, Invoice or Free.
 */
export function PayDialog(props: {
  name: string; organizationId: string; siteId: string; timeZone: string; has: (p: string) => boolean;
  dueMinor: number; currency: string; onClose: () => void;
} & (
  | { visitId: string; onSettled: () => void }
  | { visitId?: undefined; next: boolean; urgent: boolean; vitals: VitalsDraft | null;
      onChosen: (draft: PayDraft, urgent: boolean, vitals: VitalsDraft | null) => void }
)) {
  const { name, organizationId, siteId, timeZone, has, dueMinor, currency, onClose } = props;
  const { t } = useI18n();
  const ops = useI18nArea("ops");
  const billing = useI18nArea("billing");
  const money = useMoney();
  const [step, setStep] = useState<Step>("list");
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
  async function free() {
    if (props.visitId === undefined) return choose({ choice: "free" });
    setBusy(true);
    setError(null);
    try {
      await settleVisit(organizationId, props.visitId, "free", { kind: null, name: null, dueOn: null }, newIdempotencyKey());
      props.onSettled();
    } catch (caught) {
      setError(errorMessageKey(caught));
      setBusy(false);
    }
  }
  const pick = (c: PayChoice) => {
    setError(null);
    if (c === "paid" || c === "invoiced") setStep(c);
    else if (c === "free") void free();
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
      ) : step === "vitals" ? (
        <VitalsForm organizationId={organizationId} initial={vitals ?? undefined}
          onCapture={(measures, note) => { setVitals({ measures, note }); setStep("list"); }} onCancel={() => setStep("list")} />
      ) : (
        <div className="flex flex-col gap-3">
          {dueMinor > 0 && (
            <p className="text-lg font-bold" data-testid="pay-amount">{money(dueMinor, currency as CurrencyCode)}</p>
          )}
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
                  className={`flex min-h-11 w-full flex-col items-start rounded-lg border-2 px-3 py-2 text-left disabled:opacity-50 ${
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
  const ops = useI18nArea("ops");
  const billing = useI18nArea("billing");
  const money = useMoney();
  const [step, setStep] = useState<"list" | "paid" | "invoiced">("list");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const allowed = payChoices(has);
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
                    className={`flex min-h-11 w-full flex-col items-start rounded-lg border-2 px-3 py-2 text-left disabled:opacity-50 ${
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
