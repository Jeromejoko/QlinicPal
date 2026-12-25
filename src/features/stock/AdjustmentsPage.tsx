import { PageHeader } from "@/components/ui/PageHeader";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Navigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { SelectField, TextAreaField, TextField } from "@/components/ui/Field";
import { isoDay, useWhen } from "@/features/finance/helpers";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { loadSetup, parseQuantity, stockOnHand, type Lot, type Setup } from "./api";
import { STATUS_TONE, useDay, useQuantity } from "./helpers";
import {
  ADJUSTMENT_REASONS, cancelAdjustment, decideAdjustment, listAdjustments, requestAdjustment, type Adjustment, type AdjustmentReason,
} from "./moves-api";
import { StockTabs } from "./StockTabs";

/** 08.12: write-offs (expired, damaged, lost) and corrections, asked by the storekeeper and approved by someone else. */
export function AdjustmentsPage() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const p = clinic?.permissions;
  const canAsk = p?.has("stock.adjust.request") ?? false;
  const allowed = canAsk || (p?.has("stock.adjust.approve") ?? false);
  const today = new Date();
  const [from, setFrom] = useState(isoDay(new Date(today.getFullYear(), today.getMonth(), 1)));
  const [to, setTo] = useState(isoDay(today));
  const [rows, setRows] = useState<Adjustment[] | null>(null);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);

  const refresh = useCallback(async () => {
    if (!organizationId) return;
    try {
      setRows(await listAdjustments(organizationId, from, to));
      setError(null);
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
  }, [organizationId, from, to]);

  useEffect(() => {
    if (!organizationId || !allowed) return;
    if (canAsk) loadSetup(organizationId).then(setSetup, () => setSetup(null));
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- later lists load on "Show"
  }, [organizationId, allowed, canAsk]);

  if (clinic && !allowed) return <Navigate to="/stock" replace />;
  const pending = rows?.filter((r) => r.status === "pending") ?? [];
  const decided = rows?.filter((r) => r.status !== "pending") ?? [];
  return (
    <div className="flex max-w-4xl flex-col gap-5">
      <PageHeader title={t("nav.stock")}><StockTabs /></PageHeader>
      <p className="text-muted">{t("stockAdjust.intro")}</p>
      {canAsk && setup && organizationId && <RequestForm organizationId={organizationId} setup={setup} onDone={() => void refresh()} />}
      {error && <Alert>{t(error)}</Alert>}
      <Card className="flex flex-col gap-3 p-5">
        <h2 className="text-lg font-bold">{t("stockAdjust.waiting")}</h2>
        {rows && pending.length === 0 && <p className="text-muted">{t("stockAdjust.noneWaiting")}</p>}
        {organizationId && pending.length > 0 && (
          <ul className="flex flex-col">
            {pending.map((a) => <PendingRow key={a.id} organizationId={organizationId} a={a} onDone={() => void refresh()} />)}
          </ul>
        )}
      </Card>
      <form onSubmit={(e) => { e.preventDefault(); void refresh(); }} className="flex flex-wrap items-end gap-3"
        aria-label={t("stockAdjust.history")}>
        <div className="w-44"><TextField type="date" label={t("labRevenue.from")} value={from} onChange={(e) => setFrom(e.target.value)} /></div>
        <div className="w-44"><TextField type="date" label={t("labRevenue.to")} value={to} onChange={(e) => setTo(e.target.value)} /></div>
        <Button type="submit" variant="secondary">{t("labRevenue.show")}</Button>
      </form>
      {rows && decided.length === 0 && <p className="rounded-lg border border-dashed border-line p-4 text-muted">{t("stockAdjust.noHistory")}</p>}
      {decided.length > 0 && <History rows={decided} />}
    </div>
  );
}

function Summary({ a }: { a: Adjustment }) {
  const { t } = useI18n();
  const qty = useQuantity();
  const day = useDay();
  return (
    <div className="flex flex-col gap-0.5">
      <p className="text-[15px] font-bold">
        <span className={a.quantity > 0 ? "text-success" : "text-danger"}>{a.quantity > 0 ? "+" : "−"}{qty(Math.abs(a.quantity), a.unit)}</span>
        {" "}{a.itemName}
      </p>
      <p className="text-sm">
        {t(`stock.reason.${a.reason}`)} · {a.locationName}
        {a.batchNumber && <> · {t("stock.batch")} <span className="font-mono">{a.batchNumber}</span></>}
        {a.expiryDate && ` · ${day(a.expiryDate)}`}
      </p>
      <p className="text-sm text-muted">{a.note}</p>
    </div>
  );
}

