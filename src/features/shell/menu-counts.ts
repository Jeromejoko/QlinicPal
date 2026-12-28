import { createContext, useContext } from "react";
import { getSupabase } from "@/lib/supabase";

export const APPROVAL_KINDS = ["billing", "expenses", "supplier_bills", "stock_adjustments", "stock_counts", "cash_sessions"] as const;
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];

/** What waits for this person at their site: numbers only. Zero where they have nothing to handle. */
export interface MenuCounts {
  approvals: Record<ApprovalKind, number>;
  stockLow: number;
  /** Tickets at "To give" on today's Pharmacy board. */
  toGive: number;
  /** A doctor's own consultations of earlier days never finished (UAT-18). */
  myToClose: number;
}
type Raw = Record<string, unknown>;
const n = (v: unknown) => Number(v ?? 0);

export function toMenuCounts(r: Raw): MenuCounts {
  const a = (r.approvals ?? {}) as Raw;
  return { approvals: Object.fromEntries(APPROVAL_KINDS.map((k) => [k, n(a[k])])) as Record<ApprovalKind, number>,
    stockLow: n(r.stock_low), toGive: n(r.to_give), myToClose: n(r.my_to_close) };
}
export const NO_COUNTS = toMenuCounts({});

export const stockCount = (c: MenuCounts) => c.stockLow + c.approvals.stock_adjustments + c.approvals.stock_counts;
export const financeCount = (c: MenuCounts) =>
  c.approvals.billing + c.approvals.expenses + c.approvals.supplier_bills + c.approvals.cash_sessions;

/** The number for one page inside Stock or Finance, so that the menu's number can be followed to its page. */
export function pageCount(c: MenuCounts, path: string): number {
  switch (path) {
    case "/stock/alerts": return c.stockLow;
    case "/stock/adjustments": return c.approvals.stock_adjustments;
    case "/stock/counts": return c.approvals.stock_counts;
    case "/finance/invoices": return c.approvals.billing;
    case "/finance/expenses": return c.approvals.expenses;
    case "/finance/suppliers": return c.approvals.supplier_bills;
    case "/finance/sessions": return c.approvals.cash_sessions;
    default: return 0;
  }
}

/** Who has something the menu counts; nobody else asks the server. */
export const COUNTED = ["discount.approve", "invoice.void", "refund.issue", "expense.approve", "stock.adjust.approve",
  "cash_session.reconcile", "stock.read", "stock.movement.post", "pharmacy.dispense", "visit.close_clinical"];

export async function loadMenuCounts(organizationId: string, facilityId: string): Promise<MenuCounts> {
  const args = { p_organization_id: organizationId, p_facility_id: facilityId };
  const { data, error } = await getSupabase().rpc("menu_counts", args);
  if (!error) return toMenuCounts(data as Raw);
  if (error.code !== "PGRST202") throw error;
  // TD-321: a database older than this app. The same numbers from the two commands Today used before; the prescriptions
  // of the last 30 days are not counted, because the board shows today only.
  const [summary, today] = await Promise.all([getSupabase().rpc("dashboard_summary", args), getSupabase().rpc("today_board", args)]);
  if (summary.error) throw summary.error;
  const board = (today.data ?? {}) as Raw;
  return toMenuCounts({ approvals: (summary.data as Raw).approvals, stock_low: board.stock_low, my_to_close: board.my_to_close });
}

export const MenuCountsContext = createContext<{ counts: MenuCounts; refresh: () => void }>({ counts: NO_COUNTS, refresh: () => undefined });
export const useMenuCounts = () => useContext(MenuCountsContext);
