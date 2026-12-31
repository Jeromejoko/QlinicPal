import { PageHeader } from "@/components/ui/PageHeader";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Navigate, useSearchParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { SelectField } from "@/components/ui/Field";
import { useMoney } from "@/features/billing/format";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import type { CurrencyCode } from "@/lib/money";
import { METHOD_ACCOUNTS } from "./expenses-api";
import { FinanceTabs } from "./FinanceTabs";
import { usePeriod, useWhen } from "./helpers";
import {
  accountsPayable, accountsReceivable, cashFlow, EXPORT_KINDS, exportFinance, financeStatement, PAYABLE_BUCKETS, RECEIVABLE_BUCKETS,
  toCsv, type CashFlow, type ExportKind, type Payables, type Receivables, type Statement,
} from "./payables-api";
import { PeriodForm } from "./Period";

type View = "receivables" | "payables" | "statement" | "cashflow";
const VIEWS: View[] = ["receivables", "payables", "statement", "cashflow"];
type Data = { receivables?: Receivables; payables?: Payables; statement?: Statement; cashflow?: CashFlow };

/** 07.09, 07.10, 07.12, 07.13: who owes the clinic, whom it owes, the statement and the cash flow. 07.14: CSV export. */
export function ReportsPage() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const canRead = clinic?.permissions.has("finance.reports.read") ?? false;
  const canExport = clinic?.permissions.has("data.export") ?? false;
  const period = usePeriod(canRead || canExport ? organizationId : undefined);
  const asked = useSearchParams()[0].get("view");
  const [view, setView] = useState<View>(() => VIEWS.find((v) => v === asked) ?? "receivables");
  const [data, setData] = useState<Data>({});
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const { from, to, siteId } = period;

  const load = useCallback(async (which: View, event?: FormEvent) => {
    event?.preventDefault();
    if (!organizationId) return;
    setBusy(true);
    setError(null);
    try {
      const site = siteId || null;
      const value = which === "receivables" ? await accountsReceivable(organizationId, site)
        : which === "payables" ? await accountsPayable(organizationId, site)
        : which === "statement" ? await financeStatement(organizationId, site, from, to)
        : await cashFlow(organizationId, site, from, to);
      setData((d) => ({ ...d, [which]: value }));
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }, [organizationId, siteId, from, to]);

  const liveSite = view === "receivables" || view === "payables" ? siteId : ""; // these two reload when the site changes
  useEffect(() => {
    if (!organizationId || !canRead) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- each report loads when it is chosen; state is set after the request
    void load(view);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new period loads on "Show"
  }, [organizationId, canRead, view, liveSite]);

  if (clinic && !canRead && !canExport) return <Navigate to="/finance" replace />;
  const currency = (clinic?.defaultCurrency ?? "XAF") as CurrencyCode;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t("nav.finance")}><FinanceTabs /></PageHeader>
      {canRead && (
        <>
          <div className="flex flex-wrap gap-2" role="group" aria-label={t("report.choose")}>
            {VIEWS.map((v) => (
              <Button key={v} size="sm" variant={v === view ? "primary" : "secondary"} aria-pressed={v === view}
                onClick={() => setView(v)}>{t(`report.view.${v}`)}</Button>
            ))}
          </div>
          <p className="text-muted">{t(`report.intro.${view}`)}</p>
          {(view === "statement" || view === "cashflow")
            ? <PeriodForm period={period} busy={busy} onSubmit={(e) => void load(view, e)} />
            : period.sites.length > 1 && (
              <div className="w-64">
                <SelectField label={t("checkin.site")} value={siteId} onChange={(e) => period.setSiteId(e.target.value)}>
                  <option value="">{t("labRevenue.allSites")}</option>
                  {period.sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </SelectField>
              </div>
            )}
          {error && <Alert>{t(error)}</Alert>}
          {view === "receivables" && data.receivables && <ReceivablesView data={data.receivables} />}
          {view === "payables" && data.payables && <PayablesView data={data.payables} />}
          {view === "statement" && data.statement && <StatementView data={data.statement} />}
          {view === "cashflow" && data.cashflow && <CashFlowView data={data.cashflow} />}
        </>
      )}
      {canExport && organizationId && <ExportCard organizationId={organizationId} period={period} currency={currency} showPeriod={!canRead
        || view === "receivables" || view === "payables"} />}
    </div>
  );
}

