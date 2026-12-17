import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { SelectField, TextField } from "@/components/ui/Field";
import { addDays, siteToday } from "@/features/appointments/api";
import { parseAmount } from "@/features/billing/amount";
import { MOBILE_PROVIDERS, type MobileProvider } from "@/features/billing/billing-api";
import { useMoney } from "@/features/billing/format";
import { VitalsForm } from "@/features/clinical/VitalsSection";
import { getMyCashSession, openCashSession } from "@/features/finance/cash-api";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import type { CurrencyCode } from "@/lib/money";
import { newIdempotencyKey } from "@/lib/supabase";

import { EndVisitForm } from "./EndVisitForm";
import { startVisit } from "./board";
import {
  billVisitLater, PAYER_KINDS, takeVisitPayment, type FlowEntry, type FlowState, type PayerKind, type QuickMethod,
} from "./flow";

/**
 * Queue flow (docs/feature-specs/queue-flow.md) and reception queue (reception-queue.md): the popups behind the flow
 * buttons, downloaded the first time one opens (Today is the first screen and stays small).
 */

interface FlowProps {
  entry: FlowEntry; organizationId: string; siteId: string; timeZone: string; has: (p: string) => boolean;
  onChanged: (conflict: boolean) => void;
}
const isConflict = (code: TranslationKey) => code === "error.CONFLICT" || code === "error.INVALID_TRANSITION";

/** A modal box (native dialog: focus stays inside, Escape closes). */
export function FlowDialog({ title, onClose, children, testId }: {
  title: string; onClose: () => void; children: ReactNode; testId?: string;
}) {
  const box = useRef<HTMLDialogElement>(null);
  useEffect(() => { box.current?.showModal(); }, []);
  return (
    <dialog ref={box} onClose={onClose} aria-label={title} data-testid={testId}
      className="m-auto max-h-[92vh] w-[min(94vw,32rem)] overflow-y-auto rounded-card border-2 border-ink bg-surface p-0 text-ink backdrop:bg-ink/40">
      <div className="flex flex-col gap-4 p-5">
        <h2 className="text-xl font-bold">{title}</h2>
        {children}
      </div>
    </dialog>
  );
}

type GateMode = "list" | "pay" | "bill";

/**
 * "Before {name} sees the doctor": the payment is not settled (clinic setting "before the doctor"). Take it or bill it,
 * and the doctor starts at once. Vital signs never hold anyone (reception-queue.md).
 */
export function GateDialog({ entry, organizationId, siteId, timeZone, has, onClose, onChanged }: Omit<FlowProps, "onChanged"> & {
  onClose: () => void; onChanged: (conflict: boolean) => void;
}) {
  const { t } = useI18n();
  const ready = useI18nArea("billing");
  const money = useMoney();
  const [mode, setMode] = useState<GateMode>("list");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);

  async function startNow(flow: FlowState) {
    setMode("list");
    if (flow.paymentRequired) return;
    setBusy(true);
    setError(null);
    try {
      await startVisit(organizationId, entry, newIdempotencyKey());
      onChanged(false);
    } catch (caught) {
      const code = errorMessageKey(caught);
      if (isConflict(code)) onChanged(true);
      else { setError(code); setBusy(false); }
    }
  }

  return (
    <FlowDialog title={ready ? t("gate.title", { name: entry.patientName }) : ""} onClose={onClose} testId="gate-dialog">
      {!ready ? <p className="text-muted">{t("common.loading")}</p> : (
        <>
          <p className="flex items-center gap-2 font-semibold text-danger" data-testid="gate-missing">
            <TriangleAlert aria-hidden className="size-5 shrink-0" />
            {t("gate.notPaid", { amount: money(entry.dueMinor, entry.currency as CurrencyCode) })}
          </p>
          {error && <Alert>{t(error)}</Alert>}
          {mode === "pay" ? (
            <TakePaymentForm organizationId={organizationId} siteId={siteId} dueMinor={entry.dueMinor} currency={entry.currency}
              submit={(m, p, r, key) => takeVisitPayment(organizationId, entry.id, m, p, r, key)}
              onPaid={(flow) => void startNow(flow)} onCancel={() => setMode("list")} />
          ) : mode === "bill" ? (
            <BillLaterForm timeZone={timeZone}
              submit={(kind, name, dueOn, key) => billVisitLater(organizationId, entry.id, kind, name, dueOn, key)}
              onBilled={(flow) => void startNow(flow)} onCancel={() => setMode("list")} />
          ) : (
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap gap-2">
                {has("payment.record") && <Button size="sm" disabled={busy} onClick={() => setMode("pay")}>{t("gate.takePayment")}</Button>}
                {has("invoice.bill_later") && (
                  <Button variant="secondary" size="sm" disabled={busy} onClick={() => setMode("bill")}>{t("gate.billLater")}</Button>
                )}
                <Button variant="secondary" size="sm" onClick={onClose}>{t("common.cancel")}</Button>
              </div>
              {!has("payment.record") && <p className="text-sm text-muted">{t("gate.askCashier")}</p>}
            </div>
          )}
        </>
      )}
    </FlowDialog>
  );
}

