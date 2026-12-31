import { PageHeader } from "@/components/ui/PageHeader";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Navigate, useSearchParams } from "react-router";
import { FilterLine } from "@/components/FilterLine";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { SelectField, TextField } from "@/components/ui/Field";
import { amountInput, parseAmount } from "@/features/billing/amount";
import { useMoney } from "@/features/billing/format";
import { isoDay, useWhen } from "@/features/finance/helpers";
import { listSuppliers, saveSupplier, type Supplier } from "@/features/finance/payables-api";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import type { CurrencyCode } from "@/lib/money";
import { newIdempotencyKey } from "@/lib/supabase";
import { loadSetup, parseQuantity, type Setup } from "./api";
import { canReadProcurement, useDay, useQuantity } from "./helpers";
import { endOrder, isOpenOrder, listOrders, placeOrder, receiveOrder, saveOrder, type OrderStatus, type PurchaseOrder } from "./purchasing-api";
import { StockTabs } from "./StockTabs";

const ORDER_TONE: Record<OrderStatus, "brand" | "success" | "neutral" | "danger"> = {
  draft: "neutral", ordered: "brand", partially_received: "brand", received: "success", cancelled: "neutral", closed: "neutral",
};

/** 08.14-08.16: suppliers, purchase orders and the goods received against them. */
export function OrdersPage() {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const allowed = canReadProcurement(clinic?.permissions);
  const canManage = clinic?.permissions.has("procurement.manage") ?? false;
  const currency = (clinic?.defaultCurrency ?? "XAF") as CurrencyCode;
  const today = new Date();
  const [from] = useState(isoDay(new Date(today.getFullYear(), today.getMonth() - 2, 1)));
  const [to] = useState(isoDay(today));
  const onlyOpen = useSearchParams()[0].get("show") === "open";
  const [read, setOrders] = useState<PurchaseOrder[] | null>(null);
  const orders = onlyOpen ? read?.filter((o) => isOpenOrder(o.status)) ?? null : read;
  const [setup, setSetup] = useState<Setup | null>(null);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [editing, setEditing] = useState<PurchaseOrder | "new" | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);

  const refresh = useCallback(async () => {
    if (!organizationId) return;
    try {
      setOrders((await listOrders(organizationId, from, to)).orders);
      setError(null);
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
  }, [organizationId, from, to]);
  const refreshSuppliers = useCallback(() => {
    if (organizationId && canManage) listSuppliers(organizationId).then(setSuppliers, () => setSuppliers([]));
  }, [organizationId, canManage]);

  useEffect(() => {
    if (!organizationId || !allowed) return;
    if (canManage) loadSetup(organizationId).then(setSetup, () => setSetup(null));
    refreshSuppliers();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    void refresh();
  }, [organizationId, allowed, canManage, refresh, refreshSuppliers]);

  if (clinic && !allowed) return <Navigate to="/stock" replace />;
  const active = suppliers.filter((s) => !s.archived);
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={t("nav.stock")}><StockTabs /></PageHeader>
      <p className="text-muted">{t("orders.intro")}</p>
      {error && <Alert>{t(error)}</Alert>}
      {canManage && organizationId && (
        <SuppliersCard organizationId={organizationId} suppliers={suppliers} onSaved={refreshSuppliers} />
      )}
      {canManage && setup && organizationId && !editing && (
        <div><Button onClick={() => setEditing("new")} disabled={active.length === 0}>{t("orders.new")}</Button></div>
      )}
      {canManage && setup && organizationId && editing && (
        <OrderForm organizationId={organizationId} setup={setup} suppliers={active} currency={currency}
          order={editing === "new" ? null : editing} onCancel={() => setEditing(null)}
          onSaved={() => { setEditing(null); void refresh(); }} />
      )}
      {onlyOpen && <FilterLine text="home.only.open" all="/stock/orders" />}
      {orders && orders.length === 0 && <p className="rounded-lg border border-dashed border-line p-4 text-muted">{t("orders.none")}</p>}
      {organizationId && orders?.map((o) => (
        <OrderCard key={`${o.id}-${o.rowVersion}`} organizationId={organizationId} order={o} setup={setup} currency={currency}
          onEdit={() => setEditing(o)} onDone={() => void refresh()} />
      ))}
    </div>
  );
}

