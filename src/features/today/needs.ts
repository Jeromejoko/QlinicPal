import { APPROVAL_KINDS, type ApprovalKind, type DashboardSummary, type TodayCounts } from "@/features/dashboard/api";
import type { TranslationKey } from "@/lib/i18n";

const APPROVAL_LINKS: Record<ApprovalKind, string> = {
  billing: "/finance/invoices?view=approvals", expenses: "/finance/expenses", supplier_bills: "/finance/suppliers",
  stock_adjustments: "/stock/adjustments", stock_counts: "/stock/counts", cash_sessions: "/finance/sessions",
};
export interface Need { key: string; label: TranslationKey; count: number; to: string | null }

/** What waits for this person, with counts; only what is above zero. One small line on Today until the menu shows
 *  counts (screen standard, phase 5). */
export function needsAction(c: TodayCounts | null, d: DashboardSummary | null, labToConfirm: number): Need[] {
  const all: Need[] = [
    { key: "labConfirm", label: "today.needs.labConfirm", count: labToConfirm, to: "/lab/confirm" },
    ...APPROVAL_KINDS.map((k): Need => ({ key: k, label: `today.approval.${k}`, count: d?.approvals[k] ?? 0, to: APPROVAL_LINKS[k] })),
    // The results themselves are on the tickets ("Results ready") and behind the bell.
    { key: "labReview", label: "today.needs.labReview", count: d?.clinical?.myLabReady ?? 0, to: null },
    { key: "myToClose", label: "today.needs.myToClose", count: c?.myToClose ?? 0, to: "/today?view=backlog" },
    { key: "dispense", label: "today.needs.dispense", count: c?.toDispense ?? 0, to: "/pharmacy" },
    { key: "stock", label: "today.needs.stock", count: c?.stockLow ?? 0, to: "/stock/alerts" },
  ];
  return all.filter((n) => n.count > 0);
}