/** "Take payment" from the card's menu: the same quick form, without moving the patient. */
export function PaymentDialog({ entry, organizationId, siteId, onClose, onChanged }: {
  entry: FlowEntry; organizationId: string; siteId: string; onClose: () => void; onChanged: () => void;
}) {
  const { t } = useI18n();
  const ready = useI18nArea("billing");
  return (
    <FlowDialog title={ready ? t("pay.title", { name: entry.patientName }) : ""} onClose={onClose} testId="payment-dialog">
      {!ready ? <p className="text-muted">{t("common.loading")}</p> : (
        <TakePaymentForm organizationId={organizationId} siteId={siteId} dueMinor={entry.dueMinor} currency={entry.currency}
          submit={(m, p, r, key) => takeVisitPayment(organizationId, entry.id, m, p, r, key)} onPaid={onChanged} onCancel={onClose} />
      )}
    </FlowDialog>
  );
}

/** "Vital signs" from the card's menu. Saving does not move the patient. */
export function VitalsDialog({ entry, organizationId, onClose, onChanged }: {
  entry: FlowEntry; organizationId: string; onClose: () => void; onChanged: () => void;
}) {
  const { t } = useI18n();
  return (
    <FlowDialog title={`${t("vitals.record")} · ${entry.patientName}`} onClose={onClose} testId="vitals-dialog">
      <VitalsForm organizationId={organizationId} visit={{ id: entry.id, ticketNumber: entry.ticketNumber }}
        onSaved={onChanged} onCancel={onClose} />
    </FlowDialog>
  );
}

/**
 * Take everything the visit owes now, in cash or Mobile Money, with the existing payment rules (the payment goes into
 * the cashier's open register). A closed register is opened here first. Split or part payments stay in Finance.
 */
