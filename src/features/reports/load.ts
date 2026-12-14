import { accountsPayable, accountsReceivable, cashFlow, type Payables, type Receivables } from "@/features/finance/payables-api";
import { loadAlerts } from "@/features/stock/purchasing-api";
import {
  loadConsultations, loadExpenses, loadInventory, loadLaboratory, loadPatients, loadRevenue, loadVolume, PAYMENT_METHODS,
  type Consultations, type Expenses, type Inventory, type Laboratory, type Money, type Patients, type Period, type ReportKind,
  type Revenue, type Volume,
} from "./api";

// Kept here, not in api.ts: api.ts is part of the menu (first load); these pull in the finance and stock code.
/** Collected and by method: the cash flow (money in); expenses: paid in the period; owed: what patients owe today. */
export async function loadMoney(p: Period): Promise<Money> {
  const [flow, expenses, revenue, owed] = await Promise.all([cashFlow(p.organizationId, p.facilityId, p.from, p.to), loadExpenses(p),
    loadRevenue(p), accountsReceivable(p.organizationId, p.facilityId)]);
  const collected = flow.rows.reduce((a, r) => a + r.inMinor, 0);
  return {
    currency: flow.currency, grain: flow.grain,
    rows: flow.rows.map((r) => ({ period: r.period, inMinor: r.inMinor, outMinor: r.outMinor })),
    totals: { collectedMinor: collected, expensesMinor: expenses.totals.paidMinor, netMinor: collected - expenses.totals.paidMinor,
      owedMinor: owed.totalMinor, owedCount: owed.count },
    byMethod: PAYMENT_METHODS.map((m) => ({ method: m, amountMinor: flow.rows.reduce((a, r) => a + (r.methods[m]?.inMinor ?? 0), 0) }))
      .filter((x) => x.amountMinor > 0),
    byService: revenue.byService,
  };
}

/** Stock alerts for the Stock report: below the minimum level, and lots that expire within 30 days. */
export const loadStockAlerts = (organizationId: string) => loadAlerts(organizationId, 30)
  .then((a) => ({ low: a.low.length, expiring: a.expiring.length, lowItems: a.low }))
  .catch(() => null);

/** One loaded report, tagged with its kind. */
export type Data =
  | { kind: "volume"; value: Volume } | { kind: "consultations"; value: Consultations } | { kind: "laboratory"; value: Laboratory }
  | { kind: "revenue"; value: Revenue } | { kind: "expenses"; value: Expenses }
  | { kind: "inventory"; value: Inventory & { alerts: Awaited<ReturnType<typeof loadStockAlerts>> } }
  | { kind: "patients"; value: Patients } | { kind: "money"; value: Money }
  | { kind: "outstanding"; value: { receivables: Receivables; payables: Payables } };

export async function load(kind: ReportKind, p: Period): Promise<Data> {
  switch (kind) {
    case "volume": return { kind, value: await loadVolume(p) };
    case "consultations": return { kind, value: await loadConsultations(p) };
    case "laboratory": return { kind, value: await loadLaboratory(p) };
    case "revenue": return { kind, value: await loadRevenue(p) };
    case "expenses": return { kind, value: await loadExpenses(p) };
    case "inventory": {
      const [inventory, alerts] = await Promise.all([loadInventory(p), loadStockAlerts(p.organizationId)]);
      return { kind, value: { ...inventory, alerts } };
    }
    case "patients": return { kind, value: await loadPatients(p) };
    case "money": return { kind, value: await loadMoney(p) };
    case "outstanding": {
      const [receivables, payables] = await Promise.all([accountsReceivable(p.organizationId, p.facilityId),
        accountsPayable(p.organizationId, p.facilityId)]);
      return { kind, value: { receivables, payables } };
    }
  }
}

