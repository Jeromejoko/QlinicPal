import { useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { buttonClass } from "@/components/ui/styles";
import { titleCaseName } from "@/features/patients/format";
import { closeEarlierVisit, type BoardColumn, type EarlierVisit } from "@/features/visits/board";
import { drName } from "@/lib/doctor";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";

/** The step a visit was left at (the server's older column names). */
const COLUMN_TITLE: Record<BoardColumn, TranslationKey> = {
  checked_in: "stage.payment", waiting: "stage.waiting", with_doctor: "stage.with_doctor", after: "stage.with_doctor", done: "stage.done",
};

/** Backlog: visits of earlier days never closed, this person's own first. Any bill stays due in Finance. */
export function EarlierVisits({ organizationId, visits, mayClose, onChanged }: {
  organizationId: string; visits: EarlierVisit[]; mayClose: boolean; onChanged: () => void;
}) {
  const { t, locale } = useI18n();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const day = new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  async function close(v: EarlierVisit) {
    setBusy(v.id);
    setError(null);
    try {
      await closeEarlierVisit(organizationId, v, newIdempotencyKey());
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
    onChanged();
    setBusy(null);
  }
  return (
    <section className="flex flex-col gap-3" aria-label={t("board.earlierTitle")} data-testid="backlog-earlier">
      <h2 className="text-lg font-bold">{t("board.earlierTitle")}</h2>
      <p className="text-sm text-muted">{t("board.earlierHelp")}</p>
      {error && <Alert>{t(error)}</Alert>}
      <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {[...visits].sort((a, b) => Number(b.mine) - Number(a.mine)).map((v) => {
          const name = titleCaseName(v);
          return (
            <li key={v.id} className="flex items-center gap-3 rounded-[14px] border border-line bg-surface p-3.5" data-testid="earlier-visit">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-xl leading-tight font-bold">{v.serviceLabel}</span>
                <span className="truncate text-[15px] font-semibold">{name}</span>
                <span className="text-[13px] text-muted">
                  {[day.format(new Date(`${v.ticketDate}T12:00:00Z`)), t(COLUMN_TITLE[v.column]),
                    v.mine ? t("today.mine") : v.withName ? drName(t, v.withName) : null].filter(Boolean).join(" · ")}
                </span>
              </span>
              {mayClose && (
                <button type="button" disabled={busy !== null} onClick={() => void close(v)} data-testid="earlier-close"
                  aria-label={t("board.earlierCloseFor", { ticket: v.serviceLabel, name })} className={buttonClass("soft")}>
                  {t("board.earlierClose")}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
