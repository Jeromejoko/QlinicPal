import { useEffect, useRef, useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { SelectField, TextAreaField } from "@/components/ui/Field";
import { useMoney } from "@/features/billing/format";
import { listWaiverApprovers } from "@/features/visits/board";
import { BillLaterForm, FlowDialog, TakePaymentForm } from "@/features/visits/FlowDialogs";
import type { FlowState } from "@/features/visits/flow";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import type { CurrencyCode } from "@/lib/money";
import { newIdempotencyKey } from "@/lib/supabase";
import { recordPaymentDecision, type GateChoice, type GateResult } from "./api";
import { allowedOutcomes, CHOSEN_OUTCOMES, type ChosenOutcome } from "./stages";

const DONE: FlowState = { journey: "waiting_doctor", payTag: null, dueMinor: 0, hasVitals: false, paymentRequired: false };

/**
 * The payment gate (docs/feature-specs/03.08d-payment-gate-and-boards.md, ADR 0011), the same on the Queue and the
 * Laboratory: Paid (amount, method, receipt), Free (a reason; asked of an approver unless this person approves),
 * Billed to invoice (who pays: an unpaid invoice in Finance) or Emergency, pay later (a reason). The server records
 * who decided and when, checks who may choose each, and never charges twice.
 */
export function GateDialog({ name, target, organizationId, siteId, timeZone, dueMinor, currency, has, only, decide: other, onClose, onDecided }: {
  /** The visit or lab request decided on; null when `decide` does it (a patient not checked in yet). */
  name: string; target: { visitId?: string | null; labOrderId?: string | null } | null; organizationId: string; siteId: string;
  timeZone: string; dueMinor: number; currency: string; has: (p: string) => boolean;
  /** Offer these only: payment is taken, or left unpaid, at check-in (ADR 0018, 0019). */
  only?: readonly ChosenOutcome[];
  decide?: (c: GateChoice, idempotencyKey: string) => Promise<GateResult>; onClose: () => void;
  onDecided: (r: GateResult) => void;
}) {
  const { t } = useI18n();
  const billing = useI18nArea("billing");
  useI18nArea("queue");
  const money = useMoney();
  const lab = !!target?.labOrderId;
  const allowed = allowedOutcomes(has, lab);
  const [step, setStep] = useState<ChosenOutcome | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);

  const decide = async (c: GateChoice, key: string) => {
    const r = await (other ? other(c, key) : recordPaymentDecision(organizationId, target ?? {}, c, key));
    onDecided(r);
    return DONE;
  };

  return (
    <FlowDialog title={t("gate.title", { name })} onClose={onClose} testId="gate-dialog">
      {!billing ? <p className="text-muted">{t("common.loading")}</p> : (
        <>
          {error && <Alert>{t(error)}</Alert>}
          {step === null && (
            <div className="flex flex-col gap-3">
              <p className="text-lg font-bold" data-testid="gate-due">{t("gate.due", { amount: money(dueMinor, currency as CurrencyCode) })}</p>
              <ul className="flex flex-col gap-2">
                {CHOSEN_OUTCOMES.filter((o) => allowed[o] && (!only || only.includes(o))).map((o) => (
                  <li key={o}>
                    <button type="button" onClick={() => { setError(null); setStep(o); }} data-testid={`gate-${o}`}
                      className="flex min-h-11 w-full flex-col items-start rounded-lg border border-line px-3 py-2 text-left hover:border-ink">
                      <span className="font-semibold">{t(`gate.outcome.${o}`)}</span>
                      <span className="text-sm text-muted">{t(`gate.hint.${o}`)}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {!only && !allowed.paid && <p className="text-sm text-muted">{t("gate.askCashier")}</p>}
              <div><Button variant="secondary" size="sm" onClick={onClose}>{t("common.cancel")}</Button></div>
            </div>
          )}
          {step === "paid" && (
            <TakePaymentForm organizationId={organizationId} siteId={siteId} dueMinor={dueMinor} currency={currency}
              submit={(method, provider, reference, key) => decide({ outcome: "paid", amountMinor: dueMinor, method, provider, reference }, key)}
              onPaid={() => undefined} onCancel={() => setStep(null)} />
          )}
          {step === "invoiced" && (
            <BillLaterForm timeZone={timeZone} onBilled={() => undefined} onCancel={() => setStep(null)}
              submit={(kind, payer, dueOn, key) => decide({ outcome: "invoiced", payerKind: kind, payerName: payer, dueOn }, key)} />
          )}
          {(step === "free" || step === "pay_later") && (
            <ReasonForm organizationId={organizationId} siteId={siteId} outcome={step} direct={step === "pay_later" || allowed.free_direct}
              onCancel={() => setStep(null)} onError={setError}
              submit={(reason, approverId, key) => decide({ outcome: step, reason, approverId }, key)} />
          )}
        </>
      )}
    </FlowDialog>
  );
}

/** Free and Emergency, pay later: why (required). A Free from someone who does not approve names the approver. */
function ReasonForm({ organizationId, siteId, outcome, direct, submit, onCancel, onError }: {
  organizationId: string; siteId: string; outcome: "free" | "pay_later"; direct: boolean;
  submit: (reason: string, approverId: string | null, key: string) => Promise<unknown>; onCancel: () => void;
  onError: (e: TranslationKey | null) => void;
}) {
  const { t } = useI18n();
  const [reason, setReason] = useState("");
  const [approvers, setApprovers] = useState<{ userId: string; name: string }[] | null>(null);
  const [approver, setApprover] = useState("");
  const [busy, setBusy] = useState(false);
  const key = useRef(newIdempotencyKey());

  useEffect(() => {
    if (direct) return;
    listWaiverApprovers(organizationId, siteId).then(setApprovers, () => setApprovers([]));
  }, [direct, organizationId, siteId]);

  async function send(e: FormEvent) {
    e.preventDefault();
    if (reason.trim().length < 3) return onError("error.INVALID_REASON");
    if (!direct && !approver) return onError("error.WAIVER_APPROVER_REQUIRED");
    setBusy(true);
    onError(null);
    try {
      await submit(reason.trim(), direct ? null : approver, key.current);
    } catch (caught) {
      onError(errorMessageKey(caught));
      key.current = newIdempotencyKey();
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void send(e)} className="flex flex-col gap-3 rounded-lg bg-canvas p-4" aria-label={t(`gate.outcome.${outcome}`)}>
      <p className="text-sm text-muted">{t(outcome === "free" ? (direct ? "gate.freeDirect" : "gate.freeAsk") : "gate.payLaterHelp")}</p>
      <TextAreaField label={t("gate.reason")} value={reason} maxLength={300} required rows={2} data-testid="gate-reason"
        onChange={(e) => setReason(e.target.value)} />
      {!direct && (
        <SelectField label={t("gate.approver")} value={approver} onChange={(e) => setApprover(e.target.value)} data-testid="gate-approver">
          <option value="">{approvers === null ? t("common.loading") : t("visitBilling.choose")}</option>
          {(approvers ?? []).map((a) => <option key={a.userId} value={a.userId}>{a.name}</option>)}
        </SelectField>
      )}
      <div className="flex gap-2">
        <Button variant="secondary" size="sm" onClick={onCancel}>{t("common.cancel")}</Button>
        <Button type="submit" size="sm" disabled={busy} data-testid="gate-confirm">
          {t(outcome === "free" ? (direct ? "gate.confirmFree" : "gate.askFree") : "gate.confirmPayLater")}
        </Button>
      </div>
    </form>
  );
}
