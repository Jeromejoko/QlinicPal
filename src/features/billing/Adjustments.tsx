import { useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { SelectField, TextField } from "@/components/ui/Field";
import { useAuth } from "@/lib/auth-context";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { parseAmount } from "./amount";
import {
  applyDiscount, cancelAdjustment, canRequestAdjustment, discountNeedsApproval, MOBILE_PROVIDERS, PAYMENT_METHODS, requestAdjustment,
  requestCreditRefund, type AdjustmentKind, type CreditState, type Invoice, type InvoiceCredit, type MobileProvider, type PaymentMethod,
} from "./billing-api";
import { describe, useMoney } from "./format";

const REASON_MAX = 300;
const STATUS_TONE = { pending: "brand", approved: "success", rejected: "danger", cancelled: "neutral" } as const;

/** Runs a change; a conflict reloads the page through onConflict, other errors stay in the form. */
function useAction(onDone: () => void, onConflict: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      onDone();
    } catch (caught) {
      const key = errorMessageKey(caught);
      if (key === "error.CONFLICT") onConflict();
      else setError(key);
    }
    setBusy(false);
  };
  return { busy, error, setError, run };
}

/** 04.10: a discount on a draft: applied at once within the clinic's threshold, otherwise asked for approval. */
export function DiscountForm({ invoice, threshold, onDone, onConflict }: {
  invoice: Invoice; threshold: { percent: number; fixedMinor: number | null }; onDone: () => void; onConflict: () => void;
}) {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const money = useMoney();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"amount" | "percent">("amount");
  const [value, setValue] = useState("");
  const [reason, setReason] = useState("");
  const { busy, error, setError, run } = useAction(() => { setOpen(false); setValue(""); setReason(""); onDone(); }, onConflict);
  const canApply = !!clinic?.permissions.has("discount.apply");
  const canAsk = canRequestAdjustment(clinic?.permissions, "discount");
  if (!canApply && !canAsk) return null;

  const subtotal = invoice.subtotalMinor;
  const percent = Number(value.replace(",", "."));
  const amount = mode === "percent"
    ? (/^\d{1,3}([.,]\d{1,2})?$/.test(value.trim()) && percent <= 100 ? Math.floor((subtotal * percent) / 100) : null)
    : parseAmount(value, invoice.currency);
  const needsApproval = amount !== null && amount > 0 && discountNeedsApproval(threshold, subtotal, amount);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (amount === null || amount <= 0) return setError("error.INVALID_AMOUNT");
    if (amount > subtotal) return setError("error.DISCOUNT_TOO_HIGH");
    if (reason.trim().length < 3) return setError("error.INVALID_REASON");
    if (needsApproval && !canAsk) return setError("error.DISCOUNT_NEEDS_APPROVAL");
    if (!needsApproval && !canApply) return setError("error.PERMISSION_DENIED");
    void run(() => needsApproval
      ? requestAdjustment(clinic!.organizationId, invoice, { kind: "discount", amountMinor: amount, reason }, newIdempotencyKey())
      : applyDiscount(clinic!.organizationId, invoice, amount, reason, newIdempotencyKey()));
  }

  if (!open) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" variant="secondary" disabled={invoice.items.length === 0} onClick={() => setOpen(true)}>
          {t(invoice.discountMinor > 0 ? "discount.change" : "discount.add")}
        </Button>
        {invoice.discountMinor > 0 && canApply && (
          <Button size="sm" variant="secondary" disabled={busy}
            onClick={() => void run(() => applyDiscount(clinic!.organizationId, invoice, 0, "", newIdempotencyKey()))}>
            {t("discount.remove")}
          </Button>
        )}
        {error && <Alert>{t(error)}</Alert>}
      </div>
    );
  }
  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-3 rounded-lg bg-canvas p-4" aria-label={t("discount.title")}>
      <h3 className="font-bold">{t("discount.title")}</h3>
      <p className="text-sm text-muted">
        {threshold.fixedMinor === null
          ? t("discount.limit", { percent: threshold.percent })
          : t("discount.limitFixed", { percent: threshold.percent, amount: money(threshold.fixedMinor, invoice.currency) })}
      </p>
      {error && <Alert>{t(error)}</Alert>}
      <div className="grid gap-3 sm:grid-cols-[10rem_1fr] sm:items-end">
        <SelectField label={t("discount.mode")} value={mode} onChange={(e) => { setMode(e.target.value as "amount" | "percent"); setValue(""); }}>
          <option value="amount">{t("discount.modeAmount", { currency: invoice.currency })}</option>
          <option value="percent">{t("discount.modePercent")}</option>
        </SelectField>
        <TextField label={t(mode === "percent" ? "discount.percent" : "discount.amount", { currency: invoice.currency })}
          inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)}
          hint={amount !== null && amount > 0 ? t("discount.preview", { amount: money(amount, invoice.currency),
            total: money(Math.max(subtotal - amount, 0), invoice.currency) }) : undefined} />
      </div>
      <TextField label={t("adjust.reason")} hint={t("adjust.reasonHint")} value={reason} maxLength={REASON_MAX}
        onChange={(e) => setReason(e.target.value)} />
      {needsApproval && <Alert tone="info">{t("discount.needsApproval")}</Alert>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" onClick={() => { setOpen(false); setError(null); }}>{t("common.cancel")}</Button>
        <Button type="submit" disabled={busy}>{t(needsApproval ? "adjust.ask" : "discount.apply")}</Button>
      </div>
    </form>
  );
}

