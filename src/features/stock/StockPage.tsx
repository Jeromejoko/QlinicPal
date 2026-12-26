import { PageHeader } from "@/components/ui/PageHeader";
import { Fragment, useEffect, useState } from "react";
import { Link, Navigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { SelectField } from "@/components/ui/Field";
import { NoMatch, SearchField } from "@/components/ui/Search";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { loadSetup, stockOnHand, type Location, type OnHand } from "./api";
import { canSeeStock, canSetUpStock, useDay, useQuantity } from "./helpers";
import { StockTabs } from "./StockTabs";

/** 08.07: what is on hand, per item, with its batches per location. */
export function StockPage() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const allowed = canSeeStock(clinic?.permissions);
  const qty = useQuantity();
  const day = useDay();
  const [locations, setLocations] = useState<Location[]>([]);
  const [locationId, setLocationId] = useState("");
  const [search, setSearch] = useState("");
  const [rows, setRows] = useState<OnHand[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);

  useEffect(() => {
    if (!organizationId || !allowed) return;
    loadSetup(organizationId).then((s) => setLocations(s.locations), () => setLocations([]));
  }, [organizationId, allowed]);

  useEffect(() => {
    if (!organizationId || !allowed) return;
    stockOnHand(organizationId, null, locationId || null).then((r) => { setRows(r); setError(null); },
      (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, allowed, locationId]);

  if (clinic && !allowed) return <Navigate to="/today" replace />;
  const term = search.trim().toLowerCase();
  const shown = (rows ?? []).filter((r) => !term || r.item.name.toLowerCase().includes(term)
    || (r.item.code ?? "").toLowerCase().includes(term) || r.item.categoryName.toLowerCase().includes(term));

  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t("nav.stock")}><StockTabs /></PageHeader>
      <p className="text-muted">{t("stock.onHandIntro")}</p>
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-72">
          <SelectField label={t("stock.location")} value={locationId} onChange={(e) => setLocationId(e.target.value)}>
            <option value="">{t("stock.allLocations")}</option>
            {locations.filter((l) => !l.archived).map((l) => <option key={l.id} value={l.id}>{l.name} · {l.siteName}</option>)}
          </SelectField>
        </div>
        <SearchField className="w-72" label={t("stock.search")} value={search} maxLength={80} onChange={(e) => setSearch(e.target.value)} />
      </div>
      {error && <Alert>{t(error)}</Alert>}
      {rows && rows.length === 0 && (
        <p className="rounded-lg border border-dashed border-line p-4 text-muted">
          {t("stock.emptyCatalogue")}{" "}
          {canSetUpStock(clinic?.permissions) &&
            <Link to="/stock/setup" className="font-semibold text-brand-hover underline">{t("stock.goSetup")}</Link>}
        </p>
      )}
      {rows && rows.length > 0 && shown.length === 0 && <NoMatch>{t("stock.noMatch")}</NoMatch>}
      {shown.length > 0 && (
        <div className="overflow-x-auto rounded-card border-2 border-ink bg-surface">
          <table className="w-full text-left text-[15px]" data-testid="on-hand">
            <thead>
              <tr className="border-b border-line text-sm text-muted">
                <th className="px-4 py-2 font-semibold">{t("stock.item")}</th>
                <th className="px-4 py-2 font-semibold">{t("stock.category")}</th>
                <th className="px-4 py-2 text-right font-semibold">{t("stock.quantity")}</th>
                <th className="px-4 py-2 font-semibold">{t("stock.nextExpiry")}</th>
                <th className="px-4 py-2"><span className="sr-only">{t("stock.batches")}</span></th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const next = r.lots.filter((l) => l.expiryDate && !l.expired).map((l) => l.expiryDate!).sort()[0];
                const expired = r.lots.filter((l) => l.expired).reduce((a, l) => a + l.quantity, 0);
                const low = r.item.minLevel > 0 && r.quantity < r.item.minLevel;
                return (
                  <Fragment key={r.item.id}>
                    <tr className="border-b border-line-soft">
                      <th scope="row" className="px-4 py-2 text-left font-semibold">
                        {r.item.name}{r.item.code && <span className="ml-2 font-mono text-sm font-normal text-muted">{r.item.code}</span>}
                        {r.item.archived && <>{" "}<Badge tone="neutral">{t("expense.archived")}</Badge></>}
                      </th>
                      <td className="px-4 py-2">{r.item.categoryName}</td>
                      <td className="px-4 py-2 text-right whitespace-nowrap tabular-nums">
                        <span className="font-semibold">{qty(r.quantity, r.item.unit)}</span>
                        {low && <>{" "}<Badge tone="danger">{t("stock.belowMin")}</Badge></>}
                      </td>
                      <td className="px-4 py-2 whitespace-nowrap">
                        {next ? day(next) : "—"}
                        {expired > 0 && <>{" "}<Badge tone="danger">{t("stock.expiredQty", { qty: qty(expired) })}</Badge></>}
                      </td>
                      <td className="px-4 py-2 text-right">
                        {r.lots.length > 0 && (
                          <Button size="sm" variant="secondary" aria-expanded={open === r.item.id}
                            aria-label={`${t("stock.batches")} ${r.item.name}`}
                            onClick={() => setOpen(open === r.item.id ? null : r.item.id)}>
                            {/* Every item has one stock record per location; only batch-tracked items have batches. */}
                            {t(r.item.tracksBatches ? "stock.batchCount" : "stock.locationCount", { n: r.lots.length })}
                          </Button>
                        )}
                      </td>
                    </tr>
                    {open === r.item.id && (
                      <tr className="border-b border-line-soft bg-canvas">
                        <td colSpan={5} className="px-4 py-3">
                          <table className="w-full text-sm" aria-label={`${t("stock.batches")} ${r.item.name}`}>
                            <thead>
                              <tr className="text-muted">
                                <th className="py-1 text-left font-semibold">{t("stock.location")}</th>
                                <th className="py-1 text-left font-semibold">{t("stock.batch")}</th>
                                <th className="py-1 text-left font-semibold">{t("stock.expiry")}</th>
                                <th className="py-1 text-right font-semibold">{t("stock.quantity")}</th>
                              </tr>
                            </thead>
                            <tbody>
                              {r.lots.map((l) => (
                                <tr key={`${l.lotId}-${l.locationId}`}>
                                  <td className="py-1">{l.locationName} <span className="text-muted">· {l.siteName}</span></td>
                                  <td className="py-1 font-mono">{l.batchNumber ?? "—"}</td>
                                  <td className="py-1">
                                    {l.expiryDate ? day(l.expiryDate) : "—"}
                                    {l.expired && <>{" "}<Badge tone="danger">{t("stock.expired")}</Badge></>}
                                  </td>
                                  <td className="py-1 text-right tabular-nums">{qty(l.quantity, r.item.unit)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