// Static class names so Tailwind keeps them: one row of tiles on a wide screen.
const COLUMNS: Record<number, string> = { 5: "lg:grid-cols-5", 6: "lg:grid-cols-6" };

function Tiles({ items, testId }: { items: [string, string][]; testId: string }) {
  return (
    <dl className={`grid gap-3 sm:grid-cols-3 ${COLUMNS[items.length] ?? ""}`} data-testid={testId}>
      {items.map(([label, value]) => (
        <div key={label} className="rounded-card border border-line bg-surface p-4">
          <dt className="text-sm text-muted">{label}</dt>
          <dd className="text-xl font-semibold">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Table({ head, children, testId, right = [] }: { head: string[]; children: ReactNode; testId: string; right?: number[] }) {
  return (
    <div className="overflow-x-auto rounded-card border border-line bg-surface">
      <table className="w-full text-left text-[15px]" data-testid={testId}>
        <thead>
          <tr className="border-b border-line text-sm text-muted">
            {head.map((h, i) => <th key={h} className={`px-4 py-2 font-semibold ${right.includes(i) ? "text-right" : ""}`}>{h}</th>)}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
const td = "px-4 py-2";
const num = "px-4 py-2 text-right tabular-nums";

function ReceivablesView({ data }: { data: Receivables }) {
  const { t } = useI18n();
  const money = useMoney();
  const when = useWhen();
  const m = (v: number) => money(v, data.currency);
  return (
    <>
      <Tiles testId="receivables-summary" items={[[t("report.totalOwed", { n: data.count }), m(data.totalMinor)],
        ...RECEIVABLE_BUCKETS.map((b): [string, string] => [t(`report.age.${b}`), m(data.buckets[b])])]} />
      {data.invoices.length === 0 ? <p className="rounded-lg border border-dashed border-line p-4 text-muted">{t("report.noneOwed")}</p> : (
        <Table testId="receivables" right={[4, 5, 6, 7]} head={[t("report.invoice"), t("report.patientNumber"), t("report.site"),
          t("report.issued"), t("report.total"), t("report.paid"), t("report.due"), t("report.days")]}>
          {data.invoices.map((i) => (
            <tr key={i.id} className="border-b border-line-soft">
              <th scope="row" className={`${td} font-mono text-sm font-normal`}>{i.invoiceNumber}</th>
              <td className={`${td} font-mono text-sm`}>{i.patientNumber ?? <span className="font-sans">{t("counter.sale")}</span>}</td>
              <td className={td}>{i.siteName}</td>
              <td className={`${td} whitespace-nowrap`}>{when(i.issuedAt, i.timezone)}</td>
              <td className={num}>{m(i.totalMinor)}</td>
              <td className={num}>{m(i.paidMinor)}</td>
              <td className={`${num} font-semibold`}>{m(i.dueMinor)}</td>
              <td className={num}>{i.days}</td>
            </tr>
          ))}
        </Table>
      )}
    </>
  );
}

function PayablesView({ data }: { data: Payables }) {
  const { t, locale } = useI18n();
  const money = useMoney();
  const m = (v: number) => money(v, data.currency);
  const day = (iso: string) => new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "medium", timeZone: "UTC" })
    .format(new Date(`${iso}T00:00:00Z`));
  return (
    <>
      <Tiles testId="payables-summary" items={[[t("report.totalToPay", { n: data.count }), m(data.totalMinor)],
        ...PAYABLE_BUCKETS.map((b): [string, string] => [t(`report.late.${b}`), m(data.buckets[b])])]} />
      {data.bills.length === 0 ? <p className="rounded-lg border border-dashed border-line p-4 text-muted">{t("report.noneToPay")}</p> : (
        <>
          <h2 className="font-bold">{t("report.perSupplier")}</h2>
          <Table testId="payables-suppliers" right={[1, 2, 3]} head={[t("supplier.supplier"), t("report.bills"), t("report.due"),
            t("report.overdue")]}>
            {data.suppliers.map((s) => (
              <tr key={s.supplierName} className="border-b border-line-soft">
                <th scope="row" className={`${td} font-semibold`}>{s.supplierName}</th>
                <td className={num}>{s.bills}</td>
                <td className={`${num} font-semibold`}>{m(s.dueMinor)}</td>
                <td className={num}>{s.overdueMinor ? m(s.overdueMinor) : "—"}</td>
              </tr>
            ))}
          </Table>
          <h2 className="font-bold">{t("report.billsToPay")}</h2>
          <Table testId="payables" right={[3, 4, 5, 6]} head={[t("report.bill"), t("supplier.supplier"), t("supplier.dueDate"),
            t("report.total"), t("report.paid"), t("report.due"), t("report.daysLate")]}>
            {data.bills.map((b) => (
              <tr key={b.id} className="border-b border-line-soft">
                <th scope="row" className={`${td} font-mono text-sm font-normal`}>{b.billNumber}</th>
                <td className={td}>{b.supplierName}{b.supplierReference && <span className="block text-sm text-muted">{b.supplierReference}</span>}</td>
                <td className={`${td} whitespace-nowrap`}>{day(b.dueDate)}</td>
                <td className={num}>{m(b.amountMinor)}</td>
                <td className={num}>{m(b.paidMinor)}</td>
                <td className={`${num} font-semibold`}>{m(b.dueMinor)}</td>
                <td className={num}>{b.lateDays || "—"}</td>
              </tr>
            ))}
          </Table>
        </>
      )}
    </>
  );
}

function StatementView({ data }: { data: Statement }) {
  const { t } = useI18n();
  const money = useMoney();
  const m = (v: number) => money(v, data.currency);
  const row = (label: string, value: string, strong = false, minus = false) => (
    <tr key={label} className={`border-b border-line-soft ${strong ? "font-semibold" : ""}`}>
      <th scope="row" className={`${td} ${strong ? "font-semibold" : "font-normal"} ${minus ? "pl-8" : ""}`}>{label}</th>
      <td className={num}>{value}</td>
    </tr>
  );
  return (
    <>
      <Tiles testId="statement-summary" items={[[t("report.netRevenue"), m(data.netRevenueMinor)], [t("report.expenses"), m(data.expensesMinor)],
        [t("report.result"), m(data.resultMinor)]]} />
      <div className="grid gap-5 lg:grid-cols-2">
        <Table testId="statement" right={[1]} head={[t("report.line"), t("report.amount")]}>
          {row(t("journal.received"), m(data.receivedMinor))}
          {row(t("journal.reversed"), `− ${m(data.reversedMinor)}`, false, true)}
          {row(t("journal.refunded"), `− ${m(data.refundedMinor)}`, false, true)}
          {row(t("report.netRevenue"), m(data.netRevenueMinor), true)}
          {data.expenses.map((e) => row(e.categoryName, `− ${m(e.amountMinor)}`, false, true))}
          {row(t("report.expenses"), `− ${m(data.expensesMinor)}`, true)}
          {row(t("report.result"), m(data.resultMinor), true)}
        </Table>
        <Card className="flex flex-col gap-3 p-5" role="region" aria-label={t("report.billedTitle")}>
          <h2 className="font-bold">{t("report.billedTitle")}</h2>
          <p className="text-sm text-muted">{t("report.billedHint")}</p>
          {data.billed.length === 0 ? <p className="text-muted">{t("report.nothingBilled")}</p> : (
            <dl className="flex flex-col divide-y divide-line-soft">
              {data.billed.map((b) => (
                <div key={b.category} className="flex justify-between gap-3 py-1.5">
                  <dt>{t(`services.category.${b.category}` as TranslationKey)}</dt>
                  <dd className="tabular-nums">{m(b.amountMinor)}</dd>
                </div>
              ))}
            </dl>
          )}
          <p className="text-sm">{t("report.discounts", { amount: m(data.discountsMinor) })}</p>
        </Card>
      </div>
    </>
  );
}

function CashFlowView({ data }: { data: CashFlow }) {
  const { t, locale } = useI18n();
  const money = useMoney();
  const m = (v: number) => money(v, data.currency);
  const label = (iso: string) => new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB",
    data.grain === "day" ? { dateStyle: "medium", timeZone: "UTC" } : { month: "long", year: "numeric", timeZone: "UTC" })
    .format(new Date(`${iso}T00:00:00Z`));
  const methods = METHOD_ACCOUNTS.filter((a) => data.rows.some((r) => r.methods[a]));
  const total = data.rows.reduce((a, r) => ({ in: a.in + r.inMinor, out: a.out + r.outMinor }), { in: 0, out: 0 });
  if (data.rows.length === 0) return <p className="rounded-lg border border-dashed border-line p-4 text-muted">{t("journal.none")}</p>;
  return (
    <>
      <Tiles testId="cashflow-summary" items={[[t("journal.in"), m(total.in)], [t("journal.out"), m(total.out)],
        [t("journal.net"), m(total.in - total.out)]]} />
      <p className="text-sm text-muted">{t(data.grain === "day" ? "report.perDay" : "report.perMonth")}</p>
      <Table testId="cashflow" right={[1, 2, 3, 4, ...methods.map((_, i) => 5 + i)]}
        head={[t("report.period"), t("journal.in"), t("journal.out"), t("journal.net"), t("report.running"),
          ...methods.map((a) => t(`paymentMethod.${a}`))]}>
        {data.rows.map((r) => (
          <tr key={r.period} className="border-b border-line-soft">
            <th scope="row" className={`${td} whitespace-nowrap font-normal`}>{label(r.period)}</th>
            <td className={num}>{m(r.inMinor)}</td>
            <td className={num}>{m(r.outMinor)}</td>
            <td className={`${num} font-semibold`}>{m(r.netMinor)}</td>
            <td className={num}>{m(r.runningMinor)}</td>
            {methods.map((a) => {
              const x = r.methods[a];
              return <td key={a} className={`${num} text-sm`}>{x ? `${m(x.inMinor - x.outMinor)}` : "—"}</td>;
            })}
          </tr>
        ))}
      </Table>
      {methods.length > 0 && <p className="text-sm text-muted">{t("report.methodNet")}</p>}
    </>
  );
}

function ExportCard({ organizationId, period, currency, showPeriod }: {
  organizationId: string; period: ReturnType<typeof usePeriod>; currency: CurrencyCode; showPeriod: boolean;
}) {
  const { t, locale } = useI18n();
  const [kind, setKind] = useState<ExportKind>("transactions");
  const [done, setDone] = useState<number | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);

  async function download(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const r = await exportFinance(organizationId, kind, period.siteId || null, period.from, period.to);
      const header = r.columns.map((c) => t(`export.col.${c}` as TranslationKey));
      // Codes become words in the reader's language; numbers and names stay as they are.
      const label = (column: string, v: unknown): unknown => {
        if (typeof v !== "string") return v;
        if (column === "type") return t(`journal.kind.${v}` as TranslationKey);
        if (column === "account") return t(`report.account.${v}` as TranslationKey);
        if (column === "method") return t(`paymentMethod.${v}` as TranslationKey);
        if (column === "status") return t(`supplier.status.${v}` as TranslationKey);
        return v;
      };
      const rows = r.rows.map((row) => row.map((v, i) => label(r.columns[i]!, v)));
      const csv = toCsv(header, rows, locale === "fr" ? ";" : ",");
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `qlinicpal-${kind}-${period.from}-${period.to}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setDone(r.rows.length);
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="flex flex-col gap-4 p-5" role="region" aria-label={t("export.title")}>
      <h2 className="text-lg font-bold">{t("export.title")}</h2>
      <p className="text-sm text-muted">{t("export.intro", { currency })}</p>
      {showPeriod && <PeriodForm period={period} busy={busy} onSubmit={(e) => e.preventDefault()} hideSubmit />}
      <form onSubmit={(e) => void download(e)} className="flex flex-wrap items-end gap-3" aria-label={t("export.title")}>
        <div className="w-72">
          <SelectField label={t("export.kind")} value={kind} onChange={(e) => setKind(e.target.value as ExportKind)}>
            {EXPORT_KINDS.map((k) => <option key={k} value={k}>{t(`export.kind.${k}`)}</option>)}
          </SelectField>
        </div>
        <Button type="submit" disabled={busy}>{t("export.download")}</Button>
      </form>
      {done !== null && <p role="status" className="text-sm">{t("export.done", { n: done })}</p>}
      {error && <Alert>{t(error)}</Alert>}
    </Card>
  );
}
