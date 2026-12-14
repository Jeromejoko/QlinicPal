import { useEffect, useId, useRef, useState } from "react";

/**
 * Backlog task 21: the one chart of each report. Two kinds, both thin and quiet:
 *  - ColumnChart: per day or month (one or two series, side by side), with a hover / focus tooltip;
 *  - BarList: amounts by a category, as labelled horizontal bars (readable on a phone).
 * The exact figures are always in the report's table, so the chart never has to carry them alone.
 */
const COLORS = ["var(--color-chart-1)", "var(--color-chart-2)"];

export interface ColumnSeries { name: string; values: number[] }

function niceMax(max: number): number {
  if (max <= 0) return 1;
  const step = 10 ** Math.floor(Math.log10(max));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * step >= max) return m * step;
  return 10 * step;
}

export function ColumnChart({ title, labels, series, format, axisFormat = format, testId }: {
  title: string; labels: string[]; series: ColumnSeries[]; format: (v: number) => string;
  /** Shorter numbers for the axis (e.g. 150 k), when the full ones are long. */
  axisFormat?: (v: number) => string; testId: string;
}) {
  const id = useId();
  const [active, setActive] = useState<number | null>(null);
  // Drawn at its real width, so the text stays at its size on a phone (a scaled-down picture would shrink it).
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(640);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(([e]) => { if (e && e.contentRect.width > 0) setW(Math.round(e.contentRect.width)); });
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const H = 200;
  const pad = { top: 8, right: 8, bottom: 24, left: 44 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;
  const max = niceMax(Math.max(0, ...series.flatMap((s) => s.values)));
  const slot = labels.length ? plotW / labels.length : plotW;
  const gap = Math.max(1, Math.min(6, slot * 0.25));
  // Thin bars: at most 28 px each, centred in their slot when there are only a few periods.
  const barW = Math.min(28, Math.max(1.5, (slot - gap) / series.length - (series.length > 1 ? 2 : 0)));
  const groupW = barW * series.length + (series.length - 1) * 2;
  const every = Math.max(1, Math.ceil(labels.length / Math.max(2, Math.floor(plotW / 90))));
  const y = (v: number) => pad.top + plotH - (v / max) * plotH;
  const ticks = [0, max / 2, max];
  const total = series.map((s) => s.values.reduce((a, v) => a + v, 0));

  return (
    <figure className="flex flex-col gap-2 break-inside-avoid rounded-card border-2 border-ink bg-surface p-4" data-testid={testId}>
      <figcaption id={id} className="text-[15px] font-bold">{title}</figcaption>
      {series.length > 1 && (
        <ul className="flex flex-wrap gap-4 text-[13px] text-muted">
          {series.map((s, i) => (
            <li key={s.name} className="flex items-center gap-1.5">
              <span aria-hidden className="inline-block size-2.5 rounded-sm" style={{ background: COLORS[i] }} />{s.name}
            </li>
          ))}
        </ul>
      )}
      <div className="relative" ref={box}>
        <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} className="block max-w-full" role="img" aria-labelledby={id}
          aria-describedby={`${id}-sum`} onMouseLeave={() => setActive(null)}>
          {ticks.map((v) => (
            <g key={v}>
              <line x1={pad.left} x2={W - pad.right} y1={y(v)} y2={y(v)} stroke="var(--color-line-soft)" />
              <text x={pad.left - 6} y={y(v) + 4} textAnchor="end" fontSize="11" fill="var(--color-muted)">{axisFormat(v)}</text>
            </g>
          ))}
          {labels.map((label, i) => (
            <g key={label}>
              {active === i && <rect x={pad.left + i * slot} y={pad.top} width={slot} height={plotH} fill="var(--color-brand-soft)" />}
              {series.map((s, k) => {
                const v = s.values[i] ?? 0;
                const h = Math.max(0, pad.top + plotH - y(v));
                const x = pad.left + i * slot + (slot - groupW) / 2 + k * (barW + 2);
                return h > 0 ? (
                  <rect key={s.name} x={x} y={y(v)} width={barW} height={h} rx={Math.min(2, barW / 2)} fill={COLORS[k]} />
                ) : null;
              })}
              {i % every === 0 && (
                <text x={pad.left + i * slot + slot / 2} y={H - 6} textAnchor="middle" fontSize="11" fill="var(--color-muted)">{label}</text>
              )}
              {/* A target wider than the bars, for the pointer. */}
              <rect x={pad.left + i * slot} y={pad.top} width={slot} height={plotH} fill="transparent"
                onMouseEnter={() => setActive(i)} />
            </g>
          ))}
          <line x1={pad.left} x2={W - pad.right} y1={pad.top + plotH} y2={pad.top + plotH} stroke="var(--color-line)" />
        </svg>
        {active !== null && (
          <div role="status" className="pointer-events-none absolute top-0 right-0 rounded-lg border border-line bg-surface px-3 py-2 text-[13px] shadow-sm">
            <p className="font-semibold">{labels[active]}</p>
            {series.map((s, i) => (
              <p key={s.name} className="flex items-center gap-1.5">
                <span aria-hidden className="inline-block size-2 rounded-sm" style={{ background: COLORS[i] }} />
                {s.name}: <span className="font-semibold">{format(s.values[active] ?? 0)}</span>
              </p>
            ))}
          </div>
        )}
      </div>
      <p id={`${id}-sum`} className="sr-only">{series.map((s, i) => `${s.name}: ${format(total[i] ?? 0)}`).join(" · ")}</p>
    </figure>
  );
}

/** Amounts by a category, largest first: the label, a bar and the figure. At most `limit` rows. */
export function BarList({ title, rows, format, testId, limit = 8 }: {
  title: string; rows: { label: string; value: number }[]; format: (v: number) => string; testId: string; limit?: number;
}) {
  const shown = [...rows].sort((a, b) => b.value - a.value).slice(0, limit);
  const max = Math.max(1, ...shown.map((r) => r.value));
  return (
    <figure className="flex flex-col gap-2 break-inside-avoid rounded-card border-2 border-ink bg-surface p-4" data-testid={testId}>
      <figcaption className="text-[15px] font-bold">{title}</figcaption>
      <ul className="flex flex-col gap-2">
        {shown.map((r) => (
          <li key={r.label} className="grid grid-cols-[minmax(0,10rem)_1fr_auto] items-center gap-3 text-sm">
            <span className="truncate" title={r.label}>{r.label}</span>
            <span aria-hidden className="h-2.5 rounded-r-full bg-[var(--color-chart-1)]" style={{ width: `${Math.max(2, (r.value / max) * 100)}%` }} />
            <span className="text-right font-semibold whitespace-nowrap">{format(r.value)}</span>
          </li>
        ))}
      </ul>
    </figure>
  );
}
