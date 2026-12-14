import { useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import { setNewsConsent, type PatientRecord } from "./api";
import type { ConsentAnswer } from "./messages-api";

/**
 * Backlog task 20: News and campaigns, a consent of its own beside appointment reminders. Broadcasts go only to
 * patients who said yes; a STOP reply turns it off (shown as the patient's own choice).
 */
export function NewsConsentPanel({ organizationId, record, canUpdate, timeZone, onSaved, onConflict }: {
  organizationId: string; record: PatientRecord; canUpdate: boolean; timeZone: string;
  onSaved: (record: PatientRecord) => void; onConflict: () => void;
}) {
  const { t, locale } = useI18n();
  const opsReady = useI18nArea("ops");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  if (!opsReady) return null;
  const news = record.news;

  async function answer(consent: ConsentAnswer) {
    setBusy(true);
    setError(null);
    try {
      onSaved(await setNewsConsent(organizationId, record.id, record.rowVersion, consent, newIdempotencyKey()));
    } catch (caught) {
      const code = errorMessageKey(caught);
      if (code === "error.CONFLICT") { onConflict(); return; }
      setError(code);
    } finally {
      setBusy(false);
    }
  }

  const when = news.recordedAt
    ? new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "medium", timeStyle: "short", timeZone })
      .format(new Date(news.recordedAt))
    : null;
  const status: { label: TranslationKey; tone: "success" | "neutral" | "danger" } =
    news.consent === null ? { label: "msg.status.notAsked", tone: "neutral" }
      : news.consent === "yes" ? { label: "news.yes", tone: "success" } : { label: "news.no", tone: "danger" };

  return (
    <div className="flex flex-col gap-2 border-t border-line-soft pt-4" data-testid="news-consent">
      <h3 className="text-[15px] font-bold">{t("news.title")}</h3>
      <p className="text-[13px] text-muted">{t("news.help")}</p>
      <div><Badge tone={status.tone}>{t(status.label)}</Badge></div>
      {when && (
        <p className="text-[13px] text-muted">
          {news.source === "stop_reply" ? t("news.byStop", { when })
            : news.recordedBy ? t("msg.recordedBy", { when, name: news.recordedBy }) : t("msg.recordedOn", { when })}
        </p>
      )}
      {error && <Alert>{t(error)}</Alert>}
      {canUpdate && (
        <div className="flex flex-wrap gap-2">
          {news.consent !== "yes" && (
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => void answer("yes")}>{t("news.setYes")}</Button>
          )}
          {news.consent !== "no" && (
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => void answer("no")}>{t("news.setNo")}</Button>
          )}
        </div>
      )}
    </div>
  );
}
