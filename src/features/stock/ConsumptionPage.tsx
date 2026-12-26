import { PageHeader } from "@/components/ui/PageHeader";
import { useEffect, useState, type FormEvent } from "react";
import { Navigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/Field";
import { isoDay } from "@/features/finance/helpers";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { useQuantity } from "./helpers";
import { loadConsumption, type Consumption } from "./moves-api";
import { StockTabs } from "./StockTabs";

const USE_COLUMNS = ["department", "care", "lab_test", "supplier_return", "other"] as const;
const WRITE_OFF = ["expired", "damaged", "lost"] as const;

/** 08.08: what left stock in a period, per item and reason, and what each department took. Transfers are not use. */
export function ConsumptionPage() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const allowed = clinic?.permissions.has("stock.read") ?? false;
  const qty = useQuantity();
  const today = new Date();
  const [from, setFrom] = useState(isoDay(new Date(today.getFullYear(), today.getMonth(), 1)));
  const [to, setTo] = useState(isoDay(today));
  const [data, setData] = useState<Consumption | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);

  async function load(event?: FormEvent) {
    event?.preventDefault();
    if (!organizationId) return;
    setBusy(true);
    setError(null);
    try {
      setData(await loadConsumption(organizationId, from, to));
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

  if (clinic && !allowed) return <Navigate to="/stock" replace />;
  const cell = (n: number | undefined, unit: string) => (n ? qty(n, unit) : "—");
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t("nav.stock")}><StockTabs /></PageHeader>
      <p className="text-muted">{t("consumption.intro")}</p>
      <form onSubmit={(e) => void load(e)} className="flex flex-wrap items-end gap-3" aria-label={t("stock.tabConsumption")}>
        <div className="w-44"><TextField type="date" label={t("labRevenue.from")} value={from} onChange={(e) => setFrom(e.target.value)} /></div>
        <div className="w-44"><TextField type="date" label={t("labRevenue.to")} value={to} onChange={(e) => setTo(e.target.value)} /></div>
        <Button type="submit" disabled={busy}>{t("labRevenue.show")}</Button>
      </form>
      {error && <Alert>{t(error)}</Alert>}
      {data && data.items.length === 0 && <p className="rounded-lg border border-dashed border-line p-4 text-muted">{t("consumption.empty")}</p>}
      {data && data.items.length > 0 && (
        <div className="overflow-x-auto rounded-card border-2 border-ink bg-surface">
          <table className="w-full text-left text-[15px]" data-testid="consumption">
            <thead>
              <tr className="border-b border-line text-sm text-muted">
                <th className="px-4 py-2 font-semibold">{t("stock.item")}</th>
                {USE_COLUMNS.map((r) => <th key={r} className="px-4 py-2 text-right font-semibold">{t(`stock.reason.${r}`)}</th>)}
                <th className="px-4 py-2 text-right font-semibold">{t("consumption.used")}</th>
                <th className="px-4 py-2 text-right font-semibold">{t("consumption.writtenOff")}</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((i) => (
                <tr key={i.itemId} className="border-b border-line-soft">
                  <th scope="row" className="px-4 py-2 text-left font-semibold">{i.itemName}
                    <span className="block text-sm font-normal text-muted">{i.categoryName}</span></th>
                  {USE_COLUMNS.map((r) => <td key={r} className="px-4 py-2 text-right whitespace-nowrap">{cell(i.reasons[r], i.unit)}</td>)}
                  <td className="px-4 py-2 text-right font-semibold whitespace-nowrap">{cell(i.used, i.unit)}</td>
                  <td className="px-4 py-2 text-right whitespace-nowrap">
                    {i.writtenOff ? <span className="text-danger">{qty(i.writtenOff, i.unit)}</span> : "—"}
                    {i.writtenOff > 0 && <span className="block text-sm text-muted">
                      {WRITE_OFF.filter((r) => i.reasons[r]).map((r) => `${t(`stock.reason.${r}`)} ${qty(i.reasons[r]!)}`).join(" · ")}
                    </span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && data.departments.length > 0 && (
        <section className="flex flex-col gap-2" aria-label={t("consumption.byDepartment")}>
          <h2 className="text-lg font-bold">{t("consumption.byDepartment")}</h2>
          <div className="overflow-x-auto rounded-card border-2 border-ink bg-surface">
            <table className="w-full text-left text-[15px]" data-testid="consumption-departments">
              <thead>
                <tr className="border-b border-line text-sm text-muted">
                  <th className="px-4 py-2 font-semibold">{t("stock.department")}</th>
                  <th className="px-4 py-2 font-semibold">{t("stock.item")}</th>
                  <th className="px-4 py-2 text-right font-semibold">{t("stock.quantity")}</th>
                </tr>
              </thead>
              <tbody>
                {data.departments.map((d) => (
                  <tr key={`${d.departmentName}-${d.itemName}`} className="border-b border-line-soft">
                    <th scope="row" className="px-4 py-2 text-left font-semibold">{d.departmentName}</th>
                    <td className="px-4 py-2">{d.itemName}</td>
                    <td className="px-4 py-2 text-right whitespace-nowrap">{qty(d.quantity, d.unit)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
