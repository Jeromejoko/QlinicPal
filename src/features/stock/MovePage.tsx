import { PageHeader } from "@/components/ui/PageHeader";
import { useEffect, useState, type FormEvent } from "react";
import { Navigate, useSearchParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { SelectField, TextAreaField, TextField } from "@/components/ui/Field";
import { parseAmount } from "@/features/billing/amount";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import type { CurrencyCode } from "@/lib/money";
import { newIdempotencyKey } from "@/lib/supabase";
import {
  issueStock, loadSetup, OUT_REASONS, parseQuantity, receiveStock, stockOnHand, type Lot, type Moved, type OutReason, type Setup,
} from "./api";
import { useDay, useQuantity } from "./helpers";
import { transferStock } from "./moves-api";
import { StockTabs } from "./StockTabs";

type Mode = "in" | "out" | "transfer";

/** 08.04 / 08.05 / 08.06: stock in (with batch and expiry), stock out and transfers (first to expire goes first). */
export function MovePage() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const allowed = clinic?.permissions.has("stock.movement.post") ?? false;
  const [params, setParams] = useSearchParams();
  const asked = params.get("mode");
  const [setup, setSetup] = useState<Setup | null>(null);
  // Backlog task 13: the nurse records use only; receiving and moving between stores are for those who handle the kind.
  const canBringIn = !setup || setup.receiveKinds.length > 0;
  const mode: Mode = !canBringIn ? "out" : asked === "out" || asked === "transfer" ? asked : "in";
  const [done, setDone] = useState<{ mode: Mode; moved: Moved; to?: { name: string; onHand: number } } | null>(null);

  useEffect(() => {
    if (!organizationId || !allowed) return;
    loadSetup(organizationId).then(setSetup, () => setSetup(null));
  }, [organizationId, allowed]);

  if (clinic && !allowed) return <Navigate to="/stock" replace />;
  const choose = (m: Mode) => { setDone(null); setParams(m === "in" ? {} : { mode: m }); };

  return (
    <div className="flex max-w-3xl flex-col gap-5">
      <PageHeader title={t("nav.stock")}><StockTabs /></PageHeader>
      <div className="flex gap-2" role="group" aria-label={t("stock.tabMove")}>
        {canBringIn && (
          <Button size="sm" variant={mode === "in" ? "primary" : "secondary"} aria-pressed={mode === "in"} onClick={() => choose("in")}>
            {t("stock.in")}</Button>
        )}
        <Button size="sm" variant={mode === "out" ? "primary" : "secondary"} aria-pressed={mode === "out"} onClick={() => choose("out")}>
          {t("stock.out")}</Button>
        {canBringIn && (
          <Button size="sm" variant={mode === "transfer" ? "primary" : "secondary"} aria-pressed={mode === "transfer"}
            onClick={() => choose("transfer")}>{t("stock.transfer")}</Button>
        )}
      </div>
      {setup && setup.items.filter((i) => !i.archived).length === 0 && <Alert>{t("stock.noItems")}</Alert>}
      {setup && setup.locations.filter((l) => !l.archived).length === 0 && <Alert>{t("stock.noLocations")}</Alert>}
      {setup && organizationId && (mode === "in"
        ? <ReceiveForm key="in" organizationId={organizationId} setup={setup} currency={(clinic?.defaultCurrency ?? "XAF") as CurrencyCode}
            onDone={(m) => setDone({ mode: "in", moved: m })} />
        : mode === "out"
          ? <IssueForm key="out" organizationId={organizationId} setup={setup} onDone={(m) => setDone({ mode: "out", moved: m })} />
          : <TransferForm key="transfer" organizationId={organizationId} setup={setup}
              onDone={(m, to) => setDone({ mode: "transfer", moved: m, to })} />)}
      {done && <DoneCard mode={done.mode} moved={done.moved} to={done.to} />}
    </div>
  );
}

function useLocationItem(setup: Setup, bringIn = false) {
  const locations = setup.locations.filter((l) => !l.archived);
  const items = setup.items.filter((i) => !i.archived && (!bringIn || setup.receiveKinds.includes(i.categoryKind)));
  const [locationId, setLocationId] = useState(locations.length === 1 ? locations[0]!.id : "");
  const [itemId, setItemId] = useState("");
  return { locations, items, locationId, setLocationId, itemId, setItemId, item: items.find((i) => i.id === itemId),
    location: locations.find((l) => l.id === locationId) };
}