/** 04.10 / 04.11: an invoice's requests: the one waiting, the decided ones, and the buttons to ask for a change. */
export function AdjustmentPanel({ invoice, receipts, onDone, onConflict }: {
  invoice: Invoice; receipts: { id: string; receiptNumber: string; reversed: boolean }[]; onDone: () => void; onConflict: () => void;
}) {
  const { t, locale } = useI18n();
  const { clinic } = useClinic();
  const { session } = useAuth();
  const money = useMoney();
  const [asking, setAsking] = useState<{ kind: AdjustmentKind; receiptId?: string } | null>(null);
  const withdraw = useAction(onDone, onConflict);
  const pending = invoice.adjustments.find((a) => a.status === "pending");
  const decided = invoice.adjustments.filter((a) => a.status !== "pending");
  const canAsk = (kind: AdjustmentKind) => canRequestAdjustment(clinic?.permissions, kind);
  const issued = invoice.status !== "draft" && invoice.status !== "void";
  const refundable = invoice.paidMinor - invoice.refundedMinor;
  const dateTime = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "medium", timeStyle: "short" });

  const actions: { kind: AdjustmentKind; label: TranslationKey; receiptId?: string }[] = [];
  if (!pending && issued) {
    if (invoice.paidMinor === 0 && canAsk("void")) actions.push({ kind: "void", label: "adjust.askVoid" });
    if (refundable > 0 && canAsk("refund")) actions.push({ kind: "refund", label: "adjust.askRefund" });
    if (canAsk("reversal")) {
      for (const r of receipts.filter((x) => !x.reversed)) {
        actions.push({ kind: "reversal", label: "adjust.askReversal", receiptId: r.id });
      }
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {pending && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-brand/30 bg-brand-soft px-4 py-3"
          data-testid="adjustment-pending">
          <span className="text-[15px]">
            <span className="font-semibold">{describe(t, money, pending, invoice)}</span>
            {" · "}{t("adjust.waiting", { name: pending.requestedByName ?? "?" })}
            <span className="block text-sm text-muted">{t("adjust.reasonShown", { reason: pending.reason })}</span>
          </span>
          {pending.requestedBy === session?.user.id && (
            <Button size="sm" variant="secondary" disabled={withdraw.busy}
              onClick={() => void withdraw.run(() => cancelAdjustment(clinic!.organizationId, pending.id, newIdempotencyKey()))}>
              {t("adjust.withdraw")}
            </Button>
          )}
        </div>
      )}
      {withdraw.error && <Alert>{t(withdraw.error)}</Alert>}
      {decided.length > 0 && (
        <ul className="flex flex-col gap-1 text-sm" aria-label={t("adjust.history")}>
          {decided.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-2" data-testid="adjustment-decided">
              <Badge tone={STATUS_TONE[a.status]}>{t(`adjust.status.${a.status}`)}</Badge>
              <span>{describe(t, money, a, invoice)}</span>
              <span className="text-muted">
                {a.status === "cancelled" ? t("adjust.withdrawnBy", { name: a.requestedByName ?? "?" })
                  : t("adjust.decidedBy", { name: a.decidedByName ?? "?", date: dateTime.format(new Date(a.decidedAt!)) })}
                {a.decisionNote && ` · « ${a.decisionNote} »`}
              </span>
            </li>
          ))}
        </ul>
      )}
      {asking ? (
        <RequestForm invoice={invoice} kind={asking.kind} receipt={receipts.find((r) => r.id === asking.receiptId)}
          onDone={() => { setAsking(null); onDone(); }} onCancel={() => setAsking(null)} onConflict={onConflict} />
      ) : actions.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {actions.map((a) => (
            <Button key={`${a.kind}-${a.receiptId ?? ""}`} size="sm" variant={a.kind === "refund" ? "secondary" : "danger"}
              onClick={() => setAsking({ kind: a.kind, receiptId: a.receiptId })}>
              {a.receiptId ? t(a.label, { number: receipts.find((r) => r.id === a.receiptId)!.receiptNumber }) : t(a.label)}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}


function RequestForm({ invoice, kind, receipt, onDone, onCancel, onConflict }: {
  invoice: Invoice; kind: AdjustmentKind; receipt?: { id: string; receiptNumber: string };
  onDone: () => void; onCancel: () => void; onConflict: () => void;
}) {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const money = useMoney();
  const refundable = invoice.paidMinor - invoice.refundedMinor;
  const [reason, setReason] = useState("");
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<PaymentMethod>("cash");
  const [provider, setProvider] = useState<MobileProvider | "">("");
  const [reference, setReference] = useState("");
  const [requestKey] = useState(newIdempotencyKey);
  const { busy, error, setError, run } = useAction(onDone, onConflict);
  const title: TranslationKey = kind === "void" ? "adjust.titleVoid" : kind === "refund" ? "adjust.titleRefund" : "adjust.titleReversal";

  function submit(event: FormEvent) {
    event.preventDefault();
    let amountMinor: number | null = null;
    if (kind === "refund") {
      amountMinor = parseAmount(amount, invoice.currency);
      if (amountMinor === null || amountMinor <= 0) return setError("error.INVALID_AMOUNT");
      if (amountMinor > refundable) return setError("error.REFUND_TOO_HIGH");
      if (method === "mobile_money" && !provider) return setError("error.PROVIDER_REQUIRED");
    }
    if (reason.trim().length < 3) return setError("error.INVALID_REASON");
    void run(() => requestAdjustment(clinic!.organizationId, invoice, {
      kind, amountMinor, reason, method: kind === "refund" ? method : null,
      provider: kind === "refund" && method === "mobile_money" ? (provider || null) : null,
      reference: kind === "refund" ? reference : null, receiptId: receipt?.id ?? null,
    }, requestKey));
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-3 rounded-lg bg-canvas p-4" aria-label={t(title)}>
      <h3 className="font-bold">{t(title)}</h3>
      <p className="text-sm text-muted">
        {kind === "void" && t("adjust.introVoid")}
        {kind === "refund" && t("adjust.introRefund", { amount: money(refundable, invoice.currency) })}
        {kind === "reversal" && receipt && t("adjust.introReversal", { number: receipt.receiptNumber })}
      </p>
      {error && <Alert>{t(error)}</Alert>}
      {kind === "refund" && (
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField label={t("visitBilling.amount", { currency: invoice.currency })} inputMode="decimal" value={amount}
            onChange={(e) => setAmount(e.target.value)} />
          <SelectField label={t("adjust.refundMethod")} value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
            {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{t(`paymentMethod.${m}`)}</option>)}
          </SelectField>
          {method === "mobile_money" && (
            <SelectField label={t("visitBilling.provider")} value={provider} onChange={(e) => setProvider(e.target.value as MobileProvider)}>
              <option value="">{t("visitBilling.choose")}</option>
              {MOBILE_PROVIDERS.map((p) => <option key={p} value={p}>{t(`provider.${p}`)}</option>)}
            </SelectField>
          )}
          {method !== "cash" && (
            <TextField label={t("visitBilling.referenceOptional")} value={reference} maxLength={60} autoComplete="off"
              onChange={(e) => setReference(e.target.value)} />
          )}
        </div>
      )}
      <TextField label={t("adjust.reason")} hint={t("adjust.reasonHint")} value={reason} maxLength={REASON_MAX}
        onChange={(e) => setReason(e.target.value)} />
      <p className="text-sm text-muted">{t("adjust.secondPerson")}</p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" onClick={onCancel}>{t("common.cancel")}</Button>
        <Button type="submit" disabled={busy}>{t("adjust.ask")}</Button>
      </div>
    </form>
  );
}

const CREDIT_TONE: Record<CreditState, "success" | "warning" | "brand" | "neutral"> = {
  credited: "success", refund_due: "warning", refund_asked: "brand", refunded: "neutral",
};

/** TD-103: tests cancelled after the bill was issued. The unpaid part is taken off at once; what was paid is given
 * back only through a refund request that a second person approves. */
export function CancelledTests({ invoice, onDone, onConflict }: { invoice: Invoice; onDone: () => void; onConflict: () => void }) {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const money = useMoney();
  const [asking, setAsking] = useState<string | null>(null);
  if (invoice.credits.length === 0) return null;
  const pending = invoice.adjustments.some((a) => a.status === "pending");
  const canAsk = !!clinic?.permissions.has("billing.adjustment.request");
  const asked = invoice.credits.find((c) => c.id === asking);

  return (
    <section className="flex flex-col gap-2" aria-label={t("credit.title")} data-testid="cancelled-tests">
      <h3 className="font-bold">{t("credit.title")}</h3>
      <ul className="flex flex-col gap-2 text-[15px]">
        {invoice.credits.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center gap-2" data-testid="cancelled-test">
            <Badge tone={CREDIT_TONE[c.state]}>{t(`credit.state.${c.state}`)}</Badge>
            <span className="font-semibold">{c.description}</span>
            <span className="text-muted">
              {c.creditedMinor > 0 && t("credit.takenOff", { amount: money(c.creditedMinor, invoice.currency) })}
              {c.creditedMinor > 0 && c.refundDueMinor > 0 && " · "}
              {c.refundDueMinor > 0 && t("credit.toGiveBack", { amount: money(c.refundDueMinor, invoice.currency) })}
            </span>
            {c.state === "refund_due" && canAsk && !pending && !asking && (
              <Button size="sm" variant="secondary" onClick={() => setAsking(c.id)}>{t("credit.askRefund")}</Button>
            )}
          </li>
        ))}
      </ul>
      {asked && (
        <CreditRefundForm invoice={invoice} credit={asked} onDone={() => { setAsking(null); onDone(); }}
          onCancel={() => setAsking(null)} onConflict={onConflict} />
      )}
    </section>
  );
}

