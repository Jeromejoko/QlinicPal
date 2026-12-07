import { useEffect, useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { SelectField, TextField } from "@/components/ui/Field";
import { searchPatients, type PatientListItem } from "@/features/patients/api";
import { patientName } from "@/features/patients/format";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { addDays, listFreeSlots, siteTime, siteToday, type ClinicianSchedule } from "./api";

export interface ChosenPatient { id: string; name: string; patientNumber: string }

/** Find a patient by name, number, phone or document (02.03 search). */
export function PatientPicker({ organizationId, onChoose }: { organizationId: string; onChoose: (p: ChosenPatient) => void }) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PatientListItem[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);

  // Not a <form>: this picker sits inside the booking form, and forms cannot be nested.
  async function search() {
    if (query.trim().length < 2) return;
    setBusy(true);
    setError(null);
    try {
      const r = await searchPatients(organizationId, { query, sex: null, facilityId: null, ageGroup: null, sort: "name" });
      setResults(r.patients);
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
    setBusy(false);
  }

  return (
    <div className="flex flex-col gap-3">
      <div role="search" className="flex flex-wrap items-end gap-3">
        <div className="min-w-56 flex-1">
          <TextField label={t("book.findPatient")} hint={t("book.findPatientHint")} value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void search(); } }} />
        </div>
        <Button variant="secondary" disabled={busy || query.trim().length < 2} onClick={() => void search()}>{t("book.search")}</Button>
      </div>
      {error && <Alert>{t(error)}</Alert>}
      {results && results.length === 0 && <p className="text-muted">{t("book.noPatient")}</p>}
      {results && results.length > 0 && (
        <ul className="flex flex-col rounded-lg border border-line">
          {results.map((p) => (
            <li key={p.id} className="border-t border-line-soft first:border-t-0">
              <button type="button" className="flex min-h-11 w-full flex-wrap items-center justify-between gap-2 px-3 py-2 text-left hover:bg-canvas"
                onClick={() => onChoose({ id: p.id, name: patientName(p), patientNumber: p.patientNumber })}>
                <span className="font-semibold">{patientName(p)}</span>
                <span className="font-mono text-sm text-muted">{p.patientNumber}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export interface ChosenSlot { membershipId: string; clinicianName: string; startsAt: string }

/** Choose a nurse or doctor, a day and one of their free times. */
export function SlotPicker({ organizationId, facilityId, timezone, clinicians, initial, onChoose }: {
  organizationId: string; facilityId: string; timezone: string; clinicians: ClinicianSchedule[];
  initial?: { membershipId?: string; date?: string }; onChoose: (s: ChosenSlot | null) => void;
}) {
  const { t, locale } = useI18n();
  const withHours = clinicians.filter((c) => c.schedule && c.schedule.blocks.length > 0);
  const today = siteToday(timezone);
  const [membershipId, setMembershipId] = useState(initial?.membershipId ?? withHours[0]?.membershipId ?? "");
  const [date, setDate] = useState(initial?.date ?? today);
  const [slots, setSlots] = useState<string[] | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);

  useEffect(() => {
    if (!membershipId || !date) return;
    let live = true;
    listFreeSlots(organizationId, facilityId, membershipId, date).then(
      (s) => { if (live) { setSlots(s); setError(null); } },
      (caught: unknown) => { if (live) setError(errorMessageKey(caught)); });
    return () => { live = false; };
  }, [organizationId, facilityId, membershipId, date]);

  function pick(startsAt: string | null, member = membershipId) {
    setChosen(startsAt);
    const c = clinicians.find((x) => x.membershipId === member);
    onChoose(startsAt && c ? { membershipId: member, clinicianName: c.name, startsAt } : null);
  }

  if (withHours.length === 0) return <Alert tone="info">{t("calendar.noHours")}</Alert>;
  const longDay = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField label={t("book.clinician")} value={membershipId}
          onChange={(e) => { setMembershipId(e.target.value); setSlots(null); pick(null, e.target.value); }}>
          {withHours.map((c) => <option key={c.membershipId} value={c.membershipId}>{c.name}</option>)}
        </SelectField>
        <TextField label={t("book.date")} type="date" value={date} min={today} max={addDays(today, 180)}
          onChange={(e) => { setDate(e.target.value); setSlots(null); pick(null); }} />
      </div>
      {error && <Alert>{t(error)}</Alert>}
      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-semibold">{date && t("book.freeOn", { day: longDay.format(new Date(`${date}T00:00:00Z`)) })}</legend>
        {!slots && !error && <p className="text-muted">{t("common.loading")}</p>}
        {slots && slots.length === 0 && <p className="text-muted">{t("book.noFreeSlot")}</p>}
        {slots && slots.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {slots.map((s) => (
              <button key={s} type="button" aria-pressed={chosen === s} onClick={() => pick(s)}
                className={`min-h-11 min-w-20 rounded-lg border px-3 font-semibold tabular-nums ${chosen === s
                  ? "border-brand bg-brand text-white" : "border-line-strong bg-surface hover:border-brand"}`}>
                {siteTime(s, timezone)}
              </button>
            ))}
          </div>
        )}
      </fieldset>
    </div>
  );
}
