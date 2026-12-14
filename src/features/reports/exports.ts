import { PAYABLE_BUCKETS, RECEIVABLE_BUCKETS } from "@/features/finance/payables-api";
import { getSupabase } from "@/lib/supabase";
import type { TranslationKey } from "@/lib/i18n";
import { CURRENCY_EXPONENTS, type CurrencyCode } from "@/lib/money";
import type { ReportKind } from "./api";
import type { Data } from "./load";
import type { Cell, Sheet } from "./xlsx";

type T = (key: TranslationKey, values?: Record<string, string | number>) => string;

/** 09.14: the server checks the rights and audits the export before the file is made. */
export async function recordExport(p: { organizationId: string; facilityId: string | null; report: ReportKind; from: string | null;
  to: string | null; format: "xlsx" | "pdf"; rows: number }) {
  const { error } = await getSupabase().rpc("record_report_export", { p_organization_id: p.organizationId,
    p_facility_id: p.facilityId, p_report: p.report, p_from: p.from, p_to: p.to, p_format: p.format, p_rows: p.rows });
  if (error) throw error;
}

/** Amounts as numbers in the currency's major unit (XAF: francs), so a spreadsheet can add them up. */
export const major = (minor: number, currency: CurrencyCode) => minor / 10 ** CURRENCY_EXPONENTS[currency];

export interface ExportContext {
  t: T;
  clinicName: string;
  siteName: string;
  /** The period as people read it, or "as of today" for balances owed. */
  periodText: string;
  exportedAt: string;
  periodLabel: (period: string, grain: "day" | "month") => string;
}

interface Table { title: string; head: string[]; rows: Cell[][] }

