import { PageHeader } from "@/components/ui/PageHeader";
import { useEffect, useState } from "react";
import { Navigate, useSearchParams } from "react-router";
import { FilterLine } from "@/components/FilterLine";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { SelectField } from "@/components/ui/Field";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { canSeeStock, useDay, useQuantity } from "./helpers";
import { ALERT_DAYS, loadAlerts, type Expiring, type LowStock } from "./purchasing-api";
import { StockTabs } from "./StockTabs";

/** 08.10 / 08.11: what runs below its minimum, and the batches that expired or expire soon. */
export function AlertsPage() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const allowed = canSeeStock(clinic?.permissions);
  const qty = useQuantity();
  const day = useDay();
  const only = useSearchParams()[0].get("show");
  const [days, setDays] = useState<number>(90);
  const [data, setData] = useState<{ low: LowStock[]; expiring: Expiring[] } | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);

  useEffect(() => {
    if (!organizationId || !allowed) return;
    let live = true;
    loadAlerts(organizationId, days).then((r) => { if (live) { setData(r); setError(null); } },
      (caught: unknown) => live && setError(errorMessageKey(caught)));
    return () => { live = false; };
  }, [organizationId, allowed, days]);

  if (clinic && !allowed) return <Navigate to="/today" replace />;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t("nav.stock")}><StockTabs /></PageHeader>
      {(only === "low" || only === "expiring") && <FilterLine text={`home.only.${only}`} all="/stock/alerts" />}
      {error && <Alert>{t(error)}</Alert>}
      {only !== "expiring" && <section className="flex flex-col gap-2" aria-label={t("alerts.low")}>
        <h2 className="text-lg font-bold">{t("alerts.low")}</h2>
        <p className="text-sm text-muted">{t("alerts.lowIntro")}</p>
        {data && data.low.length === 0 && <p className="rounded-lg border border-dashed border-line p-4 text-muted">{t("alerts.noLow")}</p>}
        {data && data.low.length > 0 && (
          <div className="overflow-x-auto rounded-card border border-line bg-surface">
            <table className="w-full text-left text-[15px]" data-testid="low-stock">
              <thead>
                <tr className="border-b border-line text-sm text-muted">
                  <th className="px-4 py-2 font-semibold">{t("stock.item")}</th>
                  <th className="px-4 py-2 font-semibold">{t("alerts.site")}</th>
                  <th className="px-4 py-2 text-right font-semibold">{t("alerts.usable")}</th>
                  <th className="px-4 py-2 text-right font-semibold">{t("alerts.minimum")}</th>
                  <th className="px-4 py-2 text-right font-semibold">{t("alerts.onOrder")}</th>
                </tr>
              </thead>
              <tbody>
                {data.low.map((x) => (
                  <tr key={`${x.itemId}-${x.facilityId}`} className="border-b border-line-soft">
                    <th scope="row" className="px-4 py-2 text-left font-semibold">{x.itemName}
                      <span className="block text-sm font-normal text-muted">{x.categoryName}</span></th>
                    <td className="px-4 py-2">{x.siteName}</td>
                    <td className={`px-4 py-2 text-right font-semibold whitespace-nowrap ${x.usable <= 0 ? "text-danger" : ""}`}>
                      {qty(x.usable, x.unit)}</td>
                    <td className="px-4 py-2 text-right whitespace-nowrap">{qty(x.minLevel, x.unit)}</td>
                    <td className="px-4 py-2 text-right whitespace-nowrap">{x.onOrder > 0 ? qty(x.onOrder, x.unit) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>}
      {only !== "low" && <section className="flex flex-col gap-2" aria-label={t("alerts.expiry")}>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold">{t("alerts.expiry")}</h2>
            <p className="text-sm text-muted">{t("alerts.expiryIntro")}</p>
          </div>
          <div className="w-56">
            <SelectField label={t("alerts.window")} value={String(days)} onChange={(e) => setDays(Number(e.target.value))}>
              {ALERT_DAYS.map((d) => <option key={d} value={d}>{t("alerts.withinDays", { n: d })}</option>)}
            </SelectField>
          </div>
        </div>
        {data && data.expiring.length === 0 && <p className="rounded-lg border border-dashed border-line p-4 text-muted">{t("alerts.noExpiry")}</p>}
        {data && data.expiring.length > 0 && (
          <div className="overflow-x-auto rounded-card border border-line bg-surface">
            <table className="w-full text-left text-[15px]" data-testid="expiring">
              <thead>
                <tr className="border-b border-line text-sm text-muted">
                  <th className="px-4 py-2 font-semibold">{t("stock.expiry")}</th>
                  <th className="px-4 py-2 font-semibold">{t("stock.item")}</th>
                  <th className="px-4 py-2 font-semibold">{t("stock.batch")}</th>
                  <th className="px-4 py-2 font-semibold">{t("stock.location")}</th>
                  <th className="px-4 py-2 text-right font-semibold">{t("stock.quantity")}</th>
                </tr>
              </thead>
              <tbody>
                {data.expiring.map((x) => (
                  <tr key={`${x.lotId}-${x.locationId}`} className="border-b border-line-soft">
                    <td className="px-4 py-2 whitespace-nowrap">{day(x.expiryDate)}
                      {x.expired && <>{" "}<Badge tone="danger">{t("stock.expired")}</Badge></>}</td>
                    <th scope="row" className="px-4 py-2 text-left font-semibold">{x.itemName}</th>
                    <td className="px-4 py-2 font-mono text-sm">{x.batchNumber ?? "—"}</td>
                    <td className="px-4 py-2">{x.locationName} <span className="text-sm text-muted">· {x.siteName}</span></td>
                    <td className="px-4 py-2 text-right whitespace-nowrap">{qty(x.quantity, x.unit)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>}
    </div>
  );
}
