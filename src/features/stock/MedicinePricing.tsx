import { useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { SelectField, TextField } from "@/components/ui/Field";
import { amountInput, parseAmount } from "@/features/billing/amount";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { format, money, type CurrencyCode } from "@/lib/money";
import { newIdempotencyKey } from "@/lib/supabase";
import { needsPrice, parseQuantity, type Item, type Location } from "./api";
import { addMedicine, setMedicinePrice, setPrescriptionOnly } from "./pharmacy-api";

// Backlog tasks 11-12: add a medicine with its selling price, and set or change a medicine's price, on the Stock page.
// Texts are in the "billing" language area, loaded by the page that shows these.

function usePrice() {
  const { locale } = useI18n();
  return (minor: number, currency: CurrencyCode) => format(money(minor, currency), locale === "fr" ? "fr-CM" : "en-CM");
}

/** "Add a medicine": name, code, unit, minimum, selling price (required), and optionally a first delivery to a pharmacy. */
export function AddMedicineForm({ organizationId, locations, currency, canReceive, onCancel, onAdded }: {
  organizationId: string;
  /** The pharmacies a first delivery can go to. */
  locations: Location[]; currency: CurrencyCode; canReceive: boolean;
  onCancel: () => void; onAdded: (item: Item, message: string) => void;
}) {
  const { t } = useI18n();
  const price = usePrice();
  const [locationId, setLocationId] = useState(locations[0]?.id ?? "");
  const [form, setForm] = useState({ name: "", code: "", unit: "", minLevel: "0", price: "", quantity: "", batch: "", expiry: "" });
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestKey, setRequestKey] = useState(newIdempotencyKey);
  const set = (field: keyof typeof form) => (e: { target: { value: string } }) => {
    setForm({ ...form, [field]: e.target.value });
    setRequestKey(newIdempotencyKey());
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (form.name.trim().length < 2 || !form.unit.trim()) return setError("medicine.nameRequired");
    const amount = parseAmount(form.price, currency);
    if (amount === null || amount <= 0) return setError("medicine.priceRequired");
    // A minimum of 0 (no alert) is allowed; parseQuantity accepts only amounts above 0.
    const minLevel = /^\s*0*\s*$/.test(form.minLevel) ? 0 : parseQuantity(form.minLevel);
    if (minLevel === null) return setError("error.INVALID_QUANTITY");
    const anyFirst = !!(form.quantity.trim() || form.batch.trim() || form.expiry);
    const quantity = form.quantity.trim() ? parseQuantity(form.quantity) : null;
    if (anyFirst && (!quantity || !form.batch.trim() || !form.expiry)) return setError("medicine.firstIncomplete");
    setBusy(true);
    try {
      const item = await addMedicine(organizationId, {
        name: form.name.trim(), code: form.code, unit: form.unit.trim(), minLevel, priceMinor: amount,
        first: anyFirst && quantity ? { locationId, quantity, batchNumber: form.batch, expiryDate: form.expiry } : null,
      }, requestKey);
      onAdded(item, t("medicine.added", { item: item.name, price: price(amount, currency) }));
    } catch (caught) {
      setError(errorMessageKey(caught));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} aria-labelledby="add-medicine-title" noValidate
      className="flex flex-col gap-4 rounded-card border-2 border-ink bg-surface p-5" data-testid="add-medicine">
      <h2 id="add-medicine-title" className="text-lg font-bold">{t("medicine.addTitle")}</h2>
      {error && <Alert>{t(error)}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <TextField label={t("medicine.name")} hint={t("medicine.nameHint")} value={form.name} onChange={set("name")} required maxLength={120} />
        </div>
        <TextField label={t("medicine.code")} value={form.code} onChange={set("code")} maxLength={30} />
        <TextField label={t("medicine.unit")} hint={t("medicine.unitHint")} value={form.unit} onChange={set("unit")} required maxLength={20} />
        <TextField label={t("medicine.minLevel")} inputMode="decimal" value={form.minLevel} onChange={set("minLevel")} />
        <TextField label={t("medicine.price", { currency })} inputMode="decimal" value={form.price} onChange={set("price")} required />
      </div>
      {canReceive && (
        <fieldset className="flex flex-col gap-3 border-t border-line-soft pt-4">
          <legend className="text-[15px] font-semibold">{t("medicine.firstTitle")}</legend>
          <p className="text-sm text-muted">{t("medicine.firstHint")}</p>
          {locations.length > 1 && (
            <div className="sm:w-72">
              <SelectField label={t("pharmacy.location")} value={locationId}
                onChange={(e) => { setLocationId(e.target.value); setRequestKey(newIdempotencyKey()); }}>
                {locations.map((l) => <option key={l.id} value={l.id}>{l.name} · {l.siteName}</option>)}
              </SelectField>
            </div>
          )}
          <div className="grid gap-4 sm:grid-cols-3">
            <TextField label={t("medicine.quantity")} inputMode="decimal" value={form.quantity} onChange={set("quantity")} />
            <TextField label={t("medicine.batch")} value={form.batch} onChange={set("batch")} maxLength={40} />
            <TextField label={t("medicine.expiry")} type="date" value={form.expiry} onChange={set("expiry")} />
          </div>
        </fieldset>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy}>{t("medicine.save")}</Button>
        <Button type="button" variant="secondary" onClick={onCancel} disabled={busy}>{t("medicine.cancel")}</Button>
      </div>
    </form>
  );
}

/** The selling price in the stock list: the price, or a "No price" flag on medicines; set or change it in place. */
export function MedicinePriceCell({ organizationId, item, currency, canPrice, onChanged }: {
  organizationId: string; item: Item; currency: CurrencyCode; canPrice: boolean; onChanged: () => void;
}) {
  const { t } = useI18n();
  const price = usePrice();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);

  async function save(event: FormEvent) {
    event.preventDefault();
    const amount = parseAmount(value, currency);
    if (amount === null || amount <= 0) return setError("medicine.priceRequired");
    setBusy(true);
    setError(null);
    try {
      await setMedicinePrice(organizationId, item.id, amount, newIdempotencyKey());
      setEditing(false);
      onChanged();
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
    setBusy(false);
  }

  if (editing) {
    return (
      <form onSubmit={save} className="flex flex-wrap items-end gap-2" noValidate>
        <div className="w-32">
          <TextField label={t("medicine.priceFor", { item: item.name, currency })} inputMode="decimal" value={value}
            onChange={(e) => setValue(e.target.value)} autoFocus />
        </div>
        <Button size="sm" type="submit" disabled={busy}>{t("medicine.savePrice")}</Button>
        <Button size="sm" type="button" variant="secondary" onClick={() => { setEditing(false); setError(null); }}>{t("medicine.cancel")}</Button>
        {error && <span role="alert" className="w-full text-sm text-danger">{t(error)}</span>}
      </form>
    );
  }
  const shown = item.priceMinor !== null ? price(item.priceMinor, item.currency ?? currency) : null;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      {shown ?? (needsPrice(item) ? <Badge tone="danger">{t("medicine.noPrice")}</Badge> : <span className="text-muted">—</span>)}
      {canPrice && (
        <Button size="sm" variant="secondary" aria-label={`${t(shown ? "medicine.changePrice" : "medicine.setPrice")} · ${item.name}`}
          onClick={() => { setValue(item.priceMinor !== null ? amountInput(item.priceMinor, item.currency ?? currency) : ""); setEditing(true); }}>
          {t(shown ? "medicine.changePrice" : "medicine.setPrice")}
        </Button>
      )}
    </span>
  );
}

/** TD-194: the "Prescription only" mark on a medicine, and the button to set or remove it (those who set prices). */
export function PrescriptionOnlyFlag({ organizationId, item, canChange, onChanged }: {
  organizationId: string; item: Item; canChange: boolean; onChanged: () => void;
}) {
  const { t } = useI18n();
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  if (item.categoryKind !== "medicine") return null;

  async function toggle() {
    setBusy(true);
    setError(null);
    try {
      await setPrescriptionOnly(organizationId, item, !item.prescriptionOnly, newIdempotencyKey());
      onChanged();
    } catch (caught) {
      const key = errorMessageKey(caught);
      if (key === "error.CONFLICT") onChanged();
      else setError(key);
    }
    setBusy(false);
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      {item.prescriptionOnly && <Badge tone="warning">{t("rxOnly.badge")}</Badge>}
      {canChange && (
        <Button size="sm" variant="secondary" disabled={busy} aria-pressed={item.prescriptionOnly}
          aria-label={`${t(item.prescriptionOnly ? "rxOnly.unmark" : "rxOnly.mark")} · ${item.name}`} onClick={() => void toggle()}>
          {t(item.prescriptionOnly ? "rxOnly.unmark" : "rxOnly.mark")}
        </Button>
      )}
      {error && <span role="alert" className="w-full text-sm text-danger">{t(error)}</span>}
    </span>
  );
}
