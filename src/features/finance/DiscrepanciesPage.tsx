import { PageHeader } from "@/components/ui/PageHeader";
import { useEffect, useState, type FormEvent } from "react";
import { Navigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { useMoney } from "@/features/billing/format";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { canOverseeCash, cashDiscrepancies, type Discrepancies } from "./cash-api";
import { SessionTable } from "./CashSessionsPage";
import { FinanceTabs } from "./FinanceTabs";
import { usePeriod } from "./helpers";
import { PeriodForm } from "./Period";
import { useWhen } from "./helpers";

/** 07.08: shortfalls and surpluses per cashier, registers left open, cash taken outside a register. */
export function DiscrepanciesPage() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const allowed = canOverseeCash(clinic?.permissions);
  const period = usePeriod(allowed ? organizationId : undefined);
  const money = useMoney();
  const when = useWhen();
  const [data, setData] = useState<Discrepancies | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);

  async function load(event?: FormEvent) {
    event?.preventDefault();
    if (!organizationId) return;
    setBusy(true);
    setError(null);
    try {
      setData(await cashDiscrepancies(organizationId, period.siteId || null, period.from, period.to));
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!organizationId || !allowed) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the first report loads once; state is set after the request
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- later reports load on "Show"
  }, [organizationId, allowed]);

  if (clinic && !allowed) return <Navigate to="/finance" replace />;
  const m = (v: number) => (v ? money(v, data?.currency) : "—");
  const sum = (k: "shortMinor" | "overMinor") => (data?.cashiers ?? []).reduce((a, c) => a + c[k], 0);

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t("nav.finance")}><FinanceTabs /></PageHeader>
      <p className="text-muted">{t("cash.discrepanciesIntro")}</p>
      <PeriodForm period={period} busy={busy} onSubmit={(e) => void load(e)} />
      {error && <Alert>{t(error)}</Alert>}
      {data && (
        <>
          <section className="flex flex-col gap-2" aria-label={t("cash.perCashier")}>
            <h2 className="font-bold">{t("cash.perCashier")}</h2>
            {data.cashiers.length === 0 ? <p className="text-muted">{t("cash.noSessions")}</p> : (
              <div className="overflow-x-auto rounded-card border-2 border-ink bg-surface">
                <table className="w-full text-left text-[15px]" data-testid="cash-cashiers">
                  <thead>
                    <tr className="border-b border-line text-sm text-muted">
                      <th className="px-4 py-2 font-semibold">{t("cash.cashier")}</th>
                      <th className="px-4 py-2 text-right font-semibold">{t("cash.closedCount")}</th>
                      <th className="px-4 py-2 text-right font-semibold">{t("cash.withDifference")}</th>
                      <th className="px-4 py-2 text-right font-semibold">{t("cash.totalShort")}</th>
                      <th className="px-4 py-2 text-right font-semibold">{t("cash.totalOver")}</th>
                      <th className="px-4 py-2 text-right font-semibold">{t("cash.toCheck")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.cashiers.map((c) => (
                      <tr key={c.cashierName} className="border-b border-line-soft">
                        <th scope="row" className="px-4 py-2 font-semibold">{c.cashierName}</th>
                        <td className="px-4 py-2 text-right tabular-nums">{c.sessions}</td>
                        <td className="px-4 py-2 text-right tabular-nums">{c.withDifference || "—"}</td>
                        <td className="px-4 py-2 text-right tabular-nums text-danger">{m(c.shortMinor)}</td>
                        <td className="px-4 py-2 text-right tabular-nums">{m(c.overMinor)}</td>
                        <td className="px-4 py-2 text-right tabular-nums">{c.toCheck || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="font-bold">
                      <th scope="row" className="px-4 py-2">{t("labRevenue.total")}</th>
                      <td colSpan={2} />
                      <td className="px-4 py-2 text-right tabular-nums text-danger">{m(sum("shortMinor"))}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{m(sum("overMinor"))}</td>
                      <td />
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </section>
          <section className="flex flex-col gap-2" aria-label={t("cash.differencesTitle")}>
            <h2 className="font-bold">{t("cash.differencesTitle")}</h2>
            {data.differences.length === 0 ? <p className="text-muted">{t("cash.noDifferences")}</p>
              : <SessionTable sessions={data.differences} />}
          </section>
          {data.leftOpen.length > 0 && (
            <section className="flex flex-col gap-2" aria-label={t("cash.leftOpenTitle")}>
              <h2 className="font-bold">{t("cash.leftOpenTitle")}</h2>
              <SessionTable sessions={data.leftOpen} />
            </section>
          )}
          <section className="flex flex-col gap-2" aria-label={t("cash.outsideTitle")}>
            <h2 className="font-bold">{t("cash.outsideTitle")}</h2>
            <p className="text-sm text-muted">{t("cash.outsideIntro")}</p>
            {data.outside.length === 0 ? <p className="text-muted">{t("cash.noOutside")}</p> : (
              <ul className="flex flex-col gap-1" data-testid="cash-outside">
                {data.outside.map((o) => (
                  <li key={o.id}>
                    <span className="font-mono text-sm">{o.receiptNumber}</span> · {when(o.receivedAt, o.timezone)}
                    {" · "}{o.receivedByName ?? "—"} · <span className="font-semibold">{money(o.cashMinor, data.currency)}</span>
                    {o.reversed && <> {" "}<Badge tone="neutral">{t("cash.reversed")}</Badge></>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
