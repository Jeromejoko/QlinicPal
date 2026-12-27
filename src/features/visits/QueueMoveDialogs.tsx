import { useEffect, useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { BOARD_COLUMNS, listVisitMoves, planMove, type MoveColumn, type VisitCard, type VisitMove } from "./board";
import { FlowDialog } from "./FlowDialogs";

/** The column titles, as on the board; "booked" is the Expected list (before the ticket). */
const STAGE_TITLE: Record<string, TranslationKey> = {
  expected: "stage.expected", payment: "stage.payment", waiting: "stage.waiting", with_doctor: "stage.with_doctor", done: "stage.done",
};
const COLUMN_TITLE: Record<MoveColumn, TranslationKey> = {
  booked: "board.expectedCol", checked_in: "board.checkedIn", waiting: "board.waiting", with_doctor: "board.withDoctor",
  after: "board.after", done: "board.done",
};

/**
 * Move to… (03.08b-queue-moves.md): every column, the card's own marked "Here now", the refused ones greyed with the
 * reason. A pick does what a drop on that column does.
 */
export function MoveToDialog({ name, card, onPick, onClose }: {
  name: string; card: Pick<VisitCard, "column" | "service">; onPick: (to: (typeof BOARD_COLUMNS)[number]) => void; onClose: () => void;
}) {
  const { t } = useI18n();
  return (
    <FlowDialog title={t("board.moveToTitle", { name })} onClose={onClose} testId="move-to-dialog">
      <ul className="flex flex-col gap-2">
        {BOARD_COLUMNS.map((c) => {
          const plan = planMove(card, c);
          const here = c === card.column;
          const refused = plan?.kind === "refused" ? plan.reason : null;
          return (
            <li key={c}>
              <button type="button" disabled={here || !!refused} onClick={() => onPick(c)} data-testid={`move-to-${c}`}
                className="flex min-h-11 w-full flex-col items-start rounded-lg border-2 border-line px-3 py-2 text-left hover:border-ink disabled:opacity-60 disabled:hover:border-line">
                <span className="font-semibold">{t(COLUMN_TITLE[c])}</span>
                {here && <span className="text-sm text-muted">{t("board.moveToHere")}</span>}
                {refused && <span className="text-sm text-muted">{t(`board.refused.${refused}`)}</span>}
              </button>
            </li>
          );
        })}
      </ul>
      <div><Button variant="secondary" size="sm" onClick={onClose}>{t("common.cancel")}</Button></div>
    </FlowDialog>
  );
}

/** History: every move of the visit, oldest first: when, from, to, how and who. */
export function HistoryDialog({ name, organizationId, visitId, timeZone, onClose }: {
  name: string; organizationId: string; visitId: string; timeZone: string; onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const [moves, setMoves] = useState<VisitMove[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  useEffect(() => {
    listVisitMoves(organizationId, visitId).then(setMoves, (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, visitId]);
  const time = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone });
  // 03.08d: moves are written with the board's stages (Payment, Waiting for doctor…); older ones with the old columns.
  const stageTitle = (k: string) => t(STAGE_TITLE[k] ?? COLUMN_TITLE[k as MoveColumn] ?? "board.done");
  return (
    <FlowDialog title={t("board.historyTitle", { name })} onClose={onClose} testId="history-dialog">
      {error && <Alert>{t(error)}</Alert>}
      {moves === null && !error && <p className="text-muted">{t("common.loading")}</p>}
      {moves?.length === 0 && <p className="text-muted">{t("board.historyEmpty")}</p>}
      {moves && moves.length > 0 && (
        <ol className="flex flex-col gap-2">
          {moves.map((m, i) => (
            <li key={i} className="flex flex-col rounded-lg border border-line px-3 py-2" data-testid="history-move">
              <span className="font-semibold">{stageTitle(m.from)} → {stageTitle(m.to)}</span>
              <span className="text-sm text-muted">
                {[time.format(new Date(m.at)), t(`board.via.${m.via}`), m.by ? t("board.historyBy", { name: m.by }) : null]
                  .filter(Boolean).join(" · ")}
              </span>
            </li>
          ))}
        </ol>
      )}
      <div><Button variant="secondary" size="sm" onClick={onClose}>{t("qb.back")}</Button></div>
    </FlowDialog>
  );
}

/** Cancel visit, with a confirm step and the reason (Waiting only; the server checks queue.manage). */
export function CancelVisitDialog({ name, busy, onConfirm, onClose }: {
  name: string; busy: boolean; onConfirm: (reason: "checked_in_by_mistake" | "other") => void; onClose: () => void;
}) {
  const { t } = useI18n();
  const [reason, setReason] = useState<"checked_in_by_mistake" | "other">("checked_in_by_mistake");
  return (
    <FlowDialog title={t("board.cancelTitle", { name })} onClose={onClose} testId="cancel-visit-dialog">
      <p className="text-[15px]">{t("board.cancelAsk")}</p>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-semibold">{t("board.cancelWhy")}</legend>
        {(["checked_in_by_mistake", "other"] as const).map((r) => (
          <label key={r} className="flex min-h-11 items-center gap-2 text-[15px]">
            <input type="radio" name="cancel-reason" className="size-4 accent-brand" checked={reason === r}
              onChange={() => setReason(r)} />
            {t(`board.cancel.${r}`)}
          </label>
        ))}
      </fieldset>
      <div className="flex justify-end gap-2">
        <Button variant="secondary" size="sm" onClick={onClose}>{t("qb.back")}</Button>
        <Button variant="danger" size="sm" disabled={busy} onClick={() => onConfirm(reason)} data-testid="cancel-visit-yes">
          {t("board.cancelConfirm")}
        </Button>
      </div>
    </FlowDialog>
  );
}
