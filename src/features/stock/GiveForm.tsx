import { useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { SelectField, TextField } from "@/components/ui/Field";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { issueStock, parseQuantity, type Item } from "./api";
import { useQuantity } from "./helpers";

/** "Give out" medicine used for care, without a prescription (UX restructure PR 4), from a pharmacy's stock. */
export function GiveForm({ organizationId, item, places, onCancel, onDone }: {
  organizationId: string; item: Item;
  /** The pharmacies that have some now, and how much. */
  places: { id: string; name: string; max: number }[];
  onCancel: () => void; onDone: (given: number, left: number) => void;
}) {
  const { t } = useI18n();
  const qty = useQuantity();
  const [placeId, setPlaceId] = useState(places[0]?.id ?? "");
  const place = places.find((x) => x.id === placeId) ?? places[0];
  const max = place?.max ?? 0;
  const [quantity, setQuantity] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  // One key per form: a retry after a lost connection is not counted twice.
  const [key, setKey] = useState(newIdempotencyKey);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const amount = parseQuantity(quantity);
    if (amount === null) { setError("stock.quantityRequired"); return; }
    if (amount > max) { setError("error.INSUFFICIENT_STOCK"); return; }
    setBusy(true);
    setError(null);
    try {
      await issueStock(organizationId, { locationId: place!.id, itemId: item.id, quantity: amount, lotId: null,
        reason: "care", departmentId: null, note }, key);
      // What is left to give out (the server's on-hand figure also counts expired batches).
      onDone(amount, max - amount);
    } catch (caught) {
      setError(errorMessageKey(caught));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} aria-label={`${t("pharmacy.give")} ${item.name}`} className="flex flex-col gap-3">
      <p className="font-semibold">{item.name} <span className="font-normal text-muted">· {t("pharmacy.availableNow", { qty: qty(max, item.unit) })}</span></p>
      {error && <Alert>{t(error)}</Alert>}
      <div className="flex flex-wrap items-end gap-3">
        {places.length > 1 && (
          <div className="w-64">
            <SelectField label={t("pharmacy.fromLocation")} value={place?.id} onChange={(e) => { setPlaceId(e.target.value); setKey(newIdempotencyKey()); }}>
              {places.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </SelectField>
          </div>
        )}
        <div className="w-40"><TextField label={t("pharmacy.quantity", { unit: item.unit })} inputMode="decimal" value={quantity}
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
