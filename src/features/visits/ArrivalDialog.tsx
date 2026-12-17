import { useEffect, useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { IncompleteBadge } from "@/features/appointments/AppointmentPanel";
import { PatientPicker, type ChosenPatient } from "@/features/appointments/Pickers";
import { useMoney } from "@/features/billing/format";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import type { CurrencyCode } from "@/lib/money";
import { newIdempotencyKey } from "@/lib/supabase";
import { arrivalOptions, arrivalQuote, arriveVisit, type Arrival, type ArrivalQuote, type BookedCard } from "./board";
import { BillLaterForm, FlowDialog, TakePaymentForm } from "./FlowDialogs";
import type { FlowState } from "./flow";

/** Who arrives: a booked appointment of today, or a walk-in found (or registered) here. */
export type ArrivalTarget = { kind: "walkIn" } | { kind: "booked"; card: BookedCard };

type Mode = "choose" | "pay" | "insurance" | "invoice";

/**
 * Reception queue (docs/feature-specs/reception-queue.md): "Take payment" is the arrival. Pay (cash, Mobile Money),
 * Bill to insurance or Invoice; completing it puts the patient in "Waiting for doctor" (and a booked appointment
 * becomes "Arrived"). With nothing to settle first, or for an urgent patient, "Mark arrived". Options the person may
 * not use show greyed, with who to ask.
 */
export function ArrivalDialog({ target, organizationId, siteId, timeZone, has, onClose, onArrived }: {
  target: ArrivalTarget; organizationId: string; siteId: string; timeZone: string; has: (p: string) => boolean;
  onClose: () => void; onArrived: (name: string) => void;
}) {
  const { t } = useI18n();
  const ops = useI18nArea("ops");
  const billing = useI18nArea("billing");
  const money = useMoney();
  const booked = target.kind === "booked" ? target.card : null;
  const [patient, setPatient] = useState<ChosenPatient | null>(booked ? {
    id: booked.patient.id, name: `${booked.patient.familyName.toLocaleUpperCase("fr")} ${booked.patient.givenNames}`.trim(),
    patientNumber: booked.patient.patientNumber, incomplete: booked.incomplete,
  } : null);
  const [quote, setQuote] = useState<ArrivalQuote | null>(null);
  const [urgent, setUrgent] = useState(false);
  const [mode, setMode] = useState<Mode>("choose");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [comeInKey, setComeInKey] = useState(newIdempotencyKey);

  useEffect(() => {
    if (!patient) return;
    let live = true;
    arrivalQuote(organizationId, siteId, booked ? { appointmentId: booked.appointmentId } : { patientId: patient.id })
      .then((q) => live && setQuote(q), (caught: unknown) => live && setError(errorMessageKey(caught)));
    return () => { live = false; };
  }, [organizationId, siteId, patient, booked]);

  const base = (): Omit<Arrival, "settle"> => ({
    facilityId: siteId, urgent,
    ...(booked ? { appointment: { id: booked.appointmentId, rowVersion: booked.rowVersion } } : { patientId: patient!.id }),
  });
  const arrived = () => onArrived(patient?.name ?? "");
  const fail = (caught: unknown) => {
    const code = errorMessageKey(caught);
    setError(code);
    setMode("choose");
  };
  async function comeIn() {
    setBusy(true);
    setError(null);
    try {
      await arriveVisit(organizationId, { ...base(), settle: "none" }, comeInKey);
      arrived();
    } catch (caught) {
      fail(caught);
      setComeInKey(newIdempotencyKey());
      setBusy(false);
    }
  }
  const pay = (method: "cash" | "mobile_money", provider: string | null, reference: string | null, key: string): Promise<FlowState> =>
    arriveVisit(organizationId, { ...base(), settle: "pay", method, provider, reference }, key);
  const bill = (kind: string, name: string | null, dueOn: string | null, key: string): Promise<FlowState> =>
    arriveVisit(organizationId, { ...base(), settle: "bill", payerKind: kind, payerName: name, dueOn }, key);

  const title = ops ? t(booked ? "arrive.titleFor" : "arrive.title", { name: patient?.name ?? "" }) : "";
  if (!ops || !billing) {
    return <FlowDialog title={title} onClose={onClose} testId="arrival-dialog"><p className="text-muted">{t("common.loading")}</p></FlowDialog>;
  }
  if (!patient) {
    return (
      <FlowDialog title={title} onClose={onClose} testId="arrival-dialog">
        <p className="text-sm text-muted">{t("arrive.find")}</p>
        <PatientPicker organizationId={organizationId} registerAt={has("patient.create") ? siteId : null} onChoose={setPatient} />
        <div><Button variant="secondary" size="sm" onClick={onClose}>{t("common.cancel")}</Button></div>
      </FlowDialog>
    );
  }

  const options = quote ? arrivalOptions(quote.payFirst, urgent, has) : null;
  const amount = quote ? money(quote.feeMinor, quote.currency as CurrencyCode) : "";
  const greyed = (label: TranslationKey, allowed: boolean, ask: TranslationKey, next: Mode, testId: string) => (
    <div className="flex flex-col gap-1">
      <Button variant={next === "pay" ? "primary" : "secondary"} size="sm" disabled={!allowed || busy} data-testid={testId}
        title={allowed ? undefined : t(ask)} onClick={() => setMode(next)}>{t(label)}</Button>
      {!allowed && <span className="text-[13px] text-muted">{t(ask)}</span>}
    </div>
  );

  return (
    <FlowDialog title={title} onClose={onClose} testId="arrival-dialog">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold" data-testid="arrival-patient">{patient.name}</span>
        <span className="text-sm text-muted">{patient.patientNumber}</span>
        <IncompleteBadge organizationId={organizationId} patient={quote ? { ...patient, incomplete: quote.incomplete } : patient} />
      </div>
      {error && <Alert>{t(error)}</Alert>}
      {!quote ? (!error && <p className="text-muted">{t("common.loading")}</p>) : quote.alreadyIn ? (
        <>
          <p data-testid="arrival-already">{t("arrive.alreadyIn")}</p>
          <div><Button variant="secondary" size="sm" onClick={onClose}>{t("arrive.ok")}</Button></div>
        </>
      ) : mode === "pay" ? (
        <TakePaymentForm organizationId={organizationId} siteId={siteId} dueMinor={quote.feeMinor} currency={quote.currency}
          submit={pay} onPaid={arrived} onCancel={() => setMode("choose")} />
      ) : mode === "insurance" || mode === "invoice" ? (
        <BillLaterForm timeZone={timeZone} kinds={mode === "insurance" ? ["insurer"] : ["patient", "employer", "family"]}
          submit={bill} onBilled={arrived} onCancel={() => setMode("choose")} />
      ) : (
        <div className="flex flex-col gap-3">
          {quote.feeMinor > 0 && (
            <p className="text-lg font-bold" data-testid="arrival-amount">
              {amount}
              {!options!.mustSettle && <span className="ml-2 text-sm font-normal text-muted">{t(urgent ? "arrive.urgentLater" : "arrive.payLater")}</span>}
            </p>
          )}
          <label className="flex min-h-11 items-center gap-2 text-[15px]">
            <input type="checkbox" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} className="size-4 accent-brand"
              data-testid="arrival-urgent" />
            {t("checkin.urgent")}
          </label>
          {quote.feeMinor > 0 && (
            <div className="grid gap-2 sm:grid-cols-3">
              {greyed("arrive.pay", options!.canPay, "gate.askCashier", "pay", "arrival-pay")}
              {greyed("arrive.insurance", options!.canBill, "arrive.askAdmin", "insurance", "arrival-insurance")}
              {greyed("arrive.invoice", options!.canBill, "arrive.askAdmin", "invoice", "arrival-invoice")}
            </div>
          )}
          <div className="flex flex-wrap gap-2 border-t border-line-soft pt-3">
            {!options!.mustSettle && options!.canComeIn && (
              <Button size="sm" variant={quote.feeMinor > 0 ? "secondary" : "primary"} disabled={busy} data-testid="arrival-come-in"
                onClick={() => void comeIn()}>{t("arrive.markArrived")}</Button>
            )}
            <Button variant="secondary" size="sm" onClick={onClose}>{t("common.cancel")}</Button>
          </div>
          {options!.mustSettle && <p className="text-[13px] text-muted">{t("arrive.mustSettle", { amount })}</p>}
        </div>
      )}
    </FlowDialog>
  );
}
