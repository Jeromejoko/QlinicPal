import { useEffect, useRef, useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { SelectField, TextField } from "@/components/ui/Field";
import { addDays, listFreeSlots, siteToday } from "@/features/appointments/api";
import { listLabTests, type LabTest } from "@/features/lab/api";
import { LabTestPicker } from "@/features/lab/LabTestPicker";
import { FOLLOW_UP_PICKS } from "@/features/visits/board";
import { OUTCOMES, type Outcome } from "@/features/visits/closure";
import { FlowDialog } from "@/features/visits/FlowDialogs";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import type { CurrencyCode } from "@/lib/money";
import { newIdempotencyKey } from "@/lib/supabase";
import { closeConsultation } from "./api";

/**
 * Close consultation (03.08d): the doctor ends the consultation and it goes to Done at once. The same step can open a
 * lab request (a ticket on the Laboratory board) and a follow-up with this doctor: a day (a time if wanted, which books
 * it), or no day ("To schedule" in the Follow-up backlog). "Lab results needed" links the follow-up to the lab
 * request; it shows on the card and never blocks.
 */
export function CloseDialog({ name, visit, organizationId, siteId, timeZone, currency, doctorId, hasOpenLab, onClose, onClosed }: {
  name: string; visit: { id: string; rowVersion: number }; organizationId: string; siteId: string; timeZone: string;
  currency: string; doctorId: string | null; hasOpenLab: boolean; onClose: () => void;
  onClosed: (r: { conflict: boolean; lab: boolean; followUp: boolean }) => void;
}) {
  const { t, locale } = useI18n();
  const today = siteToday(timeZone);
  const [outcome, setOutcome] = useState<Outcome>("home");
  const [lab, setLab] = useState(false);
  const [tests, setTests] = useState<LabTest[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [urgent, setUrgent] = useState(false);
  const [info, setInfo] = useState("");
  const [followUp, setFollowUp] = useState(false);
  const [day, setDay] = useState("");
  const [slots, setSlots] = useState<string[] | null>(null);
  const [at, setAt] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [needsLab, setNeedsLab] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef(newIdempotencyKey());

  useEffect(() => {
    if (!lab || tests) return;
    listLabTests(organizationId).then(setTests, () => setTests([]));
  }, [lab, tests, organizationId]);
  // The doctor's free times on the chosen day; the time stays optional.
  useEffect(() => {
    if (!followUp || !day || !doctorId) return;
    let live = true;
    listFreeSlots(organizationId, siteId, doctorId, day).then((s) => { if (live) setSlots(s); }, () => { if (live) setSlots([]); });
    return () => { live = false; };
  }, [followUp, day, doctorId, organizationId, siteId]);
  const pickDay = (d: string) => { setDay(d); setAt(null); setSlots(null); };

  async function send(e: FormEvent) {
    e.preventDefault();
    if (lab && picked.length === 0) return setError("close.pickTests");
    if (followUp && needsLab && !lab && !hasOpenLab) return setError("error.LAB_ORDER_REQUIRED");
    setBusy(true);
    setError(null);
    try {
      await closeConsultation(organizationId, visit, outcome,
        lab ? { testIds: picked, urgent, clinicalInfo: info.trim() || null } : null,
        followUp ? { on: day || null, at, membershipId: doctorId, note: note.trim() || null, labResultsNeeded: needsLab } : null,
        key.current);
      onClosed({ conflict: false, lab, followUp });
    } catch (caught) {
      const code = errorMessageKey(caught);
      if (code === "error.CONFLICT" || code === "error.INVALID_TRANSITION") { onClosed({ conflict: true, lab: false, followUp: false }); return; }
      setError(code);
      key.current = newIdempotencyKey();
      setBusy(false);
    }
  }

  const time = (iso: string) => new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB",
    { hour: "2-digit", minute: "2-digit", timeZone }).format(new Date(iso));
  const chip = (pressed: boolean) => `min-h-10 rounded-lg border px-3 text-sm font-semibold ${
    pressed ? "border-brand bg-brand text-white" : "border-line-strong bg-surface hover:border-brand"}`;
  const tick = (label: TranslationKey, hint: TranslationKey, checked: boolean, set: (v: boolean) => void, testId: string) => (
    <label className={`flex min-h-11 cursor-pointer items-start gap-2 rounded-lg border-2 px-3 py-2 text-[15px] ${
      checked ? "border-brand bg-brand-soft" : "border-line bg-surface"}`}>
      <input type="checkbox" checked={checked} onChange={(e) => set(e.target.checked)} className="mt-1 size-4 accent-brand" data-testid={testId} />
      <span className="flex flex-col"><span className="font-semibold">{t(label)}</span><span className="text-[13px] text-muted">{t(hint)}</span></span>
    </label>
  );

  return (
    <FlowDialog title={t("close.title", { name })} onClose={onClose} testId="close-dialog" wide>
      <form onSubmit={(e) => void send(e)} className="flex flex-col gap-3" aria-label={t("close.title", { name })}>
        <p className="text-sm text-muted">{t("close.help")}</p>
        {error && <Alert>{t(error)}</Alert>}
        <SelectField label={t("end.outcome")} value={outcome} onChange={(e) => setOutcome(e.target.value as Outcome)} data-testid="close-outcome">
          {OUTCOMES.map((o) => <option key={o} value={o}>{t(`outcome.${o}`)}</option>)}
        </SelectField>
        {tick("close.lab", "close.labHint", lab, setLab, "close-lab")}
        {lab && (
          <div className="flex flex-col gap-3 border-l-2 border-brand pl-3">
            {tests === null ? <p className="text-sm text-muted">{t("common.loading")}</p> : (
              <LabTestPicker tests={tests} selected={picked} onChange={setPicked} currency={currency as CurrencyCode} allowUnpriced={urgent}
                testIdPrefix="close" />
            )}
            <label className="flex items-center gap-2 font-semibold">
              <input type="checkbox" className="size-5 accent-brand" checked={urgent} onChange={(e) => setUrgent(e.target.checked)}
                data-testid="close-lab-urgent" />
              {t("labOrder.urgent")}
            </label>
            <TextField label={t("worklist.clinicalInfo")} value={info} maxLength={300} onChange={(e) => setInfo(e.target.value)} />
          </div>
        )}
        {tick("close.followUp", "close.followUpHint", followUp, setFollowUp, "close-follow-up")}
        {followUp && (
          <div className="flex flex-col gap-3 border-l-2 border-brand pl-3">
            <div className="flex flex-wrap gap-2" role="group" aria-label={t("end.when")}>
              <button type="button" aria-pressed={day === ""} onClick={() => pickDay("")} className={chip(day === "")} data-testid="close-no-day">
                {t("close.noDay")}</button>
              {FOLLOW_UP_PICKS.map((q) => {
                const d = addDays(today, q.days);
                return <button key={q.days} type="button" aria-pressed={day === d} onClick={() => pickDay(d)} className={chip(day === d)}>
                  {t(q.label)}</button>;
              })}
            </div>
            <TextField label={t("end.date")} type="date" value={day} min={addDays(today, 1)} max={addDays(today, 366)}
              hint={t("close.dayHint")} onChange={(e) => pickDay(e.target.value)} data-testid="close-day" />
            {doctorId && day && (
              <div className="flex flex-col gap-2" role="group" aria-label={t("fin.time")} data-testid="follow-up-times">
                <span className="text-sm font-semibold">{t("fin.time")}</span>
                {slots === null ? <p className="text-sm text-muted">{t("common.loading")}</p> : (
                  <div className="flex flex-wrap gap-2">
                    <button type="button" aria-pressed={at === null} onClick={() => setAt(null)} className={chip(at === null)}>
                      {t("fin.noTime")}</button>
                    {slots.slice(0, 24).map((s) => (
                      <button key={s} type="button" aria-pressed={at === s} onClick={() => setAt(s)} className={chip(at === s)}>{time(s)}</button>
                    ))}
                  </div>
                )}
                {slots?.length === 0 && <p className="text-sm text-muted">{t("fin.noSlots")}</p>}
              </div>
            )}
            {tick("close.needsLab", "close.needsLabHint", needsLab, setNeedsLab, "close-needs-lab")}
            <TextField label={t("endv.reason")} hint={t("end.noteHint")} value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" size="sm" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" size="sm" disabled={busy} data-testid="close-confirm">{t("close.confirm")}</Button>
        </div>
      </form>
    </FlowDialog>
  );
}
