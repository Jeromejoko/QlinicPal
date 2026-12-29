import { ChevronDown, ChevronRight, TriangleAlert } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useI18n } from "@/lib/i18n/context";
import { FIRST_ROWS, MORE_ROWS } from "./calm-list";

/** Red words, never colour alone: Critical (with its sign), Urgent, "2 days late". Never cut off. */
export function AlertText({ children, icon = false, testId }: { children: ReactNode; icon?: boolean; testId?: string }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 text-sm font-semibold whitespace-nowrap text-danger" data-testid={testId}>
      {icon && <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />}{children}
    </span>
  );
}

/**
 * A group of a calm list: a title with its count that opens and closes it, and its rows with thin lines between them.
 * Shows `first` rows, then "Show more"; `note` (e.g. "2 urgent") stays in view when the group is closed.
 */
export function RowGroup<T>({ title, rows, row, open: startsOpen, first = FIRST_ROWS, note, testId }: {
  title: string; rows: T[]; row: (item: T) => ReactNode; open: boolean; first?: number; note?: ReactNode; testId: string;
}) {
  const { t } = useI18n();
  const id = useId();
  // What the person chose; until then, how the group starts.
  const [chosen, setChosen] = useState<boolean | null>(null);
  const [more, setMore] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  const focusAt = useRef<number | null>(null);
  const open = chosen ?? startsOpen;
  const shown = rows.slice(0, first + more);
  const left = rows.length - shown.length;
  const Chevron = open ? ChevronDown : ChevronRight;

  // The keyboard goes on from the first row that was added.
  useEffect(() => {
    if (focusAt.current === null) return;
    (list.current?.children[focusAt.current] as HTMLElement | undefined)?.focus();
    focusAt.current = null;
  }, [more]);

  return (
    <div className="border-b border-line" data-testid={testId}>
      <h3>
        <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setChosen(!open)}
          className="flex min-h-11 w-full items-center gap-2 text-left text-[15px] font-semibold focus-visible:outline-2 focus-visible:outline-brand">
          <Chevron className="size-4 shrink-0 text-muted" aria-hidden="true" />
          <span>{title}</span>{" "}
          <span className="font-semibold tabular-nums text-muted" data-testid="group-count">{rows.length}</span>{" "}
          {note}
        </button>
      </h3>
      <div id={id} hidden={!open}>
        <ul ref={list} className="divide-y divide-line-soft border-t border-line-soft">
          {shown.map(row)}
        </ul>
        {left > 0 && (
          <button type="button" onClick={() => { focusAt.current = shown.length; setMore((n) => n + MORE_ROWS); }} data-testid="group-more"
            className="min-h-11 text-sm font-semibold text-brand hover:underline focus-visible:outline-2 focus-visible:outline-brand">
            {t("backlog.more", { n: left })}
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * One line of a calm list: who, what, when and one action. On a phone it takes two: who and when, then the rest and the action.
 */
export function CalmRow({ code, name, alert, detail, when, action, testId }: {
  /** The ticket number, before the name. */
  code?: string; name: ReactNode; alert?: ReactNode; detail: string; when: string | null; action?: ReactNode; testId: string;
}) {
  return (
    <li tabIndex={-1} data-testid={testId}
      className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-0.5 py-2 text-[15px] focus:outline-2 focus:outline-brand sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_minmax(9.5rem,auto)_7rem]">
      <span className="flex min-w-0 items-baseline gap-3">
        {code && <span className="shrink-0 font-bold tabular-nums sm:min-w-14" data-testid="row-code">{code}</span>}
        <span className="min-w-0 truncate font-semibold" data-testid="row-name">{name}</span>
      </span>
      <span className="text-right text-sm whitespace-nowrap tabular-nums sm:order-2 sm:text-left" data-testid="row-when">{when}</span>
      <span className="flex min-w-0 items-baseline gap-2 text-sm text-muted sm:order-1">
        {alert}
        <span className="min-w-0 truncate" title={detail || undefined} data-testid="row-detail">{detail}</span>
      </span>
      <span className="flex min-h-9 items-center justify-end sm:order-3">{action}</span>
    </li>
  );
}
