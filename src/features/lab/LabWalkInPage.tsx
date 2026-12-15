import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { SelectField, TextField } from "@/components/ui/Field";
import { loadRegistrationSetup } from "@/features/patients/api";
import { patientAge, patientName } from "@/features/patients/format";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { format, money } from "@/lib/money";
import { formatPhone, normalizePhone } from "@/lib/phone";
import { newIdempotencyKey } from "@/lib/supabase";
import { listLabTests, type LabTest } from "./api";
import { SitePicker } from "./LabWorklistPage";
import { useLabSite } from "./lab-helpers";
import { createWalkInLabRequest, searchLabPatients, type LabPatientMatch } from "./orders-api";

const WAIT_MS = 300;
const fold = (v: string) => v.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const SEXES = ["female", "male", "other", "unknown"] as const;

/**
 * Lab redesign: "+ New test". Find the patient as you type (phone, name or number) or add a minimal one, tick the
 * tests (total shown), optionally the outside doctor. The server opens a "lab only" visit that waits for the lab,
 * the request and the bill; then the request page opens.
 */
export function LabWalkInPage() {
  const { t, locale } = useI18n();
  const ready = useI18nArea("ops");
  const navigate = useNavigate();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const allowed = clinic?.permissions.has("lab.walk_in") ?? false;
  const { sites, siteId, choose, error: siteError } = useLabSite();
  const [requireDob, setRequireDob] = useState(false);
  const [tests, setTests] = useState<LabTest[]>([]);

  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<LabPatientMatch[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [patient, setPatient] = useState<LabPatientMatch | null>(null);
  const [adding, setAdding] = useState(false);
  const [familyName, setFamilyName] = useState("");
  const [givenNames, setGivenNames] = useState("");
  const [sex, setSex] = useState("");
  const [useDob, setUseDob] = useState(false);
  const [age, setAge] = useState("");
  const [dob, setDob] = useState("");
  const [phone, setPhone] = useState("");

  const [filter, setFilter] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [prescriber, setPrescriber] = useState("");
  const [urgent, setUrgent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [duplicate, setDuplicate] = useState(false);
  const [requestKey, setRequestKey] = useState(newIdempotencyKey);
  const latest = useRef(0);

  useEffect(() => {
    if (!organizationId || !allowed) return;
    listLabTests(organizationId).then(setTests, () => setTests([]));
    loadRegistrationSetup(organizationId).then((s) => {
      setRequireDob(s.requireDateOfBirth);
      if (s.requireDateOfBirth) setUseDob(true);
    }, () => undefined);
  }, [organizationId, allowed]);

  // Search as you type, from 2 characters.
  useEffect(() => {
    const q = query.trim();
    if (!organizationId || q.length < 2 || patient) return;
    const request = ++latest.current;
    const timer = setTimeout(() => {
      setSearching(true);
      searchLabPatients(organizationId, q).then(
        (r) => { if (request === latest.current) { setMatches(r); setSearching(false); } },
        (caught: unknown) => { if (request === latest.current) { setError(errorMessageKey(caught)); setSearching(false); } });
    }, WAIT_MS);
    return () => clearTimeout(timer);
  }, [organizationId, query, patient]);

  if (clinic && !allowed) return <Navigate to="/lab" replace />;
  if (!ready) return null;

  const fmt = locale === "fr" ? "fr-CM" : "en-CM";
  const currency = clinic?.defaultCurrency ?? "XAF";
  const chosen = tests.filter((x) => picked.includes(x.id));
  const totalMinor = chosen.reduce((sum, x) => sum + (x.amountMinor ?? 0), 0);
  const noPrice = chosen.filter((x) => x.amountMinor === null).length;
  const f = fold(filter.trim());
  const shown = tests.filter((x) => picked.includes(x.id) || !f || fold(`${x.name} ${x.code ?? ""}`).includes(f));
  const price = (x: LabTest) => x.amountMinor === null ? t("lab.tests.noPrice") : format(money(x.amountMinor, x.currency ?? currency), fmt);

  function startNew() {
    // The search text is a good start for the name or the phone.
    const q = query.trim();
    if (/^[+\d\s().-]{6,}$/.test(q)) setPhone(q);
    else if (q) setFamilyName(q.split(/\s+/)[0] ?? "");
    setAdding(true);
    setPatient(null);
  }

  async function submit(event: FormEvent, confirmNew = false) {
    event.preventDefault();
    if (!organizationId || !siteId) return;
    if (!patient && !adding) { setError("labx.pickPatient"); return; }
    if (picked.length === 0) { setError("labx.pickTests"); return; }
    let newPatient = null;
    if (!patient) {
      if (!familyName.trim() || !givenNames.trim()) { setError("error.INVALID_NAME"); return; }
      if (!sex) { setError("error.INVALID_SEX"); return; }
      if (useDob ? !dob : !age.trim()) {
        if (requireDob || useDob) { setError(requireDob ? "labx.dobRequired" : "error.INVALID_DATE_OF_BIRTH"); return; }
      }
      const years = age.trim() ? Number(age) : null;
      if (!useDob && years !== null && (!Number.isInteger(years) || years < 0 || years > 130)) { setError("error.INVALID_DATE_OF_BIRTH"); return; }
      const normalized = phone.trim() ? normalizePhone(phone) : null;
      if (phone.trim() && !normalized) { setError("error.INVALID_PHONE"); return; }
      if (normalized) setPhone(formatPhone(normalized));
      newPatient = { familyName, givenNames, sex, dateOfBirth: useDob ? dob || null : null,
        estimatedAgeYears: useDob ? null : years, phone: normalized };
    }
    setBusy(true);
    setError(null);
    try {
      const order = await createWalkInLabRequest(organizationId, siteId, {
        patientId: patient?.patientId ?? null, newPatient, testIds: picked, prescriber, urgent, confirmNew }, requestKey);
      void navigate(`/lab/orders/${order.id}`);
    } catch (caught) {
      const key = errorMessageKey(caught);
      setDuplicate(key === "error.POSSIBLE_DUPLICATE");
      setError(key === "error.POSSIBLE_DUPLICATE" ? "labx.duplicate" : key);
      setRequestKey(newIdempotencyKey());
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} aria-label={t("labx.walkInTitle")} className="flex max-w-3xl flex-col gap-5">
      <div>
        <Link to="/lab" className="inline-flex min-h-11 items-center text-sm font-semibold text-brand-hover underline">← {t("lab.title")}</Link>
        <h1 className="text-2xl font-bold">{t("labx.walkInTitle")}</h1>
        <p className="text-muted">{t("labx.walkInIntro")}</p>
      </div>
      <SitePicker sites={sites} siteId={siteId} choose={choose} />
      {siteError && <Alert>{t(siteError)}</Alert>}

      <section aria-labelledby="walkin-patient" className="flex flex-col gap-3 rounded-card border-2 border-ink bg-surface p-5">
        <h2 id="walkin-patient" className="text-lg font-bold">{t("labx.chosen")}</h2>
        {patient ? (
          <div className="flex flex-wrap items-center justify-between gap-2" data-testid="walkin-chosen">
            <span className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">{patientName(patient)}</span>
              <span className="text-sm text-muted">
                <span className="font-mono">{patient.patientNumber}</span> · {t(`patients.sex.${patient.sex}` as TranslationKey)} · {patientAge(t, patient)}
                {patient.phonePrimary && <> · {formatPhone(patient.phonePrimary)}</>}
              </span>
              {patient.registeredAtLab && <Badge tone="neutral">{t("labx.registeredAtLab")}</Badge>}
            </span>
            <Button variant="secondary" size="sm" onClick={() => { setPatient(null); setDuplicate(false); }}>{t("labx.change")}</Button>
          </div>
        ) : (
          <>
            <TextField label={t("labx.findPatient")} type="search" value={query} maxLength={100} autoComplete="off"
              onChange={(e) => { setQuery(e.target.value); setMatches(null); }} />
            {searching && <p className="text-sm text-muted" aria-live="polite">{t("labx.searching")}</p>}
            {matches && matches.length === 0 && !searching && <p className="text-sm text-muted">{t("labx.noMatch")}</p>}
            {matches && matches.length > 0 && (
              <ul className="flex flex-col">
                {matches.map((m) => (
                  <li key={m.patientId} className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft py-2 first:border-t-0">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold">{patientName(m)}</span>
                      <span className="text-sm text-muted">
                        <span className="font-mono">{m.patientNumber}</span> · {t(`patients.sex.${m.sex}` as TranslationKey)} · {patientAge(t, m)}
                        {m.phonePrimary && <> · {formatPhone(m.phonePrimary)}</>}
                      </span>
                      {m.registeredAtLab && <Badge tone="neutral">{t("labx.registeredAtLab")}</Badge>}
                    </span>
                    <Button size="sm" variant="secondary" aria-label={`${t("labx.pick")} ${patientName(m)}`}
                      onClick={() => { setPatient(m); setAdding(false); setDuplicate(false); setError(null); }}>{t("labx.pick")}</Button>
                  </li>
                ))}
              </ul>
            )}
            {!adding && <div><Button variant="secondary" onClick={startNew}>{t("labx.newPatient")}</Button></div>}
            {adding && (
              <fieldset className="flex flex-col gap-3 rounded-lg bg-canvas p-4">
                <legend className="font-semibold">{t("labx.newPatientTitle")}</legend>
                <div className="grid gap-3 sm:grid-cols-2">
                  <TextField label={t("labx.familyName")} value={familyName} maxLength={100} required autoComplete="off"
                    onChange={(e) => setFamilyName(e.target.value)} />
                  <TextField label={t("labx.givenNames")} value={givenNames} maxLength={150} required autoComplete="off"
                    onChange={(e) => setGivenNames(e.target.value)} />
                  <SelectField label={t("labx.sex")} value={sex} required onChange={(e) => setSex(e.target.value)}>
                    <option value="">—</option>
                    {SEXES.map((s) => <option key={s} value={s}>{t(`patients.sex.${s}` as TranslationKey)}</option>)}
                  </SelectField>
                  <TextField label={t("labx.phone")} hint={t("labx.phoneHint")} type="tel" value={phone} maxLength={20} autoComplete="off"
                    onChange={(e) => setPhone(e.target.value)} />
                </div>
                <div className="flex flex-col gap-2">
                  <span className="text-sm font-semibold">{t("labx.ageOrDob")}</span>
                  {!requireDob && (
                    <div className="flex gap-4">
                      {([false, true] as const).map((v) => (
                        <label key={String(v)} className="flex min-h-11 items-center gap-2">
                          <input type="radio" name="walkin-birth" className="size-5 accent-brand" checked={useDob === v} onChange={() => setUseDob(v)} />
                          {t(v ? "labx.useDob" : "labx.useAge")}
                        </label>
                      ))}
                    </div>
                  )}
                  <div className="w-48">
                    {useDob
                      ? <TextField label={t("labx.dob")} type="date" value={dob} required={requireDob} onChange={(e) => setDob(e.target.value)} />
                      : <TextField label={t("labx.ageYears")} inputMode="numeric" value={age} maxLength={3} onChange={(e) => setAge(e.target.value)} />}
                  </div>
                </div>
              </fieldset>
            )}
          </>
        )}
      </section>

      <section aria-labelledby="walkin-tests" className="flex flex-col gap-3 rounded-card border-2 border-ink bg-surface p-5">
        <h2 id="walkin-tests" className="text-lg font-bold">{t("labx.tests")}</h2>
        <TextField label={t("worklist.searchTest")} value={filter} onChange={(e) => setFilter(e.target.value)} />
        {tests.length === 0 && <p className="text-sm text-muted">{t("worklist.noCatalogue")}</p>}
        <fieldset className="grid max-h-80 gap-x-4 overflow-y-auto sm:grid-cols-2">
          <legend className="sr-only">{t("labx.tests")}</legend>
          {shown.map((x) => (
            <label key={x.id} className="flex min-h-11 items-center justify-between gap-2 border-t border-line-soft py-1.5">
              <span className="flex items-center gap-2">
                <input type="checkbox" className="size-5 accent-brand" checked={picked.includes(x.id)}
                  onChange={(e) => setPicked(e.target.checked ? [...picked, x.id] : picked.filter((p) => p !== x.id))} />
                {x.name}
              </span>
              <span className="text-sm text-muted tabular-nums">{price(x)}</span>
            </label>
          ))}
        </fieldset>
        <p className="text-lg font-bold" data-testid="walkin-total" aria-live="polite">
          {t("labx.total", { amount: format(money(totalMinor, currency), fmt) })}
          {noPrice > 0 && <span className="ml-2 text-sm font-normal text-muted">{t("labx.noPriceCount", { count: noPrice })}</span>}
        </p>
      </section>

      <section className="flex flex-col gap-3 rounded-card border-2 border-ink bg-surface p-5">
        <TextField label={t("labx.prescriber")} hint={t("labx.prescriberHint")} value={prescriber} maxLength={120}
          onChange={(e) => setPrescriber(e.target.value)} />
        <label className="flex min-h-11 items-center gap-2 font-semibold">
          <input type="checkbox" className="size-5 accent-brand" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} />
          {t("labx.urgent")}
        </label>
      </section>

      {error && <Alert>{t(error)}</Alert>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy || !siteId}>{t("labx.submit", { count: picked.length })}</Button>
        {duplicate && !patient && (
          <Button variant="secondary" disabled={busy} onClick={(e) => void submit(e as unknown as FormEvent, true)}>
            {t("labx.createAnyway")}
          </Button>
        )}
      </div>
    </form>
  );
}
