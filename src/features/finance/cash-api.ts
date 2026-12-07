import { getSupabase } from "@/lib/supabase";
import type { CurrencyCode } from "@/lib/money";

/** 07.05-07.08: cash registers (cash sessions). */
export type SessionStatus = "open" | "closed" | "reconciled";

/** The owner's view of registers (all cashiers). */
export const canOverseeCash = (permissions: Set<string> | undefined) =>
  !!permissions?.has("cash_session.reconcile") || !!permissions?.has("finance.reports.read");

export interface CashSession {
  id: string; facilityId: string; siteName: string; timezone: string; cashierName: string; mine: boolean;
  status: SessionStatus; currency: CurrencyCode; openingFloatMinor: number; openedAt: string; openNote: string | null;
  closedAt: string | null; countedMinor: number | null; closeNote: string | null; reconciledAt: string | null;
  reconciledByName: string | null; reconcileNote: string | null; rowVersion: number; receipts: number;
  /** Null while the register is open, for its cashier (blind count). */
  cashInMinor: number | null; cashOutMinor: number | null; expectedMinor: number | null; differenceMinor: number | null;
  otherMethods: Record<string, number> | null;
}
export interface SessionDetail extends CashSession {
  canReconcile: boolean;
  receiptList: { id: string; receiptNumber: string; receivedAt: string; totalMinor: number; cashMinor: number; reversed: boolean;
    reversedAfterClose: boolean }[] | null;
  refundList: { id: string; amountMinor: number; refundedAt: string; invoiceNumber: string | null }[] | null;
  expenseList: { id: string; expenseNumber: string; amountMinor: number; paidAt: string; categoryName: string }[] | null;
  supplierPaymentList: { id: string; billNumber: string; amountMinor: number; paidAt: string; supplierName: string }[] | null;
}

interface SessionJson {
  id: string; facility_id: string; site_name: string; timezone: string; cashier_name: string; mine: boolean; status: SessionStatus;
  currency: CurrencyCode; opening_float_minor: number; opened_at: string; open_note: string | null; closed_at: string | null;
  counted_minor: number | null; close_note: string | null; reconciled_at: string | null; reconciled_by_name: string | null;
  reconcile_note: string | null; row_version: number; receipts: number; cash_in_minor: number | null; cash_out_minor: number | null;
  expected_minor: number | null; difference_minor: number | null; other_methods: Record<string, number> | null;
}
interface DetailJson extends SessionJson {
  can_reconcile: boolean;
  receipt_list: { id: string; receipt_number: string; received_at: string; total_minor: number; cash_minor: number; reversed: boolean;
    reversed_after_close: boolean | null }[] | null;
  refund_list: { id: string; amount_minor: number; refunded_at: string; invoice_number: string | null }[] | null;
  expense_list?: { id: string; expense_number: string; amount_minor: number; paid_at: string; category_name: string }[] | null;
  supplier_payment_list?: { id: string; bill_number: string; amount_minor: number; paid_at: string; supplier_name: string }[] | null;
}

const num = (v: number | null | undefined) => (v === null || v === undefined ? null : Number(v));
const toSession = (s: SessionJson): CashSession => ({
  id: s.id, facilityId: s.facility_id, siteName: s.site_name, timezone: s.timezone, cashierName: s.cashier_name, mine: s.mine,
  status: s.status, currency: s.currency, openingFloatMinor: Number(s.opening_float_minor), openedAt: s.opened_at,
  openNote: s.open_note, closedAt: s.closed_at, countedMinor: num(s.counted_minor), closeNote: s.close_note,
  reconciledAt: s.reconciled_at, reconciledByName: s.reconciled_by_name, reconcileNote: s.reconcile_note,
  rowVersion: s.row_version, receipts: Number(s.receipts), cashInMinor: num(s.cash_in_minor), cashOutMinor: num(s.cash_out_minor),
  expectedMinor: num(s.expected_minor), differenceMinor: num(s.difference_minor),
  otherMethods: s.other_methods ? Object.fromEntries(Object.entries(s.other_methods).map(([k, v]) => [k, Number(v)])) : null,
});
const toDetail = (s: DetailJson): SessionDetail => ({
  ...toSession(s), canReconcile: s.can_reconcile,
  receiptList: s.receipt_list?.map((r) => ({ id: r.id, receiptNumber: r.receipt_number, receivedAt: r.received_at,
    totalMinor: Number(r.total_minor), cashMinor: Number(r.cash_minor), reversed: r.reversed,
    reversedAfterClose: !!r.reversed_after_close })) ?? null,
  refundList: s.refund_list?.map((r) => ({ id: r.id, amountMinor: Number(r.amount_minor), refundedAt: r.refunded_at,
    invoiceNumber: r.invoice_number })) ?? null,
  expenseList: s.expense_list?.map((e) => ({ id: e.id, expenseNumber: e.expense_number, amountMinor: Number(e.amount_minor),
    paidAt: e.paid_at, categoryName: e.category_name })) ?? null,
  supplierPaymentList: s.supplier_payment_list?.map((e) => ({ id: e.id, billNumber: e.bill_number,
    amountMinor: Number(e.amount_minor), paidAt: e.paid_at, supplierName: e.supplier_name })) ?? null,
});

