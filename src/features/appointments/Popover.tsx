import { useState, type ReactNode, type RefObject } from "react";
import { addDays } from "./api";

export function PopoverPanel({ panel, label, className = "", children }: {
  panel: RefObject<HTMLDivElement | null>; label: string; className?: string; children: ReactNode;
}) {
  return (
    <div ref={panel} role="dialog" aria-label={label}
      className={`absolute z-30 mt-2 rounded-card border border-line bg-surface p-3 shadow-lg ${className}`}>
      {children}
    </div>
  );
}

/** A month of days to choose from (Monday first), for the date title. */
export function MonthPicker({ value, today, locale, onPick, prevLabel, nextLabel }: {
  value: string; today: string; locale: string; onPick: (date: string) => void; prevLabel: string; nextLabel: string;
}) {
  const [month, setMonth] = useState(value.slice(0, 7));
  const fmt = locale === "fr" ? "fr-CM" : "en-GB";
  const first = `${month}-01`;
  const weekday = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7;
  const start = addDays(first, -weekday);
  const days = Array.from({ length: 42 }, (_, i) => addDays(start, i));
  const shift = (n: number) => {
    const d = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + n, 1));
    setMonth(d.toISOString().slice(0, 7));
  };
  const title = new Intl.DateTimeFormat(fmt, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${first}T00:00:00Z`));
  const long = new Intl.DateTimeFormat(fmt, { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const short = new Intl.DateTimeFormat(fmt, { weekday: "narrow", timeZone: "UTC" });
  const nav = "flex size-9 items-center justify-center rounded-full text-lg text-muted hover:bg-line-soft hover:text-ink";
  return (
    <div className="flex w-72 flex-col gap-2" data-testid="date-popover">
      <div className="flex items-center justify-between">
        <button type="button" className={nav} onClick={() => shift(-1)} aria-label={prevLabel}>‹</button>
        <span className="font-semibold first-letter:uppercase">{title}</span>
        <button type="button" className={nav} onClick={() => shift(1)} aria-label={nextLabel}>›</button>
      </div>
      <div className="grid grid-cols-7 text-center text-[12px] text-muted" aria-hidden="true">
        {days.slice(0, 7).map((d) => <span key={d} className="uppercase">{short.format(new Date(`${d}T00:00:00Z`))}</span>)}
      </div>
      <div className="grid grid-cols-7 gap-0.5">
        {days.map((d) => {
          const chosen = d === value;
          return (
            <button key={d} type="button" onClick={() => onPick(d)} aria-label={long.format(new Date(`${d}T00:00:00Z`))}
              aria-current={chosen ? "date" : undefined}
              className={`flex size-9 items-center justify-center justify-self-center rounded-full text-[14px] tabular-nums ${chosen
                ? "bg-brand font-semibold text-white" : d === today ? "font-semibold text-brand-hover hover:bg-line-soft"
                : d.slice(0, 7) === month ? "hover:bg-line-soft" : "text-muted hover:bg-line-soft"}`}>
              {Number(d.slice(8))}
            </button>
          );
        })}
      </div>
    </div>
  );
}