function PendingRow({ organizationId, a, onDone }: { organizationId: string; a: Adjustment; onDone: () => void }) {
  const { t } = useI18n();
  const qty = useQuantity();
  const when = useWhen();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      onDone();
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="flex flex-col gap-3 border-t border-line-soft py-4 first:border-t-0" data-testid="pending-adjustment">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <Summary a={a} />
        <div className="text-right text-sm text-muted">
          <p>{t("approvals.askedBy", { name: a.requestedByName ?? "?", date: when(a.requestedAt, a.timezone) })}</p>
          <p>{t("stockAdjust.held", { qty: qty(a.held, a.unit) })}</p>
        </div>
      </div>
      {a.canDecide && (
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-56 flex-1">
            <TextField label={t("approvals.note")} value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
          </div>
          <Button variant="danger" disabled={busy}
            onClick={() => (note.trim().length < 3 ? setError("stockAdjust.rejectWhy")
              : void run(() => decideAdjustment(organizationId, a, false, note, newIdempotencyKey())))}>
            {t("approvals.reject")}</Button>
          <Button disabled={busy} onClick={() => void run(() => decideAdjustment(organizationId, a, true, note, newIdempotencyKey()))}>
            {t("approvals.approve")}</Button>
        </div>
      )}
      {a.canCancel && (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm text-muted">{t("stockAdjust.waitsForOther")}</p>
          <Button size="sm" variant="secondary" disabled={busy}
            onClick={() => void run(() => cancelAdjustment(organizationId, a, newIdempotencyKey()))}>{t("stockAdjust.withdraw")}</Button>
        </div>
      )}
      {!a.canDecide && !a.canCancel && <p className="text-sm text-muted">{t("approvals.notYours")}</p>}
      {error && <Alert>{t(error)}</Alert>}
    </li>
  );
}