async function call<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await getSupabase().rpc(name, args);
  if (error) throw error;
  return data as T;
}

export const openCashSession = (organizationId: string, facilityId: string, floatMinor: number, note: string, idempotencyKey: string) =>
  call<SessionJson>("open_cash_session", { p_organization_id: organizationId, p_facility_id: facilityId,
    p_opening_float_minor: floatMinor, p_note: note.trim() || null, p_idempotency_key: idempotencyKey }).then(toSession);

export const getMyCashSession = (organizationId: string, facilityId: string) =>
  call<{ open: SessionJson | null; last: SessionJson | null }>("get_my_cash_session",
    { p_organization_id: organizationId, p_facility_id: facilityId })
    .then((r) => ({ open: r.open ? toSession(r.open) : null, last: r.last ? toSession(r.last) : null }));

export const closeCashSession = (organizationId: string, session: CashSession, countedMinor: number, note: string,
  idempotencyKey: string) =>
  call<SessionJson>("close_cash_session", { p_organization_id: organizationId, p_session_id: session.id,
    p_row_version: session.rowVersion, p_counted_minor: countedMinor, p_note: note.trim() || null,
    p_idempotency_key: idempotencyKey }).then(toSession);

export const listCashSessions = (organizationId: string, facilityId: string | null, from: string, to: string) =>
  call<{ currency: CurrencyCode; sessions: SessionJson[] }>("list_cash_sessions", { p_organization_id: organizationId,
    p_facility_id: facilityId, p_from: from, p_to: to }).then((r) => r.sessions.map(toSession));

export const getCashSession = (organizationId: string, sessionId: string) =>
  call<DetailJson>("get_cash_session", { p_organization_id: organizationId, p_session_id: sessionId }).then(toDetail);

export const reconcileCashSession = (organizationId: string, session: CashSession, note: string, idempotencyKey: string) =>
  call<DetailJson>("reconcile_cash_session", { p_organization_id: organizationId, p_session_id: session.id,
    p_row_version: session.rowVersion, p_note: note.trim() || null, p_idempotency_key: idempotencyKey }).then(toDetail);

export interface Discrepancies {
  currency: CurrencyCode;
  cashiers: { cashierName: string; sessions: number; withDifference: number; shortMinor: number; overMinor: number; toCheck: number }[];
  differences: CashSession[];
  leftOpen: CashSession[];
  outside: { id: string; receiptNumber: string; receivedAt: string; siteName: string; timezone: string; receivedByName: string | null;
    cashMinor: number; reversed: boolean }[];
}
export const cashDiscrepancies = (organizationId: string, facilityId: string | null, from: string, to: string) =>
  call<{ currency: CurrencyCode; cashiers: { cashier_name: string; sessions: number; with_difference: number; short_minor: number;
    over_minor: number; to_check: number }[]; differences: SessionJson[]; left_open: SessionJson[];
    outside: { id: string; receipt_number: string; received_at: string; site_name: string; timezone: string;
      received_by_name: string | null; cash_minor: number; reversed: boolean }[] }>("cash_discrepancies",
    { p_organization_id: organizationId, p_facility_id: facilityId, p_from: from, p_to: to })
    .then((r): Discrepancies => ({
      currency: r.currency,
      cashiers: r.cashiers.map((c) => ({ cashierName: c.cashier_name, sessions: Number(c.sessions),
        withDifference: Number(c.with_difference), shortMinor: Number(c.short_minor), overMinor: Number(c.over_minor),
        toCheck: Number(c.to_check) })),
      differences: r.differences.map(toSession),
      leftOpen: r.left_open.map(toSession),
      outside: r.outside.map((o) => ({ id: o.id, receiptNumber: o.receipt_number, receivedAt: o.received_at, siteName: o.site_name,
        timezone: o.timezone, receivedByName: o.received_by_name, cashMinor: Number(o.cash_minor), reversed: o.reversed })),
    }));

/** XAF notes and coins, largest first, for the counting helper. */
export const XAF_DENOMINATIONS = [10000, 5000, 2000, 1000, 500, 100, 50, 25, 10, 5, 1] as const;
