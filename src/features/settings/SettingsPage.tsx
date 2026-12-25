import { PageHeader } from "@/components/ui/PageHeader";
import { Fragment, useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Navigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { SelectField, TextField } from "@/components/ui/Field";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { FACILITY_CODE_PATTERN } from "@/lib/slug";
import { newIdempotencyKey } from "@/lib/supabase";
import {
  loadSettings, LOGO_MAX_BYTES, LOGO_TYPES, removeLogo, replaceLogo, updateClinicProfile, updateFacility,
  updateLabSettings, updateMessageSettings, updatePatientSettings, updateSecuritySettings, useLogoUrl, EVENING_TIMES,
  type ClinicProfile, type Facility, type MessageSettings,
} from "./api";
import { IDENTIFIER_TYPES } from "@/features/patients/api";
import { updateBillingSettings, updateDiscountSettings, type PaymentTiming } from "@/features/billing/billing-api";
import { amountInput, parseAmount } from "@/features/billing/amount";
import { settingsHome } from "@/features/finance/access";
import type { CurrencyCode } from "@/lib/money";
import { CURRENCIES, TIMEZONES, timezoneLabel } from "./options";
import { SettingsTabs } from "./SettingsTabs";
import { getMessageSender, SUPPORT_EMAIL, type MessageSender } from "@/features/patients/messages-api";
import { MessageLog } from "@/features/messages/MessageLog";
import { buttonClass } from "@/components/ui/styles";
import { CLINIC_SLOT_LENGTHS, setClinicSlotMinutes, setOpeningHours } from "@/features/appointments/api";
import { servicesValid, setQueueServices, setQueueStaleHours, type ServiceSetting } from "@/features/visits/services";
import { FhirApiSection } from "@/features/interop/FhirApiSection";

const isConflict = (key: TranslationKey) => key === "error.CONFLICT";

/** 01.03 / 01.10: clinic profile, logo, language, currency and site details. Owners and clinic admins only. */
export function SettingsPage() {
  const { t } = useI18n();
  const { clinic, reload: reloadClinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const [data, setData] = useState<Awaited<ReturnType<typeof loadSettings>> | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [saved, setSaved] = useState(false);

  const refresh = useCallback(async () => {
    if (!organizationId) return;
    try {
      setData(await loadSettings(organizationId));
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
  }, [organizationId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    void refresh();
  }, [refresh]);

  if (clinic && !clinic.permissions.has("clinic.settings.manage")) {
    return <Navigate to={settingsHome(clinic.permissions) ?? "/today"} replace />;
  }

  /** After a save: reload the forms; on a conflict, explain that someone else saved first. */
  const afterSave = (outcome: TranslationKey | null) => {
    setError(outcome && isConflict(outcome) ? outcome : null);
    setSaved(outcome === null);
    reloadClinic();
    void refresh();
  };

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <PageHeader title={t("settings.title")}><SettingsTabs /></PageHeader>
      {error && <Alert>{t(error)}</Alert>}
      {saved && <Alert tone="info">{t("settings.saved")}</Alert>}
      {!data && !error && <p className="text-muted">{t("common.loading")}</p>}
      {data && (
        <>
          <ClinicSection key={`clinic-${data.clinic.rowVersion}`} clinic={data.clinic} onSaved={afterSave} />
          <LogoSection clinic={data.clinic} onChanged={afterSave} />
          <PatientRegistrationSection key={`patients-${data.clinic.rowVersion}`} clinic={data.clinic} onSaved={afterSave} />
          <PaymentTimingSection key={`billing-${data.clinic.rowVersion}`} clinic={data.clinic} onSaved={afterSave} />
          <LabSettingsSection key={`lab-${data.clinic.rowVersion}`} clinic={data.clinic} onSaved={afterSave} />
          <QueueServicesSection key={`services-${data.clinic.rowVersion}`} clinic={data.clinic} onSaved={afterSave} />
          <QueueStaleSection key={`stale-${data.clinic.rowVersion}`} clinic={data.clinic} onSaved={afterSave} />
          <SecuritySection key={`security-${data.clinic.rowVersion}`} clinic={data.clinic} onSaved={afterSave} />
          <MessagesSection key={`messages-${data.clinic.rowVersion}`} clinic={data.clinic} onSaved={afterSave} />
          <SenderSection clinic={data.clinic} />
          <MessageLog organizationId={data.clinic.id} />
          <FhirApiSection organizationId={data.clinic.id} timezone={data.facilities[0]?.timezone ?? "Africa/Douala"} />
          {clinic?.permissions.has("discount.approve") && clinic.permissions.has("clinic.settings.manage") && (
            <DiscountSection key={`discount-${data.clinic.rowVersion}`} clinic={data.clinic} onSaved={afterSave} />
          )}
          {data.facilities.map((facility) => (
            <Fragment key={facility.id}>
              <FacilitySection
                key={`${facility.id}-${facility.rowVersion}`}
                organizationId={data.clinic.id}
                facility={facility}
                single={data.facilities.length === 1}
                onSaved={afterSave}
              />
            </Fragment>
          ))}
        </>
      )}
    </div>
  );
}

/**
 * Reception flow A (docs/feature-specs/reception-booking.md): Settings → Appointments. One appointment length for the
 * clinic, then each site's opening hours (moved here from the Clinic tab).
 */
export function AppointmentSettingsPage() {
  const { t } = useI18n();
  const opsText = useI18nArea("ops");
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const [data, setData] = useState<Awaited<ReturnType<typeof loadSettings>> | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!organizationId) return;
    try {
      setData(await loadSettings(organizationId));
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
  }, [organizationId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    void refresh();
  }, [refresh]);

  if (clinic && !clinic.permissions.has("clinic.settings.manage")) {
    return <Navigate to={settingsHome(clinic.permissions) ?? "/today"} replace />;
  }
  const afterSave = (outcome: TranslationKey | null, message?: string) => {
    setError(outcome && isConflict(outcome) ? outcome : null);
    setNotice(outcome === null ? message ?? t("settings.saved") : null);
    void refresh();
  };

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <PageHeader title={t("settings.title")}><SettingsTabs /></PageHeader>
      {error && <Alert>{t(error)}</Alert>}
      {notice && <Alert tone="info">{notice}</Alert>}
      {(!data || !opsText) && !error && <p className="text-muted">{t("common.loading")}</p>}
      {data && opsText && (
        <>
          <SlotLengthSection key={`slot-${data.clinic.appointmentSlotMinutes}`} clinic={data.clinic} onSaved={afterSave} />
          {data.facilities.map((facility) => (
            <OpeningHoursSection key={`open-${facility.id}-${facility.rowVersion}`} organizationId={data.clinic.id}
              facility={facility} single={data.facilities.length === 1} onSaved={(o) => afterSave(o)} />
          ))}
        </>
      )}
    </div>
  );
}