export function TakePaymentForm({ organizationId, siteId, dueMinor, currency, submit, onPaid, onCancel, submitLabel }: {
  organizationId: string; siteId: string; dueMinor: number; currency: string;
  /** Takes the payment (a visit's bill, or an arrival that opens the visit). */
  submit: (method: QuickMethod, provider: string | null, reference: string | null, key: string) => Promise<FlowState>;
  onPaid: (flow: FlowState) => void; onCancel: () => void; submitLabel?: string;
}) {
  const { t } = useI18n();
  const money = useMoney();
  const [register, setRegister] = useState<"loading" | "open" | "closed" | "unknown">("loading");
  const [float, setFloat] = useState("0");
  const [method, setMethod] = useState<QuickMethod>("cash");
  const [provider, setProvider] = useState<MobileProvider | "">("");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const payKey = useRef(newIdempotencyKey());
  const openKey = useRef(newIdempotencyKey());

  useEffect(() => {
    getMyCashSession(organizationId, siteId).then((s) => setRegister(s.open ? "open" : "closed"), () => setRegister("unknown"));
  }, [organizationId, siteId]);

  async function openRegister() {
    const minor = parseAmount(float, currency as CurrencyCode);
    if (minor === null) return setError("error.INVALID_AMOUNT");
    setBusy(true);
    setError(null);
    try {
      await openCashSession(organizationId, siteId, minor, "", openKey.current);
      setRegister("open");
    } catch (caught) {
      setError(errorMessageKey(caught));
      openKey.current = newIdempotencyKey();
    }
    setBusy(false);
  }

  async function pay(event: FormEvent) {
    event.preventDefault();
    if (method === "mobile_money" && !provider) return setError("error.PROVIDER_REQUIRED");
    if (method === "mobile_money" && !reference.trim()) return setError("error.REFERENCE_REQUIRED");
    setBusy(true);
    setError(null);
    try {
      const flow = await submit(method, method === "mobile_money" ? provider || null : null,
        method === "mobile_money" ? reference.trim() : null, payKey.current);
      onPaid(flow);
    } catch (caught) {
      setError(errorMessageKey(caught));
      payKey.current = newIdempotencyKey();
      setBusy(false);
    }
  }

  if (register === "loading") return <p className="text-muted">{t("common.loading")}</p>;
  if (register === "closed") {
    return (
      <div className="flex flex-col gap-3 rounded-lg bg-canvas p-4" data-testid="register-closed">
        <p className="font-semibold">{t("pay.registerClosed")}</p>
        {error && <Alert>{t(error)}</Alert>}
        <TextField label={`${t("cash.float")} (${currency})`} inputMode="numeric" value={float} onChange={(e) => setFloat(e.target.value)} />
        <div className="flex gap-2">
          <Button variant="secondary" size="sm" onClick={onCancel}>{t("common.cancel")}</Button>
          <Button size="sm" disabled={busy} onClick={() => void openRegister()}>{t("cash.open")}</Button>
        </div>
      </div>
    );
  }
  return (
    <form onSubmit={(e) => void pay(e)} className="flex flex-col gap-3 rounded-lg bg-canvas p-4" aria-label={t("gate.takePayment")}>
      <p className="text-lg font-bold" data-testid="pay-amount">{money(dueMinor, currency as CurrencyCode)}</p>
      {error && <Alert>{t(error)}</Alert>}
      <fieldset className="flex flex-wrap gap-2">
        <legend className="mb-1 text-sm font-semibold">{t("pay.method")}</legend>
        {(["cash", "mobile_money"] as const).map((m) => (
          <label key={m} className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border-2 px-3 text-[15px] ${
            method === m ? "border-brand bg-brand-soft" : "border-line bg-surface"}`}>
            <input type="radio" name="method" value={m} checked={method === m} onChange={() => setMethod(m)} className="accent-brand" />
            {t(`paymentMethod.${m}`)}
          </label>
        ))}
      </fieldset>
      {method === "mobile_money" && (
        <div className="grid gap-3 sm:grid-cols-2">
          <SelectField label={t("visitBilling.provider")} value={provider} onChange={(e) => setProvider(e.target.value as MobileProvider)}>
            <option value="">{t("visitBilling.choose")}</option>
            {MOBILE_PROVIDERS.map((p) => <option key={p} value={p}>{t(`provider.${p}`)}</option>)}
          </SelectField>
          <TextField label={t("visitBilling.reference")} value={reference} maxLength={100} onChange={(e) => setReference(e.target.value)} />
        </div>
      )}
      <div className="flex gap-2">
        <Button variant="secondary" size="sm" onClick={onCancel}>{t("common.cancel")}</Button>
        <Button type="submit" size="sm" disabled={busy}>{submitLabel ?? t("pay.confirm", { amount: money(dueMinor, currency as CurrencyCode) })}</Button>
      </div>
    </form>
  );
}

/** Bill to invoice: issue the visit's bill now, to be paid later by the patient, an insurer, an employer or a family account. */
export function BillLaterForm({ timeZone, submit, onBilled, onCancel, kinds = PAYER_KINDS }: {
  timeZone: string;
  submit: (kind: PayerKind, name: string | null, dueOn: string | null, key: string) => Promise<FlowState>;
  onBilled: (flow: FlowState) => void; onCancel: () => void;
  /** The payers offered: an insurer only ("Bill to insurance"), or the others ("Invoice"). */
  kinds?: readonly PayerKind[];
}) {
  const { t } = useI18n();
  const today = siteToday(timeZone);
  const [kind, setKind] = useState<PayerKind>(kinds[0] ?? "patient");
  const [name, setName] = useState("");
  const [dueOn, setDueOn] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const key = useRef(newIdempotencyKey());

  async function send(event: FormEvent) {
    event.preventDefault();
    if (kind !== "patient" && name.trim().length < 2) return setError("error.PAYER_NAME_REQUIRED");
    setBusy(true);
    setError(null);
    try {
      onBilled(await submit(kind, kind === "patient" ? null : name.trim(), dueOn || null, key.current));
    } catch (caught) {
      setError(errorMessageKey(caught));
      key.current = newIdempotencyKey();
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void send(e)} className="flex flex-col gap-3 rounded-lg bg-canvas p-4" aria-label={t("gate.billLater")}>
      <p className="text-sm text-muted">{t("billLater.intro")}</p>
      {error && <Alert>{t(error)}</Alert>}
      {kinds.length > 1 && (
        <SelectField label={t("billLater.payer")} value={kind} onChange={(e) => setKind(e.target.value as PayerKind)}>
          {kinds.map((k) => <option key={k} value={k}>{t(`billLater.payer.${k}`)}</option>)}
        </SelectField>
      )}
      {kind !== "patient" && (
        <TextField label={t(`billLater.name.${kind}`)} value={name} maxLength={150} required onChange={(e) => setName(e.target.value)} />
      )}
      <TextField label={t("billLater.dueOn")} type="date" value={dueOn} min={today} max={addDays(today, 366)}
        onChange={(e) => setDueOn(e.target.value)} />
      <div className="flex gap-2">
        <Button variant="secondary" size="sm" onClick={onCancel}>{t("common.cancel")}</Button>
        <Button type="submit" size="sm" disabled={busy}>{t("billLater.confirm")}</Button>
      </div>
    </form>
  );
}

/** "End visit": the outcome, what is left after the visit (Lab, Pharmacy) and maybe a follow-up. */
export function FinishDialog({ entry, organizationId, timeZone, onClose, onChanged }: Omit<FlowProps, "has" | "onChanged" | "siteId"> & {
  onClose: () => void; onChanged: (conflict: boolean) => void;
}) {
  const { t } = useI18n();
  return (
    <FlowDialog title={`${t("queue.close")} · ${entry.patientName}`} onClose={onClose} testId="end-dialog">
      <EndVisitForm entry={entry} organizationId={organizationId} timezone={timeZone} onDone={onChanged} onCancel={onClose} />
    </FlowDialog>
  );
}
