import { accountsPayable, accountsReceivable, type Payables, type Receivables } from "@/features/finance/payables-api";
import {
  loadConsultations, loadExpenses, loadInventory, loadLaboratory, loadRevenue, loadVolume,
  type Consultations, type Expenses, type Inventory, type Laboratory, type Period, type ReportKind, type Revenue, type Volume,
} from "./api";

/** One loaded report, tagged with its kind. */
export type Data =
  | { kind: "volume"; value: Volume } | { kind: "consultations"; value: Consultations } | { kind: "laboratory"; value: Laboratory }
  | { kind: "revenue"; value: Revenue } | { kind: "expenses"; value: Expenses } | { kind: "inventory"; value: Inventory }
  | { kind: "outstanding"; value: { receivables: Receivables; payables: Payables } };

export async function load(kind: ReportKind, p: Period): Promise<Data> {
  switch (kind) {
    case "volume": return { kind, value: await loadVolume(p) };
    case "consultations": return { kind, value: await loadConsultations(p) };
    case "laboratory": return { kind, value: await loadLaboratory(p) };
    case "revenue": return { kind, value: await loadRevenue(p) };
    case "expenses": return { kind, value: await loadExpenses(p) };
    case "inventory": return { kind, value: await loadInventory(p) };
    case "outstanding": {
      const [receivables, payables] = await Promise.all([accountsReceivable(p.organizationId, p.facilityId),
        accountsPayable(p.organizationId, p.facilityId)]);
      return { kind, value: { receivables, payables } };
    }
  }
}

