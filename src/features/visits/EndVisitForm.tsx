import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { SelectField, TextField } from "@/components/ui/Field";
import { addDays, siteToday } from "@/features/appointments/api";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { endVisit, FOLLOW_UP_PICKS } from "./board";
import { OUTCOMES, type Outcome } from "./closure";

/**
 * Reception queue (docs/feature-specs/reception-queue.md): "End visit". The outcome, then what is left: Lab and
 * Pharmacy stay as tags on the board until each desk clears its own; a follow-up is created at once (target date and a
 * reason for reception), for the doctor who saw the patient.
 */
export function EndVisitForm({ entry, organizationId, timezone, onDone, onCancel }: {
  entry: { id: string; rowVersion: number }; organizationId: string; timezone: string;
  onDone: (conflict: boolean) => void; onCancel: () => void;
}) {
  const { t } = useI18n();
  const ready = useI18nArea("ops");
  const today = siteToday(timezone);
  const [outcome, setOutcome] = useState<Outcome>("home");
  const [lab, setLab] = useState(false);
  const [pharmacy, setPharmacy] = useState(false);
  const [followUp, setFollowUp] = useState(false);
  const [dueOn, setDueOn] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestKey, setRequestKey] = useState(newIdempotencyKey);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (followUp && !dueOn) return setError("endv.needDate");
    setBusy(true);
    setError(null);
    try {
      await endVisit(organizationId, entry, { outcome, lab, pharmacy, followUpOn: followUp ? dueOn : null,
        followUpNote: followUp && reason.trim() ? reason.trim() : null }, requestKey);
      onDone(false);
    } catch (caught) {
      const code = errorMessageKey(caught);
      if (code === "error.CONFLICT" || code === "error.INVALID_TRANSITION") onDone(true);
      else { setError(code); setRequestKey(newIdempotencyKey()); setBusy(false); }
    }
  }

  if (!ready) return <p className="text-muted">{t("common.loading")}</p>;
  const tag = (label: TranslationKey, checked: boolean, set: (v: boolean) => void, testId: string) => (
    <label className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border-2 px-3 text-[15px] font-semibold ${
      checked ? "border-brand bg-brand-soft" : "border-line bg-surface"}`}>
      <input type="checkbox" checked={checked} onChange={(e) => set(e.target.checked)} className="size-4 accent-brand" data-testid={testId} />
      {t(label)}
    </label>
  );
  return (
    <form onSubmit={(e) => void submit(e)} aria-label={t("queue.close")} className="flex flex-col gap-3">
      {error && <p role="alert" className="text-[13px] text-danger">{t(error)}</p>}
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-semibold">{t("endv.next")}</legend>
        <div className="flex flex-wrap gap-2">
          {tag("endv.lab", lab, setLab, "end-lab")}
          {tag("endv.pharmacy", pharmacy, setPharmacy, "end-pharmacy")}
          {tag("endv.followUp", followUp, setFollowUp, "end-followup")}
        </div>
      </fieldset>
      {followUp && (
        <div className="flex flex-col gap-3 border-l-2 border-brand pl-3">
          <div className="flex flex-wrap gap-2" role="group" aria-label={t("end.when")}>
            {FOLLOW_UP_PICKS.map((q) => {
              const d = addDays(today, q.days);
              return (
                <button key={q.days} type="button" aria-pressed={dueOn === d} onClick={() => setDueOn(d)}
                  className={`min-h-10 rounded-lg border px-3 text-sm font-semibold ${dueOn === d ? "border-brand bg-brand text-white" : "border-line-strong bg-surface hover:border-brand"}`}>
                  {t(q.label)}
                </button>
              );
            })}
          </div>
          <TextField label={t("end.date")} type="date" value={dueOn} min={addDays(today, 1)} max={addDays(today, 365)} required
            onChange={(e) => setDueOn(e.target.value)} />
          <TextField label={t("endv.reason")} hint={t("end.noteHint")} value={reason} maxLength={200}
            onChange={(e) => setReason(e.target.value)} />
        </div>
      )}
      <SelectField label={t("end.outcome")} value={outcome} onChange={(e) => setOutcome(e.target.value as Outcome)}>
        {OUTCOMES.map((o) => <option key={o} value={o}>{t(`outcome.${o}`)}</option>)}
      </SelectField>
      <div className="flex gap-2">
        <Button variant="secondary" size="sm" onClick={onCancel}>{t("common.cancel")}</Button>
        <Button type="submit" size="sm" disabled={busy} data-testid="end-confirm">{t("end.confirm")}</Button>
      </div>
    </form>
  );
}
