import { useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { SelectField, TextField } from "@/components/ui/Field";
import { useQuantity } from "@/features/stock/helpers";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { recordLabExtraUse, type ExtraUse as Used, type LabOrderItem } from "./orders-api";

/**
 * Backlog task 15: a test run again (a rerun, or the first run failed) uses its reagents again. The lab records it here;
 * the quantities leave the laboratory stock like the first run's, and what is missing is listed, never blocking.
 */
export function ExtraUse({ organizationId, item }: { organizationId: string; item: LabOrderItem }) {
  const { t } = useI18n();
  const ready = useI18nArea("ops");
  const qty = useQuantity();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<"rerun" | "failed">("rerun");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [done, setDone] = useState<Used | null>(null);
  const [key, setKey] = useState(newIdempotencyKey);

  if (!ready) return null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setDone(await recordLabExtraUse(organizationId, item.id, reason, note, key));
      setOpen(false);
      setNote("");
      setKey(newIdempotencyKey());
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      {done && (
        <Alert tone="info">
          {t("extraUse.done", { items: done.used.map((u) => `${u.itemName} × ${qty(u.quantity, u.unit)}`).join(" · ") })}
          {done.used.filter((u) => u.missing > 0).map((u) => (
            <span key={u.itemName} className="block">{t("extraUse.short", { item: u.itemName, missing: qty(u.missing, u.unit) })}</span>
          ))}
          {done.noLaboratory && <span className="block">{t("extraUse.noLab")}</span>}
        </Alert>
      )}
      {!open ? (
        <div>
          <Button size="sm" variant="secondary" aria-label={t("extraUse.buttonFor", { test: item.testName })}
            onClick={() => { setOpen(true); setDone(null); setError(null); }}>{t("extraUse.button")}</Button>
        </div>
      ) : (
        <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3 rounded-lg border border-line p-4"
          aria-label={t("extraUse.title", { test: item.testName })}>
          <h3 className="font-bold">{t("extraUse.title", { test: item.testName })}</h3>
          <p className="text-sm text-muted">{t("extraUse.intro")}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <SelectField label={t("extraUse.reason")} value={reason} onChange={(e) => setReason(e.target.value as "rerun" | "failed")}>
              <option value="rerun">{t("extraUse.rerun")}</option>
              <option value="failed">{t("extraUse.failed")}</option>
            </SelectField>
            <TextField label={t("extraUse.note")} value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
          </div>
          {error && <Alert>{t(error)}</Alert>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={busy}>{t("extraUse.save")}</Button>
            <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(false)}>{t("extraUse.cancel")}</Button>
          </div>
        </form>
      )}
    </div>
  );
}
