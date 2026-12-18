import { lazy, Suspense, useEffect, useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { SelectField, TextField } from "@/components/ui/Field";
import {
  findSimilarPatients, loadRegistrationSetup, registerPatient, searchPatients, SEXES, type NewPatient, type PatientListItem, type Sex,
  type SimilarPatient,
} from "@/features/patients/api";
import { patientName } from "@/features/patients/format";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import { normalizePhone } from "@/lib/phone";
import { newIdempotencyKey } from "@/lib/supabase";
import type { TranslationKey } from "@/lib/i18n";
import { addDays, listFreeSlots, siteTime, siteToday, type ClinicianSchedule } from "./api";
import { looksLikePhone, matchKey, readBorn } from "./quick";

/** `incomplete`: known to have no address (reception flow A); undefined when not checked yet. */
// 02.12: loaded only when someone opens it.
const RegisterImportForm = lazy(() => import("@/features/patients/RegisterImportForm"));

export interface ChosenPatient { id: string; name: string; patientNumber: string; incomplete?: boolean }

/**
 * Find a patient by name, number, phone or document (02.03 search). Reception flow A: when nobody is found and the
 * person may register patients (`registerAt` is the site), offer to register the caller here.
 */
export function PatientPicker({ organizationId, registerAt, startRegistering = null, onChoose }: {
  organizationId: string; registerAt?: string | null;
  /** Open the quick-register form at once, filled from this text (the appointment search's "+ New patient"). */
  startRegistering?: string | null;
  onChoose: (p: ChosenPatient) => void;
}) {
  const { t } = useI18n();
  const opsText = useI18nArea("ops");
  const [registering, setRegistering] = useState<string | null>(registerAt ? startRegistering : null);
  const [importing, setImporting] = useState<string | null>(null);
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
        {/* Part D: register a new patient without searching first. */}
        {registerAt && opsText && registering === null && (
          <Button variant="secondary" onClick={() => setRegistering(query.trim())} data-testid="new-patient">{t("quick.newPatient")}</Button>
        )}
      </div>
      {error && <Alert>{t(error)}</Alert>}
      {results && results.length === 0 && registering === null && importing === null && (registerAt && opsText ? (
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => setRegistering(query.trim())} data-testid="quick-register">
            {t("quick.register", { query: query.trim() })}
          </Button>
          <Button variant="secondary" onClick={() => setImporting(query.trim())} data-testid="import-from-register">
            {t("imp.notFound")}
          </Button>
        </div>
      ) : <p className="text-muted">{t("book.noPatient")}</p>)}
      {importing !== null && registerAt && (
        <Suspense fallback={<p className="text-muted">{t("common.loading")}</p>}>
          <RegisterImportForm organizationId={organizationId} facilityId={registerAt}
            initialName={/\d/.test(importing) ? "" : importing}
            onDone={(p) => onChoose({ id: p.id, name: p.name, patientNumber: p.patientNumber })}
            onCancel={() => setImporting(null)} />
        </Suspense>
      )}
      {registering !== null && registerAt && (
        <QuickRegister organizationId={organizationId} facilityId={registerAt} query={registering}
          onChoose={onChoose} onCancel={() => setRegistering(null)} />
      )}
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


/**
 * Reception flow A: register a caller in a few fields without leaving the booking form (no <form>: it sits inside the
 * booking form). The phone is checked first; a patient already using it is offered instead of a new record.
 */
function QuickRegister({ organizationId, facilityId, query, onChoose, onCancel }: {
  organizationId: string; facilityId: string; query: string; onChoose: (p: ChosenPatient) => void; onCancel: () => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(looksLikePhone(query) ? "" : query);
  const [phone, setPhone] = useState(looksLikePhone(query) ? query : "");
  const [sex, setSex] = useState<Sex | "">("");
  const [born, setBorn] = useState("");
  // A match is kept with the text it was found for, and shown only while that text has not changed.
  const [found, setFound] = useState<{ key: string; patient: SimilarPatient | null } | null>(null);
  const lookFor = matchKey(name, phone);
  const match = found && found.key === lookFor ? found.patient : null;
  const [needYear, setNeedYear] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<"name" | "phone" | "born", string>>>({});
  const [error, setError] = useState<TranslationKey | null>(null);
  const [same, setSame] = useState<SimilarPatient | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestKey] = useState(newIdempotencyKey);

  useEffect(() => {
    let live = true;
    loadRegistrationSetup(organizationId).then((s) => { if (live) setNeedYear(s.requireDateOfBirth); }, () => undefined);
    return () => { live = false; };
  }, [organizationId]);

  // Part D: while typing, look for the same phone or the same name (400 ms after the last key). Never blocks saving.
  useEffect(() => {
    const words = name.trim().split(/\s+/).filter(Boolean);
    const normalized = normalizePhone(phone);
    if (!lookFor) return;
    let live = true;
    const timer = window.setTimeout(() => {
      findSimilarPatients(organizationId, {
        facilityId, familyName: words[0] ?? "", givenNames: words.slice(1).join(" "), sex: "unknown", dateOfBirth: null,
        estimatedAgeYears: null, phonePrimary: normalized, phoneSecondary: null, addressText: null, city: null,
        preferredLanguage: null, occupation: null, identifiers: [],
      }).then((list) => {
        if (live) setFound({ key: lookFor, patient: list.find((x) => x.reason === "phone") ?? list[0] ?? null });
      }, () => undefined);
    }, 400);
    return () => { live = false; window.clearTimeout(timer); };
  }, [organizationId, facilityId, name, phone, lookFor]);

  function check(): NewPatient | null {
    const words = name.trim().split(/\s+/).filter(Boolean);
    const e: typeof errors = {};
    if (words.length < 2) e.name = t("quick.nameTwoWords");
    const normalized = normalizePhone(phone);
    if (!phone.trim()) e.phone = t("quick.phoneRequired");
    else if (!normalized) e.phone = t("error.INVALID_PHONE");
    const age = readBorn(born);
    if (age === null && needYear) e.born = t("quick.yearRequired");
    else if (age === "invalid") e.born = t("quick.bornInvalid");
    setErrors(e);
    if (Object.keys(e).length > 0 || age === "invalid") return null;
    return {
      facilityId, familyName: words[0]!, givenNames: words.slice(1).join(" "), sex: sex || "unknown",
      dateOfBirth: age?.dateOfBirth ?? null, estimatedAgeYears: age?.years ?? null, phonePrimary: normalized, phoneSecondary: null,
      addressText: null, city: null, preferredLanguage: null, occupation: null, identifiers: [],
    };
  }

  async function save(skipPhoneCheck: boolean) {
    const p = check();
    if (!p) return;
    setBusy(true);
    setError(null);
    try {
      if (!skipPhoneCheck) {
        const match = (await findSimilarPatients(organizationId, p)).find((x) => x.reason === "phone");
        if (match) {
          setSame(match);
          setBusy(false);
          return;
        }
      }
      const r = await registerPatient(organizationId, p, requestKey);
      onChoose({ id: r.patient_id, name: patientName(p), patientNumber: r.patient_number, incomplete: true });
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
    setBusy(false);
  }

  return (
    <section className="flex flex-col gap-3 rounded-lg border-2 border-line p-4" aria-label={t("quick.title")} data-testid="quick-form">
      <h3 className="font-bold">{t("quick.title")}</h3>
      {error && <Alert>{t(error)}</Alert>}
      {same ? (
        <div className="flex flex-col gap-3" data-testid="quick-same">
          <Alert tone="info">{t("quick.samePhone", { name: patientName(same) })}</Alert>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => onChoose({ id: same.id, name: patientName(same), patientNumber: same.patientNumber })}>{t("quick.useThem")}</Button>
            <Button variant="secondary" disabled={busy} onClick={() => { setSame(null); void save(true); }}>{t("quick.registerAnyway")}</Button>
          </div>
        </div>
      ) : (
        <>
          {match && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning bg-warning-soft px-3 py-2"
              role="status" data-testid="quick-match">
              <span>{t("quick.match", { name: patientName(match), number: match.patientNumber })}</span>
              <Button size="sm" onClick={() => onChoose({ id: match.id, name: patientName(match), patientNumber: match.patientNumber })}>
                {t("quick.useMatch")}
              </Button>
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField label={t("quick.fullName")} hint={t("quick.fullNameHint")} value={name} required error={errors.name}
              onChange={(e) => setName(e.target.value)} />
            <TextField label={t("quick.phone")} type="tel" inputMode="tel" value={phone} required error={errors.phone}
              onChange={(e) => setPhone(e.target.value)} />
            <SelectField label={t("quick.sex")} value={sex} onChange={(e) => setSex(e.target.value as Sex | "")}>
              <option value="">{t("quick.sexNone")}</option>
              {SEXES.filter((x) => x !== "unknown").map((x) => <option key={x} value={x}>{t(`patients.sex.${x}`)}</option>)}
            </SelectField>
            <TextField label={t("quick.born")} hint={t("quick.bornHint")} maxLength={10} value={born}
              required={needYear} error={errors.born} onChange={(e) => setBorn(e.target.value)} />
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" onClick={onCancel}>{t("common.cancel")}</Button>
            <Button disabled={busy} onClick={() => void save(false)} data-testid="quick-save">{busy ? t("common.loading") : t("quick.save")}</Button>
          </div>
        </>
      )}
    </section>
  );
}

