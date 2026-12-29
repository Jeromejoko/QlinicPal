import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { buttonClass } from "@/components/ui/styles";
import { AlertText } from "./CalmList";
import { useI18n } from "@/lib/i18n/context";

/**
 * The one board of Today and Laboratory (docs/feature-specs/screen-standard-phase-2.md): a column per step with its
 * count, side by side on a wide screen and one step at a time on a phone (the chips above). Tickets move with their main
 * button only; there is no drag.
 */
export interface BoardStage {
  key: string;
  title: string;
  count: number;
  /** Said when the list shows no ticket; null when it shows some. */
  empty: string | null;
  cards: ReactNode;
  /** Filters, under the title. */
  tools?: ReactNode;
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
            className={`min-h-11 shrink-0 rounded-full border px-4 text-[15px] font-semibold ${
              s.key === shown ? "border-brand bg-brand-soft text-brand" : "border-line bg-surface text-ink hover:border-line-strong"}`}>
            {t("stage.chip", { stage: s.title, n: s.count })}
          </button>
        ))}
      </div>
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:overflow-x-auto lg:pb-2" data-testid="board-columns">
        {stages.map((s) => (
          <section key={s.key} id={`col-${testId}-${s.key}`} aria-labelledby={`col-${testId}-${s.key}-title`}
            data-testid={`board-col-${s.key}`}
            className={`${s.key === shown ? "flex" : "hidden"} min-w-0 flex-col gap-3 lg:flex lg:min-w-49 lg:flex-1`}>
            <h2 id={`col-${testId}-${s.key}-title`} className="flex min-h-8 items-center justify-between gap-2 text-[15px] font-semibold">
              <span className="truncate">{s.title}</span>
              <span className="shrink-0 rounded-full bg-line-soft px-2 py-0.5 text-[13px] font-semibold text-muted"
                data-testid={`board-count-${s.key}`}>{s.count}</span>
            </h2>
            {s.tools}
            <div className="flex flex-col gap-3">
              {s.empty !== null && (s.tools !== undefined || s.count === 0) && <p className="rounded-lg border border-dashed border-line p-4 text-sm text-muted">{s.empty}</p>}
              {s.cards}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

/** Urgent and Critical: red words on the ticket's first line, Critical with a warning sign (ADR 0017). */
export interface TicketSignal { key: "critical" | "urgent"; text: string; testId?: string }
export function Signals({ signals }: { signals: TicketSignal[] }) {
  return signals.map((x) => <AlertText key={x.key} icon={x.key === "critical"} testId={x.testId}>{x.text}</AlertText>);
}

/** A label on a ticket: grey for information, green for ready, red for urgent (ADR 0012); `plain` is grey text and `due` amber words, no pill (ADR 0017, 0018). */
export interface TicketLabel { key: string; text: string; tone: "info" | "ready" | "alert" | "due" | "plain"; testId?: string }
const PILL = "inline-flex min-h-6 items-center rounded-full px-2.5 text-xs font-semibold";
const LABEL_TONE: Record<TicketLabel["tone"], string> = {
  info: `${PILL} bg-line-soft text-muted`, ready: `${PILL} bg-success-soft text-success`, alert: `${PILL} bg-danger-soft text-danger`,
  plain: "mr-2 text-[13px] text-muted", due: "mr-2 text-sm font-semibold text-warning",
};
/** At most two labels on a ticket; the red ones (Urgent, Critical) always show, even when there are more. */
export const ticketLabels = (labels: TicketLabel[]): TicketLabel[] => {
  const alerts = labels.filter((l) => l.tone === "alert");
  return [...alerts, ...labels.filter((l) => l.tone !== "alert").slice(0, Math.max(0, 2 - alerts.length))];
};
export function Labels({ labels }: { labels: TicketLabel[] }) {
  return labels.map((l) => (
    <span key={l.key} data-testid={l.testId}
      className={LABEL_TONE[l.tone]}>{l.text}</span>
  ));
}

/**
 * The one ticket (screen standard, ADR 0012): the number and the time, the patient, the visit type or the tests, at most
 * two labels and one button. The whole ticket opens its page, which holds every other action. No clinical content.
 */
export function TicketCard({ id, testId, code, side, name, to, detail, signals = [], labels = [], action, waiting, done = false, focused = false,
  busy = false }: {
  id?: string; testId: string; code: ReactNode; side?: string | null; name: string; to: string; detail?: ReactNode;
  signals?: TicketSignal[]; labels?: TicketLabel[];
  /** `to` for a button that only opens a page. */
  action?: { label: string; onClick?: () => void; to?: string; testId?: string; ariaLabel: string } | null;
  /** In place of the button, for someone who may not take this step ("Waiting for payment"). */
  waiting?: string | null; done?: boolean; focused?: boolean; busy?: boolean;
}) {
  const shown = ticketLabels(labels);
  return (
    <div id={id} data-testid={testId} aria-busy={busy || undefined}
      className={`relative flex flex-col gap-1 rounded-[14px] border border-line bg-surface p-3.5 hover:border-line-strong ${
        focused ? "ring-4 ring-brand" : ""} ${busy ? "opacity-70" : ""}`}>
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
        <span className="max-w-full min-w-0 truncate text-xl leading-tight font-bold whitespace-nowrap" data-testid="queue-number">{code}</span>
        <Signals signals={signals} />
        {side && <span className="ml-auto shrink-0 text-[13px] text-muted" data-testid="ticket-side">{side}</span>}
      </div>
      <Link to={to} title={name} data-testid="card-name"
        className={`truncate text-[15px] font-semibold after:absolute after:inset-0 after:rounded-[14px] after:content-[''] ${done ? "text-muted" : ""}`}>
        {name}
      </Link>
      {typeof detail === "string" ? detail && <span className="truncate text-[13px] text-muted" title={detail} data-testid="card-meta">{detail}</span>
        : detail && <div className="flex min-w-0 flex-col text-[13px] text-muted" data-testid="card-meta">{detail}</div>}
      {shown.length > 0 && <div className="mt-1 flex min-w-0 flex-wrap items-center gap-1.5" data-testid="card-badges"><Labels labels={shown} /></div>}
      {action?.to ? (
        <Link to={action.to} data-testid={action.testId ?? "card-main"} aria-label={action.ariaLabel}
          className={`relative z-10 mt-2 w-full ${buttonClass("soft")}`}>{action.label}</Link>
      ) : action ? (
        <button type="button" disabled={busy} onClick={action.onClick} data-testid={action.testId ?? "card-main"} aria-label={action.ariaLabel}
          className={`relative z-10 mt-2 w-full ${buttonClass("soft")}`}>{action.label}</button>
      ) : waiting && <p className="mt-2 flex min-h-11 items-center justify-center text-sm font-semibold text-muted" data-testid="card-waiting">{waiting}</p>}
    </div>
  );
}

/** The filters of a list: one is always on. Each says how many it keeps. */
export function Filters<K extends string>({ label, options, value, onChange, testId }: {
  label: string; options: { key: K; label: string; count: number }[]; value: K; onChange: (key: K) => void; testId: string;
}) {
  return (
    <div role="group" aria-label={label} className="-mt-1 flex flex-wrap gap-x-4" data-testid={testId}>
      {options.map((o) => (
        <button key={o.key} type="button" aria-pressed={o.key === value} onClick={() => onChange(o.key)} data-testid={`${testId}-${o.key}`}
          className={`min-h-11 text-sm whitespace-nowrap focus-visible:outline-2 focus-visible:outline-brand ${
            o.key === value ? "font-semibold text-ink underline decoration-2 underline-offset-8" : "text-brand hover:underline"}`}>
          {o.label} <span className="tabular-nums">{o.count}</span>
        </button>
      ))}
    </div>
  );
}
