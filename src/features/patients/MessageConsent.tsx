import { useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { SelectField, TextField } from "@/components/ui/Field";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { formatPhone } from "@/lib/phone";
import { newIdempotencyKey } from "@/lib/supabase";
import { setMessageConsent, type PatientRecord } from "./api";
import { draftFrom, readDraft, useMessageSender, type ConsentDraft } from "./consent-draft";
import type { ConsentAnswer, MessageConsent as Consent, MessageLanguage, MessageSender } from "./messages-api";

/** The text read to the patient: it names the clinic, and QlinicPal while the clinic uses the QlinicPal number. */
export function ConsentText({ sender }: { sender: MessageSender | null }) {
  const { t } = useI18n();
  const { clinic } = useClinic();
  const own = sender?.kind === "own";
  const name = own && sender.displayName ? sender.displayName : (clinic?.name ?? "");
  return (
    <div className="rounded-lg border border-line bg-canvas px-4 py-3 text-[15px]" data-testid="consent-text">
      <p className="text-[13px] font-semibold text-muted">{t("msg.readToPatient")}</p>
      <p className="mt-1">{t(own ? "msg.consentText.own" : "msg.consentText.platform", { clinic: name })}</p>
    </div>
  );
}

/**
 * The consent questions. `allowNotAsked`: registration may leave it for later. `defaultPhone`: the main phone, used
 * for the WhatsApp number while the person has not typed one (D1).
 */
export function ConsentFields({ draft, onChange, error, sender, allowNotAsked, defaultPhone }: {
  draft: ConsentDraft; onChange: (draft: ConsentDraft) => void; error: TranslationKey | null; sender: MessageSender | null;
  allowNotAsked: boolean; defaultPhone?: string;
}) {
  const { t } = useI18n();
  const answers: (ConsentAnswer | "")[] = allowNotAsked ? ["yes", "no", ""] : ["yes", "no"];
  const set = (patch: Partial<ConsentDraft>) => {
    const next = { ...draft, ...patch };
    if (next.answer === "yes" && next.whatsapp && !next.phone.trim() && defaultPhone?.trim()) next.phone = defaultPhone;
    onChange(next);
  };
  const choice = (name: string, checked: boolean, label: string, select: () => void) => (
    <label className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3.5 text-[15px] ${checked ? "border-brand bg-brand-soft font-semibold text-brand-hover" : "border-line-strong bg-surface"}`}>
      <input type="radio" name={name} checked={checked} onChange={select} className="accent-brand" />
      {label}
    </label>
  );

  return (
    <div className="flex flex-col gap-4">
      <ConsentText sender={sender} />
      <fieldset>
        <legend className="text-sm font-semibold">{t("msg.question")}</legend>
        <div className="mt-1.5 flex flex-wrap gap-2">
          {answers.map((a) => (
            <span key={a || "later"}>{choice("msg-answer", draft.answer === a, t(a === "" ? "msg.answer.later" : `msg.answer.${a}`), () => set({ answer: a }))}</span>
          ))}
        </div>
      </fieldset>
      {draft.answer === "yes" && (
        <>
          <fieldset>
            <legend className="text-sm font-semibold">{t("msg.hasWhatsApp")}</legend>
            <div className="mt-1.5 flex flex-wrap gap-2">
              {choice("msg-whatsapp", draft.whatsapp, t("msg.whatsapp.yes"), () => set({ whatsapp: true }))}
              {choice("msg-whatsapp", !draft.whatsapp, t("msg.whatsapp.no"), () => set({ whatsapp: false }))}
            </div>
            {!draft.whatsapp && <p className="mt-1.5 text-[13px] text-muted">{t("msg.noWhatsAppHint")}</p>}
          </fieldset>
          <div className="grid gap-4 sm:grid-cols-2">
            {draft.whatsapp && (
              <TextField label={t("msg.whatsappNumber")} type="tel" inputMode="tel" autoComplete="off" value={draft.phone}
                hint={t("msg.whatsappHint")} error={error === "msg.invalidWhatsApp" ? t(error) : null}
                onChange={(e) => set({ phone: e.target.value })} />
            )}
            <SelectField label={t("msg.language")} value={draft.language}
              hint={error === "error.INVALID_LOCALE" ? <span className="text-danger">{t("msg.chooseLanguage")}</span> : undefined}
              onChange={(e) => set({ language: e.target.value as MessageLanguage | "" })}>
              <option value="">—</option>
              <option value="fr">Français</option>
              <option value="en">English</option>
            </SelectField>
          </div>
        </>
      )}
    </div>
  );
}

/** How the patient file shows the consent. */
export function ConsentSummary({ consent, timeZone }: { consent: Consent; timeZone: string }) {
  const { t, locale } = useI18n();
  const when = consent.recordedAt
    ? new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "medium", timeStyle: "short", timeZone })
      .format(new Date(consent.recordedAt))
    : null;
  const status: { label: TranslationKey; tone: "success" | "neutral" | "danger" } =
    consent.consent === null ? { label: "msg.status.notAsked", tone: "neutral" }
      : consent.consent === "no" ? { label: "msg.status.no", tone: "danger" }
        : consent.channel === "none" ? { label: "msg.status.call", tone: "neutral" }
          : { label: "msg.status.whatsapp", tone: "success" };
  return (
    <div className="flex flex-col gap-3" data-testid="message-consent">
      <div><Badge tone={status.tone}>{t(status.label)}</Badge></div>
      {consent.consent === "yes" && (
        <dl className="grid gap-4 sm:grid-cols-2">
          {consent.whatsappPhone && (
            <div>
              <dt className="text-[13px] font-semibold text-muted">{t("msg.whatsappNumber")}</dt>
              <dd className="mt-0.5 text-[15px]">{formatPhone(consent.whatsappPhone)}</dd>
            </div>
          )}
          <div>
            <dt className="text-[13px] font-semibold text-muted">{t("msg.language")}</dt>
            <dd className="mt-0.5 text-[15px]">{consent.language === "en" ? "English" : "Français"}</dd>
          </div>
        </dl>
      )}
      {when && (
        <p className="text-[13px] text-muted">
          {consent.recordedBy ? t("msg.recordedBy", { when, name: consent.recordedBy }) : t("msg.recordedOn", { when })}
        </p>
      )}
    </div>
  );
}

/** Patient file: change the consent. Every change is versioned, kept in the consent history and audited. */
export function MessageConsentEditor({ organizationId, record, fallbackLanguage, onSaved, onConflict, onCancel }: {
  organizationId: string; record: PatientRecord; fallbackLanguage: MessageLanguage;
  onSaved: (record: PatientRecord) => void; onConflict: () => void; onCancel: () => void;
}) {
  const { t } = useI18n();
  const sender = useMessageSender();
  const [draft, setDraft] = useState(() =>
    draftFrom(record.messages, record.phone, record.messages.language ?? record.preferredLanguage ?? fallbackLanguage));
  const [fieldError, setFieldError] = useState<TranslationKey | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestKey] = useState(newIdempotencyKey);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const read = readDraft(draft);
    setFieldError(read.error);
    if (read.error) return;
    if (!read.choice) return setError("msg.chooseAnswer");
    setBusy(true);
    setError(null);
    try {
      onSaved(await setMessageConsent(organizationId, record.id, record.rowVersion, read.choice, requestKey));
    } catch (caught) {
      const code = errorMessageKey(caught);
      if (code === "error.CONFLICT") return onConflict();
      setError(code === "error.INVALID_PHONE" ? "msg.invalidWhatsApp" : code);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} noValidate className="flex flex-col gap-4">
      {error && <Alert>{t(error)}</Alert>}
      <ConsentFields draft={draft} onChange={setDraft} error={fieldError} sender={sender} allowNotAsked={false} />
      <div className="flex flex-wrap justify-end gap-3">
        <Button variant="secondary" onClick={onCancel}>{t("common.cancel")}</Button>
        <Button type="submit" disabled={busy}>{busy ? t("common.loading") : t("common.save")}</Button>
      </div>
    </form>
  );
}
