import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { SelectField, TextField } from "@/components/ui/Field";
import { addDays, listFreeSlots, siteToday } from "@/features/appointments/api";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { finishVisit, FOLLOW_UP_PICKS, sendVisitOn, type NextStop } from "./board";
import { OUTCOMES, type Outcome } from "./closure";
import type { FlowEntry } from "./flow";

const STOPS = ["lab", "imaging", "pharmacy", "cashier", "done"] as const;
type Stop = NextStop | "done";

/**
 * "Send on" (docs/feature-specs/03.08-queue-fixes.md): one next stop (Lab when tests were asked, Pharmacy when the
 * signed note has a prescription, Imaging, the cashier) or Finish, which leaves the board once the bill is settled.
 * Finish visit (docs/feature-specs/finish-visit.md). Lab is ticked when tests were asked, Medication when the signed note
 * has a prescription; each gets its number of the day (L-004, P-002) and stays on "Lab & meds" until complete. The
 * follow-up is booked at a free time with the doctor when one is chosen, else it waits for reception to book it.
 */
export function EndVisitForm({ entry, organizationId, siteId, timezone, onDone, onCancel, sendOn = true }: {
  entry: Pick<FlowEntry, "id" | "rowVersion" | "labOrderId" | "rxNoteId" | "doctorId">; organizationId: string; siteId: string;
  timezone: string; onDone: (conflict: boolean) => void; onCancel: () => void;
  /** One next stop (the board's "Send on"); false keeps the older Lab / Medication tags. */
  sendOn?: boolean;
}) {
  const { t, locale } = useI18n();
  useI18nArea("queue"); // its error messages (03.08), downloaded in the background
  const ready = useI18nArea("ops");
  const today = siteToday(timezone);
  const [outcome, setOutcome] = useState<Outcome>("home");
  const [lab, setLab] = useState(!!entry.labOrderId);
  const [pharmacy, setPharmacy] = useState(!!entry.rxNoteId);
  const [stop, setStop] = useState<Stop>(entry.labOrderId ? "lab" : entry.rxNoteId ? "pharmacy" : "done");
  const [followUp, setFollowUp] = useState(false);
  const [dueOn, setDueOn] = useState("");
  const [slots, setSlots] = useState<string[] | null>(null);
  const [at, setAt] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestKey, setRequestKey] = useState(newIdempotencyKey);
  const doctor = entry.doctorId ?? null;

  // The doctor's free times on the chosen day (none to show without a doctor: the date alone is kept).
  useEffect(() => {
    if (!followUp || !dueOn || !doctor) return;
    let live = true;
    listFreeSlots(organizationId, siteId, doctor, dueOn).then((s) => { if (live) setSlots(s); }, () => { if (live) setSlots([]); });
    return () => { live = false; };
  }, [followUp, dueOn, doctor, organizationId, siteId]);

  const pickDay = (d: string) => { setDueOn(d); setAt(null); setSlots(null); };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (followUp && !dueOn) return setError("endv.needDate");
    setBusy(true);
    setError(null);
    try {
      const follow = { followUpOn: followUp ? dueOn : null, followUpAt: followUp ? at : null,
        followUpNote: followUp && reason.trim() ? reason.trim() : null };
      if (sendOn) await sendVisitOn(organizationId, entry, { outcome, stop, ...follow }, requestKey);
      else await finishVisit(organizationId, entry, { outcome, lab, pharmacy, ...follow }, requestKey);
      onDone(false);
    } catch (caught) {
      const code = errorMessageKey(caught);
      if (code === "error.CONFLICT" || code === "error.INVALID_TRANSITION") onDone(true);
      else { setError(code); setRequestKey(newIdempotencyKey()); setBusy(false); }
    }
  }

  if (!ready) return <p className="text-muted">{t("common.loading")}</p>;
  const time = (iso: string) => new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB",
    { hour: "2-digit", minute: "2-digit", timeZone: timezone }).format(new Date(iso));
  const tag = (label: TranslationKey, hint: TranslationKey, checked: boolean, set: (v: boolean) => void, testId: string) => (
    <label className={`flex min-h-11 cursor-pointer items-start gap-2 rounded-lg border-2 px-3 py-2 text-[15px] ${
      checked ? "border-brand bg-brand-soft" : "border-line bg-surface"}`}>
      <input type="checkbox" checked={checked} onChange={(e) => set(e.target.checked)} className="mt-1 size-4 accent-brand" data-testid={testId} />
      <span className="flex flex-col">
        <span className="font-semibold">{t(label)}</span>
        <span className="text-[13px] text-muted">{t(hint)}</span>
      </span>
    </label>
  );
  const chip = (pressed: boolean) => `min-h-10 rounded-lg border px-3 text-sm font-semibold ${
    pressed ? "border-brand bg-brand text-white" : "border-line-strong bg-surface hover:border-brand"}`;
  return (
    <form onSubmit={(e) => void submit(e)} aria-label={t("queue.close")} className="flex flex-col gap-3">
      {error && <p role="alert" className="text-[13px] text-danger">{t(error)}</p>}
      {sendOn ? (
        <>
          <fieldset className="flex flex-col gap-2" data-testid="send-on-stops">
            <legend className="mb-1 text-sm font-semibold">{t("board.sendTo")}</legend>
            {STOPS.map((s) => {
              const off = (s === "lab" && !entry.labOrderId) || (s === "pharmacy" && !entry.rxNoteId);
              return (
                <label key={s} className={`flex min-h-11 items-center gap-2 rounded-lg border-2 px-3 py-2 text-[15px] ${
                  off ? "cursor-not-allowed opacity-50" : "cursor-pointer"} ${stop === s ? "border-brand bg-brand-soft" : "border-line bg-surface"}`}>
                  <input type="radio" name="send-on-stop" value={s} checked={stop === s} disabled={off} onChange={() => setStop(s)}
                    className="size-4 accent-brand" data-testid={`stop-${s}`} />
                  <span className="flex flex-col">
                    <span className="font-semibold">{t(`board.sendTo.${s}`)}</span>
                    {off && <span className="text-[13px] text-muted">{t(s === "lab" ? "board.sendTo.labOff" : "board.sendTo.pharmacyOff")}</span>}
                  </span>
                </label>
              );
            })}
          </fieldset>
          {tag("endv.followUp", doctor ? "fin.followHint" : "fin.followDateOnly", followUp, setFollowUp, "end-followup")}
        </>
      ) : (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-semibold">{t("endv.next")}</legend>
          {tag("endv.lab", entry.labOrderId ? "fin.labAsked" : "fin.labHint", lab, setLab, "end-lab")}
          {tag("fin.meds", entry.rxNoteId ? "fin.medsFromNote" : "fin.medsNoNote", pharmacy, setPharmacy, "end-pharmacy")}
          {tag("endv.followUp", doctor ? "fin.followHint" : "fin.followDateOnly", followUp, setFollowUp, "end-followup")}
        </fieldset>
      )}
      {followUp && (
        <div className="flex flex-col gap-3 border-l-2 border-brand pl-3">
          <div className="flex flex-wrap gap-2" role="group" aria-label={t("end.when")}>
            {FOLLOW_UP_PICKS.map((q) => {
              const d = addDays(today, q.days);
              return <button key={q.days} type="button" aria-pressed={dueOn === d} onClick={() => pickDay(d)} className={chip(dueOn === d)}>
                {t(q.label)}</button>;
            })}
          </div>
          <TextField label={t("end.date")} type="date" value={dueOn} min={addDays(today, 1)} max={addDays(today, 180)} required
            onChange={(e) => pickDay(e.target.value)} />
          {doctor && dueOn && (
            <div className="flex flex-col gap-2" role="group" aria-label={t("fin.time")} data-testid="follow-up-times">
              <span className="text-sm font-semibold">{t("fin.time")}</span>
              {slots === null ? <p className="text-sm text-muted">{t("common.loading")}</p> : (
                <div className="flex flex-wrap gap-2">
                  <button type="button" aria-pressed={at === null} onClick={() => setAt(null)} className={chip(at === null)}>
                    {t("fin.noTime")}</button>
                  {slots.slice(0, 24).map((s) => (
                    <button key={s} type="button" aria-pressed={at === s} onClick={() => setAt(s)} className={chip(at === s)}>
                      {time(s)}</button>
                  ))}
                </div>
              )}
              {slots?.length === 0 && <p className="text-sm text-muted">{t("fin.noSlots")}</p>}
            </div>
          )}
          <TextField label={t("endv.reason")} hint={t("end.noteHint")} value={reason} maxLength={200}
            onChange={(e) => setReason(e.target.value)} />
        </div>
      )}
      <SelectField label={t("end.outcome")} value={outcome} onChange={(e) => setOutcome(e.target.value as Outcome)}>
        {OUTCOMES.map((o) => <option key={o} value={o}>{t(`outcome.${o}`)}</option>)}
      </SelectField>
      <div className="flex gap-2">
        <Button variant="secondary" size="sm" onClick={onCancel}>{t("common.cancel")}</Button>
        <Button type="submit" size="sm" disabled={busy} data-testid="end-confirm">{t("fin.confirm")}</Button>
      </div>
    </form>
  );
}
