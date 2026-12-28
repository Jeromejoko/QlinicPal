import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { SelectField, TextField } from "@/components/ui/Field";
import { PageHeader } from "@/components/ui/PageHeader";
import { buttonClass, panelClass } from "@/components/ui/styles";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { format, money } from "@/lib/money";
import { formatPhone, normalizePhone } from "@/lib/phone";
import { newIdempotencyKey } from "@/lib/supabase";
import { stockOnHand, type Location, type OnHand } from "./api";
import { useQuantity } from "./helpers";
import {
  cancelCounterSale, createCounterSale, getCounterSale, handOverCounterSale, listCounterSales, returnCounterSale, SALE_MAX_LINES,
  type Sale, type SaleLine, type SaleState,
} from "./pharmacy-api";
import { ticketCode } from "./pharmacy-board";

const SALE_TONE: Record<SaleState, "brand" | "success" | "neutral" | "danger"> = {
  to_pay: "danger", paid: "brand", handed_over: "success", cancelled: "neutral", refunded: "neutral",
};

function useMoney() {
  const { locale } = useI18n();
  return (minor: number, currency: string | null) =>
    format(money(minor, (currency ?? "XAF") as Parameters<typeof money>[1]), locale === "fr" ? "fr-CM" : "en-CM");
}

