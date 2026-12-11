import { buttonClass } from "@/components/ui/styles";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { listCounterBills, type CounterBillRow } from "./billing-api";
import { COUNTER_TONE, useMoney } from "./format";

const REFRESH_MS = 20_000;

/** 11.01 part 2: the cashier's counter sales at one site: today's and every one still unpaid, oldest first. */
export function CounterBillsList({ organizationId, siteId }: { organizationId: string; siteId: string }) {
  const { t, locale } = useI18n();
  const money = useMoney();
  const [rows, setRows] = useState<CounterBillRow[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);

  const refresh = useCallback(async () => {
    try {
      setRows(await listCounterBills(organizationId, siteId));
      setError(null);
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
  }, [organizationId, siteId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  if (error) return <Alert>{t(error)}</Alert>;
  if (!rows) return <p className="text-muted">{t("common.loading")}</p>;
  const toPay = rows.filter((r) => r.state === "to_pay");
  const due = toPay.reduce((sum, r) => sum + r.dueMinor, 0);

  return (
    <Card className="flex flex-col gap-3 p-5">
      <div>
        <h2 className="text-xl font-bold">{t("counter.cashierTitle")}</h2>
        <p className="text-muted">{t("counter.cashierIntro")}</p>
      </div>
      {rows.length === 0 ? (
        <p className="text-muted">{t("counter.cashierEmpty")}</p>
      ) : (
        <>
          <p className="text-[15px]" data-testid="counter-summary">
            {t("counter.cashierSummary", { count: toPay.length, due: money(due, rows[0]!.currency) })}
          </p>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left">
              <thead>
                <tr className="text-[13px] text-muted">
                  <th className="py-2 pr-3 font-semibold">{t("unpaid.colInvoice")}</th>
                  <th className="py-2 pr-3 font-semibold">{t("counter.buyer")}</th>
                  <th className="py-2 pr-3 font-semibold">{t("desk.colState")}</th>
                  <th className="py-2 pr-3 text-right font-semibold">{t("visitBilling.total")}</th>
                  <th className="py-2 pr-3 text-right font-semibold">{t("desk.colDue")}</th>
                  <th className="py-2" />
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const when = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "medium", timeStyle: "short",
                    timeZone: r.timezone });
                  return (
                    <tr key={r.invoiceId} className="border-t border-line-soft" data-testid="counter-bill">
                      <td className="py-2.5 pr-3">
                        <span className="font-mono text-sm font-semibold">{r.invoiceNumber}</span>
                        <span className="block text-[13px] text-muted">{when.format(new Date(r.issuedAt))}</span>
                      </td>
                      <td className="py-2.5 pr-3">
                        {r.buyerName ?? <span className="text-muted">{t("counter.noBuyer")}</span>}
                        <span className="block text-[13px] text-muted">{t("counter.itemCount", { count: r.items })}</span>
                      </td>
                      <td className="py-2.5 pr-3"><Badge tone={COUNTER_TONE[r.state]}>{t(`counter.state.${r.state}`)}</Badge></td>
                      <td className="py-2.5 pr-3 text-right tabular-nums">{money(r.totalMinor, r.currency)}</td>
                      <td className="py-2.5 pr-3 text-right font-semibold tabular-nums">{r.dueMinor > 0 ? money(r.dueMinor, r.currency) : "—"}</td>
                      <td className="py-2.5 text-right">
                        <Link to={`/finance/invoices/counter/${r.invoiceId}`} className={buttonClass("secondary", "sm")}
                          aria-label={`${t("desk.open")} ${r.invoiceNumber}`}>
                          {t("desk.open")}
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