function LocationItemFields({ f }: { f: ReturnType<typeof useLocationItem> }) {
  const { t } = useI18n();
  return (
    <>
      <SelectField label={t("stock.location")} value={f.locationId} onChange={(e) => f.setLocationId(e.target.value)}>
        <option value="">{t("expense.choose")}</option>
        {f.locations.map((l) => <option key={l.id} value={l.id}>{l.name} · {l.siteName}</option>)}
      </SelectField>
      <SelectField label={t("stock.item")} value={f.itemId} onChange={(e) => f.setItemId(e.target.value)}>
        <option value="">{t("expense.choose")}</option>
        {f.items.map((i) => <option key={i.id} value={i.id}>{i.name}{i.code ? ` (${i.code})` : ""}</option>)}
      </SelectField>
    </>
  );
}

function ReceiveForm({ organizationId, setup, currency, onDone }: {
  organizationId: string; setup: Setup; currency: CurrencyCode; onDone: (m: Moved) => void;
}) {
  const { t } = useI18n();
  const f = useLocationItem(setup, true);
  const [quantity, setQuantity] = useState("");
  const [batch, setBatch] = useState("");
  const [expiry, setExpiry] = useState("");
  const [cost, setCost] = useState("");
  const [supplierId, setSupplierId] = useState("");
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [idem, setIdem] = useState(newIdempotencyKey);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const q = parseQuantity(quantity);
    if (!f.locationId) return setError("stock.locationRequired");
    if (!f.item) return setError("stock.itemRequired");
    if (q === null) return setError("stock.quantityRequired");
    if (f.item.tracksBatches && (!batch.trim() || !expiry)) return setError("error.BATCH_REQUIRED");
    const unitCost = cost.trim() ? parseAmount(cost.trim(), currency) : null;
    if (cost.trim() && unitCost === null) return setError("stock.costInvalid");
    setBusy(true);
    setError(null);
    try {
      onDone(await receiveStock(organizationId, { locationId: f.locationId, itemId: f.item.id, quantity: q, batchNumber: batch,
        expiryDate: expiry, unitCostMinor: unitCost, supplierId: supplierId || null, reference, note }, idem));
      setQuantity("");
      setBatch("");
      setExpiry("");
      setCost("");
      setNote("");
      setIdem(newIdempotencyKey());
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="p-5">
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4" aria-label={t("stock.in")}>
        <h2 className="text-lg font-bold">{t("stock.in")}</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <LocationItemFields f={f} />
          <TextField label={f.item ? t("stock.quantityIn", { unit: f.item.unit }) : t("stock.quantity")} inputMode="decimal"
            value={quantity} onChange={(e) => setQuantity(e.target.value)} />
          {f.item?.tracksBatches !== false && (
            <>
              <TextField label={t("stock.batch")} value={batch} maxLength={40} onChange={(e) => setBatch(e.target.value)} />
              <TextField type="date" label={t("stock.expiry")} value={expiry} onChange={(e) => setExpiry(e.target.value)} />
            </>
          )}
          <TextField label={t("stock.unitCost")} inputMode="numeric" value={cost} onChange={(e) => setCost(e.target.value)} />
          <SelectField label={t("stock.supplier")} value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
            <option value="">{t("stock.noSupplier")}</option>
            {setup.suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </SelectField>
          <TextField label={t("stock.reference")} value={reference} maxLength={60} onChange={(e) => setReference(e.target.value)} />
        </div>
        <TextAreaField label={t("stock.note")} value={note} maxLength={300} rows={2} onChange={(e) => setNote(e.target.value)} />
        {error && <Alert>{t(error)}</Alert>}
        <div><Button type="submit" disabled={busy}>{t("stock.saveIn")}</Button></div>
      </form>
    </Card>
  );
}

function IssueForm({ organizationId, setup, onDone }: { organizationId: string; setup: Setup; onDone: (m: Moved) => void }) {
  const { t } = useI18n();
  const qty = useQuantity();
  const day = useDay();
  const f = useLocationItem(setup);
  const [lots, setLots] = useState<Lot[] | null>(null);
  const [quantity, setQuantity] = useState("");
  const [lotId, setLotId] = useState("");
  const [reason, setReason] = useState<OutReason>("care");
  const [departmentId, setDepartmentId] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [idem, setIdem] = useState(newIdempotencyKey);
  const { locationId, itemId } = f;

  useEffect(() => {
    if (!locationId || !itemId) return;
    let live = true;
    stockOnHand(organizationId, null, locationId).then((r) => {
      if (live) setLots(r.find((x) => x.item.id === itemId)?.lots ?? []);
    }, () => live && setLots(null));
    return () => { live = false; };
  }, [organizationId, locationId, itemId]);

  const shownLots = locationId && itemId ? lots : null;
  const usable = (shownLots ?? []).filter((l) => !l.expired);
  const available = usable.reduce((a, l) => a + l.quantity, 0);
  const expired = (shownLots ?? []).filter((l) => l.expired).reduce((a, l) => a + l.quantity, 0);
  const departments = setup.departments.filter((d) => d.facilityId === f.location?.facilityId);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const q = parseQuantity(quantity);
    if (!f.locationId) return setError("stock.locationRequired");
    if (!f.item) return setError("stock.itemRequired");
    if (q === null) return setError("stock.quantityRequired");
    if (reason === "department" && !departmentId) return setError("error.DEPARTMENT_REQUIRED");
    if (reason === "other" && note.trim().length < 3) return setError("stock.noteRequired");
    setBusy(true);
    setError(null);
    try {
      const moved = await issueStock(organizationId, { locationId: f.locationId, itemId: f.item.id, quantity: q, lotId: lotId || null,
        reason, departmentId: departmentId || null, note }, idem);
      onDone(moved);
      setLots(moved.lots);
      setQuantity("");
      setLotId("");
      setNote("");
      setIdem(newIdempotencyKey());
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="p-5">
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4" aria-label={t("stock.out")}>
        <h2 className="text-lg font-bold">{t("stock.out")}</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <LocationItemFields f={f} />
        </div>
        {f.item && shownLots && (
          <p className="text-sm" role="status">
            {t("stock.available", { qty: qty(available, f.item.unit) })}
            {expired > 0 && <>{" "}<Badge tone="danger">{t("stock.expiredQty", { qty: qty(expired) })}</Badge></>}
          </p>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField label={f.item ? t("stock.quantityIn", { unit: f.item.unit }) : t("stock.quantity")} inputMode="decimal"
            value={quantity} onChange={(e) => setQuantity(e.target.value)} />
          {f.item?.tracksBatches && (
            <SelectField label={t("stock.batch")} value={lotId} onChange={(e) => setLotId(e.target.value)}>
              <option value="">{t("stock.firstToExpire")}</option>
              {usable.map((l) => <option key={l.lotId} value={l.lotId}>
                {l.batchNumber} · {l.expiryDate ? day(l.expiryDate) : "—"} · {qty(l.quantity)}</option>)}
            </SelectField>
          )}
          <SelectField label={t("stock.reason")} value={reason} onChange={(e) => setReason(e.target.value as OutReason)}>
            {OUT_REASONS.map((r) => <option key={r} value={r}>{t(`stock.reason.${r}`)}</option>)}
          </SelectField>
          {reason === "department" && (
            <SelectField label={t("stock.department")} value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
              <option value="">{t("expense.choose")}</option>
              {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </SelectField>
          )}
        </div>
        <TextAreaField label={reason === "other" ? t("stock.noteWhy") : t("stock.note")} value={note} maxLength={300} rows={2}
          onChange={(e) => setNote(e.target.value)} />
        {error && <Alert>{t(error)}</Alert>}
        <div><Button type="submit" disabled={busy}>{t("stock.saveOut")}</Button></div>
      </form>
    </Card>
  );
}

function TransferForm({ organizationId, setup, onDone }: {
  organizationId: string; setup: Setup; onDone: (m: Moved, to: { name: string; onHand: number }) => void;
}) {
  const { t } = useI18n();
  const qty = useQuantity();
  const day = useDay();
  const f = useLocationItem(setup, true);
  const [toId, setToId] = useState("");
  const [lots, setLots] = useState<Lot[] | null>(null);
  const [quantity, setQuantity] = useState("");
  const [lotId, setLotId] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [idem, setIdem] = useState(newIdempotencyKey);
  const { locationId, itemId } = f;

  useEffect(() => {
    if (!locationId || !itemId) return;
    let live = true;
    stockOnHand(organizationId, null, locationId).then((r) => {
      if (live) setLots(r.find((x) => x.item.id === itemId)?.lots ?? []);
    }, () => live && setLots(null));
    return () => { live = false; };
  }, [organizationId, locationId, itemId]);

  const shownLots = locationId && itemId ? lots : null;
  const usable = (shownLots ?? []).filter((l) => !l.expired);
  const available = usable.reduce((a, l) => a + l.quantity, 0);
  // Only a location of the same site can receive.
  const targets = f.locations.filter((l) => l.id !== locationId && l.facilityId === f.location?.facilityId);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const q = parseQuantity(quantity);
    if (!f.locationId) return setError("stock.locationRequired");
    if (!toId) return setError("stock.toRequired");
    if (!f.item) return setError("stock.itemRequired");
    if (q === null) return setError("stock.quantityRequired");
    setBusy(true);
    setError(null);
    try {
      const moved = await transferStock(organizationId, { fromLocationId: f.locationId, toLocationId: toId, itemId: f.item.id,
        quantity: q, lotId: lotId || null, note }, idem);
      onDone(moved, { name: moved.toLocation.name, onHand: moved.toOnHand });
      setLots(moved.lots);
      setQuantity("");
      setLotId("");
      setNote("");
      setIdem(newIdempotencyKey());
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="p-5">
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4" aria-label={t("stock.transfer")}>
        <h2 className="text-lg font-bold">{t("stock.transfer")}</h2>
        <p className="text-sm text-muted">{t("stock.transferIntro")}</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField label={t("stock.from")} value={f.locationId} onChange={(e) => { f.setLocationId(e.target.value); setToId(""); }}>
            <option value="">{t("expense.choose")}</option>
            {f.locations.map((l) => <option key={l.id} value={l.id}>{l.name} · {l.siteName}</option>)}
          </SelectField>
          <SelectField label={t("stock.to")} value={toId} onChange={(e) => setToId(e.target.value)} disabled={!f.locationId}>
            <option value="">{t("expense.choose")}</option>
            {targets.map((l) => <option key={l.id} value={l.id}>{l.name}{l.departmentName ? ` · ${l.departmentName}` : ""}</option>)}
          </SelectField>
          <SelectField label={t("stock.item")} value={f.itemId} onChange={(e) => f.setItemId(e.target.value)}>
            <option value="">{t("expense.choose")}</option>
            {f.items.map((i) => <option key={i.id} value={i.id}>{i.name}{i.code ? ` (${i.code})` : ""}</option>)}
          </SelectField>
        </div>
        {f.item && shownLots && <p className="text-sm" role="status">{t("stock.available", { qty: qty(available, f.item.unit) })}</p>}
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField label={f.item ? t("stock.quantityIn", { unit: f.item.unit }) : t("stock.quantity")} inputMode="decimal"
            value={quantity} onChange={(e) => setQuantity(e.target.value)} />
          {f.item?.tracksBatches && (
            <SelectField label={t("stock.batch")} value={lotId} onChange={(e) => setLotId(e.target.value)}>
              <option value="">{t("stock.firstToExpire")}</option>
              {usable.map((l) => <option key={l.lotId} value={l.lotId}>
                {l.batchNumber} · {l.expiryDate ? day(l.expiryDate) : "—"} · {qty(l.quantity)}</option>)}
            </SelectField>
          )}
        </div>
        <TextAreaField label={t("stock.note")} value={note} maxLength={300} rows={2} onChange={(e) => setNote(e.target.value)} />
        {error && <Alert>{t(error)}</Alert>}
        <div><Button type="submit" disabled={busy}>{t("stock.saveTransfer")}</Button></div>
      </form>
    </Card>
  );
}

function DoneCard({ mode, moved, to }: { mode: Mode; moved: Moved; to?: { name: string; onHand: number } }) {
  const { t } = useI18n();
  const qty = useQuantity();
  const day = useDay();
  return (
    <Card className="flex flex-col gap-2 p-5" role="region" aria-label={t("stock.doneTitle")}>
      <h2 className="font-bold">{mode === "transfer" && to
        ? t("stock.doneTransfer", { item: moved.item.name, from: moved.location.name, to: to.name })
        : t(mode === "in" ? "stock.doneIn" : "stock.doneOut", { item: moved.item.name, location: moved.location.name })}</h2>
      <ul className="flex flex-col gap-0.5 text-sm">
        {moved.moved.map((m) => (
          <li key={m.lotId}>
            {qty(Math.abs(m.quantity), moved.item.unit)}
            {m.batchNumber && ` · ${t("stock.batch")} ${m.batchNumber}`}
            {m.expiryDate && ` · ${t("stock.expiresOn", { date: day(m.expiryDate) })}`}
          </li>
        ))}
      </ul>
      <p className="font-semibold">{t("stock.nowOnHand", { qty: qty(moved.onHand, moved.item.unit) })}
        {mode === "transfer" && to && <> · {t("stock.nowAt", { location: to.name, qty: qty(to.onHand, moved.item.unit) })}</>}</p>
    </Card>
  );
}