function SlotLengthSection({ clinic, onSaved }: { clinic: ClinicProfile; onSaved: (o: TranslationKey | null, message?: string) => void }) {
  const { t } = useI18n();
  const [minutes, setMinutes] = useState(clinic.appointmentSlotMinutes);
  const [message, setMessage] = useState<string | undefined>();
  const { busy, error, run } = useSave((o) => onSaved(o, message));

  function submit(event: FormEvent) {
    event.preventDefault();
    void run(async (key) => {
      const r = await setClinicSlotMinutes(clinic.id, minutes, key);
      setMessage(r.outside_count > 0 ? t("apptset.slot.outside", { count: r.outside_count }) : undefined);
    });
  }

  return (
    <Section title={t("apptset.slot.title")} intro={t("apptset.slot.intro")}>
      <form onSubmit={submit} noValidate className="flex flex-wrap items-end gap-3" aria-label={t("apptset.slot.title")} data-testid="slot-length">
        {error && <div className="w-full"><Alert>{t(error)}</Alert></div>}
        <div className="w-56">
          <SelectField label={t("apptset.slot.label")} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
            {CLINIC_SLOT_LENGTHS.map((m) => <option key={m} value={m}>{t("hours.minutes", { n: m })}</option>)}
          </SelectField>
        </div>
        <Button type="submit" disabled={busy || minutes === clinic.appointmentSlotMinutes}>
          {busy ? t("common.loading") : t("apptset.slot.save")}
        </Button>
      </form>
    </Section>
  );
}

function Section({ title, intro, children }: { title: string; intro?: string; children: ReactNode }) {
  return (
    <Card className="p-5 sm:p-6">
      <h2 className="text-lg font-bold">{title}</h2>
      {intro && <p className="mt-1 text-sm text-muted">{intro}</p>}
      <div className="mt-5">{children}</div>
    </Card>
  );
}

