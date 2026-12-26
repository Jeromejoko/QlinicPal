import { PageHeader } from "@/components/ui/PageHeader";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { buttonClass } from "@/components/ui/styles";
import { Card } from "@/components/ui/Card";
import { SelectField, TextField } from "@/components/ui/Field";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { ageInYears } from "@/lib/age";
import { formatPhone, normalizePhone } from "@/lib/phone";
import { newIdempotencyKey } from "@/lib/supabase";
import {
  findSimilarPatients, loadRegistrationSetup, registerPatient, setMessageConsent, SEXES, updatePatient,
  type IdentifierType, type NewPatient, type PatientRecord, type RegistrationSetup, type Sex, type SimilarPatient,
} from "./api";
import RegisterImportForm from "./RegisterImportForm";
import { SamePatientWarning } from "./SamePatientWarning";
import { ConsentFields } from "./MessageConsent";
import { emptyDraft, readDraft, useMessageSender, type ConsentDraft } from "./consent-draft";

/** messagesFailed: the patient was registered, but saving the message consent failed (set it on the file). */
type Registered = { number: string; name: string; id: string; messagesFailed?: boolean };

type Field = "familyName" | "givenNames" | "sex" | "birth" | "phonePrimary" | "phoneSecondary" | "identifiers";

/**
 * 02.01 / 02.02: register a patient; the database gives the number. UAT-29: "From the paper register" (02.12) is an
 * option of the same page, for staff who may also read patients.
 */
export function RegisterPatientPage() {
  const { t } = useI18n();
  const ops = useI18nArea("ops");
  const { clinic } = useClinic();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const canImport = ops && (clinic?.permissions.has("patient.read") ?? false);
  const fromRegister = canImport && params.get("from") === "register";
  const [importSite, setImportSite] = useState("");
  const [setup, setSetup] = useState<RegistrationSetup | null>(null);
  const [loadError, setLoadError] = useState<TranslationKey | null>(null);
  const [done, setDone] = useState<Registered | null>(null);
  const [formKey, setFormKey] = useState(0);
  const organizationId = clinic?.organizationId;

  useEffect(() => {
    if (!organizationId) return;
    loadRegistrationSetup(organizationId).then(setSetup, (caught: unknown) => setLoadError(errorMessageKey(caught)));
  }, [organizationId]);

  if (clinic && !clinic.permissions.has("patient.create")) return <Navigate to="/patients" replace />;

  if (done) {
    return (
      <div className="flex max-w-xl flex-col gap-6">
        <Card className="p-6 text-center sm:p-8">
          <p className="text-[15px] text-muted">{t("register.doneFor", { name: done.name })}</p>
          <p className="mt-3 text-sm font-semibold text-muted">{t("register.numberLabel")}</p>
          <p className="mt-1 font-mono text-4xl font-bold tracking-wide" data-testid="patient-number">{done.number}</p>
          <p className="mt-4 text-sm text-muted">{t("register.numberHint")}</p>
          {done.messagesFailed && <div className="mt-4 text-left"><Alert>{t("msg.registerFailed")}</Alert></div>}
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            {clinic?.permissions.has("patient.read") && clinic.permissions.has("visit.checkin") && (
              <Link to={`/patients/${done.id}?checkin=1`}
                className={buttonClass("primary", "md")}>
                {t("checkin.now")}
              </Link>
            )}
            {clinic?.permissions.has("patient.read") && (
              <Link to={`/patients/${done.id}`}
                className={buttonClass("secondary", "md")}>
                {t("register.openRecord")}
              </Link>
            )}
            <Button variant="secondary" onClick={() => { setDone(null); setFormKey((k) => k + 1); }}>{t("register.another")}</Button>
            <Link to="/patients" className={buttonClass("secondary", "md")}>
              {t("register.backToList")}
            </Link>
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <PageHeader title={t(fromRegister ? "imp.pageTitle" : "register.title")}
        back={<Link to="/patients" className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:text-brand-hover">← {t("patients.title")}</Link>} />
      {canImport && (
        <div role="radiogroup" aria-label={t("reg.modeLabel")} className="flex flex-wrap gap-2" data-testid="register-mode">
          {([false, true] as const).map((register) => (
            <button key={String(register)} type="button" role="radio" aria-checked={fromRegister === register}
              onClick={() => setParams(register ? { from: "register" } : {}, { replace: true })}
              className={`min-h-11 rounded-full border-2 px-4 text-[15px] font-semibold ${fromRegister === register
                ? "border-brand bg-brand-soft text-brand-hover" : "border-line bg-surface text-muted hover:text-ink"}`}>
              {t(register ? "reg.modeRegister" : "reg.modeNew")}
            </button>
          ))}
        </div>
      )}
      {loadError && <Alert>{t(loadError)}</Alert>}
      {!setup && !loadError && <p className="text-muted">{t("common.loading")}</p>}
      {fromRegister && setup && organizationId && (
        <>
          {setup.sites.length > 1 && (
            <div className="max-w-sm">
              <SelectField label={t("register.site")} hint={t("register.siteHint")} value={importSite || setup.sites[0]!.id}
                onChange={(e) => setImportSite(e.target.value)}>
                {setup.sites.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.code})</option>)}
              </SelectField>
            </div>
          )}
          <RegisterImportForm key={importSite || setup.sites[0]?.id} organizationId={organizationId}
            facilityId={importSite || setup.sites[0]?.id || ""} knownCountry={setup.countryCode}
            onDone={(p) => navigate(`/patients/${p.id}`, { state: { imported: p.patientNumber } })}
            onCancel={() => navigate("/patients")} />
        </>
      )}
      {!fromRegister && setup && organizationId && (
        <RegistrationForm key={formKey} organizationId={organizationId} setup={setup}
          canSearch={clinic?.permissions.has("patient.read") ?? false} onDone={setDone} />
      )}
    </div>
  );
}

