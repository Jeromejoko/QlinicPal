import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { patientName } from "@/features/patients/format";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { billPath, getReceipt, type Receipt } from "./billing-api";
import { useMoney } from "./format";
import { ReceiptShare } from "./ReceiptShare";
import { AreaTexts } from "@/components/AreaTexts";

/** 04.12: a payment receipt, printable on A4 or a narrow receipt printer (the app menu is hidden when printing). */
export function ReceiptPage() {
  return <AreaTexts areas="queue"><Receipt /></AreaTexts>;
}

function Receipt() {
  const { receiptId = "" } = useParams();
  const { t, locale } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const money = useMoney();
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [sharing, setSharing] = useState(false);
  // The WhatsApp button's texts live in the "messages" language area.
  const shareTextReady = useI18nArea("messages");

  useEffect(() => {
    if (!organizationId) return;
    getReceipt(organizationId, receiptId).then(setReceipt, (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, receiptId]);

  if (error) return <Alert>{t(error)}</Alert>;
  if (!receipt) return <p className="text-muted">{t("common.loading")}</p>;
  const dateTime = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB",
    { dateStyle: "long", timeStyle: "short", timeZone: receipt.site.timezone });
  const first = receipt.invoices[0];
  const balance = receipt.invoices.reduce((sum, i) => sum + i.dueMinor, 0);
  const cur = receipt.currency;
  // 04.12: a reversed receipt is not sent; sending needs receipt.print (rule 4).
  const canShare = shareTextReady && !receipt.reversedAt && !!clinic?.permissions.has("receipt.print");

  return (
    <div className="flex max-w-xl flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        {first ? (
          <Link to={billPath({ ...first, invoiceId: first.id })} className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:underline">← {t("receipt.back")}</Link>
        ) : <span />}
        <div className="flex flex-wrap gap-2">
          {canShare && !sharing && (
            <Button variant="secondary" onClick={() => setSharing(true)}>{t("receiptShare.button")}</Button>
          )}
          <Button onClick={() => window.print()}>{t("receipt.print")}</Button>
        </div>
      </div>
      {canShare && sharing && organizationId && (
        <ReceiptShare organizationId={organizationId} receipt={receipt} onClose={() => setSharing(false)} />
      )}
      <article className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-6 text-[15px] print:max-w-[80mm] print:border-0 print:p-0 print:text-[12px]"
        data-testid="receipt">
        <header className="text-center">
          <p className="text-xl font-bold print:text-base">{receipt.clinic.name}</p>
          <p>{receipt.site.name}</p>
          {receipt.site.address && <p className="text-muted print:text-ink">{receipt.site.address}</p>}
          {receipt.site.phone && <p className="text-muted print:text-ink">{t("receipt.phone", { phone: receipt.site.phone })}</p>}
        </header>
        {receipt.reversedAt && (
          <p className="rounded-lg border-2 border-danger px-3 py-2 text-center font-bold uppercase text-danger" data-testid="receipt-reversed">
            {t("receipt.reversedOn", { date: dateTime.format(new Date(receipt.reversedAt)) })}
          </p>
        )}
        <div className="border-y border-dashed border-line-strong py-3 text-center">
          <h1 className="text-lg font-bold uppercase tracking-wide">{t("receipt.title")}</h1>
          <p className="font-mono font-semibold" data-testid="receipt-number">{receipt.receiptNumber}</p>
          <p>{dateTime.format(new Date(receipt.receivedAt))}</p>
          {receipt.ticket && <p className="font-mono" data-testid="receipt-ticket">{t("receipt.ticket", { ticket: receipt.ticket })}</p>}
        </div>
        {receipt.waiver && (
          <div className="rounded-lg border-2 border-ink px-3 py-2 text-center" data-testid="receipt-waived">
            <p className="font-bold uppercase">{t("receipt.waived")}</p>
            <p>{t("receipt.waivedReason", { reason: receipt.waiver.reason })}</p>
            {receipt.waiver.approvedBy && <p>{t("receipt.waivedBy", { name: receipt.waiver.approvedBy })}</p>}
          </div>
        )}
        {receipt.patient ? (
          <p>
            {t("receipt.patient")} <span className="font-semibold">{patientName(receipt.patient)}</span>{" "}
            <span className="font-mono">({receipt.patient.patientNumber})</span>
          </p>
        ) : (
          <p data-testid="receipt-counter">
            <span className="font-semibold">{t("counter.receiptLine")}</span>
            {receipt.buyerName && <> · {t("counter.buyerShown", { name: receipt.buyerName })}</>}
          </p>
        )}
        {receipt.invoices.map((invoice) => (
          <section key={invoice.id} className="flex flex-col gap-1">
            <p className="font-semibold">{t("receipt.invoice", { number: invoice.invoiceNumber ?? "" })}</p>
            <table className="w-full">
              <tbody>
                {invoice.items.map((item) => (
                  <tr key={item.id}>
                    <td className="py-0.5 pr-2">{item.quantity > 1 ? `${item.quantity} × ` : ""}{item.description}</td>
                    <td className="py-0.5 text-right tabular-nums">{money(item.lineTotalMinor, cur)}</td>
                  </tr>
                ))}
                <tr className="border-t border-line-soft font-semibold">
                  <td className="py-0.5 pr-2">{t("visitBilling.total")}</td>
                  <td className="py-0.5 text-right tabular-nums">{money(invoice.totalMinor, cur)}</td>
                </tr>
              </tbody>
            </table>
          </section>
        ))}
        <section className="flex flex-col gap-1 border-t border-dashed border-line-strong pt-3">
          <p className="font-semibold">{t("receipt.received")}</p>
          <table className="w-full">
            <tbody>
              {receipt.parts.map((part, index) => (
                <tr key={index} data-testid="receipt-part">
                  <td className="py-0.5 pr-2">
                    {t(`paymentMethod.${part.method}`)}
                    {part.provider && ` · ${t(`provider.${part.provider}`)}`}
                    {part.reference && <span className="block font-mono text-[13px] text-muted print:text-ink">{t("receipt.reference", { reference: part.reference })}</span>}
                  </td>
                  <td className="py-0.5 text-right align-top tabular-nums">{money(part.amountMinor, cur)}</td>
                </tr>
              ))}
              <tr className="border-t border-line-soft text-base font-bold">
                <td className="py-1 pr-2">{t("receipt.totalReceived")}</td>
                <td className="py-1 text-right tabular-nums" data-testid="receipt-total">{money(receipt.totalMinor, cur)}</td>
              </tr>
              <tr>
                <td className="py-0.5 pr-2">{t("receipt.balance")}</td>
                <td className="py-0.5 text-right tabular-nums" data-testid="receipt-balance">{money(balance, cur)}</td>
              </tr>
            </tbody>
          </table>
        </section>
        <footer className="border-t border-dashed border-line-strong pt-3 text-center text-[13px] text-muted print:text-ink">
          {receipt.receivedBy && <p>{t("receipt.cashier", { name: receipt.receivedBy })}</p>}
          <p>{t("receipt.thanks")}</p>
        </footer>
      </article>
    </div>
  );
}
