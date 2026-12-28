import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { Card } from "@/components/ui/Card";
import { useI18n } from "@/lib/i18n/context";

/**
 * The one board of the Queue and Laboratory pages (docs/feature-specs/03.08d-payment-gate-and-boards.md): a column per
 * stage with its count, side by side on a wide screen and one stage at a time on a phone (the chips above). Cards move
 * with their main button only; there is no drag.
 */
export interface BoardStage {
  key: string;
  title: string;
  count: number;
  empty: string;
  cards: ReactNode;
  /** A line under the cards (Done: "See the history"). */
  footer?: ReactNode;
}

export function StageBoard({ stages, label, initial, testId = "board", chosen: held, onChoose }: {
  stages: BoardStage[]; label: string; initial?: string | null; testId?: string;
  /** The phone's stage, when the page holds it (a link asked for one). */
  chosen?: string | null; onChoose?: (key: string) => void;
}) {
  const { t } = useI18n();
  const [own, setOwn] = useState<string | null>(initial ?? null);
  const chosen = held !== undefined ? held : own;
  const setChosen = (k: string) => { setOwn(k); onChoose?.(k); };
  // On a phone: the stage chosen, else the first with a card in it.
  const shown = stages.find((s) => s.key === chosen)?.key ?? stages.find((s) => s.count > 0)?.key ?? stages[0]?.key;
  return (
    <div className="flex flex-col gap-4" data-testid={testId}>
      <div role="tablist" aria-label={label} className="flex flex-wrap gap-2 lg:hidden">
        {stages.map((s) => (
          <button key={s.key} type="button" role="tab" aria-selected={s.key === shown} aria-controls={`col-${testId}-${s.key}`}
            onClick={() => setChosen(s.key)} data-testid={`board-tab-${s.key}`}
            className={`min-h-11 shrink-0 rounded-full border-2 px-4 text-[15px] font-semibold ${
              s.key === shown ? "border-ink bg-ink text-white" : "border-line bg-surface text-ink hover:border-ink"}`}>
            {t("stage.chip", { stage: s.title, n: s.count })}
          </button>
        ))}
      </div>
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:overflow-x-auto lg:pb-2" data-testid="board-columns">
        {stages.map((s) => (
          <section key={s.key} id={`col-${testId}-${s.key}`} aria-labelledby={`col-${testId}-${s.key}-title`}
            data-testid={`board-col-${s.key}`}
            className={`${s.key === shown ? "flex" : "hidden"} min-w-0 flex-col gap-3 lg:flex lg:w-72 lg:shrink-0`}>
            <h2 id={`col-${testId}-${s.key}-title`} className="flex min-h-8 items-center justify-between gap-2 text-sm font-semibold text-muted">
              <span className="truncate">{s.title}</span>
              <span className="shrink-0 rounded-full bg-brand-soft px-2 py-0.5 text-[13px] font-semibold text-brand-hover"
                data-testid={`board-count-${s.key}`}>{s.count}</span>
            </h2>
            <div className="flex flex-col gap-3">
              {s.count === 0 && <p className="rounded-lg border border-dashed border-line p-4 text-sm text-muted">{s.empty}</p>}
              {s.cards}
              {s.footer}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

/**
 * The ticket every column shares: the code (or the time), the badges, the name, one or two short lines, the main
 * button and the "…" menu. No clinical content.
 */
export function TicketCard({ id, testId, code, name, nameTo, lines, badges, menu, action, done = false, focused = false,
  busy = false, urgent = false }: {
  id?: string; testId: string; code: ReactNode; name: string; nameTo?: string | null; lines: (string | null | false)[];
  badges?: ReactNode; menu?: ReactNode; action?: ReactNode; done?: boolean; focused?: boolean; busy?: boolean; urgent?: boolean;
}) {
  const shown = lines.filter((l): l is string => !!l);
  return (
    <Card id={id} data-testid={testId} aria-busy={busy || undefined}
      className={`flex flex-col gap-1 px-4 py-3.5 ${done ? "border-done-line" : urgent ? "border-danger" : ""} ${
        focused ? "ring-4 ring-brand" : ""} ${busy ? "opacity-70" : ""}`}>
      <div className="flex min-w-0 items-center justify-between gap-2">
        <span className={`min-w-0 truncate font-mono text-xl leading-none font-bold whitespace-nowrap ${done ? "text-done-ink" : ""}`}
          data-testid="queue-number">{code}</span>
        {menu && <span className="flex shrink-0 items-center gap-1">{menu}</span>}
      </div>
      <span className={`truncate text-base font-semibold ${done ? "text-muted" : ""}`} title={name} data-testid="card-name">
        {nameTo ? <Link to={nameTo} className="hover:underline">{name}</Link> : name}
      </span>
      {shown.map((l, i) => <span key={i} className="truncate text-sm text-muted" title={l} data-testid="card-meta">{l}</span>)}
      {badges && <div className="mt-1 flex min-w-0 flex-wrap items-center gap-1.5" data-testid="card-badges">{badges}</div>}
      {action && <div className="mt-2 flex">{action}</div>}
    </Card>
  );
}