/**
 * The patient's details form: registration (02.01), or editing an existing record (02.06) when
 * `editing` is given. Editing skips the duplicate check and the site choice.
 */
export function RegistrationForm({ organizationId, setup, canSearch, onDone, editing, onSaved, onConflict, cancel }: {
  organizationId: string; setup: RegistrationSetup; canSearch: boolean;
  onDone?: (r: Registered) => void;
  editing?: PatientRecord;
  onSaved?: (record: PatientRecord) => void;
  /** Someone else saved the record first: the page reloads it and says so. */
  onConflict?: () => void;
  cancel?: ReactNode;
}) {
  // TD-294: the consent texts download with the messages area. Registration never waits for them: until they are in
  // (or if the download fails), the form simply has no consent card, and the choice can be set later on the record.
  const msgText = useI18nArea("messages");
  const { t, locale } = useI18n();
  const { clinic } = useClinic();
  const navigate = useNavigate();
  const init = editing;
  // 11.03: asked at registration only; on an existing record it has its own section.
  const sender = useMessageSender();
  const clinicLanguage = clinic?.defaultLocale === "en-CM" ? "en" : "fr";
  const [consent, setConsent] = useState<ConsentDraft>(() => emptyDraft(clinicLanguage));
  const [consentError, setConsentError] = useState<TranslationKey | null>(null);
  const [consentKey] = useState(newIdempotencyKey);
  const [facilityId, setFacilityId] = useState(setup.sites[0]?.id ?? "");
  const [familyName, setFamilyName] = useState(init?.familyName ?? "");
  const [givenNames, setGivenNames] = useState(init?.givenNames ?? "");
  const [sex, setSex] = useState<Sex | "">(init?.sex ?? "");
  const [birthMode, setBirthMode] = useState<"date" | "age">(init?.dobIsEstimated ? "age" : "date");
  const [dateOfBirth, setDateOfBirth] = useState(init && !init.dobIsEstimated ? (init.dateOfBirth ?? "") : "");
  const [age, setAge] = useState(init?.dobIsEstimated && init.dateOfBirth ? String(ageInYears(init.dateOfBirth)) : "");
  const [phonePrimary, setPhonePrimary] = useState(init?.phone ? formatPhone(init.phone) : "");
  const [phoneSecondary, setPhoneSecondary] = useState(init?.phoneSecondary ? formatPhone(init.phoneSecondary) : "");
  const [addressText, setAddressText] = useState(init?.addressText ?? "");
  const [city, setCity] = useState(init?.city ?? "");
  const [preferredLanguage, setPreferredLanguage] = useState<"" | "fr" | "en">(init?.preferredLanguage ?? "");
  const [occupation, setOccupation] = useState(init?.occupation ?? "");
  const [identifiers, setIdentifiers] = useState<{ type: IdentifierType; value: string }[]>(
    init?.identifiers.map(({ type, value }) => ({ type, value })) ?? []);
  // A document kept from before may be of a type the clinic no longer offers for new documents.
  const typesFor = (current: IdentifierType) =>
    setup.identifierTypes.includes(current) ? setup.identifierTypes : [current, ...setup.identifierTypes];
  const [errors, setErrors] = useState<Partial<Record<Field, TranslationKey>>>({});
  const [formError, setFormError] = useState<TranslationKey | null>(null);
  const [similar, setSimilar] = useState<SimilarPatient[] | null>(null);
  const [busy, setBusy] = useState(false);
  // One key per filled-in form: a double tap or a retry after a network failure registers once.
  const [requestKey] = useState(newIdempotencyKey);
  const today = new Date().toISOString().slice(0, 10);
  const warningRef = useRef<HTMLDivElement>(null);

  // On a phone the warning is below the fold: bring it into view.
  useEffect(() => {
    if (similar) warningRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [similar]);

  function collect(): NewPatient | null {
    const found: Partial<Record<Field, TranslationKey>> = {};
    if (!familyName.trim()) found.familyName = "error.REQUIRED";
    if (!givenNames.trim()) found.givenNames = "error.REQUIRED";
    if (!sex) found.sex = "error.REQUIRED";
    const ageNumber = age.trim() === "" ? null : Number(age);
    if (birthMode === "date" && dateOfBirth && (dateOfBirth > today || dateOfBirth < "1890-01-01")) found.birth = "error.INVALID_DATE_OF_BIRTH";
    if (birthMode === "age" && ageNumber !== null && (!Number.isInteger(ageNumber) || ageNumber < 0 || ageNumber > 130)) found.birth = "error.INVALID_DATE_OF_BIRTH";
    const hasBirth = birthMode === "date" ? Boolean(dateOfBirth) : ageNumber !== null;
    if (setup.requireDateOfBirth && !hasBirth && !found.birth) found.birth = "error.DATE_OF_BIRTH_REQUIRED";
    const phone1 = phonePrimary.trim() ? normalizePhone(phonePrimary) : null;
    const phone2 = phoneSecondary.trim() ? normalizePhone(phoneSecondary) : null;
    if (phonePrimary.trim() && !phone1) found.phonePrimary = "error.INVALID_PHONE";
    if (phoneSecondary.trim() && !phone2) found.phoneSecondary = "error.INVALID_PHONE";
    const ids = identifiers.map((i) => ({ ...i, value: i.value.trim() })).filter((i) => i.value);
    if (ids.some((i) => i.value.length < 2)) found.identifiers = "error.INVALID_IDENTIFIER";
    const consentCheck = editing ? null : readDraft(consent).error;
    setConsentError(consentCheck);
    setErrors(found);
    if (Object.keys(found).length > 0 || consentCheck) return null;
    if (phone1) setPhonePrimary(formatPhone(phone1));
    if (phone2) setPhoneSecondary(formatPhone(phone2));
    return {
      facilityId, familyName, givenNames, sex: sex as Sex,
      dateOfBirth: birthMode === "date" && dateOfBirth ? dateOfBirth : null,
      estimatedAgeYears: birthMode === "age" ? ageNumber : null,
      phonePrimary: phone1, phoneSecondary: phone2,
      addressText: addressText.trim() || null, city: city.trim() || null,
      preferredLanguage: preferredLanguage || null, occupation: occupation.trim() || null,
      identifiers: ids,
    };
  }

  async function submit(event: FormEvent | null, confirmedNew = false) {
    event?.preventDefault();
    const patient = collect();
    if (!patient) {
      setFormError("register.fixErrors");
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      if (editing) {
        const saved = await updatePatient(organizationId, editing, patient, requestKey);
        onSaved?.(saved.record);
        return;
      }
      // Check for an existing record first, unless the person already looked and confirmed.
      if (canSearch && !confirmedNew) {
        const matches = await findSimilarPatients(organizationId, patient);
        if (matches.length > 0) {
          setSimilar(matches);
          setBusy(false);
          return;
        }
      }
      const result = await registerPatient(organizationId, patient, requestKey);
      // Then the message consent, if asked: a new record is at version 1. If this step fails, the patient is still
      // registered and the confirmation says to set it on the file.
      const choice = readDraft(consent).choice;
      let messagesFailed = false;
      if (choice) {
        try {
          await setMessageConsent(organizationId, result.patient_id, 1, choice, consentKey);
        } catch {
          messagesFailed = true;
        }
      }
      onDone?.({ id: result.patient_id, number: result.patient_number, messagesFailed,
        name: `${patient.familyName.trim().toLocaleUpperCase("fr")} ${patient.givenNames.trim()}` });
    } catch (caught) {
      const code = errorMessageKey(caught);
      if (editing && code === "error.CONFLICT" && onConflict) {
        onConflict();
        return;
      }
      setFormError(code);
      setBusy(false);
    }
  }

  const err = (field: Field) => (errors[field] ? t(errors[field]) : null);

  return (
    <form onSubmit={(e) => void submit(e)} noValidate className="flex flex-col gap-5"
      onChange={() => { if (similar) setSimilar(null); }}>
      {formError && <Alert>{t(formError)}</Alert>}

      <Section title={t("register.identity")}>
        <TextField label={t("register.familyName")} value={familyName} maxLength={100} autoComplete="off"
          required error={err("familyName")} onChange={(e) => setFamilyName(e.target.value)} />
        <TextField label={t("register.givenNames")} value={givenNames} maxLength={150} autoComplete="off"
          required error={err("givenNames")} onChange={(e) => setGivenNames(e.target.value)} />
        <fieldset className="sm:col-span-2" aria-describedby={errors.sex ? "sex-error" : undefined}>
          <legend className="text-sm font-semibold">{t("register.sex")}</legend>
          <div className="mt-1.5 flex flex-wrap gap-2">
            {SEXES.map((value) => (
              <label key={value}
                className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3.5 text-[15px] ${sex === value ? "border-brand bg-brand-soft font-semibold text-brand-hover" : "border-line-strong bg-surface"}`}>
                <input type="radio" name="sex" value={value} checked={sex === value} onChange={() => setSex(value)} className="accent-brand" />
                {t(`patients.sex.${value}`)}
              </label>
            ))}
          </div>
          {errors.sex && <p id="sex-error" className="mt-1.5 text-[13px] text-danger">{t(errors.sex)}</p>}
        </fieldset>
        <fieldset className="flex flex-col gap-2 sm:col-span-2">
          <legend className="text-sm font-semibold">
            {t("register.birth")} {!setup.requireDateOfBirth && <span className="font-normal text-muted">({t("register.optional")})</span>}
          </legend>
          <div className="flex flex-wrap gap-4 text-[15px]">
            <label className="flex min-h-11 items-center gap-2">
              <input type="radio" name="birthMode" checked={birthMode === "date"} onChange={() => setBirthMode("date")} className="accent-brand" />
              {t("register.knowDate")}
            </label>
            <label className="flex min-h-11 items-center gap-2">
              <input type="radio" name="birthMode" checked={birthMode === "age"} onChange={() => setBirthMode("age")} className="accent-brand" />
              {t("register.knowAgeOnly")}
            </label>
          </div>
          <div className="max-w-xs">
            {birthMode === "date" ? (
              <TextField label={t("register.dateOfBirth")} type="date" max={today} min="1890-01-01" value={dateOfBirth}
                lang={locale} error={err("birth")} onChange={(e) => setDateOfBirth(e.target.value)} />
            ) : (
              <TextField label={t("register.estimatedAge")} type="number" inputMode="numeric" min={0} max={130} value={age}
                hint={t("register.estimatedAgeHint")} error={err("birth")} onChange={(e) => setAge(e.target.value)} />
            )}
          </div>
        </fieldset>
      </Section>

      <Section title={t("register.contact")}>
        <TextField label={t("register.phonePrimary")} type="tel" inputMode="tel" autoComplete="off" value={phonePrimary}
          hint={t("register.phoneHint")} error={err("phonePrimary")} onChange={(e) => setPhonePrimary(e.target.value)} />
        <TextField label={t("register.phoneSecondary")} type="tel" inputMode="tel" autoComplete="off" value={phoneSecondary}
          error={err("phoneSecondary")} onChange={(e) => setPhoneSecondary(e.target.value)} />
        <div className="sm:col-span-2">
          <TextField label={t("settings.address")} value={addressText} maxLength={300} autoComplete="off"
            hint={t("register.addressHint")} onChange={(e) => setAddressText(e.target.value)} />
        </div>
        <TextField label={t("register.city")} value={city} maxLength={100} autoComplete="off" onChange={(e) => setCity(e.target.value)} />
        <SelectField label={t("register.language")} value={preferredLanguage}
          onChange={(e) => setPreferredLanguage(e.target.value as "" | "fr" | "en")}>
          <option value="">—</option>
          <option value="fr">Français</option>
          <option value="en">English</option>
        </SelectField>
        <TextField label={t("register.occupation")} value={occupation} maxLength={100} autoComplete="off"
          onChange={(e) => setOccupation(e.target.value)} />
      </Section>

      {(setup.identifierTypes.length > 0 || identifiers.length > 0) && (
        <Section title={t("register.documents")} intro={t("register.documentsIntro")}>
          <div className="flex flex-col gap-3 sm:col-span-2">
            {identifiers.map((identifier, index) => (
              <div key={index} className="flex flex-wrap items-end gap-3">
                <div className="w-full sm:w-56">
                  <SelectField label={t("register.documentType")} value={identifier.type}
                    onChange={(e) => setIdentifiers((list) => list.map((x, i) => (i === index ? { ...x, type: e.target.value as IdentifierType } : x)))}>
                    {typesFor(identifier.type).map((type) => <option key={type} value={type}>{t(`identifier.${type}`)}</option>)}
                  </SelectField>
                </div>
                <div className="min-w-0 flex-[1_1_12rem]">
                  <TextField label={t("register.documentNumber")} value={identifier.value} maxLength={60} autoComplete="off"
                    onChange={(e) => setIdentifiers((list) => list.map((x, i) => (i === index ? { ...x, value: e.target.value } : x)))} />
                </div>
                <Button variant="secondary" onClick={() => setIdentifiers((list) => list.filter((_, i) => i !== index))}>
                  {t("common.remove")}
                </Button>
              </div>
            ))}
            {errors.identifiers && <p className="text-[13px] text-danger">{t(errors.identifiers)}</p>}
            {identifiers.length < 5 && setup.identifierTypes.length > 0 && (
              <div>
                <Button variant="secondary" onClick={() => setIdentifiers((list) => [...list, { type: setup.identifierTypes[0]!, value: "" }])}>
                  + {t("register.addDocument")}
                </Button>
              </div>
            )}
          </div>
        </Section>
      )}

      {!editing && msgText && (
        <Card className="p-5 sm:p-6">
          <h2 className="text-lg font-bold">{t("msg.title")}</h2>
          <p className="mt-1 text-sm text-muted">{t("msg.registerIntro")}</p>
          <div className="mt-4">
            <ConsentFields draft={consent} error={consentError} sender={sender} allowNotAsked defaultPhone={phonePrimary}
              onChange={(next) => setConsent(next.answer === "yes" && consent.answer !== "yes" && preferredLanguage
                ? { ...next, language: preferredLanguage } : next)} />
          </div>
        </Card>
      )}

      {!editing && setup.sites.length > 1 && (
        <Section title={t("register.site")}>
          <SelectField label={t("register.site")} hint={t("register.siteHint")} value={facilityId} onChange={(e) => setFacilityId(e.target.value)}>
            {setup.sites.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.code})</option>)}
          </SelectField>
        </Section>
      )}

      {similar && (
        <div ref={warningRef}>
          <SamePatientWarning matches={similar} busy={busy} onUse={(p) => navigate(`/patients/${p.id}`)}
            onRegisterAnyway={() => void submit(null, true)} />
        </div>
      )}

      {!similar && (
        <div className="flex flex-wrap justify-end gap-3">
          {cancel}
          <Button type="submit" disabled={busy}>
            {busy ? t("common.loading") : t(editing ? "edit.save" : "register.submit")}
          </Button>
        </div>
      )}
    </form>
  );
}

function Section({ title, intro, children }: { title: string; intro?: string; children: ReactNode }) {
  return (
    <Card className="p-5 sm:p-6">
      <h2 className="text-lg font-bold">{title}</h2>
      {intro && <p className="mt-1 text-sm text-muted">{intro}</p>}
      <div className="mt-4 grid gap-4 sm:grid-cols-2">{children}</div>
    </Card>
  );
}
