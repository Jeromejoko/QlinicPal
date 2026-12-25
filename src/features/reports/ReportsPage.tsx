import { PageHeader } from "@/components/ui/PageHeader";
import { useEffect, useState, type ReactNode } from "react";
import { Link, Navigate, useSearchParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { SelectField, TextField } from "@/components/ui/Field";
import { useMoney } from "@/features/billing/format";
import { canManageGovReports } from "@/features/dhis2/access";
import { AGE_BANDS, canUseSegments, segmentLink, type SegmentFilter } from "@/features/patients/segments-api";
import { PAYABLE_BUCKETS, RECEIVABLE_BUCKETS, type Payables, type Receivables } from "@/features/finance/payables-api";
import { useDay, useQuantity } from "@/features/stock/helpers";
import { loadSites, type Site } from "@/features/visits/api";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import {
  allowedReports, groupOf, REPORT_GROUPS, setLapsedAfterMonths, type Consultations, type Expenses, type Inventory, type Laboratory,
  type Money, type Patients, type ReportGroup, type ReportKind, type Revenue, type Volume,
} from "./api";
import { BarList, ColumnChart } from "./Charts";
import { download, recordExport, reportSheets } from "./exports";
import { load, type Data, type loadStockAlerts } from "./load";
import { periodProblem, PRESETS, presetRange, previousRange } from "./period";
import { buildXlsx, XLSX_TYPE } from "./xlsx";

/** 09.06-09.13: reports for a period and a site; each person sees only the reports about their work. */
export function ReportsPage() {
  const { t, locale } = useI18n();
  const { clinic } = useClinic();
  const day = useDay();
  const periodLabel = usePeriodLabel();
  const [exporting, setExporting] = useState(false);
  const organizationId = clinic?.organizationId;
  const allowed = allowedReports(clinic?.permissions);
  const [params, setParams] = useSearchParams();
  const month = presetRange("thisMonth");
  const asked = params.get("report") as ReportKind | null;
  const kind = asked && allowed.includes(asked) ? asked : allowed[0];
  const from = params.get("from") ?? month.from;
  const to = params.get("to") ?? month.to;
  const siteId = params.get("site") ?? "";
  const problem = periodProblem(from, to);
  // Only the first quick period that matches is shown as chosen (early in a month, two can match).
  const activePreset = PRESETS.find((p) => { const r = presetRange(p); return r.from === from && r.to === to; });
  const opsReady = useI18nArea("ops");
  const prevRange = kind === "outstanding" ? null : previousRange(from, to);
  const [sites, setSites] = useState<Site[]>([]);
  const [data, setData] = useState<Data | null>(null);
  const [prev, setPrev] = useState<Data | null>(null);
  const [version, setVersion] = useState(0);
  const [error, setError] = useState<TranslationKey | null>(null);

  const set = (changes: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) if (v) next.set(k, v); else next.delete(k);
    setParams(next, { replace: true });
  };

  useEffect(() => {
    if (organizationId) loadSites(organizationId).then(setSites, () => setSites([]));
  }, [organizationId]);

  useEffect(() => {
    if (!organizationId || !kind || problem) return;
    let live = true;
    const facilityId = siteId || null;
    // The period just before (same length) gives each figure its change; if it fails, only the change is hidden.
    const before = kind === "outstanding" ? null : previousRange(from, to);
    Promise.all([load(kind, { organizationId, facilityId, from, to }),
      before ? load(kind, { organizationId, facilityId, ...before }).catch(() => null) : Promise.resolve(null)])
      .then(([d, p]) => { if (live) { setData(d); setPrev(p); setError(null); } },
        (caught: unknown) => { if (live) { setData(null); setPrev(null); setError(errorMessageKey(caught)); } });
    return () => { live = false; };
  }, [organizationId, kind, siteId, from, to, problem, version]);

  if (clinic && allowed.length === 0) return <Navigate to="/today" replace />;
  if (!opsReady) return null;
  const shown = data && data.kind === kind ? data : null;
  const before = prev && prev.kind === kind ? prev : null;
  const group = kind ? groupOf(kind) : "patients";
  const groups = (Object.keys(REPORT_GROUPS) as ReportGroup[]).filter((g) => REPORT_GROUPS[g].some((k) => allowed.includes(k)));
  const inGroup = REPORT_GROUPS[group].filter((k) => allowed.includes(k));
  const canExport = clinic?.permissions.has("data.export") ?? false;
  const siteName = sites.find((s) => s.id === siteId)?.name ?? t("dash.allSites");
  const periodText = kind === "outstanding" ? t("reports.asOfToday") : t("reports.fromTo", { from: day(from), to: day(to) });

  async function exportAs(format: "xlsx" | "pdf") {
    if (!shown || !organizationId || !clinic) return;
    setExporting(true);
    setError(null);
    try {
      const book = reportSheets(shown, { t, clinicName: clinic.name, siteName, periodText,
        exportedAt: new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "medium", timeStyle: "short" }).format(new Date()),
        periodLabel });
      const outstanding = shown.kind === "outstanding";
      await recordExport({ organizationId, facilityId: siteId || null, report: shown.kind, from: outstanding ? null : from,
        to: outstanding ? null : to, format, rows: book.rows });
      if (format === "pdf") window.print();
      else download(`qlinicpal-${shown.kind}-${outstanding ? presetRange("today").from : `${from}-${to}`}.xlsx`,
        buildXlsx(book.sheets), XLSX_TYPE);
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      {/* On paper: who, what and when, instead of the menu and the filters. */}
      <div className="hidden print:block" data-testid="print-header">
        <p className="text-xl font-bold">{clinic?.name}</p>
        <p className="text-lg font-semibold">{kind && t(`reports.kind.${kind}` as TranslationKey)}</p>
        <p>{periodText} · {siteName}</p>
        <p className="text-sm text-muted">{t("reports.printedAt", { when: new Date().toLocaleString(locale === "fr" ? "fr-CM" : "en-GB") })}</p>
      </div>
      {/* UAT-38: no main button here; the export is on the title's line, the intro under it. */}
      <PageHeader className="print:hidden" title={t("nav.reports")}
        action={canExport ? (
          <div className="flex gap-2" role="group" aria-label={t("reports.export")}>
            <Button size="sm" variant="secondary" disabled={!shown || exporting} onClick={() => void exportAs("xlsx")}>{t("reports.excel")}</Button>
            <Button size="sm" variant="secondary" disabled={!shown || exporting} onClick={() => void exportAs("pdf")}>{t("reports.pdf")}</Button>
          </div>
        ) : null}>
        <p className="w-full text-muted">{t("reports.intro")}</p>
        {/* 11.12: the Ministry's monthly reports (owner and clinic admin). */}
        {canManageGovReports(clinic?.permissions) && (
          <Link to="/reports/government" className="text-brand-hover underline" data-testid="gov-reports-link">{t("gov.reportsLink")}</Link>
        )}
      </PageHeader>
      {groups.length > 1 && (
        <nav className="flex gap-1 overflow-x-auto border-b border-line print:hidden" aria-label={t("rg.groups")}>
          {groups.map((g) => (
            <button key={g} type="button" aria-current={g === group ? "page" : undefined}
              onClick={() => set({ report: REPORT_GROUPS[g].find((k) => allowed.includes(k)) ?? "" })}
              className={`-mb-px min-h-11 border-b-2 px-3 text-[15px] font-semibold whitespace-nowrap ${g === group ? "border-brand text-brand" : "border-transparent text-muted hover:text-ink"}`}>
              {t(`rg.group.${g}`)}
            </button>
          ))}
        </nav>
      )}
      {inGroup.length > 1 && (
        <div className="flex flex-wrap gap-2 print:hidden" role="group" aria-label={t("reports.which")}>
          {inGroup.map((k) => (
            <Button key={k} size="sm" variant={k === kind ? "primary" : "secondary"} aria-pressed={k === kind}
              onClick={() => set({ report: k })}>{t(`reports.kind.${k}` as TranslationKey)}</Button>
          ))}
        </div>
      )}
      <section className="flex flex-col gap-3 rounded-card border-2 border-ink bg-surface p-4 print:hidden" aria-label={t("reports.period")}>
        {kind === "outstanding" ? <p className="text-sm text-muted">{t("reports.asOfToday")}</p> : (
          <>
            <div className="flex flex-wrap gap-2">
              {PRESETS.map((p) => {
                const r = presetRange(p);
                const on = p === activePreset;
                return <Button key={p} size="sm" variant={on ? "primary" : "secondary"} aria-pressed={on}
                  onClick={() => set(r)}>{t(`reports.preset.${p}`)}</Button>;
              })}
            </div>
            <div className="flex flex-wrap items-end gap-3">
              <div className="w-44"><TextField type="date" label={t("labRevenue.from")} value={from} onChange={(e) => set({ from: e.target.value })} /></div>
              <div className="w-44"><TextField type="date" label={t("labRevenue.to")} value={to} onChange={(e) => set({ to: e.target.value })} /></div>
              {sites.length > 1 && (
                <div className="w-60">
                  <SelectField label={t("checkin.site")} value={siteId} onChange={(e) => set({ site: e.target.value })}>
                    <option value="">{t("dash.allSites")}</option>
                    {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </SelectField>
                </div>
              )}
            </div>
          </>
        )}
        {kind === "outstanding" && sites.length > 1 && (
          <div className="w-60">
            <SelectField label={t("checkin.site")} value={siteId} onChange={(e) => set({ site: e.target.value })}>
              <option value="">{t("dash.allSites")}</option>
              {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </SelectField>
          </div>
        )}
      </section>
      {problem && kind !== "outstanding" && <Alert>{t(problem)}</Alert>}
      {error && <Alert>{t(error)}</Alert>}
      {shown && prevRange && <p className="-mb-2 text-sm text-muted print:hidden">{t("rg.prevPeriod", { from: day(prevRange.from), to: day(prevRange.to) })}</p>}
      {shown?.kind === "patients" && <PatientsView data={shown.value} prev={before?.kind === "patients" ? before.value : null}
        period={{ from, to }} canView={canUseSegments(clinic?.permissions)}
        organizationId={organizationId} canSet={clinic?.permissions.has("clinic.settings.manage") ?? false}
        onChanged={() => setVersion((v) => v + 1)} />}
      {shown?.kind === "volume" && <VolumeView data={shown.value} prev={before?.kind === "volume" ? before.value : null} />}
      {shown?.kind === "money" && <MoneyView data={shown.value} prev={before?.kind === "money" ? before.value : null} />}
      {shown?.kind === "consultations" && <ConsultationsView data={shown.value} prev={before?.kind === "consultations" ? before.value : null} />}
      {shown?.kind === "laboratory" && <LaboratoryView data={shown.value} prev={before?.kind === "laboratory" ? before.value : null} />}
      {shown?.kind === "revenue" && <RevenueView data={shown.value} prev={before?.kind === "revenue" ? before.value : null} />}
      {shown?.kind === "expenses" && <ExpensesView data={shown.value} prev={before?.kind === "expenses" ? before.value : null} />}
      {shown?.kind === "outstanding" && <OutstandingView data={shown.value} />}
      {shown?.kind === "inventory" && <InventoryView data={shown.value} prev={before?.kind === "inventory" ? before.value : null} />}
    </div>
  );
}

const td = "px-4 py-2";
const num = "px-4 py-2 text-right whitespace-nowrap";

/** A tile: label, figure and, for a period with one before it, the two raw numbers that give the change. */
type TileItem = [label: string, value: string, now?: number | null, before?: number | null];
type StockAlerts = Awaited<ReturnType<typeof loadStockAlerts>>;

function Tiles({ items, testId }: { items: TileItem[]; testId: string }) {
  const { t } = useI18n();
  const change = (now: number, before: number) => {
    if (now === before) return t("rg.same");
    if (before === 0) return t("rg.noPrev");
    const pct = Math.round(((now - before) / Math.abs(before)) * 100);
    return t(now > before ? "rg.up" : "rg.down", { change: `${Math.abs(pct)} %` });
  };
  return (
    <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-testid={testId}>
      {items.map(([label, value, now, before]) => (
        <div key={label} className="rounded-card border-2 border-ink bg-surface p-4">
          <dt className="text-sm text-muted">{label}</dt>
          <dd className="text-xl font-semibold">{value}</dd>
          {now != null && before != null && <dd className="mt-1 text-[13px] text-muted" data-testid="tile-change">{change(now, before)}</dd>}
        </div>
      ))}
    </dl>
  );
}

/** Short axis numbers (150 k), for amounts. */
const compact = (locale: string) => (v: number) =>
  new Intl.NumberFormat(locale === "fr" ? "fr-FR" : "en-GB", { notation: "compact", maximumFractionDigits: 1 }).format(v);

function Table({ title, head, right = [], testId, empty, children }: {
  title: string; head: string[]; right?: number[]; testId: string; empty: boolean; children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <section className="flex flex-col gap-2 break-inside-avoid" aria-label={title}>
      <h2 className="text-lg font-bold">{title}</h2>
      {empty ? <p className="rounded-lg border border-dashed border-line p-4 text-muted">{t("reports.nothing")}</p> : (
        <div className="overflow-x-auto rounded-card border-2 border-ink bg-surface">
          <table className="w-full text-left text-[15px]" data-testid={testId}>
            <thead>
              <tr className="border-b border-line text-sm text-muted">
                {head.map((h, i) => <th key={h} className={`${td} font-semibold whitespace-nowrap ${right.includes(i) ? "text-right" : ""}`}>{h}</th>)}
              </tr>
            </thead>
            <tbody>{children}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Row({ cells, right = [] }: { cells: ReactNode[]; right?: number[] }) {
  return (
    <tr className="border-b border-line-soft">
      {cells.map((c, i) => i === 0
        ? <th key={i} scope="row" className={`${td} text-left font-semibold`}>{c}</th>
        : <td key={i} className={right.includes(i) ? num : td}>{c}</td>)}
    </tr>
  );
}

/** Counts by a key (visit type, sex, age band, outcome). */
function Breakdown({ title, rows, label, testId }: {
  title: string; rows: { key: string; visits: number }[]; label: (k: string) => string; testId: string;
}) {
  const { t } = useI18n();
  return (
    <Table title={title} head={[title, t("reports.visits")]} right={[1]} testId={testId} empty={rows.length === 0}>
      {rows.map((r) => <Row key={r.key} cells={[label(r.key), r.visits]} right={[1]} />)}
    </Table>
  );
}

const minutes = (t: ReturnType<typeof useI18n>["t"], m: number | null) => (m === null ? "—" : t("dash.minutes", { n: m }));

function usePeriodLabel() {
  const { locale } = useI18n();
  const day = useDay();
  return (period: string, grain: "day" | "month") => grain === "day" ? day(period)
    : new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { month: "long", year: "numeric", timeZone: "UTC" })
      .format(new Date(`${period}T00:00:00Z`));
}

function PatientsView({ data, prev, period, canView, organizationId, canSet, onChanged }: {
  data: Patients; prev: Patients | null; period: { from: string; to: string }; canView: boolean; organizationId: string | undefined;
  canSet: boolean; onChanged: () => void;
}) {
  // Backlog task 22: each count opens the matching patients (owner and clinic admin).
  const view = (f: SegmentFilter) => (canView ? segmentLink(f) : null);
  const seen = { visit: "seen" as const, ...period };
  const { t } = useI18n();
  const label = usePeriodLabel();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [problem, setProblem] = useState<TranslationKey | null>(null);
  const p = prev?.totals;
  const lapsedLabel = t("rg.lapsed", { months: data.lapsedAfterMonths });
  async function change(months: number) {
    if (!organizationId) return;
    setSaving(true); setSaved(false); setProblem(null);
    try { await setLapsedAfterMonths(organizationId, months, newIdempotencyKey()); setSaved(true); onChanged(); }
    catch (caught) { setProblem(errorMessageKey(caught)); }
    finally { setSaving(false); }
  }
  const choices = [3, 6, 9, 12, 18, 24];
  if (!choices.includes(data.lapsedAfterMonths)) choices.push(data.lapsedAfterMonths);
  return (
    <>
      <Tiles testId="patients-totals" items={[[t("rg.seen"), String(data.totals.seen), data.totals.seen, p?.seen],
        [t("rg.new"), String(data.totals.new), data.totals.new, p?.new],
        [t("rg.returning"), String(data.totals.returning), data.totals.returning, p?.returning],
        [lapsedLabel, String(data.totals.lapsed), data.totals.lapsed, p?.lapsed]]} />
      {canView && (
        <p className="flex flex-wrap gap-x-4 gap-y-1 text-[15px] print:hidden" data-testid="patients-view-links">
          <span className="text-muted">{t("seg.viewPatients")}:</span>
          {([["seen", t("rg.seen")], ["new", t("rg.new")], ["returning", t("rg.returning")], ["lapsed", lapsedLabel]] as const).map(([v, label]) => (
            <Link key={v} className="font-semibold text-brand-hover underline underline-offset-2"
              to={segmentLink(v === "lapsed" ? { visit: v } : { visit: v, ...period })}>{label}</Link>
          ))}
        </p>
      )}
      {canSet && (
        <div className="flex flex-wrap items-end gap-3 print:hidden">
          <div className="w-60">
            <SelectField label={t("rg.lapsedAfter")} value={String(data.lapsedAfterMonths)} disabled={saving}
              onChange={(e) => void change(Number(e.target.value))} data-testid="lapsed-months">
              {choices.sort((a, b) => a - b).map((m) => <option key={m} value={m}>{t("rg.months", { n: m })}</option>)}
            </SelectField>
          </div>
          {saved && <p role="status" className="pb-3 text-sm text-muted">{t("rg.lapsedSaved")}</p>}
        </div>
      )}
      {problem && <Alert>{t(problem)}</Alert>}
      <ColumnChart title={t("rg.chartPatients")} testId="patients-chart" format={(v) => String(v)}
        labels={data.rows.map((r) => label(r.period, data.grain))}
        series={[{ name: t("rg.new"), values: data.rows.map((r) => r.new) }, { name: t("rg.returning"), values: data.rows.map((r) => r.returning) }]} />
      <div className="grid gap-5 lg:grid-cols-3">
        <Counted title={t("reports.byAge")} testId="patients-age" rows={data.byAge.map((r) => {
          const band = AGE_BANDS[r.key];
          return { key: r.key, label: t(`reports.age.${r.key}` as TranslationKey), n: r.patients,
            to: band ? view({ ...seen, age_min: band[0], age_max: band[1] }) : null };
        })} />
        <Counted title={t("reports.bySex")} testId="patients-sex" rows={data.bySex.map((r) => ({ key: r.key,
          label: t(`patients.sex.${r.key}` as TranslationKey), n: r.patients, to: view({ ...seen, sex: r.key as SegmentFilter["sex"] }) }))} />
        <Counted title={t("rg.byTown")} testId="patients-town" rows={data.byTown.map((r) => ({ key: r.key ?? "", label: r.key ?? t("rg.noTown"),
          n: r.patients, to: r.key ? view({ ...seen, town: r.key.trim() }) : null }))} />
      </div>
    </>
  );
}

function Counted({ title, rows, testId }: {
  title: string; rows: { key: string; label: string; n: number; to?: string | null }[]; testId: string;
}) {
  const { t } = useI18n();
  const links = rows.some((r) => r.to);
  return (
    <Table title={title} head={[title, t("rg.patientsCol"), ...(links ? [""] : [])]} right={[1]} testId={testId} empty={rows.length === 0}>
      {rows.map((r) => <Row key={r.key} right={[1]} cells={[r.label, r.n, ...(links ? [r.to
        ? <Link className="text-brand-hover underline underline-offset-2 print:hidden" to={r.to} aria-label={`${t("seg.viewPatients")}: ${r.label}`}>
          {t("seg.view")}</Link> : null] : [])]} />)}
    </Table>
  );
}

function VolumeView({ data, prev }: { data: Volume; prev: Volume | null }) {
  const { t } = useI18n();
  const label = usePeriodLabel();
  const p = prev?.totals;
  return (
    <>
      <Tiles testId="volume-totals" items={[[t("reports.visits"), String(data.totals.visits), data.totals.visits, p?.visits],
        [t("reports.patientsSeen"), String(data.totals.patients), data.totals.patients, p?.patients],
        [t("reports.newRegistrations"), String(data.totals.newPatients), data.totals.newPatients, p?.newPatients],
        [t("reports.urgent"), String(data.totals.urgent), data.totals.urgent, p?.urgent]]} />
      <ColumnChart title={t("rg.chartVisits")} testId="volume-chart" format={(v) => String(v)}
        labels={data.rows.map((r) => label(r.period, data.grain))} series={[{ name: t("reports.visits"), values: data.rows.map((r) => r.visits) }]} />
      <p className="text-sm text-muted" data-testid="volume-cancelled">{t("dash.cancelledVisits")}: {data.totals.cancelled}</p>
      <div className="grid gap-5 lg:grid-cols-2">
        <Breakdown title={t("reports.byType")} rows={data.byType} label={(k) => t(`visitType.${k}` as TranslationKey)} testId="volume-type" />
        <Breakdown title={t("reports.bySex")} rows={data.bySex} label={(k) => t(`patients.sex.${k}` as TranslationKey)} testId="volume-sex" />
        <Breakdown title={t("reports.byAge")} rows={data.byAge} label={(k) => t(`reports.age.${k}` as TranslationKey)} testId="volume-age" />
        <Breakdown title={t("reports.byDepartment")} testId="volume-department"
          rows={data.byDepartment.map((d) => ({ key: d.name ?? "", visits: d.visits }))} label={(k) => k || t("reports.noDepartment")} />
      </div>
    </>
  );
}

function MoneyView({ data, prev }: { data: Money; prev: Money | null }) {
  const { t, locale } = useI18n();
  const money = useMoney();
  const label = usePeriodLabel();
  const m = (v: number) => money(v, data.currency);
  const p = prev?.totals;
  return (
    <>
      <Tiles testId="money-totals" items={[[t("rg.collected"), m(data.totals.collectedMinor), data.totals.collectedMinor, p?.collectedMinor],
        [t("rg.expensesPaid"), m(data.totals.expensesMinor), data.totals.expensesMinor, p?.expensesMinor],
        [t("rg.net"), m(data.totals.netMinor), data.totals.netMinor, p?.netMinor],
        [t("rg.owed", { n: data.totals.owedCount }), m(data.totals.owedMinor)]]} />
      <ColumnChart title={t("rg.chartMoney")} testId="money-chart" format={m} axisFormat={compact(locale)}
        labels={data.rows.map((r) => label(r.period, data.grain))}
        series={[{ name: t("rg.moneyIn"), values: data.rows.map((r) => r.inMinor) }, { name: t("rg.moneyOut"), values: data.rows.map((r) => r.outMinor) }]} />
      <div className="grid gap-5 lg:grid-cols-2">
        <Table title={t("rg.byMethod")} testId="money-methods" empty={data.byMethod.length === 0} right={[1]}
          head={[t("rg.method"), t("reports.amount")]}>
          {data.byMethod.map((x) => <Row key={x.method} right={[1]} cells={[t(`rg.method.${x.method}`), m(x.amountMinor)]} />)}
        </Table>
        <Table title={t("reports.perService")} testId="money-services" empty={data.byService.length === 0} right={[1, 2]}
          head={[t("reports.service"), t("reports.quantity"), t("reports.amount")]}>
          {data.byService.map((s) => <Row key={s.name} right={[1, 2]} cells={[s.name, s.quantity, m(s.amountMinor)]} />)}
        </Table>
      </div>
    </>
  );
}

function ConsultationsView({ data, prev }: { data: Consultations; prev: Consultations | null }) {
  const { t } = useI18n();
  const p = prev?.totals;
  const patients = data.clinicians.reduce((a, c) => a + c.patients, 0);
  return (
    <>
      {data.scope === "own" && <p className="text-sm text-muted">{t("reports.ownOnly")}</p>}
      <Tiles testId="consultation-totals" items={[[t("reports.consultations"), String(data.totals.consultations), data.totals.consultations, p?.consultations],
        [t("dash.done"), String(data.totals.visitsEnded), data.totals.visitsEnded, p?.visitsEnded],
        [t("reports.patients"), String(patients), patients, prev ? prev.clinicians.reduce((a, c) => a + c.patients, 0) : undefined]]} />
      {data.clinicians.length > 0 && <BarList title={t("rg.chartClinicians")} testId="clinicians-chart" format={(v) => String(v)}
        rows={data.clinicians.map((c) => ({ label: c.name, value: c.consultations }))} />}
      <Table title={t("reports.perClinician")} testId="clinicians" empty={data.clinicians.length === 0} right={[1, 2, 3]}
        head={[t("reports.clinician"), t("reports.consultations"), t("reports.patients"), t("reports.wait")]}>
        {data.clinicians.map((c) => <Row key={c.name} cells={[c.name, c.consultations, c.patients, minutes(t, c.waitMinutes)]} right={[1, 2, 3]} />)}
      </Table>
      <div className="grid gap-5 lg:grid-cols-2">
        <Breakdown title={t("reports.outcomes")} rows={data.outcomes} label={(k) => t(`outcome.${k}` as TranslationKey)} testId="outcomes" />
        <Table title={t("reports.diagnoses")} testId="diagnoses" empty={data.diagnoses.length === 0} right={[1]}
          head={[t("reports.diagnosis"), t("reports.times")]}>
          {data.diagnoses.map((d) => <Row key={`${d.code}-${d.label}`} right={[1]}
            cells={[<>{d.code && <span className="mr-2 font-mono text-sm">{d.code}</span>}{d.label}</>, d.count]} />)}
        </Table>
      </div>
    </>
  );
}

function LaboratoryView({ data, prev }: { data: Laboratory; prev: Laboratory | null }) {
  const { t } = useI18n();
  const p = prev?.totals;
  return (
    <>
      <Tiles testId="lab-totals" items={[[t("reports.requested"), String(data.totals.requested), data.totals.requested, p?.requested],
        [t("reports.validated"), String(data.totals.validated), data.totals.validated, p?.validated],
        [t("reports.abnormal"), String(data.totals.abnormal), data.totals.abnormal, p?.abnormal],
        [t("reports.turnaround"), minutes(t, data.totals.turnaroundMinutes), data.totals.turnaroundMinutes, p ? p.turnaroundMinutes : undefined]]} />
      <p className="text-sm text-muted" data-testid="lab-other">{t("reports.stillOpen")}: {data.totals.open} · {t("reports.urgent")}: {data.totals.urgent} · {t("reports.cancelled")}: {data.totals.cancelled}</p>
      {data.sections.length > 0 && <BarList title={t("rg.chartSections")} testId="lab-chart" format={(v) => String(v)}
        rows={data.sections.map((s) => ({ label: t(`lab.section.${s.section}` as TranslationKey), value: s.requested }))} />}
      <Table title={t("reports.perTest")} testId="lab-tests" empty={data.tests.length === 0} right={[2, 3, 4, 5, 6]}
        head={[t("reports.test"), t("reports.section"), t("reports.requested"), t("reports.validated"), t("reports.abnormal"),
          t("reports.cancelled"), t("reports.turnaround")]}>
        {data.tests.map((x) => <Row key={x.name} right={[2, 3, 4, 5, 6]} cells={[x.name, t(`lab.section.${x.section}` as TranslationKey),
          x.requested, x.validated, x.abnormal, x.cancelled, minutes(t, x.turnaroundMinutes)]} />)}
      </Table>
    </>
  );
}

function RevenueView({ data, prev }: { data: Revenue; prev: Revenue | null }) {
  const { t } = useI18n();
  const money = useMoney();
  const m = (v: number) => money(v, data.currency);
  const p = prev?.totals;
  return (
    <>
      <p className="text-sm text-muted">{t("reports.revenueIntro")}</p>
      <Tiles testId="revenue-totals" items={[[t("reports.billed"), m(data.totals.billedMinor), data.totals.billedMinor, p?.billedMinor],
        [t("reports.discounts"), m(data.totals.discountsMinor), data.totals.discountsMinor, p?.discountsMinor],
        [t("reports.paidOnThese"), m(data.totals.paidMinor), data.totals.paidMinor, p?.paidMinor],
        [t("reports.invoices"), String(data.totals.invoices), data.totals.invoices, p?.invoices]]} />
      {data.byCategory.length > 0 && <BarList title={t("rg.chartCategories")} testId="revenue-chart" format={m}
        rows={data.byCategory.map((c) => ({ label: t(`services.category.${c.category}` as TranslationKey), value: c.amountMinor }))} />}
      <Table title={t("reports.perService")} testId="revenue-services" empty={data.byService.length === 0} right={[2, 3]}
        head={[t("reports.service"), t("reports.category"), t("reports.quantity"), t("reports.amount")]}>
        {data.byService.map((s) => <Row key={s.name} right={[2, 3]}
          cells={[s.name, t(`services.category.${s.category}` as TranslationKey), s.quantity, m(s.amountMinor)]} />)}
      </Table>
      <div className="grid gap-5 lg:grid-cols-2">
        <Table title={t("reports.perCategory")} testId="revenue-categories" empty={data.byCategory.length === 0} right={[1]}
          head={[t("reports.category"), t("reports.amount")]}>
          {data.byCategory.map((c) => <Row key={c.category} right={[1]}
            cells={[t(`services.category.${c.category}` as TranslationKey), m(c.amountMinor)]} />)}
        </Table>
        <Table title={t("reports.byDepartment")} testId="revenue-departments" empty={data.byDepartment.length === 0} right={[1, 2]}
          head={[t("reports.department"), t("reports.invoices"), t("reports.amount")]}>
          {data.byDepartment.map((d) => <Row key={d.counter ? "counter" : d.name ?? ""} right={[1, 2]}
            cells={[d.counter ? t("counter.department") : d.name ?? t("reports.noDepartment"), d.invoices, m(d.amountMinor)]} />)}
        </Table>
      </div>
    </>
  );
}

function ExpensesView({ data, prev }: { data: Expenses; prev: Expenses | null }) {
  const { t } = useI18n();
  const money = useMoney();
  const label = usePeriodLabel();
  const m = (v: number) => money(v, data.currency);
  const p = prev?.totals;
  return (
    <>
      <Tiles testId="expense-totals" items={[[t("reports.committed"), m(data.totals.committedMinor), data.totals.committedMinor, p?.committedMinor],
        [t("reports.paidOut"), m(data.totals.paidMinor), data.totals.paidMinor, p?.paidMinor],
        [t("reports.waiting"), m(data.totals.pendingMinor), data.totals.pendingMinor, p?.pendingMinor],
        [t("reports.count"), String(data.totals.count), data.totals.count, p?.count]]} />
      {data.byCategory.length > 0 && <BarList title={t("rg.chartExpenses")} testId="expense-chart" format={m}
        rows={data.byCategory.map((c) => ({ label: c.name, value: c.amountMinor }))} />}
      <Table title={t("reports.perCategory")} testId="expense-categories" empty={data.byCategory.length === 0} right={[1, 2]}
        head={[t("reports.category"), t("reports.count"), t("reports.amount")]}>
        {data.byCategory.map((c) => <Row key={c.name} right={[1, 2]} cells={[c.name, c.count, m(c.amountMinor)]} />)}
      </Table>
      <div className="grid gap-5 lg:grid-cols-2">
        <Table title={t("reports.perMonth")} testId="expense-months" empty={data.byMonth.length === 0} right={[1]}
          head={[t("reports.when"), t("reports.amount")]}>
          {data.byMonth.map((x) => <Row key={x.period} right={[1]} cells={[label(x.period, "month"), m(x.amountMinor)]} />)}
        </Table>
        <Table title={t("reports.perStatus")} testId="expense-status" empty={data.byStatus.length === 0} right={[1, 2]}
          head={[t("reports.status"), t("reports.count"), t("reports.amount")]}>
          {data.byStatus.map((x) => <Row key={x.status} right={[1, 2]}
            cells={[t(`expense.status.${x.status}` as TranslationKey), x.count, m(x.amountMinor)]} />)}
        </Table>
      </div>
    </>
  );
}

function OutstandingView({ data }: { data: { receivables: Receivables; payables: Payables } }) {
  const { t } = useI18n();
  const money = useMoney();
  const { receivables: r, payables: p } = data;
  return (
    <>
      <h2 className="text-lg font-bold">{t("reports.patientsOwe")}</h2>
      <Tiles testId="outstanding-receivables" items={[[t("report.totalOwed", { n: r.count }), money(r.totalMinor, r.currency)],
        ...RECEIVABLE_BUCKETS.map((b): TileItem => [t(`report.age.${b}`), money(r.buckets[b], r.currency)])]} />
      {r.totalMinor > 0 && <BarList title={t("rg.chartOwed")} testId="outstanding-chart" format={(v) => money(v, r.currency)} limit={RECEIVABLE_BUCKETS.length}
        rows={RECEIVABLE_BUCKETS.map((b) => ({ label: t(`report.age.${b}`), value: r.buckets[b] }))} />}
      <h2 className="text-lg font-bold">{t("reports.clinicOwes")}</h2>
      <Tiles testId="outstanding-payables" items={[[t("report.totalToPay", { n: p.count }), money(p.totalMinor, p.currency)],
        ...PAYABLE_BUCKETS.map((b): TileItem => [t(`report.late.${b}`), money(p.buckets[b], p.currency)])]} />
      <p className="text-sm text-muted">{t("reports.outstandingDetail")}</p>
    </>
  );
}

function InventoryView({ data, prev }: { data: Inventory & { alerts: StockAlerts }; prev: (Inventory & { alerts: StockAlerts }) | null }) {
  const { t } = useI18n();
  const money = useMoney();
  const qty = useQuantity();
  const signed = (v: number) => (v === 0 ? "—" : `${v > 0 ? "+" : "−"}${qty(Math.abs(v))}`);
  const right = [2, 3, 4, 5, 6, 7, 8, 9, 10];
  const used = [...data.items].filter((i) => i.used > 0).sort((a, b) => b.used - a.used);
  const a = data.alerts;
  return (
    <>
      <Tiles testId="inventory-totals" items={[[t("reports.items"), String(data.items.length)],
        [t("reports.receivedValue"), money(data.totals.receivedValueMinor, data.currency), data.totals.receivedValueMinor, prev?.totals.receivedValueMinor],
        ...(a ? [[t("rg.stockLow"), String(a.low)], [t("rg.stockExpiring"), String(a.expiring)]] as TileItem[] : [])]} />
      {used.length > 0 && <BarList title={t("rg.chartUsed")} testId="inventory-chart" format={(v) => qty(v)}
        rows={used.map((i) => ({ label: `${i.name} (${i.unit})`, value: i.used }))} />}
      {a && a.lowItems.length > 0 && (
        <Table title={t("rg.lowItems")} testId="inventory-low" empty={false} right={[2, 3]}
          head={[t("stock.item"), t("checkin.site"), t("rg.usable"), t("rg.minLevel")]}>
          {a.lowItems.map((i) => <Row key={`${i.itemId}-${i.facilityId}`} right={[2, 3]}
            cells={[i.itemName, i.siteName, `${qty(i.usable)} ${i.unit}`, `${qty(i.minLevel)} ${i.unit}`]} />)}
        </Table>
      )}
      <Table title={t("reports.perItem")} testId="inventory-items" empty={data.items.length === 0} right={right}
        head={[t("stock.item"), t("reports.category"), t("reports.opening"), t("reports.received"), t("reports.used"),
          t("reports.returned"), t("reports.otherOut"), t("reports.transfers"), t("reports.corrections"), t("reports.closing"),
          t("reports.receivedValue")]}>
        {data.items.map((i) => <Row key={`${i.category}-${i.name}`} right={right} cells={[<>{i.name}
          <span className="block text-sm font-normal text-muted">{i.unit}</span></>, i.category, qty(i.opening), qty(i.received),
          qty(i.used), qty(i.returned), qty(i.otherOut), signed(i.transfers), signed(i.corrections),
          <span className="font-semibold">{qty(i.closing)}</span>, i.receivedValueMinor ? money(i.receivedValueMinor, data.currency) : "—"]} />)}
      </Table>
    </>
  );
}
