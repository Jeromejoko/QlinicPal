import { useEffect, useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { RecordSection } from "@/components/ui/RecordSection";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { formatPhone } from "@/lib/phone";
import type { PatientRecord } from "./api";
import { MessageConsentEditor } from "./MessageConsent";
import { listPatientMessages, type PatientMessage } from "./messages-api";
import { PatientReminders } from "./PatientReminders";
import { canUseSegments } from "./segments-api";
import { SendMessageForm } from "./SendMessageForm";
import { messagingStatus, type Tone } from "./messaging-status";

/** The Messages section of the Details tab (UAT-32, UAT-33, UAT-37). */
export function PatientMessagesSection({ organizationId, record, canUpdate, timeZone, onSaved, onConflict }: {
  organizationId: string; record: PatientRecord; canUpdate: boolean; timeZone: string;
  onSaved: (record: PatientRecord) => void; onConflict: () => void;
}) {
  const { t, locale } = useI18n();
  const ready = useI18nArea("ops");
  const typesReady = useI18nArea("messages");
  const { clinic } = useClinic();
  const [mode, setMode] = useState<"edit" | "send" | null>(null);
  const [messages, setMessages] = useState<PatientMessage[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [version, setVersion] = useState(0);
  // TD-293: the owner and clinic admin (segments rights), and reception (patient.message).
  const canSend = (canUseSegments(clinic?.permissions) || !!clinic?.permissions.has("patient.message")) && record.status === "active";

  useEffect(() => {
    let live = true;
    listPatientMessages(organizationId, record.id).then((m) => { if (live) setMessages(m); },
      (caught: unknown) => { if (live) setError(errorMessageKey(caught)); });
    return () => { live = false; };
  }, [organizationId, record.id, version]);

  if (!ready || !typesReady) return null;
  const status = messagingStatus(record);
  const consent = record.messages;
  const fmt = locale === "fr" ? "fr-CM" : "en-GB";
  const when = (iso: string) => new Intl.DateTimeFormat(fmt, { dateStyle: "medium", timeStyle: "short", timeZone }).format(new Date(iso));
  const kind = (m: PatientMessage): string => m.kind === "news" ? t("rec.messages.news") : m.kind === "test" ? t("rec.messages.test")
    : m.kind === "doctor_day_summary" ? "—" : t(`msg.type.${m.kind}` as TranslationKey);
  const tone = (s: PatientMessage["status"]): Tone => s === "delivered" || s === "read" ? "success"
    : s === "failed" || s === "undelivered" || s === "skipped" ? "danger" : "neutral";
  const editable = canUpdate && record.status !== "merged";

  return (
    <RecordSection title={t("msg.title")} data-testid="patient-messages"
      status={<Badge tone={status.tone} data-testid="messaging-status">{t(status.label)}</Badge>}
      action={mode === null ? (
        <>
          {editable && (
            <Button variant="secondary" size="sm" onClick={() => setMode("edit")}>
              {t(status.label === "msg.status.notAsked" || status.tone === "warning" ? "rec.msg.ask" : "rec.msg.change")}
            </Button>
          )}
          {canSend && <Button size="sm" onClick={() => setMode("send")} data-testid="send-message">{t("plist.news")}</Button>}
        </>
      ) : null}>
      {mode === "edit" && (
        <MessageConsentEditor organizationId={organizationId} record={record} onConflict={onConflict} onCancel={() => setMode(null)}
          onSaved={(r) => { setMode(null); onSaved(r); }} fallbackLanguage={clinic?.defaultLocale === "en-CM" ? "en" : "fr"} />
      )}
      {mode === "send" && (
        <SendMessageForm organizationId={organizationId} filter={{ patient_id: record.id }} filterKey={record.id} segmentId={null} single
          onCancel={() => setMode(null)} onSent={() => setVersion((v) => v + 1)} />
      )}
      {mode !== "edit" && consent.consent === "yes" && (
        <p className="text-sm text-muted">
          {[consent.whatsappPhone && `WhatsApp ${formatPhone(consent.whatsappPhone)}`, consent.language === "en" ? "English" : "Français",
            consent.recordedAt && (consent.recordedBy ? t("msg.recordedBy", { when: when(consent.recordedAt), name: consent.recordedBy })
              : t("msg.recordedOn", { when: when(consent.recordedAt) }))].filter(Boolean).join(" · ")}
        </p>
      )}
      <PatientReminders organizationId={organizationId} patientId={record.id} version={record.rowVersion} />
      <div className="flex flex-col gap-2 border-t border-line-soft pt-3" data-testid="patient-message-log">
        <div className="flex flex-wrap items-center gap-x-3">
          <h3 className="text-[15px] font-semibold">{t("rec.messages")}</h3>
          {messages?.length === 0 && <span className="text-muted">{t("rec.messages.none")}</span>}
        </div>
        {error && <Alert>{t(error)}</Alert>}
        {messages && messages.length > 0 && (
          <ul className="flex flex-col divide-y divide-line-soft">
            {messages.map((m, i) => (
              <li key={`${m.at}-${i}`} className="flex flex-col gap-1 py-2" data-testid="patient-message">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span>
                    <span className="font-semibold">{kind(m)}</span>
                    <span className="text-sm text-muted"> · {when(m.at)}{m.by ? ` · ${m.by}` : ""}{m.channel ? ` · ${m.channel === "sms" ? "SMS" : "WhatsApp"}` : ""}</span>
                  </span>
                  <Badge tone={tone(m.status)}>{t(`rec.mstate.${m.status}`)}</Badge>
                </div>
                {m.body && <p className="whitespace-pre-line text-[15px]">{m.body}</p>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </RecordSection>
  );
}
