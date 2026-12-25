import { Search as SearchIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, type InputHTMLAttributes, type KeyboardEvent, type ReactNode } from "react";

/**
 * UAT-52 (docs/feature-specs/uat-batch4-search-checkin.md): every search in the app is this one field. Results come
 * while typing; there is no Search button. Nothing is picked by itself: a click, or the arrows then Enter. Enter with
 * nothing highlighted searches at once. On a slow connection an older answer never replaces a newer one.
 */

export interface SearchOption {
  key: string;
  content: ReactNode;
  onPick: () => void;
  testId?: string;
  /** Read by a screen reader instead of the visible content. */
  label?: string;
  /** Shown but not choosable (a lab test without a price); `title` says why. */
  disabled?: boolean; title?: string;
}

/** The search field: full width, icon inside, no button. With `options`, a list the arrows move through. */
export function SearchField({ label, hint, hideLabel = false, options, onEnter, status, listLabel, listTestId, className = "",
  floating = false, inputClassName, autoFocus = false, ...props }: {
  label: string; hint?: ReactNode; hideLabel?: boolean;
  /** The results drop down over the page (the top bar's search) instead of pushing it down. */
  floating?: boolean;
  inputClassName?: string;
  /** The results under the field, in order. Omit when the field filters a list shown elsewhere on the page. */
  options?: SearchOption[];
  /** Enter with nothing highlighted. */
  onEnter?: () => void;
  /** Shown under the field, above the results: "No match", "Searching…". */
  status?: ReactNode;
  listLabel?: string; listTestId?: string;
} & Omit<InputHTMLAttributes<HTMLInputElement>, "type">) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  // UAT-10: the cursor starts in the field, also in a dialog that takes the focus when it opens.
  useEffect(() => {
    if (!autoFocus) return;
    const frame = requestAnimationFrame(() => input.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [autoFocus]);
  const [active, setActive] = useState(-1);
  const keys = options?.map((o) => o.key).join("|") ?? "";
  const [seen, setSeen] = useState(keys);
  if (seen !== keys) {
    // New results: nothing highlighted, so Enter never picks a row the person has not seen.
    setSeen(keys);
    setActive(-1);
  }
  const list = options && options.length > 0;

  function keyDown(e: KeyboardEvent<HTMLInputElement>) {
    props.onKeyDown?.(e);
    if (e.defaultPrevented) return;
    const n = options?.length ?? 0;
    const usable = options?.some((o) => !o.disabled) ?? false;
    // The arrows skip rows that cannot be chosen.
    const step = (from: number, by: 1 | -1) => {
      let i = from;
      do i = (i + by + n) % n; while (options![i]!.disabled);
      return i;
    };
    if (e.key === "ArrowDown" && usable) {
      e.preventDefault();
      setActive((a) => step(a < 0 ? n - 1 : a, 1));
    } else if (e.key === "ArrowUp" && usable) {
      e.preventDefault();
      setActive((a) => step(a < 0 ? 0 : a, -1));
    } else if (e.key === "Enter") {
      // Never submits a surrounding form.
      e.preventDefault();
      if (active >= 0 && options?.[active]) options[active]!.onPick();
      else onEnter?.();
    }
  }

  return (
    <div className={`flex flex-col gap-1.5 ${className}`}>
      <label htmlFor={id} className={hideLabel ? "sr-only" : "text-sm font-semibold text-ink"}>{label}</label>
      <div className="relative">
        <SearchIcon aria-hidden className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted" />
        <input ref={input} id={id} type="search" autoComplete="off" spellCheck={false} enterKeyHint="search"
          aria-describedby={hint ? `${id}-help` : undefined}
          {...(options ? { role: "combobox", "aria-expanded": Boolean(list), "aria-controls": `${id}-list`, "aria-autocomplete": "list" as const,
            "aria-activedescendant": active >= 0 ? `${id}-o${active}` : undefined } : {})}
          className={inputClassName ?? "min-h-11 w-full rounded-[10px] border-2 border-line-strong bg-surface pr-4 pl-10 text-[15px] text-ink focus:border-ink focus:outline-2 focus:outline-offset-1 focus:outline-brand"}
          {...props} onKeyDown={keyDown} />
        {floating && (status || list) && (
          <div className="absolute inset-x-0 top-full z-40 mt-1 flex flex-col gap-1 rounded-lg border border-line bg-surface p-1 shadow-lg">
            {status && <div aria-live="polite" className="px-2 py-1">{status}</div>}
            {results()}
          </div>
        )}
      </div>
      {hint && <p id={`${id}-help`} className="text-[13px] text-muted">{hint}</p>}
      {!floating && status && <div aria-live="polite">{status}</div>}
      {!floating && results()}
    </div>
  );

  function results() {
    return options && (
        <ul id={`${id}-list`} role="listbox" aria-label={listLabel} data-testid={listTestId}
          className={list ? "flex flex-col overflow-hidden rounded-lg border border-line" : "hidden"}>
          {options.map((o, i) => (
            <li key={o.key} id={`${id}-o${i}`} role="option" aria-selected={i === active} aria-label={o.label}
              aria-disabled={o.disabled || undefined} title={o.title}
              data-testid={o.testId} onMouseDown={(e) => e.preventDefault()} onClick={o.disabled ? undefined : o.onPick}
              onMouseEnter={() => { if (!o.disabled) setActive(i); }}
              className={`flex min-h-16 w-full items-center border-t border-line-soft px-3 py-2 first:border-t-0 ${
                o.disabled ? "cursor-not-allowed opacity-60" : i === active ? "cursor-pointer bg-brand-soft" : "cursor-pointer hover:bg-canvas"}`}>
              {o.content}
            </li>
          ))}
        </ul>
    );
  }
}

/** "No match" under a search, in the same words everywhere. */
export function NoMatch({ children, testId = "no-match" }: { children: ReactNode; testId?: string }) {
  return <p className="text-muted" role="status" data-testid={testId}>{children}</p>;
}