/** A date as YYYY-MM-DD in a timezone (today by default). */
const dayIn = (timeZone: string, at = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(at);
const wholeUnits = (input: string) => (/^\s*\d{1,5}\s*$/.test(input) ? Number(input) : null);

/** What can be sold now: batches that have not expired. */
const usable = (r: OnHand) => r.lots.filter((l) => !l.expired).reduce((a, l) => a + l.quantity, 0);

interface Draft { itemId: string; quantity: string }

/**
 * "Sell": medicine for someone without a prescription (11.01 part 2). Creates the bill; the buyer pays at the cashier and
 * comes back for the medicine. Only medicine with a price can be sold.
 */
export function CounterSell({ organizationId, location, onCreated }: { organizationId: string; location: Location;
  onCreated: (sale: Sale, message: string) => void }) {
  const { t } = useI18n();
  const fmt = useMoney();
  const [stock, setStock] = useState<OnHand[] | null>(null);
  const [lines, setLines] = useState<Draft[]>([{ itemId: "", quantity: "1" }]);
  const [buyer, setBuyer] = useState("");
  const [phone, setPhone] = useState("");
  const [prescriber, setPrescriber] = useState("");
  const [prescriptionFrom, setPrescriptionFrom] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [requestKey, setRequestKey] = useState(newIdempotencyKey);

  useEffect(() => {
    stockOnHand(organizationId, null, location.id).then(setStock, (caught: unknown) => { setStock([]); setError(errorMessageKey(caught)); });
  }, [organizationId, location.id]);

  const forSale = (stock ?? []).filter((r) => r.item.priceMinor !== null && usable(r) > 0);
  const byId = new Map(forSale.map((r) => [r.item.id, r]));
  const priced = lines.map((l) => {
    const row = byId.get(l.itemId);
    const qty = wholeUnits(l.quantity);
    return row && qty ? row.item.priceMinor! * qty : 0;
  });
  const total = priced.reduce((a, b) => a + b, 0);
  // TD-194: a prescription-only medicine on the sale needs the prescriber and where the prescription is from.
  const needsPrescription = lines.some((l) => byId.get(l.itemId)?.item.prescriptionOnly);
  const currency = forSale[0]?.item.currency ?? null;
  const change = (index: number, patch: Partial<Draft>) => {
    setLines((current) => current.map((l, i) => (i === index ? { ...l, ...patch } : l)));
    setRequestKey(newIdempotencyKey());
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    const chosen = lines.filter((l) => l.itemId);
    if (chosen.length === 0) return setError("counter.chooseItem");
    if (new Set(chosen.map((l) => l.itemId)).size !== chosen.length) return setError("counter.sameItemTwice");
    for (const l of chosen) {
      const qty = wholeUnits(l.quantity);
      if (qty === null || qty < 1 || qty > 10000) return setError("error.WHOLE_UNITS");
      if (qty > usable(byId.get(l.itemId)!)) return setError("error.INSUFFICIENT_STOCK");
    }
    const cleanBuyer = buyer.trim().replace(/\s+/g, " ");
    if (cleanBuyer && (cleanBuyer.length < 2 || cleanBuyer.length > 80)) return setError("error.INVALID_NAME");
    const cleanPhone = phone.trim() ? normalizePhone(phone) : null;
    if (phone.trim() && !cleanPhone) return setError("error.INVALID_PHONE");
    const prescription = { prescriber: prescriber.trim().replace(/\s+/g, " "), from: prescriptionFrom.trim().replace(/\s+/g, " ") };
    if (needsPrescription && [prescription.prescriber, prescription.from].some((x) => x.length < 2 || x.length > 120)) {
      return setError("error.PRESCRIPTION_REQUIRED");
    }
    setBusy(true);
    setError(null);
    try {
      const sale = await createCounterSale(organizationId, location.id,
        chosen.map((l) => ({ itemId: l.itemId, quantity: wholeUnits(l.quantity)!,
          ...(byId.get(l.itemId)!.item.prescriptionOnly ? { prescription } : {}) })), cleanBuyer, cleanPhone, requestKey);
      onCreated(sale, t("counter.created", { number: sale.invoiceNumber, total: fmt(sale.totalMinor, sale.currency) }));
      return;
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
    setBusy(false);
  }

  if (!stock) return <p className="text-muted">{t("common.loading")}</p>;
  return (
    <div className="flex flex-col gap-4" data-testid="pharmacy-sell">
      <p className="text-muted">{t("counter.sellIntro")}</p>
      {forSale.length === 0 ? (
        <Alert tone="info">{t("counter.nothingForSale")}</Alert>
      ) : (
        <form onSubmit={(e) => void submit(e)} noValidate className={`${panelClass} flex flex-col gap-4 p-5`} aria-label={t("counter.sellTitle")}>
          {error && <Alert>{t(error)}</Alert>}
          {lines.map((l, index) => {
            const row = byId.get(l.itemId);
            return (
              <div key={index} className="grid gap-3 sm:grid-cols-[1fr_7rem_8rem_auto] sm:items-end" data-testid="sale-line">
                <SelectField label={t("counter.medicine")} value={l.itemId} onChange={(e) => change(index, { itemId: e.target.value })}>
                  <option value="">{t("visitBilling.choose")}</option>
                  {forSale.map((r) => (
                    <option key={r.item.id} value={r.item.id}>
                      {r.item.name} · {fmt(r.item.priceMinor!, r.item.currency)} · {t("counter.inStock", { qty: usable(r) })}
                      {r.item.prescriptionOnly ? ` · ${t("rxOnly.badge")}` : ""}
                    </option>
                  ))}
                </SelectField>
                <TextField label={t("counter.quantity", { unit: row?.item.unit ?? "" })} inputMode="numeric" value={l.quantity}
                  onChange={(e) => change(index, { quantity: e.target.value })} />
                <p className="pb-3 text-right font-semibold tabular-nums">{priced[index] ? fmt(priced[index]!, currency) : "—"}</p>
                <div className="pb-1">
                  {lines.length > 1 && (
                    <Button variant="secondary" aria-label={t("counter.removeLine", { number: index + 1 })}
                      onClick={() => { setLines((c) => c.filter((_, i) => i !== index)); setRequestKey(newIdempotencyKey()); }}>
                      {t("common.remove")}
                    </Button>
                  )}
                </div>
                {row?.item.prescriptionOnly && (
                  <p className="text-sm font-semibold text-warning sm:col-span-4" data-testid="rx-warning">{t("rxOnly.warning")}</p>
                )}
              </div>
            );
          })}
          {lines.length < SALE_MAX_LINES && (
            <div>
              <Button variant="secondary" onClick={() => { setLines((c) => [...c, { itemId: "", quantity: "1" }]); setRequestKey(newIdempotencyKey()); }}>
                {t("counter.addLine")}
              </Button>
            </div>
          )}
          {needsPrescription && (
            <fieldset className="grid gap-3 rounded-lg border border-warning/40 bg-warning-soft p-4 sm:grid-cols-2" data-testid="rx-details">
              <legend className="px-1 font-bold">{t("rxOnly.title")}</legend>
              <p className="text-sm sm:col-span-2">{t("rxOnly.intro")}</p>
              <TextField label={t("rxOnly.prescriber")} hint={t("rxOnly.prescriberHint")} value={prescriber} maxLength={120} autoComplete="off"
                onChange={(e) => { setPrescriber(e.target.value); setRequestKey(newIdempotencyKey()); }} />
              <TextField label={t("rxOnly.from")} hint={t("rxOnly.fromHint")} value={prescriptionFrom} maxLength={120} autoComplete="off"
                onChange={(e) => { setPrescriptionFrom(e.target.value); setRequestKey(newIdempotencyKey()); }} />
            </fieldset>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField label={t("counter.buyerName")} hint={t("counter.buyerHint")} value={buyer} maxLength={80} autoComplete="off"
              onChange={(e) => { setBuyer(e.target.value); setRequestKey(newIdempotencyKey()); }} />
            <TextField label={t("counter.buyerPhone")} hint={t("counter.phoneHint")} value={phone} inputMode="tel" autoComplete="off"
              onChange={(e) => { setPhone(e.target.value); setRequestKey(newIdempotencyKey()); }} />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line-soft pt-4">
            <p className="text-lg font-bold" data-testid="sale-total">{t("counter.total", { amount: fmt(total, currency) })}</p>
            <Button type="submit" variant="solid" disabled={busy}>{busy ? t("common.loading") : t("counter.create")}</Button>
          </div>
          <p className="text-sm text-muted">{t("counter.payFirst")}</p>
        </form>
      )}
    </div>
  );
}

/** The walk-in sales of one day, for History (cancelled and refunded ones too): each opens its page. */
export function SalesOfDay({ organizationId, facilityId, dayIso }: { organizationId: string; facilityId: string; dayIso: string }) {
  const { t } = useI18n();
  const fmt = useMoney();
  const [rows, setRows] = useState<Sale[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);

  useEffect(() => {
    let live = true;
    listCounterSales(organizationId, facilityId, dayIso, dayIso).then((r) => { if (live) { setRows(r); setError(null); } },
      (caught: unknown) => { if (live) setError(errorMessageKey(caught)); });
    return () => { live = false; };
  }, [organizationId, facilityId, dayIso]);

  return (
    <section aria-labelledby="sales-title" className="flex flex-col gap-3" data-testid="pharmacy-sales">
      <h2 id="sales-title" className="text-lg font-bold">{t("pharmacy.salesTitle")}</h2>
      {error && <Alert>{t(error)}</Alert>}
      {rows && rows.length === 0 && <p className="text-muted">{t("counter.salesEmpty")}</p>}
      {rows?.map((s) => (
        <div key={s.saleId} className={`${panelClass} flex flex-wrap items-center justify-between gap-2 p-4`} data-testid="counter-sale-row">
          <span>
            <span className="font-mono font-semibold">{s.invoiceNumber}</span> · {s.buyerName ?? t("counter.noBuyer")}
            <span className="text-muted"> · {fmt(s.totalMinor, s.currency)}</span>{" "}
            <Badge tone={SALE_TONE[s.state]}>{t(`counter.state.${s.state}`)}</Badge>
          </span>
          <Link to={`/pharmacy/sales/${s.saleId}`} className={buttonClass("soft")} aria-label={`${t("pharmacy.openRx")} · ${s.invoiceNumber}`}>
            {t("pharmacy.openRx")}
          </Link>
        </div>
      ))}
    </section>
  );
}

/** One sale (its ticket's page): wait for the payment, give the medicine, cancel, or take medicine back. */
export function SaleSheet({ organizationId, facilityId, saleId, notice, back }: {
  organizationId: string; facilityId: string; saleId: string; notice: string | null; back: ReactNode;
}) {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const [sale, setSale] = useState<Sale | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [message, setMessage] = useState<string | null>(notice);

  const refresh = useCallback(async () => {
    try {
      setSale(await getCounterSale(organizationId, facilityId, saleId));
      setError(null);
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
  }, [organizationId, facilityId, saleId]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    void refresh();
  }, [refresh]);

  return (
    <div className="flex flex-col gap-4" data-testid="pharmacy-sale">
      <PageHeader back={back} title={sale ? <span data-testid="ticket-code">{ticketCode(t, { kind: "sale", code: sale.invoiceNumber, ticketNumber: null })}</span>
        : t("nav.pharmacy")}
        action={sale?.state !== "to_pay" ? null : clinic?.permissions.has("payment.record")
          ? <Link to={`/finance/invoices/counter/${sale.invoiceId}`} className={buttonClass("solid")} data-testid="sale-pay">{t("stage.paymentAction")}</Link>
          : <span className="text-sm font-semibold text-muted" data-testid="card-waiting">{t("stage.waitingPayment")}</span>} />
      {error && <Alert>{t(error)}</Alert>}
      {message && <Alert tone="info"><span data-testid="sale-message">{message}</span></Alert>}
      {!sale && !error && <p className="text-muted">{t("common.loading")}</p>}
      {sale && <SaleCard key={`${sale.saleId}-${sale.state}`} organizationId={organizationId} sale={sale}
        onChanged={(text) => { setMessage(text); void refresh(); }} />}
    </div>
  );
}

function SaleCard({ organizationId, sale, onChanged }: {
  organizationId: string; sale: Sale; onChanged: (message: string) => void;
}) {
  const { t, locale } = useI18n();
  const qty = useQuantity();
  const fmt = useMoney();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState("");
  const [taking, setTaking] = useState<string | null>(null);
  const [handKey] = useState(newIdempotencyKey);
  const [cancelKey] = useState(newIdempotencyKey);
  // The pharmacy cancels an unpaid sale only on the day it was made (the server checks it too).
  const today = dayIn(sale.timezone, new Date(sale.createdAt)) === dayIn(sale.timezone);
  const when = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "medium", timeStyle: "short",
    timeZone: sale.timezone });

  async function run(action: () => Promise<unknown>, message: string) {
    setBusy(true);
    setError(null);
    try {
      await action();
      onChanged(message);
    } catch (caught) {
      setError(errorMessageKey(caught));
      setBusy(false);
    }
  }

  return (
    <div className={`${panelClass} flex flex-col gap-3 p-5`} data-testid="counter-sale">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-semibold">
            <span className="font-mono">{sale.invoiceNumber}</span>
            {" · "}{sale.buyerName ?? t("counter.noBuyer")}
            {sale.buyerPhone && <span className="text-sm font-normal text-muted"> · {formatPhone(sale.buyerPhone)}</span>}
          </p>
          <p className="text-sm text-muted">
            {when.format(new Date(sale.createdAt))} · {sale.createdByName ?? "—"} · {sale.locationName}
          </p>
        </div>
        <Badge tone={SALE_TONE[sale.state]}>{t(`counter.state.${sale.state}`)}</Badge>
      </div>
      {error && <Alert>{t(error)}</Alert>}
      <ul className="flex flex-col gap-2 text-[15px]">
        {sale.lines.map((l) => (
          <li key={l.lineId} className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>
                <span className="font-semibold">{qty(l.quantity, l.unit)} {l.itemName}</span>
                <span className="text-muted"> · {fmt(l.lineTotalMinor, sale.currency)}</span>
                {l.returned > 0 && <span className="text-muted"> · {t("pharmacy.returned", { qty: qty(l.returned, l.unit) })}</span>}
                {l.prescriptionOnly && (
                  <span className="block text-sm" data-testid="sale-rx">
                    {t("rxOnly.recorded", { prescriber: l.prescriber ?? "", from: l.prescriptionFrom ?? "" })}
                  </span>
                )}
                {l.batches.length > 0 && (
                  <span className="block text-sm text-muted">
                    {l.batches.map((b) => `${b.batchNumber ?? "—"} (${b.quantity})`).join(", ")}
                  </span>
                )}
              </span>
              {sale.state === "handed_over" && l.returned < l.quantity && taking !== l.lineId && (
                <Button variant="secondary" disabled={busy} onClick={() => setTaking(l.lineId)}
                  aria-label={t("pharmacy.takeBackTitle", { item: l.itemName })}>
                  {t("pharmacy.takeBack")}
                </Button>
              )}
            </div>
            {taking === l.lineId && (
              <SaleReturnForm organizationId={organizationId} line={l} currency={sale.currency} onCancel={() => setTaking(null)}
                onReturned={(message) => { setTaking(null); onChanged(message); }} />
            )}
          </li>
        ))}
      </ul>
      <p className="font-bold">{t("counter.total", { amount: fmt(sale.totalMinor, sale.currency) })}
        {sale.state === "to_pay" && sale.paidMinor > 0 && (
          <span className="font-normal text-muted"> · {t("counter.paidSoFar", { amount: fmt(sale.paidMinor, sale.currency) })}</span>
        )}
      </p>
      {sale.state === "to_pay" && <p className="text-sm text-muted">{t("counter.waitingPayment")}</p>}
      {sale.state === "cancelled" && sale.voidReason && <p className="text-sm text-muted">{t("counter.cancelledBecause", { reason: sale.voidReason })}</p>}
      {sale.state === "refunded" && <p className="text-sm text-muted">{t("counter.refundedHint")}</p>}
      {sale.state === "handed_over" && sale.handedOverAt && (
        <p className="text-sm text-muted">{t("counter.handedOverBy", { name: sale.handedOverByName ?? "—", when: when.format(new Date(sale.handedOverAt)) })}</p>
      )}
      <div className="flex flex-wrap gap-2">
        {sale.state === "paid" && (
          <Button variant="solid" disabled={busy} onClick={() => void run(() => handOverCounterSale(organizationId, sale.saleId, handKey),
            t("counter.handedOver", { number: sale.invoiceNumber }))}>
            {t("counter.handOver")}
          </Button>
        )}
        {sale.state === "to_pay" && sale.paidMinor === 0 && today && !cancelling && (
          <Button variant="secondary" disabled={busy} onClick={() => setCancelling(true)}>{t("counter.cancel")}</Button>
        )}
      </div>
      {cancelling && sale.state === "to_pay" && (
        <form noValidate className="flex flex-col gap-3 rounded-card bg-canvas p-3" aria-label={t("counter.cancelTitle", { number: sale.invoiceNumber })}
          onSubmit={(e) => {
            e.preventDefault();
            if (reason.trim().length < 3) { setError("counter.reasonRequired"); return; }
            void run(() => cancelCounterSale(organizationId, sale.saleId, reason, cancelKey), t("counter.cancelled", { number: sale.invoiceNumber }));
          }}>
          <TextField label={t("counter.cancelReason")} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} required />
          <div className="flex gap-2">
            <Button type="submit" variant="danger" disabled={busy}>{t("counter.confirmCancel")}</Button>
            <Button type="button" variant="secondary" disabled={busy} onClick={() => setCancelling(false)}>{t("counter.keep")}</Button>
          </div>
        </form>
      )}
    </div>
  );
}

function SaleReturnForm({ organizationId, line, currency, onCancel, onReturned }: {
  organizationId: string; line: SaleLine; currency: string; onCancel: () => void; onReturned: (message: string) => void;
}) {
  const { t } = useI18n();
  const fmt = useMoney();
  const [quantity, setQuantity] = useState("");
  const [restock, setRestock] = useState("yes");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [key] = useState(newIdempotencyKey);
  const max = line.quantity - line.returned;

  async function submit(event: FormEvent) {
    event.preventDefault();
    const amount = wholeUnits(quantity);
    if (amount === null || amount < 1) { setError("error.WHOLE_UNITS"); return; }
    if (amount > max) { setError("error.RETURN_TOO_MUCH"); return; }
    if (reason.trim().length < 3) { setError("counter.reasonRequired"); return; }
    setBusy(true);
    setError(null);
    try {
      const r = await returnCounterSale(organizationId, { lineId: line.lineId, quantity: amount, restock: restock === "yes", reason }, key);
      onReturned(t("pharmacy.refundDue", { amount: fmt(r.refundDueMinor, currency) }));
    } catch (caught) {
      setError(errorMessageKey(caught));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} noValidate aria-label={t("pharmacy.takeBackTitle", { item: line.itemName })}
      className="flex flex-col gap-3 rounded-card bg-canvas p-3">
      {error && <Alert>{t(error)}</Alert>}
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-40"><TextField label={t("pharmacy.returnQty", { unit: line.unit })} inputMode="numeric" value={quantity}
          onChange={(e) => setQuantity(e.target.value)} required /></div>
        <div className="w-64">
          <SelectField label={t("stock.reason")} value={restock} onChange={(e) => setRestock(e.target.value)}>
            <option value="yes">{t("pharmacy.restock")}</option>
            <option value="no">{t("pharmacy.discard")}</option>
          </SelectField>
        </div>
        <div className="min-w-64 flex-1"><TextField label={t("pharmacy.returnReason")} hint={t("pharmacy.noteHint")} value={reason}
          onChange={(e) => setReason(e.target.value)} maxLength={300} required /></div>
      </div>
      <div className="flex gap-2">
        <Button type="submit" disabled={busy}>{t("pharmacy.takeBack")}</Button>
        <Button type="button" variant="secondary" onClick={onCancel} disabled={busy}>{t("common.cancel")}</Button>
      </div>
    </form>
  );
}