function History({ rows }: { rows: Adjustment[] }) {
  const { t } = useI18n();
  const when = useWhen();
  return (
    <div className="overflow-x-auto rounded-card border-2 border-ink bg-surface">
      <table className="w-full text-left text-[15px]" data-testid="adjustments">
        <thead>
          <tr className="border-b border-line text-sm text-muted">
            <th className="px-4 py-2 font-semibold">{t("journal.date")}</th>
            <th className="px-4 py-2 font-semibold">{t("stock.item")}</th>
            <th className="px-4 py-2 font-semibold">{t("stockAdjust.status")}</th>
            <th className="px-4 py-2 font-semibold">{t("stockAdjust.decision")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((a) => (
            <tr key={a.id} className="border-b border-line-soft align-top">
              <td className="px-4 py-2 whitespace-nowrap text-sm">{when(a.requestedAt, a.timezone)}
                <span className="block text-muted">{a.requestedByName}</span></td>
              <td className="px-4 py-2"><Summary a={a} /></td>
              <td className="px-4 py-2"><Badge tone={STATUS_TONE[a.status]}>{t(`stockAdjust.status.${a.status}`)}</Badge></td>
              <td className="px-4 py-2 text-sm">
                {a.decidedByName && <span className="block">{a.decidedByName}{a.decidedAt && ` · ${when(a.decidedAt, a.timezone)}`}</span>}
                {a.decisionNote && <span className="block text-muted">{a.decisionNote}</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function RequestForm({ organizationId, setup, onDone }: { organizationId: string; setup: Setup; onDone: () => void }) {
  const { t } = useI18n();
  const qty = useQuantity();
  const day = useDay();
  const locations = setup.locations.filter((l) => !l.archived);
  const items = setup.items.filter((i) => !i.archived);
  const [locationId, setLocationId] = useState(locations.length === 1 ? locations[0]!.id : "");
  const [itemId, setItemId] = useState("");
  const [lots, setLots] = useState<Lot[] | null>(null);
  const [lotId, setLotId] = useState("");
  const [reason, setReason] = useState<AdjustmentReason>("expired");
  const [direction, setDirection] = useState<"down" | "up">("down");
  const [quantity, setQuantity] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<TranslationKey | null>(null);
  const [notice, setNotice] = useState(false);
  const [busy, setBusy] = useState(false);
  const [idem, setIdem] = useState(newIdempotencyKey);
  const item = items.find((i) => i.id === itemId);

  useEffect(() => {
    if (!locationId || !itemId) return;
    let live = true;
    stockOnHand(organizationId, null, locationId).then((r) => {
      if (live) setLots(r.find((x) => x.item.id === itemId)?.lots ?? []);
    }, () => live && setLots(null));
    return () => { live = false; };
  }, [organizationId, locationId, itemId]);
  const shownLots = locationId && itemId ? (lots ?? []) : [];

  async function submit(event: FormEvent) {
    event.preventDefault();
    const q = parseQuantity(quantity);
    if (!locationId) return setError("stock.locationRequired");
    if (!item) return setError("stock.itemRequired");
    if (!lotId) return setError("stockAdjust.batchRequired");
    if (q === null) return setError("stock.quantityRequired");
    if (note.trim().length < 3) return setError("stock.noteRequired");
    setBusy(true);
    setError(null);
    setNotice(false);
    try {
      const up = reason === "correction" && direction === "up";
      await requestAdjustment(organizationId, { locationId, lotId, quantity: up ? q : -q, reason, note }, idem);
      setNotice(true);
      setQuantity("");
      setNote("");
      setLotId("");
      setIdem(newIdempotencyKey());
      onDone();
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="p-5">
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4" aria-label={t("stockAdjust.request")}>
        <h2 className="text-lg font-bold">{t("stockAdjust.request")}</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField label={t("stock.location")} value={locationId} onChange={(e) => { setLocationId(e.target.value); setLotId(""); }}>
            <option value="">{t("expense.choose")}</option>
            {locations.map((l) => <option key={l.id} value={l.id}>{l.name} · {l.siteName}</option>)}
          </SelectField>
          <SelectField label={t("stock.item")} value={itemId} onChange={(e) => { setItemId(e.target.value); setLotId(""); }}>
            <option value="">{t("expense.choose")}</option>
            {items.map((i) => <option key={i.id} value={i.id}>{i.name}{i.code ? ` (${i.code})` : ""}</option>)}
          </SelectField>
          <SelectField label={t("stock.batch")} value={lotId} onChange={(e) => setLotId(e.target.value)} disabled={!itemId}>
            <option value="">{t("expense.choose")}</option>
            {shownLots.map((l) => <option key={l.lotId} value={l.lotId}>
              {l.batchNumber ?? t("stockAdjust.noBatch")}{l.expiryDate ? ` · ${day(l.expiryDate)}` : ""} · {qty(l.quantity)}
              {l.expired ? ` · ${t("stock.expired")}` : ""}</option>)}
          </SelectField>
          <SelectField label={t("stock.reason")} value={reason} onChange={(e) => setReason(e.target.value as AdjustmentReason)}>
            {ADJUSTMENT_REASONS.map((r) => <option key={r} value={r}>{t(`stock.reason.${r}`)}</option>)}
          </SelectField>
          {reason === "correction" && (
            <SelectField label={t("stockAdjust.direction")} value={direction} onChange={(e) => setDirection(e.target.value as "down" | "up")}>
              <option value="down">{t("stockAdjust.less")}</option>
              <option value="up">{t("stockAdjust.more")}</option>
            </SelectField>
          )}
          <TextField label={item ? t("stock.quantityIn", { unit: item.unit }) : t("stock.quantity")} inputMode="decimal"
            value={quantity} onChange={(e) => setQuantity(e.target.value)} />
        </div>
        <TextAreaField label={t("stock.noteWhy")} value={note} maxLength={300} rows={2} onChange={(e) => setNote(e.target.value)} />
        {error && <Alert>{t(error)}</Alert>}
        {notice && <Alert tone="info">{t("stockAdjust.sent")}</Alert>}
        <div><Button type="submit" disabled={busy}>{t("stockAdjust.send")}</Button></div>
      </form>
    </Card>
  );
}
