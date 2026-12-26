import { PageHeader } from "@/components/ui/PageHeader";
import { useEffect, useState, type FormEvent } from "react";
import { Navigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { SelectField, TextField } from "@/components/ui/Field";
import { loadSites, type Site } from "@/features/visits/api";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { format, money, type CurrencyCode } from "@/lib/money";
import { FinanceTabs } from "@/features/finance/FinanceTabs";
import { labRevenue, type RevenueRow } from "./orders-api";

const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** 06.14: what each test brought in over a period, paid or still to pay, and how fast results were validated. */
export function LabRevenuePage() {
  const { t, locale } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const allowed = clinic?.permissions.has("finance.reports.read") ?? false;
  const today = new Date();
  const [from, setFrom] = useState(isoDay(new Date(today.getFullYear(), today.getMonth(), 1)));
  const [to, setTo] = useState(isoDay(today));
  const [siteId, setSiteId] = useState("");
  const [sites, setSites] = useState<Site[]>([]);
  const [data, setData] = useState<{ currency: string; tests: RevenueRow[] } | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);

  async function load(event?: FormEvent) {
    event?.preventDefault();
    if (!organizationId) return;
    setBusy(true);
    setError(null);
    try {
      setData(await labRevenue(organizationId, siteId || null, from, to));
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!organizationId || !allowed) return;
    loadSites(organizationId).then(setSites, () => setSites([]));
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the first report loads once; state is set after the request
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- later reports load on "Show"
  }, [organizationId, allowed]);

  if (clinic && !allowed) return <Navigate to="/finance" replace />;

  const currency = (data?.currency ?? "XAF") as CurrencyCode;
  const cfa = (minor: number) => format(money(minor, currency), locale === "fr" ? "fr-CM" : "en-CM");
  const hours = new Intl.NumberFormat(locale === "fr" ? "fr-CM" : "en-GB", { maximumFractionDigits: 1 });
  const total = (k: "done" | "billedMinor" | "paidMinor" | "toPayMinor" | "noPrice") => (data?.tests ?? []).reduce((a, r) => a + r[k], 0);

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t("nav.finance")}><FinanceTabs /></PageHeader>
      <p className="text-muted">{t("labRevenue.intro")}</p>
      <form onSubmit={(e) => void load(e)} className="flex flex-wrap items-end gap-3" aria-label={t("labRevenue.period")}>
        <div className="w-44"><TextField type="date" label={t("labRevenue.from")} value={from} onChange={(e) => setFrom(e.target.value)} /></div>
        <div className="w-44"><TextField type="date" label={t("labRevenue.to")} value={to} onChange={(e) => setTo(e.target.value)} /></div>
        {sites.length > 1 && (
          <div className="w-64">
            <SelectField label={t("checkin.site")} value={siteId} onChange={(e) => setSiteId(e.target.value)}>
              <option value="">{t("labRevenue.allSites")}</option>
              {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </SelectField>
          </div>
        )}
        <Button type="submit" disabled={busy}>{t("labRevenue.show")}</Button>
      </form>
      {error && <Alert>{t(error)}</Alert>}
      {data && data.tests.length === 0 && <p className="rounded-lg border border-dashed border-line p-4 text-muted">{t("labRevenue.none")}</p>}
      {data && data.tests.length > 0 && (
        <div className="overflow-x-auto rounded-card border-2 border-ink bg-surface">
          <table className="w-full text-left text-[15px]" data-testid="lab-revenue">
            <thead>
              <tr className="border-b border-line text-sm text-muted">
                <th className="px-4 py-2 font-semibold">{t("labRevenue.test")}</th>
                <th className="px-4 py-2 text-right font-semibold">{t("labRevenue.done")}</th>
                <th className="px-4 py-2 text-right font-semibold">{t("labRevenue.billed")}</th>
                <th className="px-4 py-2 text-right font-semibold">{t("labRevenue.paid")}</th>
                <th className="px-4 py-2 text-right font-semibold">{t("labRevenue.toPay")}</th>
                <th className="px-4 py-2 text-right font-semibold">{t("labRevenue.noPrice")}</th>
                <th className="px-4 py-2 text-right font-semibold">{t("labRevenue.turnaround")}</th>
              </tr>
            </thead>
            <tbody>
              {data.tests.map((r) => (
                <tr key={r.testId} className="border-b border-line-soft">
                  <th scope="row" className="px-4 py-2 font-semibold">{r.testName}</th>
                  <td className="px-4 py-2 text-right tabular-nums">{r.done}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{cfa(r.billedMinor)}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{cfa(r.paidMinor)}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{r.toPayMinor > 0 ? cfa(r.toPayMinor) : "—"}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{r.noPrice || "—"}</td>
                  <td className="px-4 py-2 text-right tabular-nums">
                    {r.avgTurnaroundHours === null ? "—" : t("labRevenue.hours", { n: hours.format(r.avgTurnaroundHours) })}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="font-bold">
                <th scope="row" className="px-4 py-2">{t("labRevenue.total")}</th>
                <td className="px-4 py-2 text-right tabular-nums">{total("done")}</td>
                <td className="px-4 py-2 text-right tabular-nums">{cfa(total("billedMinor"))}</td>
                <td className="px-4 py-2 text-right tabular-nums">{cfa(total("paidMinor"))}</td>
                <td className="px-4 py-2 text-right tabular-nums">{cfa(total("toPayMinor"))}</td>
                <td className="px-4 py-2 text-right tabular-nums">{total("noPrice") || "—"}</td>
                <td className="px-4 py-2" />
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      <p className="text-sm text-muted">{t("labRevenue.note")}</p>
    </div>
  );
}
