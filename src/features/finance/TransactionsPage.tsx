import { PageHeader } from "@/components/ui/PageHeader";
import { useEffect, useState, type FormEvent } from "react";
import { Navigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { useMoney } from "@/features/billing/format";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { METHOD_ACCOUNTS, transactionRegister, type Register } from "./expenses-api";
import { FinanceTabs } from "./FinanceTabs";
import { usePeriod, useWhen } from "./helpers";
import { PeriodForm } from "./Period";

/** 07.01: every money movement of a period, with totals in and out per method. */
export function TransactionsPage() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const allowed = clinic?.permissions.has("finance.reports.read") ?? false;
  const period = usePeriod(allowed ? organizationId : undefined);
  const money = useMoney();
  const when = useWhen();
  const [data, setData] = useState<Register | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);

  async function load(event?: FormEvent) {
    event?.preventDefault();
    if (!organizationId) return;
    setBusy(true);
    setError(null);
    try {
      setData(await transactionRegister(organizationId, period.siteId || null, period.from, period.to));
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!organizationId || !allowed) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the first register loads once; state is set after the request
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- later registers load on "Show"
  }, [organizationId, allowed]);

  if (clinic && !allowed) return <Navigate to="/finance" replace />;
  const m = (v: number) => money(v, data?.currency);
  const total = (account: keyof Register["totals"], side: "debitMinor" | "creditMinor") => data?.totals[account]?.[side] ?? 0;
  const methods = METHOD_ACCOUNTS.filter((a) => data?.totals[a]);
  const summary: [TranslationKey, number][] = [
    ["journal.received", total("patient_revenue", "creditMinor")],
    ["journal.reversed", total("patient_revenue", "debitMinor")],
    ["journal.refunded", total("patient_refunds", "debitMinor")],
    ["journal.spent", total("expenses", "debitMinor")],
  ];

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t("nav.finance")}><FinanceTabs /></PageHeader>
      <p className="text-muted">{t("journal.intro")}</p>
      <PeriodForm period={period} busy={busy} onSubmit={(e) => void load(e)} />
      {error && <Alert>{t(error)}</Alert>}
      {data && (
        <>
          <dl className="grid gap-3 sm:grid-cols-4" data-testid="journal-summary">
            {summary.map(([label, value]) => (
              <div key={label} className="rounded-card border-2 border-ink bg-surface p-4">
                <dt className="text-sm text-muted">{t(label)}</dt>
                <dd className="text-xl font-semibold">{m(value)}</dd>
              </div>
            ))}
          </dl>
          {methods.length > 0 && (
            <div className="overflow-x-auto rounded-card border-2 border-ink bg-surface">
              <table className="w-full text-left text-[15px]" data-testid="journal-methods">
                <thead>
                  <tr className="border-b border-line text-sm text-muted">
                    <th className="px-4 py-2 font-semibold">{t("journal.method")}</th>
                    <th className="px-4 py-2 text-right font-semibold">{t("journal.in")}</th>
                    <th className="px-4 py-2 text-right font-semibold">{t("journal.out")}</th>
                    <th className="px-4 py-2 text-right font-semibold">{t("journal.net")}</th>
                  </tr>
                </thead>
                <tbody>
                  {methods.map((a) => (
                    <tr key={a} className="border-b border-line-soft">
                      <th scope="row" className="px-4 py-2 font-semibold">{t(`paymentMethod.${a}`)}</th>
                      <td className="px-4 py-2 text-right tabular-nums">{m(total(a, "debitMinor"))}</td>
                      <td className="px-4 py-2 text-right tabular-nums">{m(total(a, "creditMinor"))}</td>
                      <td className="px-4 py-2 text-right font-semibold tabular-nums">{m(total(a, "debitMinor") - total(a, "creditMinor"))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {data.entries.length === 0 ? <p className="rounded-lg border border-dashed border-line p-4 text-muted">{t("journal.none")}</p> : (
            <div className="overflow-x-auto rounded-card border-2 border-ink bg-surface">
              <table className="w-full text-left text-[15px]" data-testid="journal-entries">
                <thead>
                  <tr className="border-b border-line text-sm text-muted">
                    <th className="px-4 py-2 font-semibold">{t("journal.date")}</th>
                    <th className="px-4 py-2 font-semibold">{t("journal.type")}</th>
                    <th className="px-4 py-2 font-semibold">{t("journal.reference")}</th>
                    <th className="px-4 py-2 font-semibold">{t("journal.method")}</th>
                    <th className="px-4 py-2 text-right font-semibold">{t("journal.in")}</th>
                    <th className="px-4 py-2 text-right font-semibold">{t("journal.out")}</th>
                    <th className="px-4 py-2 font-semibold">{t("journal.by")}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.entries.map((e) => {
                    const lines = e.lines.filter((l) => (METHOD_ACCOUNTS as string[]).includes(l.account));
                    const into = lines.reduce((a, l) => a + l.debitMinor, 0);
                    const out = lines.reduce((a, l) => a + l.creditMinor, 0);
                    const category = e.lines.find((l) => l.categoryName)?.categoryName;
                    return (
                      <tr key={e.id} className="border-b border-line-soft">
                        <td className="px-4 py-2 whitespace-nowrap">{when(e.occurredAt, e.timezone)}</td>
                        <td className="px-4 py-2">{t(`journal.kind.${e.kind}`)}{category && <span className="block text-sm text-muted">{category}</span>}</td>
                        <td className="px-4 py-2 font-mono text-sm">{e.reference ?? "—"}</td>
                        <td className="px-4 py-2">{[...new Set(lines.map((l) => t(`paymentMethod.${l.account}` as TranslationKey)))].join(", ")}</td>
                        <td className="px-4 py-2 text-right tabular-nums text-success">{into ? m(into) : ""}</td>
                        <td className="px-4 py-2 text-right tabular-nums text-danger">{out ? m(out) : ""}</td>
                        <td className="px-4 py-2 text-sm">{e.byName ?? "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {data.count > data.entries.length && <p className="text-sm text-muted">{t("journal.truncated", { n: data.entries.length, total: data.count })}</p>}
        </>
      )}
    </div>
  );
}
