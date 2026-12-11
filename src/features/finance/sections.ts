import type { TranslationKey } from "@/lib/i18n";
import { canOverseeCash, canUseExpenses, canViewBilling } from "./access";

export type FinanceSection = {
  key: "cashier" | "invoices" | "expenses" | "revenue";
  label: TranslationKey;
  /** The addresses that belong to this part (its pages and their detail pages). */
  prefixes: string[];
  pages: { to: string; label: TranslationKey }[];
};

/** The parts of Finance the person may use, each with the pages they may open, in menu order. */
export function financeSections(p: Set<string> | undefined): FinanceSection[] {
  const has = (key: string) => !!p?.has(key);
  const sections: FinanceSection[] = [
    { key: "cashier", label: "finance.tabCashier", prefixes: ["/finance/cash", "/finance/sessions", "/finance/discrepancies"], pages: [
      ...(has("cash_session.open") ? [{ to: "/finance/cash", label: "cash.tabMine" as const }] : []),
      ...(canOverseeCash(p) ? [{ to: "/finance/sessions", label: "cash.tabSessions" as const },
        { to: "/finance/discrepancies", label: "cash.tabDiscrepancies" as const }] : []),
    ] },
    { key: "invoices", label: "finance.tabInvoices", prefixes: ["/finance/invoices"], pages: [
      ...(canViewBilling(p) ? [{ to: "/finance/invoices", label: "billing.tabDesk" as const }] : []),
    ] },
    { key: "expenses", label: "finance.tabExpenses", prefixes: ["/finance/expenses", "/finance/suppliers"], pages: [
      ...(canUseExpenses(p) ? [{ to: "/finance/expenses", label: "expense.tab" as const },
        { to: "/finance/suppliers", label: "supplier.tab" as const }] : []),
    ] },
    { key: "revenue", label: "finance.tabRevenue", prefixes: ["/finance/reports", "/finance/transactions", "/finance/lab-revenue"], pages: [
      ...(has("finance.reports.read") || has("data.export") ? [{ to: "/finance/reports", label: "report.tab" as const }] : []),
      ...(has("finance.reports.read") ? [{ to: "/finance/transactions", label: "journal.tab" as const },
        { to: "/finance/lab-revenue", label: "lab.tabRevenue" as const }] : []),
    ] },
  ];
  return sections.filter((s) => s.pages.length > 0);
}

/** /finance: the first page the person may use, or null when Finance has nothing for them. */
export function financeHome(permissions: Set<string> | undefined): string | null {
  return financeSections(permissions)[0]?.pages[0]?.to ?? null;
}
