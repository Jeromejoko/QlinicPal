import { PageHeader } from "@/components/ui/PageHeader";
import { Fragment, useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, Navigate, useLocation, useSearchParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { SelectField, TextField } from "@/components/ui/Field";
import { NoMatch, SearchField } from "@/components/ui/Search";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { issueStock, loadSetup, needsPrice, parseQuantity, stockOnHand, type Location, type OnHand } from "./api";
import { useDay, useQuantity } from "./helpers";
import { DispenseQueue, GivenOut, RecallPanel } from "./PharmacyDispensing";
import { CounterSalesList, CounterSell } from "./CounterSales";
import { AddMedicineForm, MedicinePriceCell, PrescriptionOnlyFlag } from "./MedicinePricing";
import { ServiceLists } from "@/features/visits/ServiceLists";

/** What can be given out now: batches that have not expired. */
const usable = (r: OnHand) => r.lots.filter((l) => !l.expired).reduce((a, l) => a + l.quantity, 0);

const TABS = ["queue", "sell", "sales", "given", "stock"] as const;
type Tab = (typeof TABS)[number];

/**
 * Pharmacy: prescriptions to give out and what was given (11.01), counter sales without a prescription (11.01 part 2), and the stock at the pharmacy locations with "Give out
 * without a prescription", the stock-out "used for care" (UX restructure PR 4). The batch that expires first goes first.
 */
export function PharmacyPage() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const location = useLocation();
  const [params] = useSearchParams();
  const organizationId = clinic?.organizationId;
  const canDispense = clinic?.permissions.has("pharmacy.dispense") ?? false;
  // Backlog task 13: the lab technician (lab items only) has no pharmacy.
  const allowed = canDispense || !!clinic?.permissions.has("stock.read") || !!clinic?.permissions.has("stock.items.medicine")
    || !!clinic?.permissions.has("procurement.manage") || !!clinic?.permissions.has("clinic.settings.manage");
  const canSetUp = !!clinic?.permissions.has("procurement.manage") || !!clinic?.permissions.has("clinic.settings.manage")
    || !!clinic?.permissions.has("stock.items.medicine");
  const tabs = TABS.filter((x) => x === "stock" || canDispense);
  const asked = params.get("tab") as Tab | null;
  const tab: Tab = asked && tabs.includes(asked) ? asked : tabs[0]!;
  const [locations, setLocations] = useState<Location[] | null>(null);
  const [locationId, setLocationId] = useState("");
  const [error, setError] = useState<TranslationKey | null>(null);
  // TD-295: "Add a medicine" is the header's action on the Stock tab, so the add form's state lives here. Both are kept
  // per pharmacy (its id): choosing another pharmacy or tab closes the form and clears the message.
  const billingTexts = useI18nArea("billing");
  // Tasks 11-12: adding a medicine needs the stock set-up and the medicine price right; the price is required.
  const canPrice = !!clinic?.permissions.has("medicine.price.manage");
  const [addingAt, setAddingAt] = useState<string | null>(null);
  const [added, setAdded] = useState<{ at: string; message: string } | null>(null);

  useEffect(() => {
    if (!organizationId || !allowed) return;
    loadSetup(organizationId).then((s) => {
      const pharmacies = s.locations.filter((l) => l.kind === "pharmacy" && !l.archived);
      setLocations(pharmacies);
      setLocationId((current) => current || pharmacies[0]?.id || "");
    }, (caught: unknown) => { setLocations([]); setError(errorMessageKey(caught)); });
  }, [organizationId, allowed]);

  if (clinic && !allowed) return <Navigate to="/today" replace />;
  const here = locations?.find((l) => l.id === locationId);
  const adding = !!here && addingAt === here.id;
  const leave = () => { setAddingAt(null); setAdded(null); };
  const addAction = here && tab === "stock" && canSetUp && canPrice && billingTexts && !adding ? (
    <Button data-testid="add-medicine-button" onClick={() => { setAddingAt(here.id); setAdded(null); }}>{t("medicine.add")}</Button>
  ) : undefined;

  return (
    <div className="flex max-w-4xl flex-col gap-5">
      <PageHeader title={t("nav.pharmacy")} action={addAction}><p className="w-full text-muted">{t("pharmacy.intro")}</p></PageHeader>
      {locations && locations.length === 0 && (
        <Alert tone="info">
          {t("pharmacy.noLocation")}{" "}
          {canSetUp && <Link to="/stock/setup" className="font-semibold underline">{t("stock.goSetup")}</Link>}
        </Alert>
      )}
      {error && <Alert>{t(error)}</Alert>}
      {locations && locations.length > 1 && (
        <div className="w-72">
          <SelectField label={t("pharmacy.location")} value={locationId} onChange={(e) => { setLocationId(e.target.value); leave(); }}>
            {locations.map((l) => <option key={l.id} value={l.id}>{l.name} · {l.siteName}</option>)}
          </SelectField>
        </div>
      )}
      {tabs.length > 1 && (
        <nav aria-label={t("pharmacy.tabs")} className="flex gap-1 overflow-x-auto border-b border-line">
          {tabs.map((x) => (
            <Link key={x} to={`?tab=${x}`} replace state={location.state} onClick={leave} aria-current={x === tab ? "page" : undefined}
              className={`-mb-px flex min-h-11 shrink-0 items-center border-b-2 px-3 text-[15px] ${
                x === tab ? "border-brand font-semibold text-brand-hover" : "border-transparent text-muted hover:text-ink"}`}>
              {t(`pharmacy.tab.${x}`)}
            </Link>
          ))}
        </nav>
      )}
      {organizationId && here && tab === "queue" && (
        <>
          <ServiceLists organizationId={organizationId} siteId={here.facilityId} has={(x) => clinic?.permissions.has(x) ?? false}
            only={["pharmacy"]} />
          <DispenseQueue key={here.id} organizationId={organizationId} location={here} />
        </>
      )}
      {organizationId && here && tab === "sell" && <CounterSell key={here.id} organizationId={organizationId} location={here} />}
      {organizationId && here && tab === "sales" && <CounterSalesList key={here.id} organizationId={organizationId} location={here} />}
      {organizationId && here && tab === "given" && <GivenOut key={here.id} organizationId={organizationId} location={here} />}
      {organizationId && here && tab === "stock" && (
        <PharmacyStock key={here.id} organizationId={organizationId} locationId={here.id} adding={adding}
          addedMessage={added?.at === here.id ? added.message : null} onCloseAdd={() => setAddingAt(null)}
          onAdded={(message) => { setAddingAt(null); setAdded({ at: here.id, message }); }} />
      )}
    </div>
  );
}

