import { PageHeader } from "@/components/ui/PageHeader";
import { useEffect, useState, type FormEvent } from "react";
import { Navigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { SelectField, TextField } from "@/components/ui/Field";
import { useMoney } from "@/features/billing/format";
import { isoDay, useWhen } from "@/features/finance/helpers";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { listMovements, loadSetup, type Movement, type Setup } from "./api";
import { canSeeStock, useDay, useQuantity } from "./helpers";
import { StockTabs } from "./StockTabs";

/** The ledger: every stock in and out of a period, never changed. */
export function MovementsPage() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const allowed = canSeeStock(clinic?.permissions);
  const qty = useQuantity();
  const day = useDay();
  const when = useWhen();
  const money = useMoney();
  const today = new Date();
  const [from, setFrom] = useState(isoDay(new Date(today.getFullYear(), today.getMonth(), 1)));
  const [to, setTo] = useState(isoDay(today));
  const [locationId, setLocationId] = useState("");
  const [itemId, setItemId] = useState("");
  const [setup, setSetup] = useState<Setup | null>(null);
  const [rows, setRows] = useState<Movement[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);

  async function load(event?: FormEvent) {
    event?.preventDefault();
    if (!organizationId) return;
    setBusy(true);
    setError(null);
    try {
      setRows(await listMovements(organizationId, { facilityId: null, locationId: locationId || null, itemId: itemId || null, from, to }));
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!organizationId || !allowed) return;
    loadSetup(organizationId).then(setSetup, () => setSetup(null));
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the first list loads once; state is set after the request
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- later lists load on "Show"
  }, [organizationId, allowed]);

  if (clinic && !allowed) return <Navigate to="/today" replace />;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t("nav.stock")}><StockTabs /></PageHeader>
      <p className="text-muted">{t("stock.movementsIntro")}</p>
      <form onSubmit={(e) => void load(e)} className="flex flex-wrap items-end gap-3" aria-label={t("stock.tabMovements")}>
        <div className="w-44"><TextField type="date" label={t("labRevenue.from")} value={from} onChange={(e) => setFrom(e.target.value)} /></div>
        <div className="w-44"><TextField type="date" label={t("labRevenue.to")} value={to} onChange={(e) => setTo(e.target.value)} /></div>
        <div className="w-60">
          <SelectField label={t("stock.location")} value={locationId} onChange={(e) => setLocationId(e.target.value)}>
            <option value="">{t("stock.allLocations")}</option>
            {setup?.locations.map((l) => <option key={l.id} value={l.id}>{l.name} · {l.siteName}</option>)}
          </SelectField>
        </div>
        <div className="w-60">
          <SelectField label={t("stock.item")} value={itemId} onChange={(e) => setItemId(e.target.value)}>
            <option value="">{t("stock.allItems")}</option>
            {setup?.items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
          </SelectField>
        </div>
        <Button type="submit" disabled={busy}>{t("labRevenue.show")}</Button>
      </form>
      {error && <Alert>{t(error)}</Alert>}
      {rows && rows.length === 0 && <p className="rounded-lg border border-dashed border-line p-4 text-muted">{t("stock.noMovements")}</p>}
      {rows && rows.length > 0 && (
        <div className="overflow-x-auto rounded-card border-2 border-ink bg-surface">
          <table className="w-full text-left text-[15px]" data-testid="movements">
            <thead>
              <tr className="border-b border-line text-sm text-muted">
                <th className="px-4 py-2 font-semibold">{t("journal.date")}</th>
                <th className="px-4 py-2 font-semibold">{t("stock.item")}</th>
                <th className="px-4 py-2 text-right font-semibold">{t("stock.quantity")}</th>
                <th className="px-4 py-2 font-semibold">{t("stock.location")}</th>
                <th className="px-4 py-2 font-semibold">{t("stock.batch")}</th>
                <th className="px-4 py-2 font-semibold">{t("stock.why")}</th>
                <th className="px-4 py-2 font-semibold">{t("journal.by")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((m) => (
                <tr key={m.id} className="border-b border-line-soft align-top">
                  <td className="px-4 py-2 whitespace-nowrap">{when(m.occurredAt, m.timezone)}</td>
                  <th scope="row" className="px-4 py-2 text-left font-semibold">{m.itemName}</th>
                  <td className={`px-4 py-2 text-right whitespace-nowrap tabular-nums ${m.quantity > 0 ? "text-success" : "text-danger"}`}>
                    {m.quantity > 0 ? "+" : "−"}{qty(Math.abs(m.quantity), m.unit)}
                  </td>
                  <td className="px-4 py-2">{m.locationName}</td>
                  <td className="px-4 py-2 text-sm">
                    {m.batchNumber ? <span className="font-mono">{m.batchNumber}</span> : "—"}
                    {m.expiryDate && <span className="block text-muted">{day(m.expiryDate)}</span>}
                  </td>
                  <td className="px-4 py-2 text-sm">
                    {t(`stock.reason.${m.reason}`)}
                    {m.departmentName && ` · ${m.departmentName}`}
                    {m.supplierName && ` · ${m.supplierName}`}
                    {m.reference && ` · ${m.reference}`}
                    {m.unitCostMinor !== null && ` · ${t("stock.costEach", { amount: money(m.unitCostMinor, m.currency ?? undefined) })}`}
                    {m.note && <span className="block text-muted">{m.note}</span>}
                  </td>
                  <td className="px-4 py-2 text-sm">{m.byName ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
