import { useEffect, useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Card } from "@/components/ui/Card";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { getMessageLog, type MessageLog as Log } from "./api";

/** 11.03 part 3: the owner's sending log. Counts and failure reasons only, no patient names. */
export function MessageLog({ organizationId }: { organizationId: string }) {
  const { t, locale } = useI18n();
  const textReady = useI18nArea("messages");
  const [log, setLog] = useState<Log | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  useEffect(() => {
    let live = true;
    getMessageLog(organizationId).then((l) => { if (live) setLog(l); }, (caught: unknown) => { if (live) setError(errorMessageKey(caught)); });
    return () => { live = false; };
  }, [organizationId]);

  if (!textReady) return null;
  const fmt = (iso: string, timeZone: string) =>
    new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "medium", timeStyle: "short", timeZone }).format(new Date(iso));
  return (
    <Card className="p-5 sm:p-6">
      <h2 className="text-lg font-bold">{t("log.title")}</h2>
      <div className="mt-5 flex flex-col gap-5" data-testid="message-log">
        {error && <Alert>{t(error)}</Alert>}
        {!log && !error && <p className="text-muted">{t("common.loading")}</p>}
        {log && (
          <>
            <section aria-labelledby="log-today">
              <h3 id="log-today" className="mb-2 text-[15px] font-semibold">{t("log.today")}</h3>
              <dl className="grid gap-3 sm:grid-cols-3">
                <Tile t={t} label="log.whatsapp" value={String(log.today.whatsapp)} />
                <Tile t={t} label="log.called" value={String(log.today.called)} />
                <Tile t={t} label="log.failed" value={String(log.today.failed)} />
                <Tile t={t} label="log.missed" value={String(log.today.missed)} />
                <Tile t={t} label="log.waiting" value={String(log.today.waiting)} />
              </dl>
            </section>
            <section aria-labelledby="log-month">
              <h3 id="log-month" className="mb-2 text-[15px] font-semibold">{t("log.month")}</h3>
              <dl className="grid gap-3 sm:grid-cols-3">
                <Tile t={t} label="log.manual" value={String(log.month.manual)} />
                <Tile t={t} label="log.automatic" value={String(log.month.platform + log.month.clinic)} />
                <Tile t={t} label="log.called" value={String(log.month.called)} />
                <Tile t={t} label="log.failed" value={String(log.month.failed)} />
                <Tile t={t} label="log.deliveryRate" value={log.deliveryRate === null ? "—" : `${log.deliveryRate} %`}
                  hint={log.deliveryRate === null ? "log.deliveryRateHint" : undefined} />
              </dl>
            </section>
            <section aria-labelledby="log-failures">
              <h3 id="log-failures" className="mb-2 text-[15px] font-semibold">{t("log.failures")}</h3>
              {log.failures.length === 0 ? <p className="text-muted">{t("log.noFailures")}</p> : (
                <ul className="flex flex-col divide-y divide-line-soft">
                  {log.failures.map((f) => (
                    <li key={f.id} className="flex flex-wrap justify-between gap-2 py-2 text-[15px]">
                      <span>
                        <span className="font-semibold">{t(`msg.type.${f.type}`)}</span>
                        {" · "}{f.errorCode === "no_answer" ? t("log.error.no_answer") : t("log.error.other", { code: f.errorCode ?? "?" })}
                      </span>
                      <span className="text-muted">{fmt(f.at, f.timeZone)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </div>
    </Card>
  );
}

function Tile({ t, label, value, hint }: {
  t: (key: TranslationKey) => string; label: TranslationKey; value: string; hint?: TranslationKey;
}) {
  return (
    <div className="rounded-lg border border-line p-3">
      <dt className="text-[13px] font-semibold text-muted">{t(label)}</dt>
      <dd className="mt-0.5 text-[22px] font-semibold">{value}</dd>
      {hint && <dd className="mt-1 text-[13px] text-muted">{t(hint)}</dd>}
    </div>
  );
}
