import { useEffect, useRef, useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/Alert";
import { TextField } from "@/components/ui/Field";
import { buttonClass } from "@/components/ui/styles";
import { addDays, listFreeSlots, siteToday } from "@/features/appointments/api";
import type { ClinicalNote, NoteContent } from "@/features/clinical/notes-api";
import { noteErrorKey, wasRefused } from "@/features/clinical/use-note-draft";
import { FOLLOW_UP_PICKS } from "@/features/visits/board";
import { OUTCOMES, type Outcome } from "@/features/visits/closure";
import { FlowDialog } from "@/features/visits/FlowDialogs";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { finishConsultation, type NextStep } from "./api";

const STEPS = ["finished", "tests_today", "come_back"] as const;
const DAY_MS = 86_400_000;

/**
 * "What happens next?" (docs/design/screen-standard/5-end-of-consultation.png): Finished, Tests today, or Come back another day. One
 * press signs the note, sends its tests and moves the ticket (ADR 0013). Finishing is never held back by an unsigned
 * note: "Finish and sign later" ends the visit and keeps the draft.
 */
export function NextDialog({ code, name, visit, organizationId, siteId, timeZone, doctorId, note, testsToday, testsPending, allergyMatch,
  onAddTest, onClose, onDone, onConflict }: {
  code: string; name: string; visit: { id: string; rowVersion: number }; organizationId: string; siteId: string; timeZone: string;
  doctorId: string | null;
  /** The note being written; null when there is none, or it is signed already. */
  note: { note: ClinicalNote; content: NoteContent } | null;
  /** False on a database older than the app (TD-317). */
  testsToday: boolean;
  /** Tests are asked for and not all ready. */
  testsPending: boolean;
  /** A medicine matches an allergy on record: to confirm before signing. */
  allergyMatch: boolean;
  onAddTest: (() => void) | null; onClose: () => void; onDone: (r: { next: NextStep; signed: boolean }) => void;
  /** Someone changed the visit or the note meanwhile. */
  onConflict: () => void;
}) {
  const { t, locale } = useI18n();
  const today = siteToday(timeZone);
  const [next, setNext] = useState<NextStep>("finished");
  const [outcome, setOutcome] = useState<Outcome>(note?.content.referral ? "referred" : "home");
  const [checked, setChecked] = useState(false);
  const [day, setDay] = useState("");
  const [slots, setSlots] = useState<string[] | null>(null);
  const [at, setAt] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [needsLab, setNeedsLab] = useState(testsPending);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef(newIdempotencyKey());

  // The doctor's free times on the chosen day; the time stays optional.
  useEffect(() => {
    if (next !== "come_back" || !day || !doctorId) return;
    let live = true;
    listFreeSlots(organizationId, siteId, doctorId, day).then((s) => { if (live) setSlots(s); }, () => { if (live) setSlots([]); });
    return () => { live = false; };
  }, [next, day, doctorId, organizationId, siteId]);
  const pickDay = (d: string) => { setDay(d); setAt(null); setSlots(null); };
  const ends = next !== "tests_today";

  async function send(sign: boolean) {
    if (next === "tests_today" && !testsPending) return setError("next.addTestFirst");
    if (sign && note) {
      if (!note.content.complaint?.trim()) return setError("next.needWhy");
      if (!note.content.diagnoses?.length) return setError("next.needDiagnosis");
      if (allergyMatch && !checked) return setError("next.checkAllergy");
    }
    setBusy(true);
    setError(null);
    try {
      // A day chosen here is also "Review in N days" on the printed prescription.
      const days = next === "come_back" && day ? Math.round((Date.parse(day) - Date.parse(today)) / DAY_MS) : null;
      const content = note && days && days <= 365 ? { ...note.content, review_in_days: days } : note?.content;
      await finishConsultation(organizationId, visit, next, outcome, note && content ? { note: note.note, content, sign } : null,
        next === "come_back" ? { on: day || null, at, membershipId: doctorId, note: reason.trim() || null,
          labResultsNeeded: testsPending && needsLab } : null, key.current);
      onDone({ next, signed: sign && !!note });
    } catch (caught) {
      const code = noteErrorKey(caught);
      // A lost answer is asked again with the same key: the visit is never finished twice.
      if (wasRefused(caught)) key.current = newIdempotencyKey();
      if (code === "error.CONFLICT" || code === "notes.error.state") { onConflict(); return; }
      setError(code);
      setBusy(false);
    }
  }

  const time = (iso: string) => new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB",
    { hour: "2-digit", minute: "2-digit", timeZone }).format(new Date(iso));
  const chip = (pressed: boolean) => `min-h-11 rounded-[10px] border px-3 text-sm font-semibold ${
    pressed ? "border-brand bg-brand-soft text-brand" : "border-line-strong bg-surface hover:border-brand"}`;
  const link = "min-h-11 px-3 text-[15px] font-semibold text-brand hover:underline disabled:text-muted";

  return (
    <FlowDialog title={t("next.title")} onClose={onClose} testId="next-dialog" wide>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); void send(ends && !!note); }} className="flex flex-col gap-3" aria-label={t("next.title")}>
        <p className="-mt-3 text-[15px] text-muted">{code} · {name}</p>
        {error && (
          <Alert>
            {t(error)}
            {error === "next.addTestFirst" && onAddTest && <> <button type="button" className="font-semibold underline" onClick={onAddTest}>{t("cons.addTest")}</button></>}
          </Alert>
        )}
        <fieldset className="flex flex-col gap-3">
          <legend className="sr-only">{t("next.title")}</legend>
          {STEPS.filter((s) => s !== "tests_today" || testsToday).map((s) => (
            <label key={s} className={`flex cursor-pointer items-center gap-4 rounded-[14px] border px-5 py-3.5 ${
              next === s ? "border-brand bg-brand-soft" : "border-line bg-surface hover:border-line-strong"}`}>
              <input type="radio" name="next" value={s} checked={next === s} onChange={() => { setNext(s); setError(null); }}
                className="size-5 shrink-0 accent-brand" data-testid={`next-${s}`} />
              <span className="flex flex-col">
                <span className="font-semibold">{t(`next.${s}`)}</span>
                <span className="text-sm text-muted">{t(`next.${s}.hint`)}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {next === "come_back" && (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap gap-2" role="group" aria-label={t("end.when")}>
              {FOLLOW_UP_PICKS.map((q) => {
                const d = addDays(today, q.days);
                return <button key={q.days} type="button" aria-pressed={day === d} onClick={() => pickDay(d)} className={chip(day === d)}>
                  {t(q.label)}</button>;
              })}
              <button type="button" aria-pressed={day === ""} onClick={() => pickDay("")} className={chip(day === "")} data-testid="next-no-day">
                {t("close.noDay")}</button>
            </div>
            <TextField label={t("end.date")} type="date" value={day} min={addDays(today, 1)} max={addDays(today, 366)}
              hint={t("close.dayHint")} onChange={(e) => pickDay(e.target.value)} data-testid="next-day" />
            {doctorId && day && (
              <div className="flex flex-col gap-2" role="group" aria-label={t("fin.time")} data-testid="follow-up-times">
                <span className="text-sm font-semibold">{t("fin.time")}</span>
                {slots === null ? <p className="text-sm text-muted">{t("common.loading")}</p> : (
                  <div className="flex flex-wrap gap-2">
                    <button type="button" aria-pressed={at === null} onClick={() => setAt(null)} className={chip(at === null)}>{t("fin.noTime")}</button>
                    {slots.slice(0, 24).map((s) => (
                      <button key={s} type="button" aria-pressed={at === s} onClick={() => setAt(s)} className={chip(at === s)}>{time(s)}</button>
                    ))}
                  </div>
                )}
                {slots?.length === 0 && <p className="text-sm text-muted">{t("fin.noSlots")}</p>}
              </div>
            )}
            {testsPending && (
              <label className="flex min-h-11 items-center gap-2 text-[15px]">
                <input type="checkbox" checked={needsLab} onChange={(e) => setNeedsLab(e.target.checked)} className="size-5 accent-brand"
                  data-testid="next-needs-lab" />
                {t("close.needsLab")}
              </label>
            )}
            <TextField label={t("endv.reason")} hint={t("end.noteHint")} value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
          </div>
        )}
        {ends && (
          <label className="flex flex-wrap items-center gap-2 text-sm text-muted">
            {t("end.outcome")}
            <select value={outcome} onChange={(e) => setOutcome(e.target.value as Outcome)} data-testid="next-outcome"
              className="min-h-11 rounded-[10px] border border-line-strong bg-surface px-2 text-ink">
              {OUTCOMES.map((o) => <option key={o} value={o}>{t(`outcome.${o}`)}</option>)}
            </select>
          </label>
        )}
        {note && ends && allergyMatch && (
          <label className="flex items-start gap-2 text-[15px] font-semibold text-danger">
            <input type="checkbox" className="mt-0.5 size-5 accent-brand" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
            {t("notes.allergyCheck")}
          </label>
        )}
        {note && <p className="text-sm text-muted">{t(ends ? "next.signs" : "next.staysDraft")}</p>}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {note && ends && (
            <button type="button" className={`${link} sm:mr-auto sm:pl-0`} disabled={busy} onClick={() => void send(false)} data-testid="next-sign-later">
              {t("next.signLater")}</button>
          )}
          <button type="button" className={link} onClick={onClose}>{t("common.cancel")}</button>
          <button type="submit" className={buttonClass("solid")} disabled={busy} data-testid="next-confirm">{t(`next.confirm.${next}`)}</button>
        </div>
      </form>
    </FlowDialog>
  );
}
