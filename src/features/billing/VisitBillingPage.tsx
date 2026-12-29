import { PageHeader } from "@/components/ui/PageHeader";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { SelectField, TextField } from "@/components/ui/Field";
import { patientName } from "@/features/patients/format";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import type { CurrencyCode } from "@/lib/money";
import { newIdempotencyKey } from "@/lib/supabase";
import { AdjustmentPanel, CancelledTests, DiscountForm } from "./Adjustments";
import { amountInput, parseAmount } from "./amount";
import {
  addInvoiceItem, canViewBilling, getVisitBilling, issueInvoice, MOBILE_PROVIDERS, PAYMENT_METHODS, recordPayment,
  removeInvoiceItem, startInvoice,
  type GateDecision, type Invoice, type MobileProvider, type PaymentMethod, type VisitBilling,
} from "./billing-api";
import { BADGE_TONE, gateBadge } from "@/features/board/stages";
import { listServices, type Service } from "./services-api";
import { INVOICE_TONE, STATE_TONE, useMoney } from "./format";

const MAX_PARTS = 4;

/** 04.03-04.08: one visit's invoices: build and issue them, take payment, reprint receipts. */
export function VisitBillingPage() {
  const { visitId = "" } = useParams();
  const { t, locale } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const permissions = clinic?.permissions;
  const money = useMoney();
  const [data, setData] = useState<VisitBilling | null>(null);
  const [services, setServices] = useState<Service[]>([]);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [notice, setNotice] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    if (!organizationId) return;
    try {
      setData(await getVisitBilling(organizationId, visitId));
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
  }, [organizationId, visitId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    void refresh();
  }, [refresh]);

  const canCreate = !!permissions?.has("invoice.create");
  useEffect(() => {
    if (!organizationId || !canCreate) return;
    listServices(organizationId).then(setServices, () => setServices([]));
  }, [organizationId, canCreate]);

  if (clinic && !canViewBilling(permissions)) return <Navigate to="/settings/services" replace />;

  /** Runs one change; a conflict reloads the visit and explains why. */
  async function act(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (caught) {
      const key = errorMessageKey(caught);
      if (key === "error.CONFLICT") setNotice("visitBilling.conflict");
      else setError(key);
    }
    await refresh();
    setBusy(false);
  }

  const timeZone = data?.visit.timezone ?? "Africa/Douala";
  const dateTime = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "medium", timeStyle: "short", timeZone });
  const draft = data?.invoices.find((i) => i.status === "draft");
  const canStart = canCreate && !!data && !draft && data.visit.status !== "cancelled";

  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <Link to="/finance/invoices" className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:underline">← {t("visitBilling.back")}</Link>
      {error && <Alert>{t(error)}</Alert>}
      {notice && <Alert tone="info">{t(notice)}</Alert>}
      {!data && !error && <p className="text-muted">{t("common.loading")}</p>}
      {data && (
        <>
          <PageHeader title={patientName(data.patient)}
            badges={(
              <>
                {data.visit.priority === "urgent" && <Badge tone="danger">{t("queue.urgent")}</Badge>}
                <Badge tone={STATE_TONE[data.billingState]}>{t(`billingState.${data.billingState}`)}</Badge>
              </>
            )}
            action={(
              <Link to={`/finance/invoices/patients/${data.patient.id}`} className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:underline">
                {t("history.link")}
              </Link>
            )}>
            <p className="w-full text-muted">
              <span className="font-mono">{data.patient.patientNumber}</span>
              {" · "}{t("visitBilling.ticket", { number: data.visit.ticketNumber })}
              {" · "}{data.visit.facilityName}
              {" · "}{new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "long", timeZone: "UTC" })
                .format(new Date(`${data.visit.ticketDate}T00:00:00Z`))}
            </p>
          </PageHeader>
          {data.visit.status === "cancelled" && <Alert tone="info">{t("visitBilling.cancelled")}</Alert>}
          {data.paymentRequired && <Alert tone="info">{t("visitBilling.payFirst")}</Alert>}
          {data.otherDueMinor > 0 && (
            <Alert tone="info">
              <span data-testid="other-due">{t("visitBilling.otherDue", { amount: money(data.otherDueMinor, data.currency) })}</span>{" "}
              <Link to={`/finance/invoices/patients/${data.patient.id}`} className="font-semibold underline">{t("history.link")}</Link>
            </Alert>
          )}

          {data.decisions.length > 0 && <GateDecisions decisions={data.decisions} dateTime={dateTime} />}

          {data.invoices.length === 0 && <p className="text-muted">{t("visitBilling.noInvoice")}</p>}
          {data.invoices.map((invoice) => (
            <InvoiceCard key={invoice.id} invoice={invoice} services={services} busy={busy}
              canEdit={canCreate} canPay={!!permissions?.has("payment.record")} dateTime={dateTime}
              threshold={data.discountThreshold} receipts={data.receipts.filter((r) => r.invoiceIds.includes(invoice.id))}
              onChanged={() => { setNotice(null); void refresh(); }}
              onAdd={(serviceId, quantity) => act(() => addInvoiceItem(organizationId!, invoice, serviceId, quantity, newIdempotencyKey()))}
              onRemove={(itemId) => act(() => removeInvoiceItem(organizationId!, invoice, itemId, newIdempotencyKey()))}
              onIssue={() => {
                if (window.confirm(t("visitBilling.confirmIssue", { total: money(invoice.totalMinor, invoice.currency) }))) {
                  void act(() => issueInvoice(organizationId!, invoice, newIdempotencyKey()));
                }
              }}
              onConflict={() => { setNotice("visitBilling.conflict"); void refresh(); }} />
          ))}
          {canStart && (
            <div>
              <Button variant={data.invoices.length ? "secondary" : "primary"} disabled={busy}
                onClick={() => void act(() => startInvoice(organizationId!, visitId, newIdempotencyKey()))}>
                {t(data.invoices.length ? "visitBilling.anotherInvoice" : "visitBilling.startInvoice")}
              </Button>
            </div>
          )}

          {data.receipts.length > 0 && (
            <Card className="flex flex-col gap-2 p-5">
              <h2 className="text-lg font-bold">{t("visitBilling.receipts")}</h2>
              <ul className="flex flex-col">
                {data.receipts.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft py-2 first:border-t-0">
                    <span>
                      <span className="font-mono font-semibold">{r.receiptNumber}</span>
                      <span className="ml-2 text-sm text-muted">{dateTime.format(new Date(r.receivedAt))}</span>
                      {r.reversed && <span className="ml-2"><Badge tone="danger">{t("receipt.reversed")}</Badge></span>}
                    </span>
                    <span className="flex items-center gap-3">
                      <span className="font-semibold tabular-nums">{money(r.totalMinor, data.currency)}</span>
                      <Link to={`/finance/invoices/receipts/${r.id}`} className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:underline">
                        {t("visitBilling.viewReceipt")}
                      </Link>
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </>
      )}
    </div>
  );
}

