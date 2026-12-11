import { useCallback, useEffect, useState } from "react";
import { Link, Navigate, useParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { canViewBilling, getCounterBill, type CounterBill } from "./billing-api";
import { COUNTER_TONE, useMoney } from "./format";
import { InvoiceCard } from "./VisitBillingPage";

// Counter bills are issued at once: no discount form, so the threshold is never used here.
const NO_THRESHOLD = { percent: 0, fixedMinor: null };

/** 11.01 part 2: a pharmacy counter sale at the cashier: take the payment, reprint the receipt, ask to cancel or refund. */
export function CounterBillPage() {
  const { invoiceId = "" } = useParams();
  const { t, locale } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const permissions = clinic?.permissions;
  const money = useMoney();
  const [data, setData] = useState<CounterBill | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [notice, setNotice] = useState<TranslationKey | null>(null);

  const refresh = useCallback(async () => {
    if (!organizationId) return;
    try {
      setData(await getCounterBill(organizationId, invoiceId));
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
  }, [organizationId, invoiceId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    void refresh();
  }, [refresh]);

  if (clinic && !canViewBilling(permissions)) return <Navigate to="/settings/services" replace />;
  const dateTime = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "medium", timeStyle: "short",
    timeZone: data?.timezone ?? "Africa/Douala" });

  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <Link to="/finance/invoices?view=counter" className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:underline">
        ← {t("counter.back")}
      </Link>
      {error && <Alert>{t(error)}</Alert>}
      {notice && <Alert tone="info">{t(notice)}</Alert>}
      {!data && !error && <p className="text-muted">{t("common.loading")}</p>}
      {data && (
        <>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="text-[26px] font-bold">{t("counter.sale")}</h1>
              <p className="text-muted">
                {data.invoice.buyerName ? t("counter.buyerShown", { name: data.invoice.buyerName }) : t("counter.noBuyer")}
                {" · "}{data.facilityName}
              </p>
            </div>
            <Badge tone={COUNTER_TONE[data.state]}>{t(`counter.state.${data.state}`)}</Badge>
          </div>
          {data.state === "paid" && <Alert tone="info">{t("counter.goToPharmacy")}</Alert>}
          <InvoiceCard invoice={data.invoice} services={[]} busy={false} canEdit={false}
            canPay={!!permissions?.has("payment.record")} dateTime={dateTime} threshold={NO_THRESHOLD}
            receipts={data.receipts.map((r) => ({ ...r, invoiceIds: [data.invoice.id] }))}
            onChanged={() => { setNotice(null); void refresh(); }}
            onAdd={async () => {}} onRemove={async () => {}} onIssue={() => {}}
            onConflict={() => { setNotice("visitBilling.conflict"); void refresh(); }} />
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
                      <span className="font-semibold tabular-nums">{money(r.totalMinor, data.invoice.currency)}</span>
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
