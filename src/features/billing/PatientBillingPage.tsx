import { useEffect, useState } from "react";
import { Link, Navigate, useParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { patientName } from "@/features/patients/format";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { billPath, canViewBilling, getPatientBilling, type PatientBilling } from "./billing-api";
import { INVOICE_TONE, useMoney } from "./format";

/** 04.13: a patient's invoices and receipts, and what is still owed. Opening it is recorded like opening the record. */
export function PatientBillingPage() {
  const { patientId = "" } = useParams();
  const { t } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const allowed = canViewBilling(clinic?.permissions);
  const [data, setData] = useState<PatientBilling | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);

  useEffect(() => {
    if (!organizationId || !allowed) return;
    getPatientBilling(organizationId, patientId).then(setData, (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, allowed, patientId]);

  if (clinic && !allowed) return <Navigate to="/settings/services" replace />;

  return (
    <div className="flex max-w-5xl flex-col gap-6">
      <Link to="/finance/invoices" className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:underline">← {t("visitBilling.back")}</Link>
      {error && <Alert>{t(error)}</Alert>}
      {!data && !error && <p className="text-muted">{t("common.loading")}</p>}
      {data && (
        <>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-sm font-semibold text-muted">{t("history.title")}</p>
              <h1 className="text-[26px] font-bold">{patientName(data.patient)}</h1>
              <p className="font-mono text-muted">{data.patient.patientNumber}</p>
            </div>
            {clinic?.permissions.has("patient.read") && (
              <Link to={`/patients/${data.patient.id}`} className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:underline">
                {t("history.openRecord")}
              </Link>
            )}
          </div>
          <PatientBillingSummary data={data} />
        </>
      )}
    </div>
  );
}

/** What the patient owes, their invoices and their receipts; shared by this page and the patient file's Billing tab. */
export function PatientBillingSummary({ data }: { data: PatientBilling }) {
  const { t, locale } = useI18n();
  const money = useMoney();
  const fmt = locale === "fr" ? "fr-CM" : "en-GB";
  const day = new Intl.DateTimeFormat(fmt, { dateStyle: "medium", timeZone: "UTC" });
  const at = (iso: string, timeZone: string) =>
    new Intl.DateTimeFormat(fmt, { dateStyle: "medium", timeStyle: "short", timeZone }).format(new Date(iso));
  const severalSites = new Set([...data.invoices, ...data.receipts].map((x) => x.facilityName)).size > 1;
  return (
    <>
      <Card className="flex flex-wrap items-center justify-between gap-3 p-5">
        <span className="text-[15px]">{t("history.owed")}</span>
        <span className={`text-2xl font-bold tabular-nums ${data.dueMinor > 0 ? "text-danger" : ""}`} data-testid="history-due">
          {money(data.dueMinor, data.currency)}
        </span>
      </Card>

      <Card className="flex flex-col gap-3 p-5">
        <h2 className="text-lg font-bold">{t("history.invoices", { count: data.invoices.length })}</h2>
        {data.invoices.length === 0 ? (
          <p className="text-muted">{t("history.noInvoices")}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] text-left">
              <thead>
                <tr className="text-[13px] text-muted">
                  <th className="py-2 pr-3 font-semibold">{t("unpaid.colVisit")}</th>
                  <th className="py-2 pr-3 font-semibold">{t("unpaid.colInvoice")}</th>
                  {severalSites && <th className="py-2 pr-3 font-semibold">{t("checkin.site")}</th>}
                  <th className="py-2 pr-3 font-semibold">{t("desk.colState")}</th>
                  <th className="py-2 pr-3 text-right font-semibold">{t("visitBilling.total")}</th>
                  <th className="py-2 pr-3 text-right font-semibold">{t("visitBilling.due")}</th>
                  <th className="py-2" />
                </tr>
              </thead>
              <tbody>
                {data.invoices.map((i) => (
                  <tr key={i.id} className="border-t border-line-soft" data-testid="history-invoice">
                    <td className="py-2.5 pr-3 text-sm">{day.format(new Date(`${i.ticketDate}T00:00:00Z`))}</td>
                    <td className="py-2.5 pr-3">
                      <span className="font-mono text-sm">{i.invoiceNumber ?? t("visitBilling.draftTitle")}</span>
                      <span className="block text-[13px] text-muted">
                        {t("history.lines", { count: i.itemCount })}
                        {i.refundedMinor > 0 && ` · ${t("history.refunded", { amount: money(i.refundedMinor, data.currency) })}`}
                      </span>
                    </td>
                    {severalSites && <td className="py-2.5 pr-3 text-sm">{i.facilityName}</td>}
                    <td className="py-2.5 pr-3"><Badge tone={INVOICE_TONE[i.status]}>{t(`invoiceStatus.${i.status}`)}</Badge></td>
                    <td className="py-2.5 pr-3 text-right tabular-nums">{money(i.totalMinor, data.currency)}</td>
                    <td className="py-2.5 pr-3 text-right font-semibold tabular-nums">
                      {i.status === "draft" || i.status === "void" ? "—" : money(i.dueMinor, data.currency)}
                    </td>
                    <td className="py-2.5 text-right">
                      <Link to={billPath({ ...i, invoiceId: i.id })} className="text-sm font-semibold text-brand hover:underline"
                        aria-label={`${t("history.openVisit")} ${i.invoiceNumber ?? ""}`.trim()}>
                        {t("history.openVisit")}
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card className="flex flex-col gap-3 p-5">
        <h2 className="text-lg font-bold">{t("history.receipts", { count: data.receipts.length })}</h2>
        {data.receipts.length === 0 ? (
          <p className="text-muted">{t("history.noReceipts")}</p>
        ) : (
          <ul className="flex flex-col">
            {data.receipts.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft py-2.5 first:border-t-0"
                data-testid="history-receipt">
                <span>
                  <span className="font-mono font-semibold">{r.receiptNumber}</span>
                  {r.reversed && <span className="ml-2"><Badge tone="danger">{t("receipt.reversed")}</Badge></span>}
                  <span className="ml-2 text-sm text-muted">
                    {at(r.receivedAt, r.timezone)}
                    {severalSites && ` · ${r.facilityName}`}
                    {" · "}{r.methods.map((m) => t(`paymentMethod.${m}`)).join(", ")}
                  </span>
                </span>
                <span className="flex items-center gap-3">
                  <span className="font-semibold tabular-nums">{money(r.totalMinor, data.currency)}</span>
                  <Link to={`/finance/invoices/receipts/${r.id}`} className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:underline"
                    aria-label={`${t("visitBilling.viewReceipt")} ${r.receiptNumber}`}>
                    {t("visitBilling.viewReceipt")}
                  </Link>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}

/** UX restructure PR 7: the patient file's Billing tab. Opening it is recorded like the billing page. */
export function PatientBillingPanel({ organizationId, patientId, onOpened }: { organizationId: string; patientId: string;
  onOpened?: () => void }) {
  const { t } = useI18n();
  const [data, setData] = useState<PatientBilling | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  useEffect(() => {
    let live = true;
    getPatientBilling(organizationId, patientId).then((r) => { if (live) { setData(r); onOpened?.(); } },
      (caught: unknown) => live && setError(errorMessageKey(caught)));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onOpened only refreshes the access list
  }, [organizationId, patientId]);
  return (
    <div className="flex flex-col gap-4" data-testid="patient-billing">
      {error && <Alert>{t(error)}</Alert>}
      {!data && !error && <p className="text-muted">{t("common.loading")}</p>}
      {data && <PatientBillingSummary data={data} />}
    </div>
  );
}