export function InvoiceCard({ invoice, services, busy, canEdit, canPay, dateTime, threshold, receipts, onChanged, onAdd, onRemove, onIssue,
  onConflict }: {
  invoice: Invoice; services: Service[]; busy: boolean; canEdit: boolean; canPay: boolean; dateTime: Intl.DateTimeFormat;
  threshold: VisitBilling["discountThreshold"]; receipts: VisitBilling["receipts"]; onChanged: () => void;
  onAdd: (serviceId: string, quantity: number) => Promise<void>; onRemove: (itemId: string) => Promise<void>;
  onIssue: () => void; onConflict: () => void;
}) {
  const { t } = useI18n();
  const money = useMoney();
  const isDraft = invoice.status === "draft";
  const pending = invoice.adjustments.some((a) => a.status === "pending");
  const editable = isDraft && canEdit && !pending;

  return (
    <Card className="flex flex-col gap-4 p-5" data-testid="invoice">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-bold">
          {invoice.invoiceNumber ? <span className="font-mono">{invoice.invoiceNumber}</span> : t("visitBilling.draftTitle")}
        </h2>
        <span className="flex items-center gap-2 text-sm text-muted">
          {invoice.issuedAt && dateTime.format(new Date(invoice.issuedAt))}
          <Badge tone={INVOICE_TONE[invoice.status]}>{t(`invoiceStatus.${invoice.status}`)}</Badge>
        </span>
      </div>
      {invoice.items.length === 0 ? (
        <p className="text-muted">{t("visitBilling.noLines")}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[480px] text-left">
            <thead>
              <tr className="text-[13px] text-muted">
                <th className="py-1.5 pr-3 font-semibold">{t("visitBilling.colService")}</th>
                <th className="py-1.5 pr-3 text-right font-semibold">{t("visitBilling.colPrice")}</th>
                <th className="py-1.5 pr-3 text-right font-semibold">{t("visitBilling.colQuantity")}</th>
                <th className="py-1.5 pr-3 text-right font-semibold">{t("visitBilling.colTotal")}</th>
                {editable && <th className="py-1.5" />}
              </tr>
            </thead>
            <tbody>
              {invoice.items.map((item) => (
                <tr key={item.id} className="border-t border-line-soft" data-testid="invoice-line">
                  <td className="py-2 pr-3">{item.description}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">{money(item.unitPriceMinor, invoice.currency)}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">{item.quantity}</td>
                  <td className="py-2 pr-3 text-right font-semibold tabular-nums">{money(item.lineTotalMinor, invoice.currency)}</td>
                  {editable && (
                    <td className="py-2 text-right">
                      <Button size="sm" variant="secondary" disabled={busy} onClick={() => void onRemove(item.id)}
                        aria-label={`${t("common.remove")} ${item.description}`}>
                        {t("common.remove")}
                      </Button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {invoice.status === "void" && (
        <Alert tone="info">{t("adjust.voided", { reason: invoice.voidReason ?? "" })}</Alert>
      )}
      <dl className="ml-auto grid grid-cols-[auto_auto] gap-x-6 gap-y-1 text-right">
        {(invoice.discountMinor > 0 || invoice.creditedMinor > 0) && (
          <>
            <dt className="text-muted">{t("discount.subtotal")}</dt>
            <dd className="tabular-nums">{money(invoice.subtotalMinor, invoice.currency)}</dd>
          </>
        )}
        {invoice.discountMinor > 0 && (
          <>
            <dt className="text-muted">{t("discount.line", { reason: invoice.discountReason ?? "" })}</dt>
            <dd className="tabular-nums" data-testid="invoice-discount">− {money(invoice.discountMinor, invoice.currency)}</dd>
          </>
        )}
        {invoice.creditedMinor > 0 && (
          <>
            <dt className="text-muted">{t("credit.line")}</dt>
            <dd className="tabular-nums" data-testid="invoice-credited">− {money(invoice.creditedMinor, invoice.currency)}</dd>
          </>
        )}
        <dt className="text-muted">{t("visitBilling.total")}</dt>
        <dd className="font-bold tabular-nums" data-testid="invoice-total">{money(invoice.totalMinor, invoice.currency)}</dd>
        {!isDraft && (
          <>
            <dt className="text-muted">{t("visitBilling.paid")}</dt>
            <dd className="tabular-nums">{money(invoice.paidMinor, invoice.currency)}</dd>
            <dt className="text-muted">{t("visitBilling.due")}</dt>
            <dd className="font-bold tabular-nums" data-testid="invoice-due">{money(invoice.dueMinor, invoice.currency)}</dd>
            {invoice.refundedMinor > 0 && (
              <>
                <dt className="text-muted">{t("adjust.refunded")}</dt>
                <dd className="tabular-nums" data-testid="invoice-refunded">{money(invoice.refundedMinor, invoice.currency)}</dd>
              </>
            )}
          </>
        )}
      </dl>
      {isDraft && canEdit && (
        <AdjustmentPanel invoice={invoice} receipts={[]} onDone={onChanged} onConflict={onConflict} />
      )}
      {editable && (
        <>
          <AddLineForm services={services} busy={busy} onAdd={onAdd} />
          <DiscountForm invoice={invoice} threshold={threshold} onDone={onChanged} onConflict={onConflict} />
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line-soft pt-4">
            <p className="text-sm text-muted">{t("visitBilling.issueHint")}</p>
            <Button disabled={busy || invoice.items.length === 0} onClick={onIssue}>{t("visitBilling.issue")}</Button>
          </div>
        </>
      )}
      {!isDraft && <CancelledTests invoice={invoice} onDone={onChanged} onConflict={onConflict} />}
      {!isDraft && <AdjustmentPanel invoice={invoice} receipts={receipts} onDone={onChanged} onConflict={onConflict} />}
      {canPay && !isDraft && invoice.status !== "void" && invoice.dueMinor > 0 && !pending && (
        <PaymentForm key={invoice.rowVersion} invoice={invoice} onConflict={onConflict} />
      )}
    </Card>
  );
}

function AddLineForm({ services, busy, onAdd }: {
  services: Service[]; busy: boolean; onAdd: (serviceId: string, quantity: number) => Promise<void>;
}) {
  const { t } = useI18n();
  const money = useMoney();
  const [serviceId, setServiceId] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [error, setError] = useState<TranslationKey | null>(null);
  const priced = services.filter((s) => s.amountMinor !== null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const qty = Number(quantity);
    if (!serviceId) return setError("visitBilling.chooseService");
    if (!Number.isInteger(qty) || qty < 1 || qty > 100) return setError("error.INVALID_QUANTITY");
    setError(null);
    await onAdd(serviceId, qty);
    setServiceId("");
    setQuantity("1");
  }

  if (priced.length === 0) {
    return <Alert tone="info">{t("visitBilling.noServices")} <Link to="/settings/services" className="font-semibold underline">{t("services.title")}</Link></Alert>;
  }
  return (
    <form onSubmit={(e) => void submit(e)} noValidate className="flex flex-col gap-3 rounded-lg bg-canvas p-4">
      {error && <Alert>{t(error)}</Alert>}
      <div className="grid gap-3 sm:grid-cols-[1fr_7rem_auto] sm:items-end">
        <SelectField label={t("visitBilling.service")} value={serviceId} onChange={(e) => setServiceId(e.target.value)}>
          <option value="">{t("visitBilling.choose")}</option>
          {priced.map((s) => (
            <option key={s.id} value={s.id}>{s.name} · {money(s.amountMinor!, s.currency)}</option>
          ))}
        </SelectField>
        <TextField label={t("visitBilling.quantity")} type="number" inputMode="numeric" min={1} max={100} value={quantity}
          onChange={(e) => setQuantity(e.target.value)} />
        <Button type="submit" variant="secondary" disabled={busy}>{t("visitBilling.addLine")}</Button>
      </div>
    </form>
  );
}

interface PartDraft { method: PaymentMethod; amount: string; provider: MobileProvider | ""; reference: string }

function PaymentForm({ invoice, onConflict }: { invoice: Invoice; onConflict: () => void }) {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const navigate = useNavigate();
  const money = useMoney();
  const currency: CurrencyCode = invoice.currency;
  const [parts, setParts] = useState<PartDraft[]>([{ method: "cash", amount: amountInput(invoice.dueMinor, invoice.currency), provider: "", reference: "" }]);
  const [handed, setHanded] = useState("");
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestKey, setRequestKey] = useState(newIdempotencyKey);

  const amounts = parts.map((p) => parseAmount(p.amount, currency));
  const total = amounts.reduce<number>((sum, a) => sum + (a ?? 0), 0);
  const cash = parts.reduce((sum, p, i) => sum + (p.method === "cash" ? amounts[i] ?? 0 : 0), 0);
  const handedMinor = handed.trim() ? parseAmount(handed, currency) : null;
  const left = invoice.dueMinor - total;

  const update = (index: number, change: Partial<PartDraft>) => {
    setParts((current) => current.map((p, i) => (i === index ? { ...p, ...change } : p)));
    setRequestKey(newIdempotencyKey());
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (amounts.some((a) => a === null || a <= 0)) return setError("error.INVALID_AMOUNT");
    if (total > invoice.dueMinor) return setError("error.AMOUNT_TOO_HIGH");
    if (parts.some((p) => p.method === "mobile_money" && !p.provider)) return setError("error.PROVIDER_REQUIRED");
    if (parts.some((p) => (p.method === "mobile_money" || p.method === "bank_transfer") && !p.reference.trim())) {
      return setError("error.REFERENCE_REQUIRED");
    }
    if (handedMinor !== null && handedMinor < cash) return setError("visitBilling.handedTooLow");
    setBusy(true);
    setError(null);
    try {
      const result = await recordPayment(clinic!.organizationId, invoice, parts.map((p, i) => ({
        method: p.method, amountMinor: amounts[i]!, provider: p.method === "mobile_money" ? (p.provider || null) : null,
        reference: p.method === "cash" ? "" : p.reference,
      })), requestKey);
      navigate(`/finance/invoices/receipts/${result.receiptId}`);
    } catch (caught) {
      const key = errorMessageKey(caught);
      setBusy(false);
      if (key === "error.CONFLICT") onConflict();
      else setError(key);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} noValidate className="flex flex-col gap-4 border-t border-line-soft pt-4" aria-label={t("visitBilling.takePayment")}>
      <h3 className="text-base font-bold">{t("visitBilling.takePayment")}</h3>
      {error && <Alert>{t(error)}</Alert>}
      {parts.map((part, index) => (
        <fieldset key={index} className="grid gap-3 rounded-lg bg-canvas p-3 sm:grid-cols-4 sm:items-end" data-testid="payment-part">
          <legend className="sr-only">{t("visitBilling.part", { number: index + 1 })}</legend>
          <SelectField label={t("visitBilling.method")} value={part.method}
            onChange={(e) => update(index, { method: e.target.value as PaymentMethod })}>
            {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{t(`paymentMethod.${m}`)}</option>)}
          </SelectField>
          <TextField label={t("visitBilling.amount", { currency })} inputMode="decimal" value={part.amount}
            onChange={(e) => update(index, { amount: e.target.value })} />
          {part.method === "mobile_money" && (
            <SelectField label={t("visitBilling.provider")} value={part.provider}
              onChange={(e) => update(index, { provider: e.target.value as MobileProvider })}>
              <option value="">{t("visitBilling.choose")}</option>
              {MOBILE_PROVIDERS.map((p) => <option key={p} value={p}>{t(`provider.${p}`)}</option>)}
            </SelectField>
          )}
          {part.method !== "cash" && (
            <TextField label={t(part.method === "card" ? "visitBilling.referenceOptional" : "visitBilling.reference")}
              value={part.reference} maxLength={100} autoComplete="off"
              onChange={(e) => update(index, { reference: e.target.value })} />
          )}
          {parts.length > 1 && (
            <div className={part.method === "cash" ? "sm:col-span-2 sm:justify-self-end" : ""}>
              <Button size="sm" variant="secondary"
                onClick={() => { setParts((c) => c.filter((_, i) => i !== index)); setRequestKey(newIdempotencyKey()); }}>
                {t("visitBilling.removePart")}
              </Button>
            </div>
          )}
        </fieldset>
      ))}
      {parts.length < MAX_PARTS && (
        <div>
          <Button size="sm" variant="secondary" onClick={() => {
            setParts((c) => [...c, { method: "mobile_money", amount: amountInput(Math.max(left, 0), currency), provider: "", reference: "" }]);
            setRequestKey(newIdempotencyKey());
          }}>
            {t("visitBilling.addPart")}
          </Button>
        </div>
      )}
      {cash > 0 && (
        <div className="grid gap-3 sm:grid-cols-2 sm:items-end">
          <TextField label={t("visitBilling.handed", { currency })} hint={t("visitBilling.handedHint")} inputMode="decimal"
            value={handed} onChange={(e) => setHanded(e.target.value)} />
          {handedMinor !== null && handedMinor >= cash && (
            <p className="text-lg font-bold" data-testid="change-due">{t("visitBilling.change", { amount: money(handedMinor - cash, currency) })}</p>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[15px]" data-testid="payment-summary">
          {t("visitBilling.paying", { amount: money(total, currency) })}
          {left > 0 && <span className="text-muted"> · {t("visitBilling.leftAfter", { amount: money(left, currency) })}</span>}
          {left < 0 && <span className="font-semibold text-danger"> · {t("error.AMOUNT_TOO_HIGH")}</span>}
        </p>
        <Button type="submit" disabled={busy}>{busy ? t("common.loading") : t("visitBilling.record")}</Button>
      </div>
    </form>
  );
}

/** 03.08d: how the visit, and each lab request, passed the payment gate: the outcome, the reason, who pays, who decided
 *  and when. Read-only: the decisions are append-only on the server. */
function GateDecisions({ decisions, dateTime }: { decisions: GateDecision[]; dateTime: Intl.DateTimeFormat }) {
  const { t } = useI18n();
  const billingReady = useI18nArea("billing");
  return (
    <Card className="flex flex-col gap-2 p-5" data-testid="gate-decisions">
      <h2 className="text-lg font-bold">{t("gateInfo.title")}</h2>
      <ul className="flex flex-col gap-3">
        {decisions.map((d) => {
          const badge = gateBadge(d.outcome, null, d.prepaid);
          const said = d.outcome === "covered" && d.prepaid ? "prepaid" : d.outcome;
          const date = dateTime.format(new Date(d.decidedAt));
          return (
            <li key={d.id} className="flex flex-col gap-0.5" data-testid="gate-decision">
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-semibold">
                  {d.labOrderId ? t("gateInfo.lab", { number: d.labOrderNumber ?? "" }) : t("gateInfo.visit")}
                </span>
                {badge && badge !== "free_requested"
                  ? <Badge tone={BADGE_TONE[badge]}>{t(`gateInfo.outcome.${said}`)}</Badge>
                  : <span className="text-sm text-muted">{t(`gateInfo.outcome.${d.outcome}`)}</span>}
              </span>
              {billingReady && d.payerKind && d.outcome === "invoiced" && (
                <span className="text-sm">{t("billLater.payerLine", { payer: d.payerName ?? t(`billLater.payer.${d.payerKind}`) })}</span>
              )}
              {d.reason && <span className="text-sm" data-testid="gate-reason">{t("gateInfo.reason", { reason: d.reasonCode && d.reasonCode !== "other" && billingReady ? t(`checkIn.reason.${d.reasonCode}`) : d.reason })}</span>}
              <span className="text-[13px] text-muted">
                {d.decidedByName ? t("gateInfo.by", { name: d.decidedByName, date }) : t("gateInfo.at", { date })}
                {d.requestedByName && d.requestedByName !== d.decidedByName && <> · {t("gateInfo.asked", { name: d.requestedByName })}</>}
              </span>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
