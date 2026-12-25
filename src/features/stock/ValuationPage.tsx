import { PageHeader } from "@/components/ui/PageHeader";
import { useEffect, useState } from "react";
import { Navigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { useMoney } from "@/features/billing/format";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { canReadProcurement, useQuantity } from "./helpers";
import { loadValuation, type Valuation } from "./purchasing-api";
import { StockTabs } from "./StockTabs";

/** 08.17: what the stock on hand is worth, each batch at the average cost it was received at. */
export function ValuationPage() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const allowed = canReadProcurement(clinic?.permissions);
  const qty = useQuantity();
  const money = useMoney();
  const [data, setData] = useState<Valuation | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);

  useEffect(() => {
    if (!organizationId || !allowed) return;
    loadValuation(organizationId).then(setData, (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, allowed]);

  if (clinic && !allowed) return <Navigate to="/stock" replace />;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t("nav.stock")}><StockTabs /></PageHeader>
      <p className="text-muted">{t("valuation.intro")}</p>
      {error && <Alert>{t(error)}</Alert>}
      {data && (
        <dl className="grid gap-3 sm:grid-cols-3" data-testid="valuation-tiles">
          {([[t("valuation.total"), money(data.totalMinor, data.currency)],
            [t("valuation.expired"), money(data.expiredMinor, data.currency)],
            [t("valuation.uncosted"), String(data.uncostedItems)]] as const).map(([label, value]) => (
            <div key={label} className="rounded-card border-2 border-ink bg-surface p-4">
              <dt className="text-sm text-muted">{label}</dt>
              <dd className="text-xl font-semibold">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {data && data.items.length === 0 && <p className="rounded-lg border border-dashed border-line p-4 text-muted">{t("valuation.empty")}</p>}
      {data && data.items.length > 0 && (
        <div className="overflow-x-auto rounded-card border-2 border-ink bg-surface">
          <table className="w-full text-left text-[15px]" data-testid="valuation">
            <thead>
              <tr className="border-b border-line text-sm text-muted">
                <th className="px-4 py-2 font-semibold">{t("stock.item")}</th>
                <th className="px-4 py-2 text-right font-semibold">{t("stock.quantity")}</th>
                <th className="px-4 py-2 text-right font-semibold">{t("valuation.value")}</th>
                <th className="px-4 py-2 font-semibold">{t("valuation.notes")}</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((i) => (
                <tr key={i.itemId} className="border-b border-line-soft">
                  <th scope="row" className="px-4 py-2 text-left font-semibold">{i.itemName}
                    <span className="block text-sm font-normal text-muted">{i.categoryName}</span></th>
                  <td className="px-4 py-2 text-right whitespace-nowrap">{qty(i.quantity, i.unit)}</td>
                  <td className="px-4 py-2 text-right font-semibold whitespace-nowrap">{money(i.valueMinor, data.currency)}</td>
                  <td className="px-4 py-2 text-sm">
                    {i.uncostedQuantity > 0 && <span className="block">{t("valuation.noCost", { qty: qty(i.uncostedQuantity, i.unit) })}</span>}
                    {i.expiredValueMinor > 0 && <span className="block text-danger">
                      {t("valuation.expiredPart", { amount: money(i.expiredValueMinor, data.currency) })}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && data.categories.length > 1 && (
        <section className="flex flex-col gap-2" aria-label={t("valuation.byCategory")}>
          <h2 className="text-lg font-bold">{t("valuation.byCategory")}</h2>
          <div className="overflow-x-auto rounded-card border-2 border-ink bg-surface">
            <table className="w-full text-left text-[15px]" data-testid="valuation-categories">
              <tbody>
                {data.categories.map((c) => (
                  <tr key={c.categoryName} className="border-b border-line-soft">
                    <th scope="row" className="px-4 py-2 text-left font-semibold">{c.categoryName}</th>
                    <td className="px-4 py-2 text-right whitespace-nowrap">{money(c.valueMinor, data.currency)}</td>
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