function CreditRefundForm({ invoice, credit, onDone, onCancel, onConflict }: {
  invoice: Invoice; credit: InvoiceCredit; onDone: () => void; onCancel: () => void; onConflict: () => void;
}) {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const money = useMoney();
  const [method, setMethod] = useState<PaymentMethod>("cash");
  const [provider, setProvider] = useState<MobileProvider | "">("");
  const [reference, setReference] = useState("");
  const [requestKey] = useState(newIdempotencyKey);
  const { busy, error, setError, run } = useAction(onDone, onConflict);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (method === "mobile_money" && !provider) return setError("error.PROVIDER_REQUIRED");
    void run(() => requestCreditRefund(clinic!.organizationId, credit.id, {
      method, provider: method === "mobile_money" ? (provider || null) : null, reference: method === "cash" ? null : reference,
    }, requestKey));
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-3 rounded-lg bg-canvas p-4" aria-label={t("credit.askRefund")}>
      <h3 className="font-bold">{t("credit.askRefund")}</h3>
      <p className="text-sm text-muted">
        {t("credit.refundIntro", { amount: money(credit.refundDueMinor, invoice.currency), test: credit.description })}
      </p>
      {error && <Alert>{t(error)}</Alert>}
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField label={t("adjust.refundMethod")} value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod)}>
          {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{t(`paymentMethod.${m}`)}</option>)}
        </SelectField>
        {method === "mobile_money" && (
          <SelectField label={t("visitBilling.provider")} value={provider} onChange={(e) => setProvider(e.target.value as MobileProvider)}>
            <option value="">{t("visitBilling.choose")}</option>
            {MOBILE_PROVIDERS.map((p) => <option key={p} value={p}>{t(`provider.${p}`)}</option>)}
          </SelectField>
        )}
        {method !== "cash" && (
          <TextField label={t("visitBilling.referenceOptional")} value={reference} maxLength={60} autoComplete="off"
            onChange={(e) => setReference(e.target.value)} />
        )}
      </div>
      <p className="text-sm text-muted">{t("adjust.secondPerson")}</p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" onClick={onCancel}>{t("common.cancel")}</Button>
        <Button type="submit" disabled={busy}>{t("adjust.ask")}</Button>
      </div>
    </form>
  );
}
