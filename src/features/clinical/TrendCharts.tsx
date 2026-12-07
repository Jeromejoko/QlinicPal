import { useId, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import type { ChronicTargets, VitalSigns } from "./api";

/** One measure line. Colours come from the chart tokens, in fixed order. */
interface Series { key: "systolic" | "diastolic" | "glucose" | "weight"; label: TranslationKey; color: string; target: number | null }
interface Chart { key: string; title: TranslationKey; unit: TranslationKey; decimals: number; series: Series[] }

const W = 320;
const H = 168;
const PAD = { top: 14, right: 36, bottom: 22, left: 34 };

/** 05.15 (closes TD-075): blood pressure, blood sugar and weight over time, targets as a dashed line. */
export function TrendCharts({ vitals, targets }: { vitals: VitalSigns[]; targets: ChronicTargets }) {
  const { t } = useI18n();
  const [asTable, setAsTable] = useState(false);
  const readings = vitals.filter((v) => !v.struckAt).slice().reverse(); // oldest first
  const charts: Chart[] = [
    { key: "bp", title: "trends.bp", unit: "vitals.unit.mmhg", decimals: 0, series: [
      { key: "systolic", label: "trends.systolic", color: "var(--color-chart-1)", target: targets.systolicMax },
      { key: "diastolic", label: "trends.diastolic", color: "var(--color-chart-2)", target: targets.diastolicMax }] },
    { key: "glucose", title: "trends.glucose", unit: "vitals.unit.mmol", decimals: 1, series: [
      { key: "glucose", label: "trends.glucose", color: "var(--color-chart-1)", target: targets.glucoseMax }] },
    { key: "weight", title: "trends.weight", unit: "vitals.unit.kg", decimals: 1, series: [
      { key: "weight", label: "trends.weight", color: "var(--color-chart-1)", target: null }] },
  ];
  const shown = charts.map((c) => ({ ...c, rows: readings.filter((r) => c.series.some((s) => r[s.key] !== null)) }))
    .filter((c) => c.rows.length > 0);

  return (
    <section aria-labelledby="trends-title" className="flex flex-col gap-3" data-testid="trends">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="trends-title" className="font-bold">{t("trends.title")}</h3>
        {shown.length > 0 && (
          <button type="button" className="inline-flex min-h-11 items-center text-sm font-semibold text-brand-hover underline" onClick={() => setAsTable(!asTable)}>
            {t(asTable ? "trends.showCharts" : "trends.showTable")}
          </button>
        )}
      </div>
      {shown.length === 0 && <p className="text-muted">{t("trends.none")}</p>}
      <div className="grid gap-4 sm:grid-cols-2">
        {shown.map((c) => asTable ? <TrendTable key={c.key} chart={c} rows={c.rows} /> : <TrendChart key={c.key} chart={c} rows={c.rows} />)}
      </div>
    </section>
  );
}

function useFormat() {
  const { locale } = useI18n();
  const fmt = locale === "fr" ? "fr-CM" : "en-GB";
  return {
    num: (n: number, d: number) => new Intl.NumberFormat(fmt, { minimumFractionDigits: d, maximumFractionDigits: d }).format(n),
    day: (iso: string) => new Intl.DateTimeFormat(fmt, { day: "numeric", month: "short" }).format(new Date(iso)),
    date: (iso: string) => new Intl.DateTimeFormat(fmt, { dateStyle: "medium" }).format(new Date(iso)),
  };
}

/** Round the value range out to steps the eye reads easily. */
function niceDomain(values: number[]): { min: number; max: number; ticks: number[]; decimals: number } {
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  if (hi - lo < 1e-9) { lo -= 1; hi += 1; }
  const raw = (hi - lo) / 3;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  const min = Math.floor(lo / step) * step;
  const max = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let v = min; v <= max + step / 2; v += step) ticks.push(Number(v.toFixed(6)));
  return { min, max, ticks, decimals: step < 1 ? 1 : 0 };
}

