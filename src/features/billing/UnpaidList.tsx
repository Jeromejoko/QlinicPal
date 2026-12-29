import { buttonClass } from "@/components/ui/styles";
import { useCallback, useRef, useState } from "react";
import { Link } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { patientName } from "@/features/patients/format";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { billPath, listUnpaidInvoices, UNPAID_LIMIT, type UnpaidInvoice } from "./billing-api";
import { useMoney } from "./format";
import { useRefresh } from "@/lib/use-refresh";

/** UAT-13: the list is read again every 5 seconds and when the tab comes back. */
const REFRESH_MS = 5_000;

const DAY_MS = 86_400_000;

/** 04.09 + UAT-12: every bill still owed at the sites the person works at, oldest first: issued invoices with a balance
 * and open visit bills ("Bill open", not issued yet), the same bills the queue's Pay tag counts. */
export function UnpaidList({ organizationId }: { organizationId: string }) {
  const { t, locale } = useI18n();
  const billingReady = useI18nArea("billing");
  const money = useMoney();
  const [rows, setRows] = useState<UnpaidInvoice[] | null>(null);
  const [loadedAt, setLoadedAt] = useState(0);
  const [error, setError] = useState<TranslationKey | null>(null);

  const latest = useRef(0);
  const read = useCallback(() => {
    const request = ++latest.current;
    listUnpaidInvoices(organizationId).then((list) => {
      if (request !== latest.current) return;
      setRows(list);
      setLoadedAt(Date.now());
      setError(null);
    }, (caught: unknown) => { if (request === latest.current) setError(errorMessageKey(caught)); });
  }, [organizationId]);
  useRefresh(read, REFRESH_MS);

  if (error) return <Alert>{t(error)}</Alert>;
  if (!rows) return <p className="text-muted">{t("common.loading")}</p>;
  const shown = rows.slice(0, UNPAID_LIMIT);
  const total = shown.reduce((sum, r) => sum + r.dueMinor, 0);
  const severalSites = new Set(shown.map((r) => r.facilityId)).size > 1;
  const dateFormat = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "medium", timeZone: "UTC" });

  return (
    <Card className="flex flex-col gap-3 p-5">
      <div>
        <h2 className="text-xl font-bold">{t("unpaid.title")}</h2>
        <p className="text-muted">{t("unpaid.intro")}</p>
      </div>
      {shown.length === 0 ? (
        <p className="text-muted">{t("unpaid.empty")}</p>
      ) : (
        <>
          <p className="text-[15px]" data-testid="unpaid-summary">
            {t("unpaid.summary", { count: shown.length, due: money(total, shown[0]!.currency) })}
          </p>
          {rows.length > UNPAID_LIMIT && <Alert tone="info">{t("unpaid.more", { count: UNPAID_LIMIT })}</Alert>}
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] text-left">
              <thead>
                <tr className="text-[13px] text-muted">
                  <th className="py-2 pr-3 font-semibold">{t("unpaid.colVisit")}</th>
                  <th className="py-2 pr-3 font-semibold">{t("patients.colName")}</th>
                  <th className="py-2 pr-3 font-semibold">{t("unpaid.colInvoice")}</th>
                  {severalSites && <th className="py-2 pr-3 font-semibold">{t("checkin.site")}</th>}
                  <th className="py-2 pr-3 text-right font-semibold">{t("desk.colDue")}</th>
                  <th className="py-2" />
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => {
                  const days = Math.max(0, Math.floor((loadedAt - new Date(r.issuedAt).getTime()) / DAY_MS));
                  return (
                    <tr key={r.invoiceId} className="border-t border-line-soft" data-testid="unpaid-invoice">
                      <td className="py-2.5 pr-3 text-sm">
                        {r.ticketDate ? dateFormat.format(new Date(`${r.ticketDate}T00:00:00Z`)) : dateFormat.format(new Date(r.issuedAt))}
                        <span className="block text-muted">
                          {r.billOpen ? (days === 0 ? t("unpaid.openedToday") : t("unpaid.openedDaysAgo", { days }))
                            : days === 0 ? t("unpaid.today") : t("unpaid.daysAgo", { days })}
                        </span>
                      </td>
                      <td className="py-2.5 pr-3">
                        {r.patient ? (<>
                          <Link to={`/finance/invoices/patients/${r.patient.id}`} className="font-semibold hover:underline">{patientName(r.patient)}</Link>
                          <span className="block font-mono text-[13px] text-muted">{r.patient.patientNumber}</span>
                        </>) : (<>
                          <span className="font-semibold">{t("counter.sale")}</span>
                          {r.buyerName && <span className="block text-[13px] text-muted">{r.buyerName}</span>}
                        </>)}
                      </td>
                      <td className="py-2.5 pr-3">
                        {billingReady && r.billFor.length > 0 && (
                          <span className="block" data-testid="unpaid-for">{r.billFor.map((k) => t(`unpaid.for.${k}`)).join(", ")}</span>
                        )}
                        {r.billOpen
                          ? <span className="block" data-testid="unpaid-bill-open"><Badge tone="warning">{t("unpaid.billOpen")}</Badge></span>
                          : <span className="font-mono text-sm">{r.invoiceNumber}</span>}
                        {r.status === "partially_paid" && <span className="block"><Badge tone="brand">{t("invoiceStatus.partially_paid")}</Badge></span>}
                        {r.gateOutcome === "pay_later" && billingReady && (
                          <span className="block text-[13px] text-muted" data-testid="unpaid-pay-later">
                            <Badge tone="warning">{t("unpaid.payLater")}</Badge>
                            {r.gateReason && !r.unpaidReason && <> {t("gateInfo.reason", { reason: r.gateReason })}</>}
                          </span>
                        )}
                        {r.payerKind && billingReady && r.gateOutcome !== "pay_later" && (
                          <span className="block text-[13px] text-muted" data-testid="unpaid-payer">
                            <Badge tone="brand">{t("payTag.invoiced")}</Badge>{" "}
                            {t("billLater.payerLine", { payer: r.payerName ?? t(`billLater.payer.${r.payerKind}`) })}
                            {r.dueOn && <> · {t("billLater.dueLine", { date: dateFormat.format(new Date(`${r.dueOn}T00:00:00Z`)) })}</>}
                          </span>
                        )}
                        {billingReady && (r.unpaidReason || r.approvedBy) && (
                          <span className="block text-[13px] text-muted" data-testid="unpaid-approved">
                            {[r.unpaidReason && t("gateInfo.reason", { reason: r.unpaidReason === "other" && r.unpaidNote ? r.unpaidNote : t(`checkIn.reason.${r.unpaidReason}`) }),
                              r.approvedBy && t("unpaid.approvedBy", { name: r.approvedBy })].filter(Boolean).join(" · ")}
                          </span>
                        )}
                      </td>
                      {severalSites && <td className="py-2.5 pr-3 text-sm">{r.facilityName}</td>}
                      <td className="py-2.5 pr-3 text-right font-semibold tabular-nums">{money(r.dueMinor, r.currency)}</td>
                      <td className="py-2.5 text-right">
                        <Link to={billPath(r)}
                          className={buttonClass("secondary", "sm")}
                          aria-label={`${t("unpaid.collect")} ${r.invoiceNumber ?? (r.patient ? patientName(r.patient) : t("unpaid.billOpen"))}`}>
                          {t("unpaid.collect")}
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Card>
  );
}