/** Shared save logic for the forms: one request key per edit, local errors, conflicts go to the page. */
function useSave(onSaved: (outcome: TranslationKey | null) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [requestKey] = useState(newIdempotencyKey);
  const run = async (action: (key: string) => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action(requestKey);
      onSaved(null);
    } catch (caught) {
      const key = errorMessageKey(caught);
      if (isConflict(key)) onSaved(key);
      else setError(key);
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
}

function ClinicSection({ clinic, onSaved }: { clinic: ClinicProfile; onSaved: (o: TranslationKey | null) => void }) {
  const { t } = useI18n();
  const [name, setName] = useState(clinic.name);
  const [locale, setLocale] = useState<string>(clinic.defaultLocale);
  const [currency, setCurrency] = useState(clinic.defaultCurrency);
  const { busy, error, setError, run } = useSave(onSaved);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (name.trim().length < 2) return setError("error.INVALID_NAME");
    void run((key) => updateClinicProfile(clinic, { name, defaultLocale: locale, defaultCurrency: currency }, key));
  }

  return (
    <Section title={t("settings.clinicTitle")}>
      <form onSubmit={submit} noValidate className="grid gap-4 sm:grid-cols-2">
        {error && <div className="sm:col-span-2"><Alert>{t(error)}</Alert></div>}
        <div className="sm:col-span-2">
          <TextField label={t("onboarding.clinicName")} value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
        </div>
        <TextField label={t("onboarding.slug")} value={clinic.slug} readOnly hint={t("settings.slugFixed")} />
        <SelectField label={t("settings.language")} hint={t("settings.languageHint")} value={locale}
          onChange={(e) => setLocale(e.target.value)}>
          <option value="fr-CM">Français</option>
          <option value="en-CM">English</option>
        </SelectField>
        <SelectField label={t("settings.currency")} hint={t("settings.currencyHint")} value={currency}
          onChange={(e) => setCurrency(e.target.value)}>
          {CURRENCIES.map((code) => (
            <option key={code} value={code}>{t(`currency.${code}`)}</option>
          ))}
        </SelectField>
        <SaveRow busy={busy} />
      </form>
    </Section>
  );
}

function SaveRow({ busy }: { busy: boolean }) {
  const { t } = useI18n();
  return (
    <div className="flex justify-end sm:col-span-2">
      <Button type="submit" disabled={busy}>{busy ? t("common.loading") : t("common.save")}</Button>
    </div>
  );
}

/** D4 and D5: whether a date of birth is required, and which identity documents can be recorded. */
function PatientRegistrationSection({ clinic, onSaved }: { clinic: ClinicProfile; onSaved: (o: TranslationKey | null) => void }) {
  const { t } = useI18n();
  const [requireDob, setRequireDob] = useState(clinic.requireDateOfBirth);
  const [types, setTypes] = useState<Set<string>>(new Set(clinic.patientIdentifierTypes));
  const { busy, error, run } = useSave(onSaved);

  function toggle(type: string) {
    setTypes((current) => {
      const next = new Set(current);
      if (next.has(type)) next.delete(type);
      else next.add(type);
      return next;
    });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void run((key) => updatePatientSettings(clinic, {
      requireDateOfBirth: requireDob, identifierTypes: IDENTIFIER_TYPES.filter((type) => types.has(type)),
    }, key));
  }

  return (
    <Section title={t("settings.patientsTitle")} intro={t("settings.patientsIntro")}>
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        {error && <Alert>{t(error)}</Alert>}
        <label className="flex min-h-11 items-center gap-3 text-[15px]">
          <input type="checkbox" className="size-5 accent-brand" checked={requireDob} onChange={(e) => setRequireDob(e.target.checked)} />
          {t("settings.requireDob")}
        </label>
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 text-sm font-semibold">{t("settings.identifierTypes")}</legend>
          {IDENTIFIER_TYPES.map((type) => (
            <label key={type} className="flex min-h-11 items-center gap-3 rounded-lg px-2 text-[15px] hover:bg-canvas">
              <input type="checkbox" className="size-5 accent-brand" checked={types.has(type)} onChange={() => toggle(type)} />
              {t(`identifier.${type}`)}
            </label>
          ))}
        </fieldset>
        <div className="flex justify-end">
          <Button type="submit" disabled={busy}>{busy ? t("common.loading") : t("common.save")}</Button>
        </div>
      </form>
    </Section>
  );
}