/** The stock at one pharmacy: give out without a prescription, the selling price, and batch recall. */
function PharmacyStock({ organizationId, locationId, adding, addedMessage, onCloseAdd, onAdded }: {
  organizationId: string; locationId: string; adding: boolean; addedMessage: string | null;
  onCloseAdd: () => void; onAdded: (message: string) => void;
}) {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const canGive = clinic?.permissions.has("stock.movement.post") ?? false;
  const canRecall = !!clinic?.permissions.has("pharmacy.dispense") || !!clinic?.permissions.has("clinic.settings.manage");
  const canPrice = !!clinic?.permissions.has("medicine.price.manage");
  const currency = clinic?.defaultCurrency ?? "XAF";
  const textsReady = useI18nArea("billing");
  const qty = useQuantity();
  const day = useDay();
  const [rows, setRows] = useState<OnHand[] | null>(null);
  const [search, setSearch] = useState("");
  const [giving, setGiving] = useState<string | null>(null);
  const [recall, setRecall] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);

  const refresh = useCallback(async () => {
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

  const term = search.trim().toLowerCase();
  const shown = (rows ?? []).filter((r) => !r.item.archived || r.quantity > 0).filter((r) => !term
    || r.item.name.toLowerCase().includes(term) || (r.item.code ?? "").toLowerCase().includes(term));

  const unpriced = (rows ?? []).filter((r) => needsPrice(r.item)).length;
  if (!textsReady) return null;

  return (
    <div className="flex flex-col gap-4">
      <SearchField className="w-72" label={t("stock.search")} value={search} maxLength={80} onChange={(e) => setSearch(e.target.value)} />
      {adding && (
        <AddMedicineForm organizationId={organizationId} locationId={locationId} currency={currency} canReceive={canGive}
          onCancel={onCloseAdd}
          onAdded={(_, message) => { onAdded(message); void refresh(); }} />
      )}
      {error && <Alert>{t(error)}</Alert>}
      {(done ?? addedMessage) && <Alert tone="info">{done ?? addedMessage}</Alert>}
      {unpriced > 0 && <Alert tone="info"><span data-testid="unpriced">{t("medicine.unpriced", { count: unpriced })}</span></Alert>}
      {rows && shown.length === 0 && (term ? <NoMatch>{t("stock.noMatch")}</NoMatch> : <p className="text-muted">{t("pharmacy.empty")}</p>)}
      {shown.length > 0 && (
        <div className="overflow-x-auto rounded-card border-2 border-ink bg-surface">
          <table className="w-full text-left text-[15px]" data-testid="pharmacy-stock">
            <thead>
              <tr className="border-b border-line text-sm text-muted">
                <th className="px-4 py-2 font-semibold">{t("stock.item")}</th>
                <th className="px-4 py-2 text-right font-semibold">{t("pharmacy.available")}</th>
                <th className="px-4 py-2 font-semibold">{t("stock.nextExpiry")}</th>
                <th className="px-4 py-2 font-semibold">{t("pharmacy.priceCol")}</th>
                <th className="px-4 py-2"><span className="sr-only">{t("pharmacy.give")}</span></th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const now = usable(r);
                const expired = r.quantity - now;
                const next = r.lots.filter((l) => l.expiryDate && !l.expired).map((l) => l.expiryDate!).sort()[0];
                const low = r.item.minLevel > 0 && r.quantity < r.item.minLevel;
                if (giving === r.item.id) {
                  return (
                    <tr key={r.item.id} className="border-b border-line-soft bg-canvas">
                      <td colSpan={5} className="px-4 py-3">
                        <GiveForm organizationId={organizationId} locationId={locationId} row={r} max={now}
                          onCancel={() => setGiving(null)}
                          onDone={(given, left) => {
                            setGiving(null);
                            setDone(t("pharmacy.done", { qty: qty(given, r.item.unit), item: r.item.name, left: qty(left, r.item.unit) }));
                            void refresh();
                          }} />
                      </td>
                    </tr>
                  );
                }
                return (
                  <Fragment key={r.item.id}>
                    <tr className="border-b border-line-soft">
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
                      <td className="px-4 py-2 whitespace-nowrap">
                        <MedicinePriceCell organizationId={organizationId} item={r.item} currency={currency} canPrice={canPrice}
                          onChanged={() => void refresh()} />
                        {" "}<PrescriptionOnlyFlag organizationId={organizationId} item={r.item} canChange={canPrice}
                          onChanged={() => void refresh()} />
                      </td>
                      <td className="px-4 py-2 text-right whitespace-nowrap">
                        {canRecall && r.lots.some((l) => l.batchNumber) && (
                          <Button size="sm" variant="secondary" aria-label={`${t("pharmacy.recall")} · ${r.item.name}`}
                            onClick={() => setRecall(recall === r.item.id ? null : r.item.id)}>
                            {t("pharmacy.recall")}
                          </Button>
                        )}{" "}
                        {canGive && now > 0 && (
                          <Button size="sm" variant="secondary" aria-label={`${t("pharmacy.give")} ${r.item.name}`}
                            onClick={() => { setGiving(r.item.id); setDone(null); }}>
                            {t("pharmacy.give")}
                          </Button>
                        )}
                      </td>
                    </tr>
                    {recall === r.item.id && (
                      <tr className="border-b border-line-soft bg-canvas">
                        <td colSpan={5} className="px-4 py-3">
                          <RecallPanel organizationId={organizationId} row={r} onClose={() => setRecall(null)} />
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