function tables(data: Data, t: T, periodLabel: ExportContext["periodLabel"]): { totals: [string, Cell][]; tables: Table[] } {
  switch (data.kind) {
    case "volume": {
      const v = data.value;
      const breakdown = (title: string, rows: { key: string; visits: number }[], label: (k: string) => string): Table =>
        ({ title, head: [title, t("reports.visits")], rows: rows.map((r) => [label(r.key), r.visits]) });
      return {
        totals: [[t("reports.visits"), v.totals.visits], [t("reports.patientsSeen"), v.totals.patients],
          [t("reports.newRegistrations"), v.totals.newPatients], [t("reports.urgent"), v.totals.urgent], [t("dash.cancelledVisits"), v.totals.cancelled]],
        tables: [
          { title: v.grain === "day" ? t("reports.perDay") : t("reports.perMonth"),
            head: [t("reports.when"), t("reports.visits"), t("reports.newRegistrations"), t("reports.urgent"), t("dash.cancelledVisits")],
            rows: v.rows.map((r) => [periodLabel(r.period, v.grain), r.visits, r.newPatients, r.urgent, r.cancelled]) },
          breakdown(t("reports.byType"), v.byType, (k) => t(`visitType.${k}` as TranslationKey)),
          breakdown(t("reports.bySex"), v.bySex, (k) => t(`patients.sex.${k}` as TranslationKey)),
          breakdown(t("reports.byAge"), v.byAge, (k) => t(`reports.age.${k}` as TranslationKey)),
          { title: t("reports.byDepartment"), head: [t("reports.department"), t("reports.visits")],
            rows: v.byDepartment.map((d) => [d.name ?? t("reports.noDepartment"), d.visits]) },
        ],
      };
    }
    case "consultations": {
      const c = data.value;
      return {
        totals: [[t("reports.consultations"), c.totals.consultations], [t("dash.done"), c.totals.visitsEnded]],
        tables: [
          { title: t("reports.perClinician"), head: [t("reports.clinician"), t("reports.consultations"), t("reports.patients"),
            `${t("reports.wait")} (min)`], rows: c.clinicians.map((x) => [x.name, x.consultations, x.patients, x.waitMinutes]) },
          { title: t("reports.outcomes"), head: [t("reports.outcomes"), t("reports.visits")],
            rows: c.outcomes.map((o) => [t(`outcome.${o.key}` as TranslationKey), o.visits]) },
          { title: t("reports.diagnoses"), head: ["CIM-10 / ICD-10", t("reports.diagnosis"), t("reports.times")],
            rows: c.diagnoses.map((d) => [d.code, d.label, d.count]) },
        ],
      };
    }
    case "laboratory": {
      const l = data.value;
      return {
        totals: [[t("reports.requested"), l.totals.requested], [t("reports.validated"), l.totals.validated],
          [t("reports.stillOpen"), l.totals.open], [t("reports.abnormal"), l.totals.abnormal], [t("reports.urgent"), l.totals.urgent],
          [t("reports.cancelled"), l.totals.cancelled], [`${t("reports.turnaround")} (min)`, l.totals.turnaroundMinutes]],
        tables: [
          { title: t("reports.perTest"), head: [t("reports.test"), t("reports.section"), t("reports.requested"), t("reports.validated"),
            t("reports.abnormal"), t("reports.cancelled"), `${t("reports.turnaround")} (min)`],
            rows: l.tests.map((x) => [x.name, t(`lab.section.${x.section}` as TranslationKey), x.requested, x.validated, x.abnormal,
              x.cancelled, x.turnaroundMinutes]) },
          { title: t("reports.section"), head: [t("reports.section"), t("reports.requested"), t("reports.validated")],
            rows: l.sections.map((x) => [t(`lab.section.${x.section}` as TranslationKey), x.requested, x.validated]) },
        ],
      };
    }
    case "revenue": {
      const r = data.value;
      const amount = `${t("reports.amount")} (${r.currency})`;
      const m = (v: number) => major(v, r.currency);
      return {
        totals: [[`${t("reports.billed")} (${r.currency})`, m(r.totals.billedMinor)],
          [`${t("reports.discounts")} (${r.currency})`, m(r.totals.discountsMinor)],
          [`${t("reports.paidOnThese")} (${r.currency})`, m(r.totals.paidMinor)], [t("reports.invoices"), r.totals.invoices]],
        tables: [
          { title: t("reports.perService"), head: [t("reports.service"), t("reports.category"), t("reports.quantity"), amount],
            rows: r.byService.map((s) => [s.name, t(`services.category.${s.category}` as TranslationKey), s.quantity, m(s.amountMinor)]) },
          { title: t("reports.perCategory"), head: [t("reports.category"), amount],
            rows: r.byCategory.map((c) => [t(`services.category.${c.category}` as TranslationKey), m(c.amountMinor)]) },
          { title: t("reports.byDepartment"), head: [t("reports.department"), t("reports.invoices"), amount],
            rows: r.byDepartment.map((d) => [d.counter ? t("counter.department") : d.name ?? t("reports.noDepartment"), d.invoices,
              m(d.amountMinor)]) },
        ],
      };
    }
    case "expenses": {
      const e = data.value;
      const amount = `${t("reports.amount")} (${e.currency})`;
      const m = (v: number) => major(v, e.currency);
      return {
        totals: [[`${t("reports.committed")} (${e.currency})`, m(e.totals.committedMinor)],
          [`${t("reports.paidOut")} (${e.currency})`, m(e.totals.paidMinor)], [`${t("reports.waiting")} (${e.currency})`, m(e.totals.pendingMinor)]],
        tables: [
          { title: t("reports.perCategory"), head: [t("reports.category"), t("reports.count"), amount],
            rows: e.byCategory.map((c) => [c.name, c.count, m(c.amountMinor)]) },
          { title: t("reports.perMonth"), head: [t("reports.when"), amount], rows: e.byMonth.map((x) => [periodLabel(x.period, "month"), m(x.amountMinor)]) },
          { title: t("reports.perStatus"), head: [t("reports.status"), t("reports.count"), amount],
            rows: e.byStatus.map((x) => [t(`expense.status.${x.status}` as TranslationKey), x.count, m(x.amountMinor)]) },
        ],
      };
    }
    case "outstanding": {
      const { receivables: r, payables: p } = data.value;
      return {
        totals: [[`${t("report.totalOwed", { n: r.count })} (${r.currency})`, major(r.totalMinor, r.currency)],
          [`${t("report.totalToPay", { n: p.count })} (${p.currency})`, major(p.totalMinor, p.currency)]],
        tables: [
          { title: t("reports.patientsOwe"), head: [t("reports.patientsOwe"), `${t("reports.amount")} (${r.currency})`],
            rows: RECEIVABLE_BUCKETS.map((b) => [t(`report.age.${b}`), major(r.buckets[b], r.currency)]) },
          { title: t("reports.clinicOwes"), head: [t("reports.clinicOwes"), `${t("reports.amount")} (${p.currency})`],
            rows: PAYABLE_BUCKETS.map((b) => [t(`report.late.${b}`), major(p.buckets[b], p.currency)]) },
        ],
      };
    }
    case "inventory": {
      const i = data.value;
      return {
        totals: [[t("reports.items"), i.items.length],
          [`${t("reports.receivedValue")} (${i.currency})`, major(i.totals.receivedValueMinor, i.currency)]],
        tables: [{ title: t("reports.perItem"), head: [t("stock.item"), t("stock.unit"), t("reports.category"), t("reports.opening"),
          t("reports.received"), t("reports.used"), t("reports.returned"), t("reports.otherOut"), t("reports.transfers"),
          t("reports.corrections"), t("reports.closing"), `${t("reports.receivedValue")} (${i.currency})`],
          rows: i.items.map((x) => [x.name, x.unit, x.category, x.opening, x.received, x.used, x.returned, x.otherOut, x.transfers,
            x.corrections, x.closing, major(x.receivedValueMinor, i.currency)]) },
          ...(i.alerts ? [{ title: t("rg.lowItems"), head: [t("stock.item"), t("stock.unit"), t("checkin.site"), t("rg.usable"), t("rg.minLevel")],
            rows: i.alerts.lowItems.map((x): Cell[] => [x.itemName, x.unit, x.siteName, x.usable, x.minLevel]) }] : [])],
      };
    }
    case "patients": {
      const v = data.value;
      const counted = (title: string, rows: { key: string | null; patients: number }[], label: (k: string | null) => string): Table =>
        ({ title, head: [title, t("rg.patientsCol")], rows: rows.map((r) => [label(r.key), r.patients]) });
      return {
        totals: [[t("rg.seen"), v.totals.seen], [t("rg.new"), v.totals.new], [t("rg.returning"), v.totals.returning],
          [t("rg.lapsed", { months: v.lapsedAfterMonths }), v.totals.lapsed]],
        tables: [
          { title: v.grain === "day" ? t("reports.perDay") : t("reports.perMonth"), head: [t("reports.when"), t("rg.new"), t("rg.returning")],
            rows: v.rows.map((r) => [periodLabel(r.period, v.grain), r.new, r.returning]) },
          counted(t("reports.byAge"), v.byAge, (k) => t(`reports.age.${k}` as TranslationKey)),
          counted(t("reports.bySex"), v.bySex, (k) => t(`patients.sex.${k}` as TranslationKey)),
          counted(t("rg.byTown"), v.byTown, (k) => k ?? t("rg.noTown")),
        ],
      };
    }
    case "money": {
      const v = data.value;
      const c = v.currency;
      const amount = `${t("reports.amount")} (${c})`;
      const m = (x: number) => major(x, c);
      return {
        totals: [[`${t("rg.collected")} (${c})`, m(v.totals.collectedMinor)], [`${t("rg.expensesPaid")} (${c})`, m(v.totals.expensesMinor)],
          [`${t("rg.net")} (${c})`, m(v.totals.netMinor)], [`${t("rg.owed", { n: v.totals.owedCount })} (${c})`, m(v.totals.owedMinor)]],
        tables: [
          { title: v.grain === "day" ? t("reports.perDay") : t("reports.perMonth"),
            head: [t("reports.when"), `${t("rg.moneyIn")} (${c})`, `${t("rg.moneyOut")} (${c})`],
            rows: v.rows.map((r) => [periodLabel(r.period, v.grain), m(r.inMinor), m(r.outMinor)]) },
          { title: t("rg.byMethod"), head: [t("rg.method"), amount],
            rows: v.byMethod.map((x) => [t(`rg.method.${x.method}` as TranslationKey), m(x.amountMinor)]) },
          { title: t("reports.perService"), head: [t("reports.service"), t("reports.quantity"), amount],
            rows: v.byService.map((x) => [x.name, x.quantity, m(x.amountMinor)]) },
        ],
      };
    }
  }
}

/** The workbook: a summary sheet (clinic, report, period, site, date, totals), then one sheet per table. */
export function reportSheets(data: Data, ctx: ExportContext): { sheets: Sheet[]; rows: number } {
  const { t } = ctx;
  const built = tables(data, t, ctx.periodLabel);
  const summary: Cell[][] = [[ctx.clinicName], [t(`reports.kind.${data.kind}` as TranslationKey)], [t("reports.period"), ctx.periodText],
    [t("checkin.site"), ctx.siteName], [t("reports.exportedAt"), ctx.exportedAt], [], ...built.totals];
  const sheets: Sheet[] = [
    { name: t("reports.summary"), rows: summary, boldRows: [0, 1], widths: [40, 30] },
    ...built.tables.map((tb): Sheet => ({ name: tb.title, rows: [tb.head, ...tb.rows], boldRows: [0],
      widths: tb.head.map((h, i) => (i === 0 ? 36 : Math.max(12, Math.min(28, h.length + 2)))) })),
  ];
  return { sheets, rows: built.tables.reduce((a, tb) => a + tb.rows.length, 0) };
}

/** Hands a file to the browser to save. */
export function download(fileName: string, bytes: Uint8Array, type: string) {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
