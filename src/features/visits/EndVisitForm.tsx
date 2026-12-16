import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { SelectField, TextField } from "@/components/ui/Field";
import { addDays, siteToday } from "@/features/appointments/api";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { listSiteClinicians, type Clinician } from "./api";
import { closeVisit, OUTCOMES, type Outcome } from "./closure";

/** Quick follow-up choices, in days. */
const QUICK = [
  { days: 7, label: "end.in1w" },
  { days: 14, label: "end.in2w" },
  { days: 30, label: "end.in1m" },
  { days: 91, label: "end.in3m" },
  { days: 182, label: "end.in6m" },
] as const satisfies readonly { days: number; label: TranslationKey }[];

/** 03.12: end a visit with its outcome; 03.11: ask for a follow-up at the same time. */
export function EndVisitForm({ entry, organizationId, siteId, timezone, onDone, onCancel }: {
  entry: { id: string; rowVersion: number }; organizationId: string; siteId: string; timezone: string;
  onDone: (conflict: boolean) => void; onCancel: () => void;
}) {
  const { t } = useI18n();
  const today = siteToday(timezone);
  const [outcome, setOutcome] = useState<Outcome>("home");
  const [wanted, setWanted] = useState(false);
  const [dueOn, setDueOn] = useState(addDays(today, 7));
  const [membershipId, setMembershipId] = useState("");
  const [note, setNote] = useState("");
  const [clinicians, setClinicians] = useState<Clinician[]>([]);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestKey, setRequestKey] = useState(newIdempotencyKey);

  useEffect(() => {
    if (!wanted) return;
    listSiteClinicians(organizationId, siteId).then(setClinicians, (caught: unknown) => setError(errorMessageKey(caught)));
  }, [wanted, organizationId, siteId]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await closeVisit(organizationId, entry, outcome, wanted ? { dueOn, membershipId: membershipId || null, note } : null, requestKey);
      onDone(false);
    } catch (caught) {
      const code = errorMessageKey(caught);
      if (code === "error.CONFLICT" || code === "error.INVALID_TRANSITION") onDone(true);
      else { setError(code); setRequestKey(newIdempotencyKey()); setBusy(false); }
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} aria-label={t("queue.close")} className="flex flex-col gap-3 rounded-lg bg-canvas p-3">
      {error && <p className="text-[13px] text-danger">{t(error)}</p>}
      <SelectField label={t("end.outcome")} value={outcome} onChange={(e) => setOutcome(e.target.value as Outcome)}>
        {OUTCOMES.map((o) => <option key={o} value={o}>{t(`outcome.${o}`)}</option>)}
      </SelectField>
      <label className="flex min-h-11 items-center gap-2 text-[15px]">
        <input type="checkbox" checked={wanted} onChange={(e) => setWanted(e.target.checked)} className="size-4 accent-brand" />
        {t("end.followUp")}
      </label>
      {wanted && (
        <div className="flex flex-col gap-3 border-l-2 border-brand pl-3">
          <div className="flex flex-wrap gap-2" role="group" aria-label={t("end.when")}>
            {QUICK.map((q) => {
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
          <SelectField label={t("end.with")} value={membershipId} onChange={(e) => setMembershipId(e.target.value)}>
            <option value="">{t("checkin.anyone")}</option>
            {clinicians.map((c) => <option key={c.membershipId} value={c.membershipId}>{c.name}</option>)}
          </SelectField>
          <TextField label={t("end.note")} hint={t("end.noteHint")} value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
        </div>
      )}
      <div className="flex gap-2">
        <Button variant="secondary" size="sm" onClick={onCancel}>{t("common.cancel")}</Button>
        <Button type="submit" size="sm" disabled={busy}>{t("end.confirm")}</Button>
      </div>
    </form>
  );
}