function SuppliersCard({ organizationId, suppliers, onSaved }: { organizationId: string; suppliers: Supplier[]; onSaved: () => void }) {
  const { t } = useI18n();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (name.trim().length < 2) return setError("orders.supplierName");
    setBusy(true);
    setError(null);
    try {
      await saveSupplier(organizationId, { name, phone }, newIdempotencyKey());
      setName("");
      setPhone("");
      onSaved();
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="flex flex-col gap-3 p-5" role="region" aria-label={t("orders.suppliers")}>
      <h2 className="text-lg font-bold">{t("orders.suppliers")}</h2>
      {suppliers.length === 0
        ? <p className="text-sm text-muted">{t("orders.noSuppliers")}</p>
        : <p className="text-sm" data-testid="supplier-list">{suppliers.filter((s) => !s.archived)
            .map((s) => (s.phone ? `${s.name} (${s.phone})` : s.name)).join(" · ")}</p>}
      <form onSubmit={(e) => void submit(e)} className="flex flex-wrap items-end gap-3" aria-label={t("orders.addSupplier")}>
        <div className="w-72"><TextField label={t("orders.supplierNameLabel")} value={name} maxLength={120}
          onChange={(e) => setName(e.target.value)} /></div>
        <div className="w-48"><TextField label={t("orders.supplierPhone")} value={phone} maxLength={30}
          onChange={(e) => setPhone(e.target.value)} /></div>
        <Button type="submit" variant="secondary" disabled={busy}>{t("orders.addSupplier")}</Button>
      </form>
      {error && <Alert>{t(error)}</Alert>}
    </Card>
  );
}

type DraftLine = { itemId: string; quantity: string; cost: string };

