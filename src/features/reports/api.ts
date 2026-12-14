import { call } from "@/features/stock/api";
import type { CurrencyCode } from "@/lib/money";

/** 09.06-09.12: read-only reports for a period and a site (or all sites). Counts and amounts only. */
export type ReportKind = "volume" | "consultations" | "laboratory" | "revenue" | "expenses" | "outstanding" | "inventory";
export const REPORT_KINDS: ReportKind[] = ["volume", "consultations", "laboratory", "revenue", "expenses", "outstanding", "inventory"];

/** Which reports a person may open; the server checks the same rules (docs/04 §5s). */
/** Reports in the main menu: for the owner and the clinic admin only (backlog 14 Dec, task 1). */
export function canOpenReportsMenu(p: Set<string> | undefined): boolean {
  return !!p && (p.has("clinic.settings.manage") || p.has("finance.reports.read")) && allowedReports(p).length > 0;
}

export function allowedReports(p: Set<string> | undefined): ReportKind[] {
  if (!p) return [];
  const ops = p.has("reports.operational.read");
  const full = ops && p.has("clinic.settings.manage");
  const finance = p.has("finance.reports.read");
  const can: Record<ReportKind, boolean> = {
    volume: full || (ops && p.has("visit.checkin") && !p.has("clinical.write")),
    consultations: full || (ops && p.has("clinical.write")),
    laboratory: full || (ops && p.has("lab.worklist.read")),
    revenue: finance,
    expenses: finance,
    outstanding: finance,
    inventory: full || (ops && p.has("procurement.manage")),
  };
  return REPORT_KINDS.filter((k) => can[k]);
}

const n = (v: unknown) => Number(v ?? 0);
const nn = (v: unknown) => (v === null || v === undefined ? null : Number(v));
type Raw = Record<string, unknown>;
const list = (v: unknown) => (Array.isArray(v) ? (v as Raw[]) : []);
const keyed = (v: unknown) => list(v).map((x) => ({ key: String(x.key), visits: n(x.visits) }));

export interface Volume {
  grain: "day" | "month";
  totals: { visits: number; patients: number; newPatients: number; urgent: number; cancelled: number };
  rows: { period: string; visits: number; newPatients: number; urgent: number; cancelled: number }[];
  byType: { key: string; visits: number }[]; bySex: { key: string; visits: number }[]; byAge: { key: string; visits: number }[];
  byDepartment: { name: string | null; visits: number }[];
}
export interface Consultations {
  scope: "all" | "own";
  totals: { consultations: number; visitsEnded: number };
  clinicians: { name: string; consultations: number; patients: number; waitMinutes: number | null }[];
  outcomes: { key: string; visits: number }[];
  diagnoses: { code: string | null; label: string; count: number }[];
}
export interface Laboratory {
  totals: { requested: number; validated: number; cancelled: number; open: number; urgent: number; abnormal: number;
    turnaroundMinutes: number | null };
  tests: { name: string; section: string; requested: number; validated: number; cancelled: number; abnormal: number;
    turnaroundMinutes: number | null }[];
  sections: { section: string; requested: number; validated: number }[];
}
export interface Revenue {
  currency: CurrencyCode;
  totals: { invoices: number; billedMinor: number; discountsMinor: number; paidMinor: number };
  byService: { name: string; category: string; quantity: number; amountMinor: number }[];
  byCategory: { category: string; amountMinor: number }[];
  /** counter: the pharmacy's counter sales (11.01 part 2), which have no department. */
  byDepartment: { name: string | null; counter: boolean; amountMinor: number; invoices: number }[];
}
export interface Expenses {
  currency: CurrencyCode;
  totals: { committedMinor: number; paidMinor: number; pendingMinor: number; count: number };
  byCategory: { name: string; count: number; amountMinor: number }[];
  byMonth: { period: string; amountMinor: number }[];
  byStatus: { status: string; count: number; amountMinor: number }[];
}
export interface Inventory {
  currency: CurrencyCode;
  totals: { receivedValueMinor: number };
  items: { name: string; unit: string; category: string; opening: number; received: number; used: number; returned: number;
    otherOut: number; transfers: number; corrections: number; closing: number; receivedValueMinor: number }[];
}

export interface Period { organizationId: string; facilityId: string | null; from: string; to: string }
const run = (name: string, p: Period) =>
  call<Raw>(name, { p_organization_id: p.organizationId, p_facility_id: p.facilityId, p_from: p.from, p_to: p.to });

