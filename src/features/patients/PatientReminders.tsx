import { useEffect, useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { listPatientReminders, type Reminder, type ReminderStatus } from "./messages-api";

const TONE: Record<ReminderStatus, "success" | "neutral" | "danger" | "brand"> = {
  scheduled: "brand", sent: "success", delivered: "success", read: "success", failed: "danger", cancelled: "neutral",
  expired: "neutral",
};

/** 11.03: the reminders planned (and later sent) for the patient. `version` reloads the list after a consent change. */
export function PatientReminders({ organizationId, patientId, version }: { organizationId: string; patientId: string; version: number }) {
  const { t, locale } = useI18n();
  const textReady = useI18nArea("messages");
  const [reminders, setReminders] = useState<Reminder[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);

  useEffect(() => {
    let active = true;
    listPatientReminders(organizationId, patientId).then(
      (list) => { if (active) { setReminders(list); setError(null); } },
      (caught: unknown) => { if (active) setError(errorMessageKey(caught)); });
    return () => { active = false; };
  }, [organizationId, patientId, version]);

  const format = (iso: string, timeZone: string, withTime: boolean) =>
    new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB",
      withTime ? { dateStyle: "medium", timeStyle: "short", timeZone } : { dateStyle: "medium", timeZone }).format(new Date(iso));

  if (!textReady) return null;
  return (
    <div className="flex flex-col gap-2 border-t border-line-soft pt-3" data-testid="patient-reminders">
      <h3 className="text-[15px] font-semibold">{t("msg.reminders")}</h3>
      {error && <Alert>{t(error)}</Alert>}
      {reminders?.length === 0 && <p className="text-muted">{t("msg.reminders.none")}</p>}
      {reminders && reminders.length > 0 && (
        <ul className="flex flex-col divide-y divide-line-soft">
          {reminders.map((r) => (
            <li key={r.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2">
              <span>
                <span className="font-semibold">{t(`msg.type.${r.type}`)}</span>
                {" · "}{t("msg.reminders.for", { when: format(r.targetAt, r.timeZone, r.type !== "follow_up_recall") })}
                <span className="block text-[13px] text-muted">
                  {r.channel === "call" ? t("msg.reminders.call") : "WhatsApp"}
                  {" · "}{t("msg.reminders.due", { when: format(r.scheduledAt, r.timeZone, true) })}
                  {r.cancelReason && <> · {t(`msg.reason.${r.cancelReason}`)}</>}
                </span>
              </span>
              <Badge tone={TONE[r.status]}>{t(`msg.state.${r.status}`)}</Badge>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