function TrendChart({ chart, rows }: { chart: Chart; rows: VitalSigns[] }) {
  const { t } = useI18n();
  const f = useFormat();
  const titleId = useId();
  const [active, setActive] = useState<number | null>(null);
  const times = rows.map((r) => new Date(r.recordedAt).getTime());
  const t0 = times[0]!;
  const t1 = times[times.length - 1]!;
  const values = rows.flatMap((r) => chart.series.map((s) => r[s.key])).filter((v): v is number => v !== null);
  const targets = chart.series.map((s) => s.target).filter((v): v is number => v !== null);
  const domain = niceDomain([...values, ...targets]);
  const x = (i: number) => rows.length === 1 ? (PAD.left + W - PAD.right) / 2
    : PAD.left + ((times[i]! - t0) / (t1 - t0 || 1)) * (W - PAD.left - PAD.right);
  const y = (v: number) => PAD.top + (1 - (v - domain.min) / (domain.max - domain.min)) * (H - PAD.top - PAD.bottom);
  const unit = t(chart.unit);

  function nearest(event: PointerEvent<SVGRectElement>) {
    const box = event.currentTarget.ownerSVGElement!.getBoundingClientRect();
    const px = ((event.clientX - box.left) / box.width) * W;
    let best = 0;
    rows.forEach((_, i) => { if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i; });
    setActive(best);
  }
  function keys(event: KeyboardEvent<SVGSVGElement>) {
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      const step = event.key === "ArrowRight" ? 1 : -1;
      setActive((a) => Math.min(rows.length - 1, Math.max(0, (a ?? (step > 0 ? -1 : rows.length)) + step)));
    }
  }

  const last = rows.length - 1;
  const tip = active === null ? null : rows[active]!;
  return (
    <figure className="relative m-0 flex flex-col gap-1" data-testid={`trend-${chart.key}`}>
      <figcaption id={titleId} className="text-sm font-semibold">{t(chart.title)} <span className="font-normal text-muted">({unit})</span></figcaption>
      {chart.series.length > 1 && (
        <ul className="flex flex-wrap gap-3 text-[13px] text-muted" aria-hidden="true">
          {chart.series.map((s) => (
            <li key={s.key} className="flex items-center gap-1.5">
              <svg width="14" height="4"><line x1="0" y1="2" x2="14" y2="2" stroke={s.color} strokeWidth="2" strokeLinecap="round" /></svg>
              {t(s.label)}
            </li>
          ))}
        </ul>
      )}
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full overflow-visible" role="img" aria-labelledby={titleId} tabIndex={0}
        onKeyDown={keys} onBlur={() => setActive(null)}>
        {domain.ticks.map((v) => (
          <g key={v}>
            <line x1={PAD.left} x2={W - PAD.right} y1={y(v)} y2={y(v)} stroke="var(--color-line)" strokeWidth="1" />
            <text x={PAD.left - 6} y={y(v)} dy="0.32em" textAnchor="end" fontSize="10" fill="var(--color-muted)">{f.num(v, domain.decimals)}</text>
          </g>
        ))}
        <text x={x(0)} y={H - 6} textAnchor={rows.length === 1 ? "middle" : "start"} fontSize="10" fill="var(--color-muted)">{f.day(rows[0]!.recordedAt)}</text>
        {rows.length > 1 && <text x={x(last)} y={H - 6} textAnchor="end" fontSize="10" fill="var(--color-muted)">{f.day(rows[last]!.recordedAt)}</text>}
        {chart.series.filter((s) => s.target !== null).map((s) => (
          <g key={`target-${s.key}`} data-testid={`target-${s.key}`}>
            <line x1={PAD.left} x2={W - PAD.right} y1={y(s.target!)} y2={y(s.target!)} stroke="var(--color-muted)" strokeWidth="1.5"
              strokeDasharray="5 4" />
            <text x={PAD.left + 4} y={y(s.target!)} dy={s.key === "diastolic" ? "1.1em" : "-0.4em"} fontSize="10" fill="var(--color-muted)"
              stroke="var(--color-surface)" strokeWidth="3" paintOrder="stroke">
              {t("trends.targetShort", { value: f.num(s.target!, chart.decimals) })}
            </text>
          </g>
        ))}
        {active !== null && (
          <line x1={x(active)} x2={x(active)} y1={PAD.top} y2={H - PAD.bottom} stroke="var(--color-line-strong)" strokeWidth="1" />
        )}
        {chart.series.map((s) => {
          const points = rows.map((r, i) => [i, r[s.key]] as const).filter((p): p is readonly [number, number] => p[1] !== null);
          return (
            <g key={s.key}>
              {points.length > 1 && (
                <polyline points={points.map(([i, v]) => `${x(i)},${y(v)}`).join(" ")} fill="none" stroke={s.color} strokeWidth="2"
                  strokeLinejoin="round" strokeLinecap="round" />
              )}
              {points.map(([i, v]) => (
                <circle key={i} cx={x(i)} cy={y(v)} r={i === active ? 5 : 4} fill={s.color} stroke="var(--color-surface)" strokeWidth="2" />
              ))}
            </g>
          );
        })}
        {/* The value at the end of each line, in text ink. */}
        {chart.series.map((s) => {
          const v = rows[last]![s.key];
          return v === null ? null : (
            <text key={`end-${s.key}`} x={x(last) + 7} y={y(v)} dy={s.key === "diastolic" ? "0.9em" : "-0.4em"} fontSize="11"
              fontWeight="600" fill="var(--color-ink)">{f.num(v, chart.decimals)}</text>
          );
        })}
        <rect x={PAD.left - 8} y={0} width={W - PAD.left - PAD.right + 16} height={H} fill="transparent"
          onPointerMove={nearest} onPointerLeave={() => setActive(null)} />
      </svg>
      {tip && (
        <div role="status" className="pointer-events-none absolute z-10 rounded-lg border border-line bg-surface px-3 py-2 text-[13px] shadow-sm"
          style={{ left: `${(Math.min(x(active!), W - 120) / W) * 100}%`, top: "2.5rem" }}>
          <div className="text-muted">{f.date(tip.recordedAt)}</div>
          {chart.series.map((s) => tip[s.key] === null ? null : (
            <div key={s.key} className="flex items-center gap-1.5">
              <svg width="10" height="4" aria-hidden="true"><line x1="0" y1="2" x2="10" y2="2" stroke={s.color} strokeWidth="2" /></svg>
              <strong>{f.num(tip[s.key]!, chart.decimals)}</strong>
              <span className="text-muted">{t(s.label)}</span>
            </div>
          ))}
        </div>
      )}
    </figure>
  );
}

function TrendTable({ chart, rows }: { chart: Chart; rows: VitalSigns[] }) {
  const { t } = useI18n();
  const f = useFormat();
  return (
    <div className="min-w-0 overflow-x-auto">
    <table className="text-sm" data-testid={`trend-table-${chart.key}`}>
      <caption className="text-left font-semibold">{t(chart.title)} ({t(chart.unit)})</caption>
      <thead>
        <tr className="text-left text-muted">
          <th className="py-1 font-medium">{t("trends.date")}</th>
          {chart.series.map((s) => <th key={s.key} className="py-1 text-right font-medium">{t(s.label)}</th>)}
        </tr>
      </thead>
      <tbody>
        {rows.slice().reverse().map((r) => (
          <tr key={r.id} className="border-t border-line-soft">
            <td className="py-1">{f.date(r.recordedAt)}</td>
            {chart.series.map((s) => <td key={s.key} className="py-1 text-right tabular-nums">{r[s.key] === null ? "—" : f.num(r[s.key]!, chart.decimals)}</td>)}
          </tr>
        ))}
      </tbody>
    </table>
    </div>
  );
}
