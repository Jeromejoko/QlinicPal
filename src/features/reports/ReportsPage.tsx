import { useEffect, useState, type ReactNode } from "react";
import { Navigate, useSearchParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { SelectField, TextField } from "@/components/ui/Field";
import { useMoney } from "@/features/billing/format";
import { PAYABLE_BUCKETS, RECEIVABLE_BUCKETS, type Payables, type Receivables } from "@/features/finance/payables-api";
import { useDay, useQuantity } from "@/features/stock/helpers";
import { loadSites, type Site } from "@/features/visits/api";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import {
  allowedReports, type Consultations, type Expenses, type Inventory, type Laboratory, type ReportKind, type Revenue, type Volume,
} from "./api";
import { download, recordExport, reportSheets } from "./exports";
import { load, type Data } from "./load";
import { periodProblem, PRESETS, presetRange } from "./period";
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
  const [sites, setSites] = useState<Site[]>([]);
  const [data, setData] = useState<Data | null>(null);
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
    load(kind, { organizationId, facilityId: siteId || null, from, to }).then((d) => { if (live) { setData(d); setError(null); } },
      (caught: unknown) => { if (live) { setData(null); setError(errorMessageKey(caught)); } });
    return () => { live = false; };
  }, [organizationId, kind, siteId, from, to, problem]);

  if (clinic && allowed.length === 0) return <Navigate to="/today" replace />;
  const shown = data && data.kind === kind ? data : null;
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
        <p className="text-lg font-semibold">{kind && t(`reports.kind.${kind}`)}</p>
        <p>{periodText} · {siteName}</p>
        <p className="text-sm text-muted">{t("reports.printedAt", { when: new Date().toLocaleString(locale === "fr" ? "fr-CM" : "en-GB") })}</p>
      </div>
      <div className="flex flex-wrap items-end justify-between gap-3 print:hidden">
        <div>
          <h1 className="text-[26px] font-bold">{t("nav.reports")}</h1>
          <p className="text-muted">{t("reports.intro")}</p>
        </div>
        {canExport && (
          <div className="flex gap-2" role="group" aria-label={t("reports.export")}>
            <Button size="sm" variant="secondary" disabled={!shown || exporting} onClick={() => void exportAs("xlsx")}>{t("reports.excel")}</Button>
            <Button size="sm" variant="secondary" disabled={!shown || exporting} onClick={() => void exportAs("pdf")}>{t("reports.pdf")}</Button>
          </div>
        )}
      </div>
      {allowed.length > 1 && (
        <div className="flex flex-wrap gap-2 print:hidden" role="group" aria-label={t("reports.which")}>
          {allowed.map((k) => (
            <Button key={k} size="sm" variant={k === kind ? "primary" : "secondary"} aria-pressed={k === kind}
              onClick={() => set({ report: k })}>{t(`reports.kind.${k}`)}</Button>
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
      {shown?.kind === "volume" && <VolumeView data={shown.value} />}
      {shown?.kind === "consultations" && <ConsultationsView data={shown.value} />}
      {shown?.kind === "laboratory" && <LaboratoryView data={shown.value} />}
      {shown?.kind === "revenue" && <RevenueView data={shown.value} />}
      {shown?.kind === "expenses" && <ExpensesView data={shown.value} />}
      {shown?.kind === "outstanding" && <OutstandingView data={shown.value} />}
      {shown?.kind === "inventory" && <InventoryView data={shown.value} />}
    </div>
  );
}

const td = "px-4 py-2";
const num = "px-4 py-2 text-right whitespace-nowrap";

function Tiles({ items, testId }: { items: [string, string][]; testId: string }) {
  return (
    <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-testid={testId}>
      {items.map(([label, value]) => (
        <div key={label} className="rounded-card border-2 border-ink bg-surface p-4">
          <dt className="text-sm text-muted">{label}</dt>
          <dd className="text-xl font-semibold">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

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

function VolumeView({ data }: { data: Volume }) {
  const { t } = useI18n();
  const label = usePeriodLabel();
  return (
    <>
      <Tiles testId="volume-totals" items={[[t("reports.visits"), String(data.totals.visits)],
        [t("reports.patientsSeen"), String(data.totals.patients)], [t("reports.newRegistrations"), String(data.totals.newPatients)],
        [t("reports.urgent"), String(data.totals.urgent)], [t("dash.cancelledVisits"), String(data.totals.cancelled)]]} />
      <Table title={data.grain === "day" ? t("reports.perDay") : t("reports.perMonth")} testId="volume-rows" empty={data.rows.length === 0}
        head={[t("reports.when"), t("reports.visits"), t("reports.newRegistrations"), t("reports.urgent"), t("dash.cancelledVisits")]} right={[1, 2, 3, 4]}>
        {data.rows.map((r) => <Row key={r.period} cells={[label(r.period, data.grain), r.visits, r.newPatients, r.urgent, r.cancelled]}
          right={[1, 2, 3, 4]} />)}
      </Table>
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

function ConsultationsView({ data }: { data: Consultations }) {
  const { t } = useI18n();
  return (
    <>
      {data.scope === "own" && <p className="text-sm text-muted">{t("reports.ownOnly")}</p>}
      <Tiles testId="consultation-totals" items={[[t("reports.consultations"), String(data.totals.consultations)],
        [t("dash.done"), String(data.totals.visitsEnded)]]} />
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

function LaboratoryView({ data }: { data: Laboratory }) {
  const { t } = useI18n();
  return (
    <>
      <Tiles testId="lab-totals" items={[[t("reports.requested"), String(data.totals.requested)],
        [t("reports.validated"), String(data.totals.validated)], [t("reports.stillOpen"), String(data.totals.open)],
        [t("reports.abnormal"), String(data.totals.abnormal)], [t("reports.urgent"), String(data.totals.urgent)],
        [t("reports.cancelled"), String(data.totals.cancelled)], [t("reports.turnaround"), minutes(t, data.totals.turnaroundMinutes)]]} />
      <Table title={t("reports.perTest")} testId="lab-tests" empty={data.tests.length === 0} right={[2, 3, 4, 5, 6]}
        head={[t("reports.test"), t("reports.section"), t("reports.requested"), t("reports.validated"), t("reports.abnormal"),
          t("reports.cancelled"), t("reports.turnaround")]}>
        {data.tests.map((x) => <Row key={x.name} right={[2, 3, 4, 5, 6]} cells={[x.name, t(`lab.section.${x.section}` as TranslationKey),
          x.requested, x.validated, x.abnormal, x.cancelled, minutes(t, x.turnaroundMinutes)]} />)}
      </Table>
    </>
  );
}

function RevenueView({ data }: { data: Revenue }) {
  const { t } = useI18n();
  const money = useMoney();
  const m = (v: number) => money(v, data.currency);
  return (
    <>
      <p className="text-sm text-muted">{t("reports.revenueIntro")}</p>
      <Tiles testId="revenue-totals" items={[[t("reports.billed"), m(data.totals.billedMinor)],
        [t("reports.discounts"), m(data.totals.discountsMinor)], [t("reports.paidOnThese"), m(data.totals.paidMinor)],
        [t("reports.invoices"), String(data.totals.invoices)]]} />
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

function ExpensesView({ data }: { data: Expenses }) {
  const { t } = useI18n();
  const money = useMoney();
  const label = usePeriodLabel();
  const m = (v: number) => money(v, data.currency);
  return (
    <>
      <Tiles testId="expense-totals" items={[[t("reports.committed"), m(data.totals.committedMinor)],
        [t("reports.paidOut"), m(data.totals.paidMinor)], [t("reports.waiting"), m(data.totals.pendingMinor)]]} />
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
        ...RECEIVABLE_BUCKETS.map((b): [string, string] => [t(`report.age.${b}`), money(r.buckets[b], r.currency)])]} />
      <h2 className="text-lg font-bold">{t("reports.clinicOwes")}</h2>
      <Tiles testId="outstanding-payables" items={[[t("report.totalToPay", { n: p.count }), money(p.totalMinor, p.currency)],
        ...PAYABLE_BUCKETS.map((b): [string, string] => [t(`report.late.${b}`), money(p.buckets[b], p.currency)])]} />
      <p className="text-sm text-muted">{t("reports.outstandingDetail")}</p>
    </>
  );
}

function InventoryView({ data }: { data: Inventory }) {
  const { t } = useI18n();
  const money = useMoney();
  const qty = useQuantity();
  const signed = (v: number) => (v === 0 ? "—" : `${v > 0 ? "+" : "−"}${qty(Math.abs(v))}`);
  const right = [2, 3, 4, 5, 6, 7, 8, 9, 10];
  return (
    <>
      <Tiles testId="inventory-totals" items={[[t("reports.items"), String(data.items.length)],
        [t("reports.receivedValue"), money(data.totals.receivedValueMinor, data.currency)]]} />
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