/** D12: whether patients pay before seeing the doctor. Urgent patients are never held. */
function PaymentTimingSection({ clinic, onSaved }: { clinic: ClinicProfile; onSaved: (o: TranslationKey | null) => void }) {
  const { t } = useI18n();
  const [timing, setTiming] = useState<PaymentTiming>(clinic.paymentTiming);
  const { busy, error, run } = useSave(onSaved);

  function submit(event: FormEvent) {
    event.preventDefault();
    void run(async (key) => { await updateBillingSettings(clinic.id, clinic.rowVersion, timing, key); });
  }

  return (
    <Section title={t("settings.paymentTitle")} intro={t("settings.paymentIntro")}>
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        {error && <Alert>{t(error)}</Alert>}
        <fieldset className="flex flex-col gap-2">
          <legend className="sr-only">{t("settings.paymentTitle")}</legend>
          {(["before_doctor", "after_visit"] as const).map((option) => (
            <label key={option} className="flex items-start gap-3 rounded-lg border border-line p-3 text-[15px] hover:bg-canvas">
              <input type="radio" name="payment-timing" className="mt-1 size-5 accent-brand" checked={timing === option}
                onChange={() => setTiming(option)} />
              <span>
                <span className="block font-semibold">{t(`settings.payment.${option}`)}</span>
                <span className="block text-sm text-muted">{t(`settings.payment.${option}Hint`)}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <div className="flex justify-end">
          <Button type="submit" disabled={busy}>{busy ? t("common.loading") : t("common.save")}</Button>
        </div>
      </form>
    </Section>
  );
}

/** D9: whether a second technician validates lab results. */
function LabSettingsSection({ clinic, onSaved }: { clinic: ClinicProfile; onSaved: (o: TranslationKey | null) => void }) {
  const { t } = useI18n();
  const [second, setSecond] = useState(clinic.labSecondValidation);
  const { busy, error, run } = useSave(onSaved);

  function submit(event: FormEvent) {
    event.preventDefault();
    void run((key) => updateLabSettings(clinic.id, clinic.rowVersion, second, key));
  }

  return (
    <Section title={t("settings.labTitle")} intro={t("settings.labIntro")}>
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        {error && <Alert>{t(error)}</Alert>}
        <label className="flex items-start gap-3 text-[15px]">
          <input type="checkbox" className="mt-1 size-5 accent-brand" checked={second} onChange={(e) => setSecond(e.target.checked)} />
          <span>
            <span className="block font-semibold">{t("settings.labSecond")}</span>
            <span className="block text-sm text-muted">{t("settings.labSecondHint")}</span>
          </span>
        </label>
        <div className="flex justify-end">
          <Button type="submit" disabled={busy}>{busy ? t("common.loading") : t("common.save")}</Button>
        </div>
      </form>
    </Section>
  );
}

/** Queue services (queue-services.md): which services take walk-ins, and the letter before each daily number. */
function QueueServicesSection({ clinic, onSaved }: { clinic: ClinicProfile; onSaved: (o: TranslationKey | null) => void }) {
  const { t } = useI18n();
  const ops = useI18nArea("ops");
  const [list, setList] = useState<ServiceSetting[]>(clinic.queueServices);
  const { busy, error, setError, run } = useSave(onSaved);
  if (!ops) return null;
  const change = (n: number, patch: Partial<ServiceSetting>) => setList((l) => l.map((s, i) => (i === n ? { ...s, ...patch } : s)));

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!servicesValid(list)) { setError("error.INVALID_SERVICES"); return; }
    void run((key) => setQueueServices(clinic.id, clinic.rowVersion, list, key));
  }

  return (
    <Section title={t("svc.settingsTitle")} intro={t("svc.settingsIntro")}>
      <form onSubmit={submit} noValidate className="flex flex-col gap-4" data-testid="queue-services-form">
        {error && <Alert>{t(error)}</Alert>}
        <ul className="flex flex-col gap-3">
          {list.map((s, n) => (
            <li key={s.service} className="flex flex-wrap items-end gap-3" data-testid={`queue-service-${s.service}`}>
              <span className="min-w-32 flex-1 pb-3 font-semibold">{t(`svc.name.${s.service}`)}</span>
              <div className="w-24">
                <TextField label={t("svc.prefix")} value={s.prefix} maxLength={3} autoCapitalize="characters"
                  onChange={(e) => change(n, { prefix: e.target.value.toUpperCase() })} />
              </div>
              <label className="flex min-h-11 items-center gap-2 text-[15px]">
                <input type="checkbox" className="size-5 accent-brand" checked={s.enabled} disabled={s.service === "consultation"}
                  onChange={(e) => change(n, { enabled: e.target.checked })} />
                {t("svc.on")}
              </label>
            </li>
          ))}
        </ul>
        <div className="flex justify-end">
          <Button type="submit" disabled={busy}>{busy ? t("common.loading") : t("common.save")}</Button>
        </div>
      </form>
    </Section>
  );
}

/** Queue moves (03.08b-queue-moves.md): after how many hours with the doctor a card is flagged on the board. */
function QueueStaleSection({ clinic, onSaved }: { clinic: ClinicProfile; onSaved: (o: TranslationKey | null) => void }) {
  const { t } = useI18n();
  const ops = useI18nArea("ops");
  const [hours, setHours] = useState(String(clinic.queueStaleHours));
  const { busy, error, setError, run } = useSave(onSaved);
  if (!ops) return null;

  function submit(event: FormEvent) {
    event.preventDefault();
    const n = Number(hours);
    if (!Number.isInteger(n) || n < 1 || n > 24) { setError("svc.staleInvalid"); return; }
    void run((key) => setQueueStaleHours(clinic.id, clinic.rowVersion, n, key));
  }

  return (
    <Section title={t("svc.staleTitle")} intro={t("svc.staleIntro")}>
      <form onSubmit={submit} noValidate className="flex flex-wrap items-end gap-3" data-testid="queue-stale-form">
        {error && <div className="w-full"><Alert>{t(error)}</Alert></div>}
        <div className="w-40">
          <TextField label={t("svc.staleHours")} type="number" inputMode="numeric" min={1} max={24} value={hours}
            onChange={(e) => setHours(e.target.value)} data-testid="queue-stale-hours" />
        </div>
        <Button type="submit" disabled={busy}>{busy ? t("common.loading") : t("common.save")}</Button>
      </form>
    </Section>
  );
}

/** ADR 0004: the authenticator app is optional unless the clinic requires it for sensitive permissions. */
function SecuritySection({ clinic, onSaved }: { clinic: ClinicProfile; onSaved: (o: TranslationKey | null) => void }) {
  const { t } = useI18n();
  const [require, setRequire] = useState(clinic.requireSecondFactor);
  const { busy, error, run } = useSave(onSaved);

  function submit(event: FormEvent) {
    event.preventDefault();
    void run((key) => updateSecuritySettings(clinic.id, clinic.rowVersion, require, key));
  }

  return (
    <Section title={t("settings.securityTitle")} intro={t("settings.securityIntro")}>
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        {error && <Alert>{t(error)}</Alert>}
        <label className="flex items-start gap-3 text-[15px]">
          <input type="checkbox" className="mt-1 size-5 accent-brand" checked={require} onChange={(e) => setRequire(e.target.checked)} />
          <span>
            <span className="block font-semibold">{t("settings.requireSecondFactor")}</span>
            <span className="block text-sm text-muted">{t("settings.requireSecondFactorHint")}</span>
          </span>
        </label>
        <div className="flex justify-end">
          <Button type="submit" disabled={busy}>{busy ? t("common.loading") : t("common.save")}</Button>
        </div>
      </form>
    </Section>
  );
}

/** 11.03: which appointment reminders the clinic sends, and when the evening reminder goes out. */
function MessagesSection({ clinic, onSaved }: { clinic: ClinicProfile; onSaved: (o: TranslationKey | null) => void }) {
  const { t } = useI18n();
  const [m, setM] = useState<MessageSettings>(clinic.messages);
  const { busy, error, run } = useSave(onSaved);
  const types = ["confirmation", "dayBefore", "hourBefore", "recall"] as const;

  function submit(event: FormEvent) {
    event.preventDefault();
    void run((key) => updateMessageSettings(clinic.id, clinic.rowVersion, m, key));
  }

  return (
    <Section title={t("settings.messagesTitle")} intro={t("settings.messagesIntro")}>
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        {error && <Alert>{t(error)}</Alert>}
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-semibold">{t("settings.messagesTypes")}</legend>
          {types.map((type) => (
            <label key={type} className="flex items-start gap-3 rounded-lg px-2 py-1 text-[15px] hover:bg-canvas">
              <input type="checkbox" className="mt-1 size-5 accent-brand" checked={m[type]}
                onChange={(e) => setM((x) => ({ ...x, [type]: e.target.checked }))} />
              <span>
                <span className="block font-semibold">{t(`settings.messages.${type}`)}</span>
                <span className="block text-sm text-muted">{t(`settings.messages.${type}Hint`)}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <div className="max-w-xs">
          <SelectField label={t("settings.messagesEvening")} hint={t("settings.messagesEveningHint")} value={m.eveningTime}
            disabled={!m.dayBefore} onChange={(e) => setM((x) => ({ ...x, eveningTime: e.target.value }))}>
            {(EVENING_TIMES.includes(m.eveningTime) ? EVENING_TIMES : [m.eveningTime, ...EVENING_TIMES]).map((time) => (
              <option key={time} value={time}>{time}</option>
            ))}
          </SelectField>
        </div>
        <div className="flex justify-end">
          <Button type="submit" disabled={busy}>{busy ? t("common.loading") : t("common.save")}</Button>
        </div>
      </form>
    </Section>
  );
}

/** 11.03 premium: whose WhatsApp name the messages carry. Setting up an own number is done by QlinicPal for now. */
function SenderSection({ clinic }: { clinic: ClinicProfile }) {
  const { t } = useI18n();
  const [sender, setSender] = useState<MessageSender | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  useEffect(() => {
    getMessageSender(clinic.id).then(setSender, (caught: unknown) => setError(errorMessageKey(caught)));
  }, [clinic.id]);
  const own = sender?.kind === "own";
  const subject = encodeURIComponent(t("settings.senderMailSubject", { clinic: clinic.name }));

  return (
    <Section title={t("settings.senderTitle")} intro={t("settings.senderIntro")}>
      <div className="flex flex-col gap-4" data-testid="sender-section">
        {error && <Alert>{t(error)}</Alert>}
        {!sender && !error && <p className="text-muted">{t("common.loading")}</p>}
        {sender && (
          <dl>
            <dt className="text-[13px] font-semibold text-muted">{t("settings.senderCurrent")}</dt>
            <dd className="mt-0.5 text-[15px] font-semibold">
              {own ? t("settings.senderOwn", { name: sender.displayName ?? clinic.name })
                : t("settings.senderPlatform", { clinic: clinic.name })}
            </dd>
            {!own && sender.ownStatus && (
              <dd className="mt-1 text-sm text-muted">{t(`settings.senderStatus.${sender.ownStatus}`, { name: sender.displayName ?? "" })}</dd>
            )}
          </dl>
        )}
        {sender && !own && (
          <div>
            <a href={`mailto:${SUPPORT_EMAIL}?subject=${subject}`} className={buttonClass("secondary", "md")}>
              {t("settings.senderContact")}
            </a>
          </div>
        )}
      </div>
    </Section>
  );
}

/** D8: above which discount a second person must approve. Owners only. */
function DiscountSection({ clinic, onSaved }: { clinic: ClinicProfile; onSaved: (o: TranslationKey | null) => void }) {
  const { t } = useI18n();
  const currency = clinic.defaultCurrency as CurrencyCode;
  const [percent, setPercent] = useState(String(clinic.discountThresholdPercent));
  const [fixed, setFixed] = useState(clinic.discountThresholdMinor === null ? "" : amountInput(clinic.discountThresholdMinor, currency));
  const { busy, error, setError, run } = useSave(onSaved);

  function submit(event: FormEvent) {
    event.preventDefault();
    const p = Number(percent);
    if (!/^\d{1,3}$/.test(percent.trim()) || p > 100) return setError("error.INVALID_PERCENT");
    const f = fixed.trim() ? parseAmount(fixed, currency) : null;
    if (fixed.trim() && f === null) return setError("error.INVALID_AMOUNT");
    void run((key) => updateDiscountSettings(clinic.id, clinic.rowVersion, p, f, key));
  }

  return (
    <Section title={t("settings.discountTitle")} intro={t("settings.discountIntro")}>
      <form onSubmit={submit} noValidate className="grid gap-4 sm:grid-cols-2">
        {error && <div className="sm:col-span-2"><Alert>{t(error)}</Alert></div>}
        <TextField label={t("settings.discountPercent")} inputMode="numeric" value={percent} onChange={(e) => setPercent(e.target.value)}
          hint={t("settings.discountPercentHint")} />
        <TextField label={t("settings.discountFixed", { currency })} inputMode="decimal" value={fixed}
          onChange={(e) => setFixed(e.target.value)} hint={t("settings.discountFixedHint")} />
        <SaveRow busy={busy} />
      </form>
    </Section>
  );
}

function LogoSection({ clinic, onChanged }: { clinic: ClinicProfile; onChanged: (o: TranslationKey | null) => void }) {
  const { t } = useI18n();
  const url = useLogoUrl(clinic.logoPath);
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);

  async function act(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      onChanged(null);
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  function choose(file: File | undefined) {
    if (!file) return;
    if (!LOGO_TYPES[file.type] || file.size > LOGO_MAX_BYTES) return setError("error.INVALID_LOGO");
    void act(() => replaceLogo(clinic.id, file));
  }

  return (
    <Section title={t("settings.logoTitle")} intro={t("settings.logoIntro")}>
      <div className="flex flex-wrap items-center gap-5">
        <div className="flex size-24 items-center justify-center overflow-hidden rounded-lg border border-line bg-canvas">
          {url ? (
            <img src={url} alt={t("settings.logoAlt", { name: clinic.name })} className="max-h-full max-w-full object-contain" />
          ) : (
            <span className="px-2 text-center text-[13px] text-muted">{t("settings.noLogo")}</span>
          )}
        </div>
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-3">
            <label className={`inline-flex min-h-11 cursor-pointer items-center rounded-[10px] border-2 border-line-strong bg-surface px-4 text-[15px] font-semibold hover:bg-canvas ${busy ? "pointer-events-none text-muted" : ""}`}>
              {busy ? t("common.loading") : clinic.logoPath ? t("settings.replaceLogo") : t("settings.uploadLogo")}
              <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" className="sr-only"
                disabled={busy} onChange={(e) => choose(e.target.files?.[0])} />
            </label>
            {clinic.logoPath && (
              <Button variant="danger" onClick={() => void act(() => removeLogo(clinic.id))} disabled={busy}>
                {t("settings.removeLogo")}
              </Button>
            )}
          </div>
          <p className="text-[13px] text-muted">{t("settings.logoHint")}</p>
        </div>
      </div>
      {error && <div className="mt-4"><Alert>{t(error)}</Alert></div>}
    </Section>
  );
}

function FacilitySection({ organizationId, facility, single, onSaved }: {
  organizationId: string; facility: Facility; single: boolean; onSaved: (o: TranslationKey | null) => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(facility.name);
  const [code, setCode] = useState(facility.code);
  const [timezone, setTimezone] = useState(facility.timezone);
  const [address, setAddress] = useState(facility.address ?? "");
  const [phone, setPhone] = useState(facility.phone ?? "");
  const [email, setEmail] = useState(facility.email ?? "");
  const { busy, error, setError, run } = useSave(onSaved);
  const zones = TIMEZONES.includes(facility.timezone) ? TIMEZONES : [facility.timezone, ...TIMEZONES];
  const codeChanged = code !== facility.code;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (name.trim().length < 2) return setError("error.INVALID_NAME");
    if (!FACILITY_CODE_PATTERN.test(code)) return setError("error.INVALID_FACILITY_CODE");
    if (codeChanged && !window.confirm(t("settings.confirmCode", { old: facility.code, code }))) return;
    void run((key) => updateFacility(organizationId, facility,
      { name, code, timezone, address: address || null, phone: phone || null, email: email || null }, key));
  }

  return (
    <Section title={single ? t("settings.siteTitle") : t("settings.siteTitleNamed", { name: facility.name })}
      intro={t("settings.siteIntro")}>
      <form onSubmit={submit} noValidate className="grid gap-4 sm:grid-cols-2">
        {error && <div className="sm:col-span-2"><Alert>{t(error)}</Alert></div>}
        <TextField label={t("onboarding.facilityName")} value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
        <TextField label={t("onboarding.facilityCode")} value={code} maxLength={6}
          onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))}
          hint={codeChanged ? t("settings.codeChangeHint", { example: `${code || "…"}-000124` })
                            : t("settings.codeHint", { example: `${facility.code}-000123` })} />
        <SelectField label={t("settings.timezone")} value={timezone} onChange={(e) => setTimezone(e.target.value)}>
          {zones.map((zone) => (
            <option key={zone} value={zone}>{timezoneLabel(zone)}</option>
          ))}
        </SelectField>
        <TextField label={t("settings.phone")} type="tel" autoComplete="off" value={phone} maxLength={40}
          onChange={(e) => setPhone(e.target.value)} />
        <div className="sm:col-span-2">
          <TextField label={t("settings.address")} value={address} maxLength={300} hint={t("settings.contactHint")}
            onChange={(e) => setAddress(e.target.value)} />
        </div>
        <TextField label={t("auth.email")} type="email" autoComplete="off" value={email} maxLength={254}
          onChange={(e) => setEmail(e.target.value)} />
        <SaveRow busy={busy} />
      </form>
    </Section>
  );
}

/**
 * Appointments v2: when a site is open, per weekday (one block a day, or closed). The calendar shows these hours and staff
 * working hours must fall inside them (checked on the server).
 */
function OpeningHoursSection({ organizationId, facility, single, onSaved }: {
  organizationId: string; facility: Facility; single: boolean; onSaved: (o: TranslationKey | null) => void;
}) {
  const { t } = useI18n();
  const opsText = useI18nArea("ops");
  const [days, setDays] = useState(() => [1, 2, 3, 4, 5, 6, 7].map((day) => {
    const o = facility.openingHours?.find((x) => x.day === day);
    return { day, open: !!o || (!facility.openingHours && day <= 5), start: o?.start ?? "08:00", end: o?.end ?? "17:00" };
  }));
  const { busy, error, setError, run } = useSave(onSaved);
  if (!opsText) return null;
  const change = (day: number, patch: Partial<(typeof days)[number]>) => setDays(days.map((d) => (d.day === day ? { ...d, ...patch } : d)));

  function submit(event: FormEvent) {
    event.preventDefault();
    const hours = days.filter((d) => d.open).map(({ day, start, end }) => ({ day, start, end }));
    if (hours.length === 0 || hours.some((h) => !/^\d\d:\d\d$/.test(h.start) || !/^\d\d:\d\d$/.test(h.end) || h.end <= h.start)) {
      return setError("error.INVALID_OPENING_HOURS");
    }
    void run(async (key) => { await setOpeningHours(organizationId, facility.id, facility.rowVersion, hours, key); });
  }

  return (
    <Section title={single ? t("open.title") : t("open.titleNamed", { name: facility.name })} intro={t("open.intro")}>
      <form onSubmit={submit} noValidate className="flex flex-col gap-3" aria-label={t("open.title")} data-testid={`opening-${facility.id}`}>
        {error && <Alert>{t(error)}</Alert>}
        {!facility.openingHours && <Alert tone="info">{t("open.notSet")}</Alert>}
        {days.map((d) => (
          <div key={d.day} className="flex flex-wrap items-end gap-3" data-testid={`open-day-${d.day}`}>
            <label className="flex min-h-11 w-40 items-center gap-2 font-semibold">
              <input type="checkbox" className="size-5" checked={d.open} onChange={(e) => change(d.day, { open: e.target.checked })} />
              {t(`weekday.${d.day}` as TranslationKey)}
            </label>
            {d.open ? (
              <>
                <div className="w-40"><TextField label={t("open.from")} type="time" step={300} value={d.start}
                  onChange={(e) => change(d.day, { start: e.target.value })} /></div>
                <div className="w-40"><TextField label={t("open.to")} type="time" step={300} value={d.end}
                  onChange={(e) => change(d.day, { end: e.target.value })} /></div>
              </>
            ) : <span className="pb-2.5 text-muted">{t("cal.closed")}</span>}
          </div>
        ))}
        <div><Button type="submit" disabled={busy}>{busy ? t("common.loading") : t("open.save")}</Button></div>
      </form>
    </Section>
  );
}
