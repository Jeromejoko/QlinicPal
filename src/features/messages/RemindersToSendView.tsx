import { useCallback, useEffect, useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { buttonClass } from "@/components/ui/styles";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { formatPhone } from "@/lib/phone";
import { newIdempotencyKey } from "@/lib/supabase";
import { listMessagesToSend, markMessageSent, undoMessageSent, type MessagesToSend, type MessageToSend } from "./api";
import { messageText, whatsAppLink } from "./text";

const BOTH = ["fr", "en"] as const;

/** 11.03 part 3: reminders due now at a site, sent by hand from the clinic's WhatsApp or by phone. */
export function RemindersToSendView({ organizationId, facilityId, onCount }: {
  organizationId: string; facilityId: string; onCount: (n: number) => void;
}) {
  const { t } = useI18n();
  // Both languages: each message is written in the patient's language.
  const textReady = useI18nArea("messages", BOTH);
  const [data, setData] = useState<MessagesToSend | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);

  const refresh = useCallback(async () => {
    try {
      const next = await listMessagesToSend(organizationId, facilityId);
      setData(next);
      onCount(next.due.length);
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
  }, [organizationId, facilityId, onCount]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set only after the request returns
    void refresh();
  }, [refresh]);

  async function run(id: string, action: () => Promise<void>) {
    setBusy(id);
    setError(null);
    try {
      await action();
    } catch (caught) {
      const code = errorMessageKey(caught);
      setError(code === "error.CONFLICT" ? "send.changed" : code);
    }
    setBusy(null);
    await refresh();
  }
  const mark = (item: MessageToSend, outcome: "sent" | "no_answer") =>
    void run(item.id, () => markMessageSent(organizationId, item.id, outcome, newIdempotencyKey()));
  const undo = (item: MessageToSend) => void run(item.id, () => undoMessageSent(organizationId, item.id, newIdempotencyKey()));

  if (!textReady || (!data && !error)) return <p className="text-muted">{t("common.loading")}</p>;
  if (!data) return <Alert>{t(error!)}</Alert>;
  const whatsapp = data.due.filter((i) => i.channel === "whatsapp");
  const calls = data.due.filter((i) => i.channel === "call");

  return (
    <div className="flex flex-col gap-5" data-testid="reminders-to-send">
      <p className="text-muted">{t("send.intro")}</p>
      {error && <Alert>{t(error)}</Alert>}
      {!data.sitePhone && data.due.length > 0 && <Alert tone="info">{t("send.sitePhoneMissing")}</Alert>}
      {data.due.length === 0 && <p className="rounded-lg border border-dashed border-line p-4 text-muted">{t("send.none")}</p>}

      {whatsapp.length > 0 && (
        <section className="flex flex-col gap-3" aria-labelledby="send-whatsapp">
          <h2 id="send-whatsapp" className="text-base font-semibold">{t("send.whatsappTitle")} ({whatsapp.length})</h2>
          <ul className="flex flex-col gap-3">
            {whatsapp.map((item) => {
              const text = messageText(item, data.clinicName, data.sitePhone, data.timeZone);
              return (
                <li key={item.id}>
                  <Card className="flex flex-col gap-3 p-4" data-testid="reminder-to-send">
                    <Who item={item} timeZone={data.timeZone} />
                    <p className="rounded-lg bg-canvas p-3 text-[15px]" aria-label={t("send.preview")}>{text}</p>
                    <div>
                      {item.phone && (
                        <a href={whatsAppLink(item.phone, text)} target="_blank" rel="noopener noreferrer"
                          aria-disabled={busy === item.id} className={buttonClass()}
                          onClick={() => { if (busy !== item.id) mark(item, "sent"); }}>
                          {t("send.send")}
                        </a>
                      )}
                    </div>
                  </Card>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {calls.length > 0 && (
        <section className="flex flex-col gap-3" aria-labelledby="send-calls">
          <h2 id="send-calls" className="text-base font-semibold">{t("send.callTitle")} ({calls.length})</h2>
          <ul className="flex flex-col gap-3">
            {calls.map((item) => (
              <li key={item.id}>
                <Card className="flex flex-col gap-3 p-4" data-testid="reminder-to-call">
                  <Who item={item} timeZone={data.timeZone} />
                  <div className="flex flex-wrap gap-2">
                    {item.phone && (
                      <a href={`tel:${item.phone}`} className={buttonClass("secondary", "sm")}>
                        {t("send.call")} {formatPhone(item.phone)}
                      </a>
                    )}
                    <Button size="sm" disabled={busy === item.id} onClick={() => mark(item, "sent")}>{t("send.called")}</Button>
                    <Button variant="secondary" size="sm" disabled={busy === item.id} onClick={() => mark(item, "no_answer")}>
                      {t("send.noAnswer")}
                    </Button>
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        </section>
      )}

      {data.done.length > 0 && (
        <section className="flex flex-col gap-2" aria-labelledby="send-done">
          <h2 id="send-done" className="text-base font-semibold">{t("send.doneTitle")}</h2>
          <ul className="flex flex-col divide-y divide-line-soft" data-testid="reminders-done">
            {data.done.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>
                  <Who item={item} timeZone={data.timeZone} compact />
                  <span className="block text-[13px] text-muted">
                    {t(item.status === "failed" ? "send.doneNoAnswer" : item.channel === "call" ? "send.doneCalled" : "send.doneSent",
                      { name: item.doneBy ?? "?" })}
                  </span>
                </span>
                <Button variant="secondary" size="sm" disabled={busy === item.id} onClick={() => undo(item)}>{t("send.undo")}</Button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** Whom and what: staff see the full name and number; the message itself uses the first name only. */
function Who({ item, timeZone, compact = false }: { item: MessageToSend; timeZone: string; compact?: boolean }) {
  const { t, locale } = useI18n();
  const fmt = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB",
    item.type === "follow_up_recall" ? { dateStyle: "medium", timeZone } : { dateStyle: "medium", timeStyle: "short", timeZone });
  return (
    <span className="flex flex-col">
      <span className="font-semibold">
        {item.patient.familyName.toUpperCase()} {item.patient.givenNames}
        {!compact && <span className="ml-1 font-mono text-sm font-normal text-muted">{item.patient.patientNumber}</span>}
      </span>
      <span className="text-sm text-muted">
        {t("send.for", { type: t(`msg.type.${item.type}`), when: fmt.format(new Date(item.targetAt)) })}
        {!compact && item.channel === "whatsapp" && <> · {item.phone ? formatPhone(item.phone) : t("send.noPhone")}</>}
        {!compact && item.channel === "call" && !item.phone && <> · {t("send.noPhone")}</>}
      </span>
    </span>
  );
}