export const loadVolume = (p: Period) => run("report_patient_volume", p).then((r): Volume => {
  const t = (r.totals ?? {}) as Raw;
  return {
    grain: r.grain === "month" ? "month" : "day",
    totals: { visits: n(t.visits), patients: n(t.patients), newPatients: n(t.new_patients), urgent: n(t.urgent), cancelled: n(t.cancelled) },
    rows: list(r.rows).map((x) => ({ period: String(x.period), visits: n(x.visits), newPatients: n(x.new_patients), urgent: n(x.urgent),
      cancelled: n(x.cancelled) })),
    byType: keyed(r.by_type), bySex: keyed(r.by_sex), byAge: keyed(r.by_age),
    byDepartment: list(r.by_department).map((x) => ({ name: (x.name as string | null) ?? null, visits: n(x.visits) })),
  };
});

export const loadConsultations = (p: Period) => run("report_consultations", p).then((r): Consultations => {
  const t = (r.totals ?? {}) as Raw;
  return {
    scope: r.scope === "own" ? "own" : "all",
    totals: { consultations: n(t.consultations), visitsEnded: n(t.visits_ended) },
    clinicians: list(r.clinicians).map((x) => ({ name: String(x.name), consultations: n(x.consultations), patients: n(x.patients),
      waitMinutes: nn(x.wait_minutes) })),
    outcomes: keyed(r.outcomes),
    diagnoses: list(r.diagnoses).map((x) => ({ code: (x.code as string | null) ?? null, label: String(x.label), count: n(x.count) })),
  };
});

export const loadLaboratory = (p: Period) => run("report_laboratory", p).then((r): Laboratory => {
  const t = (r.totals ?? {}) as Raw;
  return {
    totals: { requested: n(t.requested), validated: n(t.validated), cancelled: n(t.cancelled), open: n(t.open), urgent: n(t.urgent),
      abnormal: n(t.abnormal), turnaroundMinutes: nn(t.turnaround_minutes) },
    tests: list(r.tests).map((x) => ({ name: String(x.name), section: String(x.section), requested: n(x.requested),
      validated: n(x.validated), cancelled: n(x.cancelled), abnormal: n(x.abnormal), turnaroundMinutes: nn(x.turnaround_minutes) })),
    sections: list(r.sections).map((x) => ({ section: String(x.section), requested: n(x.requested), validated: n(x.validated) })),
  };
});

export const loadRevenue = (p: Period) => run("report_revenue", p).then((r): Revenue => {
  const t = (r.totals ?? {}) as Raw;
  return {
    currency: r.currency as CurrencyCode,
    totals: { invoices: n(t.invoices), billedMinor: n(t.billed_minor), discountsMinor: n(t.discounts_minor), paidMinor: n(t.paid_minor) },
    byService: list(r.by_service).map((x) => ({ name: String(x.name), category: String(x.category), quantity: n(x.quantity),
      amountMinor: n(x.amount_minor) })),
    byCategory: list(r.by_category).map((x) => ({ category: String(x.category), amountMinor: n(x.amount_minor) })),
    byDepartment: list(r.by_department).map((x) => ({ name: (x.name as string | null) ?? null, counter: x.counter === true, amountMinor: n(x.amount_minor),
      invoices: n(x.invoices) })),
  };
});

export const loadExpenses = (p: Period) => run("report_expenses", p).then((r): Expenses => {
  const t = (r.totals ?? {}) as Raw;
  return {
    currency: r.currency as CurrencyCode,
    totals: { committedMinor: n(t.committed_minor), paidMinor: n(t.paid_minor), pendingMinor: n(t.pending_minor), count: n(t.count) },
    byCategory: list(r.by_category).map((x) => ({ name: String(x.name), count: n(x.count), amountMinor: n(x.amount_minor) })),
    byMonth: list(r.by_month).map((x) => ({ period: String(x.period), amountMinor: n(x.amount_minor) })),
    byStatus: list(r.by_status).map((x) => ({ status: String(x.status), count: n(x.count), amountMinor: n(x.amount_minor) })),
  };
});

export const loadInventory = (p: Period) => run("report_inventory", p).then((r): Inventory => ({
  currency: r.currency as CurrencyCode,
  totals: { receivedValueMinor: n(((r.totals ?? {}) as Raw).received_value_minor) },
  items: list(r.items).map((x) => ({ name: String(x.name), unit: String(x.unit), category: String(x.category), opening: n(x.opening),
    received: n(x.received), used: n(x.used), returned: n(x.returned), otherOut: n(x.other_out), transfers: n(x.transfers),
    corrections: n(x.corrections), closing: n(x.closing), receivedValueMinor: n(x.received_value_minor) })),
}));
