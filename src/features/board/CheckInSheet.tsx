import { useRef, useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/Field";
import { useMoney } from "@/features/billing/format";
import { FlowDialog, TakePaymentForm } from "@/features/visits/FlowDialogs";
import type { FlowState } from "@/features/visits/flow";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import type { CurrencyCode } from "@/lib/money";
import { newIdempotencyKey } from "@/lib/supabase";
import type { CheckInChoice } from "./check-in-choice";
import { UNPAID_REASONS, type UnpaidReason } from "./stages";

const DONE: FlowState = { journey: "waiting_doctor", payTag: null, dueMinor: 0, hasVitals: false, paymentRequired: false };

/**
 * "Payment not received" (ADR 0018, 0019), the same on Today and Laboratory: shown when a check-in is not paid. Take payment (which
 * then checks in), Continue unpaid with a reason, or Cancel, which changes nothing. `onlyPay`: the payment alone, from the page.
 */
export function CheckInSheet({ name, what, dueMinor, currency, organizationId, siteId, mayPay, freeAsked, reason: first, onlyPay = false, submit, onClose }: {
  name: string;
  /** The tests, or the type of visit. */
  what: { label: string; text: string }; dueMinor: number; currency: string; organizationId: string; siteId: string; mayPay: boolean;
  /** Free care is asked for: no money is taken until it is answered. */
  freeAsked: boolean; reason: UnpaidReason | null; onlyPay?: boolean;
  submit: (c: CheckInChoice, idempotencyKey: string) => Promise<void>; onClose: () => void;
}) {
  const { t } = useI18n();
  const billing = useI18nArea("billing");
  const money = useMoney();
  const [view, setView] = useState<"choose" | "pay" | "reason">(onlyPay ? "pay" : "choose");
  const back = () => (onlyPay ? onClose() : setView("choose"));
  const pays = mayPay && !freeAsked;
  return (
    <FlowDialog title={t(onlyPay ? "gate.takePayment" : "checkIn.unpaidTitle")} onClose={onClose} testId="check-in-sheet">
      {!billing ? <p className="text-muted">{t("common.loading")}</p> : (
        <>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-[15px]">
            <dt className="text-muted">{t("checkIn.patient")}</dt><dd className="font-semibold break-words" data-testid="sheet-patient">{name}</dd>
            <dt className="text-muted">{what.label}</dt><dd className="break-words" data-testid="sheet-what">{what.text}</dd>
            <dt className="text-muted">{t("checkIn.due")}</dt>
            <dd className="font-bold tabular-nums" data-testid="sheet-due">{money(dueMinor, currency as CurrencyCode)}</dd>
          </dl>
          {view === "choose" && (
            <div className="flex flex-col gap-2">
              {freeAsked && <p className="text-sm text-muted">{t("checkIn.freeAsked")}</p>}
              {!freeAsked && !mayPay && <p className="text-sm text-muted">{t("gate.askCashier")}</p>}
              {pays && <Button onClick={() => setView("pay")} data-testid="sheet-pay">{t("gate.takePayment")}</Button>}
              <Button variant="secondary" onClick={() => setView("reason")} data-testid="sheet-unpaid">{t("checkIn.continueUnpaid")}</Button>
              <Button variant="quiet" className="border-transparent" onClick={onClose} data-testid="sheet-cancel">{t("common.cancel")}</Button>
            </div>
          )}
          {view === "pay" && (
            <TakePaymentForm organizationId={organizationId} siteId={siteId} dueMinor={dueMinor} currency={currency} onPaid={() => undefined} onCancel={back}
              submit={(method, provider, reference, key) => submit({ payment: { amountMinor: dueMinor, method, provider, reference } }, key).then(() => DONE)} />
          )}
          {view === "reason" && <ReasonForm first={first} onCancel={back} submit={submit} />}
        </>
      )}
    </FlowDialog>
  );
}

function ReasonForm({ first, onCancel, submit }: {
  first: UnpaidReason | null; onCancel: () => void; submit: (c: CheckInChoice, idempotencyKey: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const [reason, setReason] = useState<UnpaidReason | null>(first);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const key = useRef(newIdempotencyKey());

  async function send(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!reason) return setError("checkIn.reasonRequired");
    if (reason === "other" && note.trim().length < 3) return setError("checkIn.noteRequired");
    setBusy(true);
    setError(null);
    try {
      await submit({ reason, note: reason === "other" ? note : null }, key.current);
    } catch (caught) {
      setError(errorMessageKey(caught));
      key.current = newIdempotencyKey();
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void send(e)} noValidate className="flex flex-col gap-3 rounded-lg bg-canvas p-4" aria-label={t("checkIn.continueUnpaid")}>
      {error && <Alert>{t(error)}</Alert>}
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-semibold">{t("checkIn.reason")}</legend>
        {UNPAID_REASONS.map((r) => (
          <label key={r} className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3 text-[15px] ${
            reason === r ? "border-brand bg-brand-soft" : "border-line bg-surface"}`}>
            <input type="radio" name="unpaid-reason" value={r} checked={reason === r} onChange={() => { setReason(r); setError(null); }}
              className="size-5 accent-brand" />
            {t(`checkIn.reason.${r}`)}
          </label>
        ))}
      </fieldset>
      {reason === "other" && (
        <TextField label={t("checkIn.note")} value={note} maxLength={300} required onChange={(e) => setNote(e.target.value)} />
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={onCancel}>{t("common.cancel")}</Button>
        <Button type="submit" disabled={busy} data-testid="reason-confirm">{t("checkIn.confirmUnpaid")}</Button>
      </div>
    </form>
  );
}