function OrderForm({ organizationId, setup, suppliers, currency, order, onCancel, onSaved }: {
  organizationId: string; setup: Setup; suppliers: Supplier[]; currency: CurrencyCode; order: PurchaseOrder | null;
  onCancel: () => void; onSaved: () => void;
}) {
  const { t } = useI18n();
  const money = useMoney();
  const sites = [...new Map(setup.locations.filter((l) => !l.archived).map((l) => [l.facilityId, l.siteName])).entries()];
  const items = setup.items.filter((i) => !i.archived);
  const [facilityId, setFacilityId] = useState(order?.facilityId ?? (sites.length === 1 ? sites[0]![0] : ""));
  const [supplierId, setSupplierId] = useState(order?.supplierId ?? "");
  const [expected, setExpected] = useState(order?.expectedDate ?? "");
  const [note, setNote] = useState(order?.note ?? "");
  const [lines, setLines] = useState<DraftLine[]>(order
    ? order.lines.map((l) => ({ itemId: l.itemId, quantity: String(l.quantity).replace(".", ","), cost: amountInput(l.unitCostMinor, currency) }))
    : [{ itemId: "", quantity: "", cost: "" }]);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [idem] = useState(newIdempotencyKey);

  const parsed = lines.map((l) => ({ itemId: l.itemId, quantity: parseQuantity(l.quantity), cost: parseAmount(l.cost.trim(), currency) }));
  const total = parsed.reduce((a, l) => a + (l.quantity !== null && l.cost !== null ? Math.round(l.quantity * l.cost) : 0), 0);
  const set = (index: number, patch: Partial<DraftLine>) => setLines(lines.map((l, i) => (i === index ? { ...l, ...patch } : l)));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!facilityId) return setError("orders.siteRequired");
    if (!supplierId) return setError("orders.supplierRequired");
    if (parsed.some((l) => !l.itemId)) return setError("stock.itemRequired");
    if (parsed.some((l) => l.quantity === null)) return setError("stock.quantityRequired");
    if (parsed.some((l) => l.cost === null)) return setError("orders.costRequired");
    if (new Set(parsed.map((l) => l.itemId)).size !== parsed.length) return setError("reagents.twice");
    setBusy(true);
    setError(null);
    try {
      await saveOrder(organizationId, { order, facilityId, supplierId, expectedDate: expected, note,
        lines: parsed.map((l) => ({ itemId: l.itemId, quantity: l.quantity!, unitCostMinor: l.cost! })) }, idem);
      onSaved();
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="p-5">
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4" aria-label={t("orders.form")}>
        <h2 className="text-lg font-bold">{order ? order.orderNumber : t("orders.new")}</h2>
        <div className="grid gap-4 sm:grid-cols-3">
          {sites.length > 1 && !order && (
            <SelectField label={t("alerts.site")} value={facilityId} onChange={(e) => setFacilityId(e.target.value)}>
              <option value="">{t("expense.choose")}</option>
              {sites.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </SelectField>
          )}
          <SelectField label={t("stock.supplier")} value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
            <option value="">{t("expense.choose")}</option>
            {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </SelectField>
          <TextField type="date" label={t("orders.expected")} value={expected} onChange={(e) => setExpected(e.target.value)} />
        </div>
        <div className="flex flex-col gap-2">
          {lines.map((l, index) => (
            <div key={index} className="flex flex-wrap items-end gap-2" data-testid="order-line">
              <label className="flex flex-col gap-1 text-sm font-semibold">
                {t("stock.item")}
                <select className="h-11 w-72 rounded-lg border border-line bg-surface px-3 font-normal" value={l.itemId}
                  onChange={(e) => set(index, { itemId: e.target.value })}>
                  <option value="">{t("expense.choose")}</option>
                  {items.map((i) => <option key={i.id} value={i.id}>{i.name} ({i.unit})</option>)}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-sm font-semibold">
                {t("stock.quantity")}
                <input className="h-11 w-28 rounded-lg border border-line bg-surface px-3 text-right font-normal" inputMode="decimal"
                  value={l.quantity} onChange={(e) => set(index, { quantity: e.target.value })} />
              </label>
              <label className="flex flex-col gap-1 text-sm font-semibold">
                {t("orders.unitCost")}
                <input className="h-11 w-32 rounded-lg border border-line bg-surface px-3 text-right font-normal" inputMode="numeric"
                  value={l.cost} onChange={(e) => set(index, { cost: e.target.value })} />
              </label>
              {lines.length > 1 && (
                <Button size="sm" variant="secondary" onClick={() => setLines(lines.filter((_, i) => i !== index))}>
                  {t("reagents.remove")}</Button>
              )}
            </div>
          ))}
          {lines.length < 50 && (
            <div><Button size="sm" variant="secondary" onClick={() => setLines([...lines, { itemId: "", quantity: "", cost: "" }])}>
              {t("orders.addLine")}</Button></div>
          )}
        </div>
        <TextField label={t("stock.note")} value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
        <p className="font-semibold" role="status">{t("orders.total", { amount: money(total, currency) })}</p>
        {error && <Alert>{t(error)}</Alert>}
        <div className="flex gap-2">
          <Button type="submit" disabled={busy}>{t("orders.saveDraft")}</Button>
          <Button variant="secondary" onClick={onCancel}>{t("common.cancel")}</Button>
        </div>
      </form>
    </Card>
  );
}

function OrderCard({ organizationId, order, setup, currency, onEdit, onDone }: {
  organizationId: string; order: PurchaseOrder; setup: Setup | null; currency: CurrencyCode; onEdit: () => void; onDone: () => void;
}) {
  const { t } = useI18n();
  const qty = useQuantity();
  const money = useMoney();
  const when = useWhen();
  const [open, setOpen] = useState(order.status === "draft" || order.status === "ordered" || order.status === "partially_received");
  const [receiving, setReceiving] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);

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
  const ending = order.canCancel || order.canClose;
  const needsNote = order.status !== "draft";

  return (
    <Card className="flex flex-col gap-3 p-5" role="region" aria-label={order.orderNumber}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-bold"><span className="font-mono">{order.orderNumber}</span> · {order.supplierName}</h2>
          <p className="text-sm text-muted">
            {order.siteName} · {t("orders.createdBy", { name: order.createdByName ?? "?", date: when(order.createdAt, order.timezone) })}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <span className="font-semibold">{money(order.totalMinor, order.currency)}</span>
          <Badge tone={ORDER_TONE[order.status]}>{t(`orders.status.${order.status}`)}</Badge>
          <Button size="sm" variant="secondary" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? t("orders.hide") : t("orders.show")}</Button>
        </div>
      </div>
      {open && (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[15px]" data-testid="order-lines">
              <thead>
                <tr className="border-b border-line text-sm text-muted">
                  <th className="py-2 pr-4 font-semibold">{t("stock.item")}</th>
                  <th className="py-2 pr-4 text-right font-semibold">{t("orders.ordered")}</th>
                  <th className="py-2 pr-4 text-right font-semibold">{t("orders.received")}</th>
                  <th className="py-2 pr-4 text-right font-semibold">{t("orders.unitCost")}</th>
                  <th className="py-2 text-right font-semibold">{t("orders.lineTotal")}</th>
                </tr>
              </thead>
              <tbody>
                {order.lines.map((l) => (
                  <tr key={l.id} className="border-b border-line-soft">
                    <th scope="row" className="py-2 pr-4 text-left font-semibold">{l.itemName}</th>
                    <td className="py-2 pr-4 text-right whitespace-nowrap">{qty(l.quantity, l.unit)}</td>
                    <td className="py-2 pr-4 text-right whitespace-nowrap">{l.receivedQuantity > 0 ? qty(l.receivedQuantity, l.unit) : "—"}</td>
                    <td className="py-2 pr-4 text-right whitespace-nowrap">{money(l.unitCostMinor, order.currency)}</td>
                    <td className="py-2 text-right whitespace-nowrap">{money(l.lineTotalMinor, order.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {order.receipts.length > 0 && (
            <ul className="flex flex-col gap-1 text-sm" aria-label={t("orders.receipts")}>
              {order.receipts.map((g) => (
                <li key={g.id}>
                  <span className="font-mono">{g.receiptNumber}</span> · {when(g.receivedAt, order.timezone)} · {g.locationName}
                  {g.reference && ` · ${g.reference}`} · {money(g.valueMinor, order.currency)} · {g.receivedByName}
                </li>
              ))}
            </ul>
          )}
          {order.endNote && <p className="text-sm text-muted">{order.endNote}</p>}
          <div className="flex flex-wrap items-end gap-3">
            {order.canEdit && <Button variant="secondary" disabled={busy} onClick={onEdit}>{t("orders.edit")}</Button>}
            {order.canEdit && (
              <Button disabled={busy} onClick={() => void run(() => placeOrder(organizationId, order, newIdempotencyKey()))}>
                {t("orders.place")}</Button>
            )}
            {order.canReceive && !receiving && <Button disabled={busy} onClick={() => setReceiving(true)}>{t("orders.receive")}</Button>}
            {ending && needsNote && (
              <div className="w-72"><TextField label={t("orders.endWhy")} value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} /></div>
            )}
            {ending && (
              <Button variant="danger" disabled={busy} onClick={() => (needsNote && note.trim().length < 3 ? setError("stock.noteRequired")
                : void run(() => endOrder(organizationId, order, note, newIdempotencyKey())))}>
                {order.canClose ? t("orders.close") : t("orders.cancel")}</Button>
            )}
          </div>
          {receiving && setup && (
            <ReceiveForm organizationId={organizationId} order={order} setup={setup} currency={currency}
              onCancel={() => setReceiving(false)} onDone={onDone} />
          )}
          {error && <Alert>{t(error)}</Alert>}
        </>
      )}
    </Card>
  );
}

type ReceiveLine = { lineId: string; quantity: string; batch: string; expiry: string; cost: string };

function ReceiveForm({ organizationId, order, setup, currency, onCancel, onDone }: {
  organizationId: string; order: PurchaseOrder; setup: Setup; currency: CurrencyCode; onCancel: () => void; onDone: () => void;
}) {
  const { t } = useI18n();
  const qty = useQuantity();
  const day = useDay();
  const locations = setup.locations.filter((l) => !l.archived && l.facilityId === order.facilityId);
  const open = order.lines.filter((l) => l.receivedQuantity < l.quantity);
  const [locationId, setLocationId] = useState(locations.length === 1 ? locations[0]!.id : "");
  const [reference, setReference] = useState("");
  const [lines, setLines] = useState<ReceiveLine[]>(open.map((l) => ({ lineId: l.id,
    quantity: String(Math.round((l.quantity - l.receivedQuantity) * 1000) / 1000).replace(".", ","), batch: "", expiry: "",
    cost: amountInput(l.unitCostMinor, currency) })));
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [idem] = useState(newIdempotencyKey);
  const set = (index: number, patch: Partial<ReceiveLine>) => setLines(lines.map((l, i) => (i === index ? { ...l, ...patch } : l)));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!locationId) return setError("stock.locationRequired");
    const out = [];
    for (const [index, l] of lines.entries()) {
      const raw = l.quantity.trim();
      if (raw === "" || raw === "0") continue;
      const q = parseQuantity(raw);
      if (q === null) return setError("stock.quantityRequired");
      const line = open[index]!;
      if (line.tracksBatches && (!l.batch.trim() || !l.expiry)) return setError("error.BATCH_REQUIRED");
      const cost = parseAmount(l.cost.trim(), currency);
      if (cost === null) return setError("orders.costRequired");
      out.push({ lineId: l.lineId, quantity: q, batchNumber: l.batch, expiryDate: l.expiry, unitCostMinor: cost });
    }
    if (out.length === 0) return setError("error.ORDER_EMPTY");
    setBusy(true);
    setError(null);
    try {
      await receiveOrder(organizationId, order, { locationId, reference, note: "", lines: out }, idem);
      onDone();
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3 rounded-card border border-line p-4"
      aria-label={t("orders.receiveTitle", { number: order.orderNumber })}>
      <h3 className="font-bold">{t("orders.receiveTitle", { number: order.orderNumber })}</h3>
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField label={t("stock.location")} value={locationId} onChange={(e) => setLocationId(e.target.value)}>
          <option value="">{t("expense.choose")}</option>
          {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </SelectField>
        <TextField label={t("orders.deliveryNote")} value={reference} maxLength={60} onChange={(e) => setReference(e.target.value)} />
      </div>
      {open.map((line, index) => (
        <fieldset key={line.id} className="flex flex-wrap items-end gap-2 border-t border-line-soft pt-3">
          <legend className="text-sm font-semibold">
            {line.itemName} · {t("orders.remaining", { qty: qty(line.quantity - line.receivedQuantity, line.unit) })}</legend>
          <label className="flex flex-col gap-1 text-sm">
            {t("orders.receivedNow")}
            <input className="h-11 w-28 rounded-lg border border-line bg-surface px-3 text-right" inputMode="decimal"
              value={lines[index]!.quantity} onChange={(e) => set(index, { quantity: e.target.value })} />
          </label>
          {line.tracksBatches && (
            <>
              <label className="flex flex-col gap-1 text-sm">
                {t("stock.batch")}
                <input className="h-11 w-36 rounded-lg border border-line bg-surface px-3" maxLength={40}
                  value={lines[index]!.batch} onChange={(e) => set(index, { batch: e.target.value })} />
              </label>
              <label className="flex flex-col gap-1 text-sm">
                {t("stock.expiry")}
                <input type="date" className="h-11 rounded-lg border border-line bg-surface px-3"
                  value={lines[index]!.expiry} onChange={(e) => set(index, { expiry: e.target.value })} />
              </label>
            </>
          )}
          <label className="flex flex-col gap-1 text-sm">
            {t("orders.unitCost")}
            <input className="h-11 w-32 rounded-lg border border-line bg-surface px-3 text-right" inputMode="numeric"
              value={lines[index]!.cost} onChange={(e) => set(index, { cost: e.target.value })} />
          </label>
          {lines[index]!.expiry && <span className="pb-3 text-sm text-muted">{day(lines[index]!.expiry)}</span>}
        </fieldset>
      ))}
      {error && <Alert>{t(error)}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" disabled={busy}>{t("orders.saveReceipt")}</Button>
        <Button variant="secondary" onClick={onCancel}>{t("common.cancel")}</Button>
      </div>
    </form>
  );
}
