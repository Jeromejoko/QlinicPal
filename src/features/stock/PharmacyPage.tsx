import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, Navigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { SelectField, TextField } from "@/components/ui/Field";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { issueStock, loadSetup, parseQuantity, stockOnHand, type Location, type OnHand } from "./api";
import { canSeeStock, useDay, useQuantity } from "./helpers";

/** What can be given out now: batches that have not expired. */
const usable = (r: OnHand) => r.lots.filter((l) => !l.expired).reduce((a, l) => a + l.quantity, 0);

/**
 * Pharmacy (UX restructure PR 4): the stock at the pharmacy locations, and "Give out to a patient", which is the existing
 * stock-out with the reason "used for care" (first to expire goes first). Dispensing against a prescription is 11.01, later.
 */
export function PharmacyPage() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const allowed = canSeeStock(clinic?.permissions);
  const canGive = clinic?.permissions.has("stock.movement.post") ?? false;
  const canSetUp = !!clinic?.permissions.has("procurement.manage") || !!clinic?.permissions.has("clinic.settings.manage");
  const qty = useQuantity();
  const day = useDay();
  const [locations, setLocations] = useState<Location[] | null>(null);
  const [locationId, setLocationId] = useState("");
  const [rows, setRows] = useState<OnHand[] | null>(null);
  const [search, setSearch] = useState("");
  const [giving, setGiving] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);

  useEffect(() => {
    if (!organizationId || !allowed) return;
    loadSetup(organizationId).then((s) => {
      const pharmacies = s.locations.filter((l) => l.kind === "pharmacy" && !l.archived);
      setLocations(pharmacies);
      setLocationId((current) => current || pharmacies[0]?.id || "");
    }, (caught: unknown) => { setLocations([]); setError(errorMessageKey(caught)); });
  }, [organizationId, allowed]);

  const refresh = useCallback(async () => {
    if (!organizationId || !locationId) return;
    try {
      setRows(await stockOnHand(organizationId, null, locationId));
      setError(null);
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
  }, [organizationId, locationId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    void refresh();
  }, [refresh]);

  if (clinic && !allowed) return <Navigate to="/dashboard" replace />;
  const term = search.trim().toLowerCase();
  const shown = (rows ?? []).filter((r) => !r.item.archived || r.quantity > 0).filter((r) => !term
    || r.item.name.toLowerCase().includes(term) || (r.item.code ?? "").toLowerCase().includes(term));

  return (
    <div className="flex max-w-4xl flex-col gap-5">
      <h1 className="text-[26px] font-bold">{t("nav.pharmacy")}</h1>
      <p className="text-muted">{t("pharmacy.intro")}</p>
      {locations && locations.length === 0 && (
        <Alert tone="info">
          {t("pharmacy.noLocation")}{" "}
          {canSetUp && <Link to="/stock/setup" className="font-semibold underline">{t("stock.goSetup")}</Link>}
        </Alert>
      )}
      {locations && locations.length > 0 && (
        <div className="flex flex-wrap items-end gap-3">
          {locations.length > 1 && (
            <div className="w-72">
              <SelectField label={t("pharmacy.location")} value={locationId}
                onChange={(e) => { setLocationId(e.target.value); setRows(null); setGiving(null); setDone(null); }}>
                {locations.map((l) => <option key={l.id} value={l.id}>{l.name} · {l.siteName}</option>)}
              </SelectField>
            </div>
          )}
          <div className="w-72"><TextField label={t("stock.search")} value={search} onChange={(e) => setSearch(e.target.value)} /></div>
        </div>
      )}
      {error && <Alert>{t(error)}</Alert>}
      {done && <Alert tone="info">{done}</Alert>}
      {rows && shown.length === 0 && <p className="text-muted">{t("pharmacy.empty")}</p>}
      {shown.length > 0 && (
        <div className="overflow-x-auto rounded-card border-2 border-ink bg-surface">
          <table className="w-full text-left text-[15px]" data-testid="pharmacy-stock">
            <thead>
              <tr className="border-b border-line text-sm text-muted">
                <th className="px-4 py-2 font-semibold">{t("stock.item")}</th>
                <th className="px-4 py-2 text-right font-semibold">{t("pharmacy.available")}</th>
                <th className="px-4 py-2 font-semibold">{t("stock.nextExpiry")}</th>
                <th className="px-4 py-2"><span className="sr-only">{t("pharmacy.give")}</span></th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const now = usable(r);
                const expired = r.quantity - now;
                const next = r.lots.filter((l) => l.expiryDate && !l.expired).map((l) => l.expiryDate!).sort()[0];
                const low = r.item.minLevel > 0 && r.quantity < r.item.minLevel;
                return giving === r.item.id && organizationId ? (
                  <tr key={r.item.id} className="border-b border-line-soft bg-canvas">
                    <td colSpan={4} className="px-4 py-3">
                      <GiveForm organizationId={organizationId} locationId={locationId} row={r} max={now}
                        onCancel={() => setGiving(null)}
                        onDone={(given, left) => {
                          setGiving(null);
                          setDone(t("pharmacy.done", { qty: qty(given, r.item.unit), item: r.item.name, left: qty(left, r.item.unit) }));
                          void refresh();
                        }} />
                    </td>
                  </tr>
                ) : (
                  <tr key={r.item.id} className="border-b border-line-soft">
                    <th scope="row" className="px-4 py-2 text-left font-semibold">
                      {r.item.name}{r.item.code && <span className="ml-2 font-mono text-sm font-normal text-muted">{r.item.code}</span>}
                    </th>
                    <td className="px-4 py-2 text-right whitespace-nowrap tabular-nums">
                      <span className="font-semibold">{qty(now, r.item.unit)}</span>
                      {low && <>{" "}<Badge tone="danger">{t("stock.belowMin")}</Badge></>}
                    </td>
                    <td className="px-4 py-2 whitespace-nowrap">
                      {next ? day(next) : "—"}
                      {expired > 0 && <>{" "}<Badge tone="danger">{t("stock.expiredQty", { qty: qty(expired) })}</Badge></>}
                    </td>
                    <td className="px-4 py-2 text-right">
                      {canGive && now > 0 && (
                        <Button size="sm" variant="secondary" aria-label={`${t("pharmacy.give")} ${r.item.name}`}
                          onClick={() => { setGiving(r.item.id); setDone(null); }}>
                          {t("pharmacy.give")}
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function GiveForm({ organizationId, locationId, row, max, onCancel, onDone }: {
  organizationId: string; locationId: string; row: OnHand; max: number;
  onCancel: () => void; onDone: (given: number, left: number) => void;
}) {
  const { t } = useI18n();
  const qty = useQuantity();
  const [quantity, setQuantity] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  // One key per form: a retry after a lost connection is not counted twice.
  const [key] = useState(newIdempotencyKey);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const amount = parseQuantity(quantity);
    if (amount === null) { setError("stock.quantityRequired"); return; }
    if (amount > max) { setError("error.INSUFFICIENT_STOCK"); return; }
    setBusy(true);
    setError(null);
    try {
      await issueStock(organizationId, { locationId, itemId: row.item.id, quantity: amount, lotId: null,
        reason: "care", departmentId: null, note }, key);
      // What is left to give out (the server's on-hand figure also counts expired batches).
      onDone(amount, max - amount);
    } catch (caught) {
      setError(errorMessageKey(caught));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} aria-label={`${t("pharmacy.give")} ${row.item.name}`} className="flex flex-col gap-3">
      <p className="font-semibold">{row.item.name} <span className="font-normal text-muted">· {t("pharmacy.availableNow", { qty: qty(max, row.item.unit) })}</span></p>
      {error && <Alert>{t(error)}</Alert>}
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-40"><TextField label={t("pharmacy.quantity", { unit: row.item.unit })} inputMode="decimal" value={quantity}
          onChange={(e) => setQuantity(e.target.value)} required /></div>
        <div className="min-w-64 flex-1"><TextField label={t("pharmacy.note")} hint={t("pharmacy.noteHint")} value={note}
          onChange={(e) => setNote(e.target.value)} maxLength={200} /></div>
      </div>
      <div className="flex gap-2">
        <Button type="submit" disabled={busy}>{t("pharmacy.giveConfirm")}</Button>
        <Button type="button" variant="secondary" onClick={onCancel} disabled={busy}>{t("common.cancel")}</Button>
      </div>
    </form>
  );
}
