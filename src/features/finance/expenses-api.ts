import { siteDate } from "@/features/appointments/api";
import { shrinkPhoto } from "@/features/imports/api";
import { FILES_BUCKET } from "@/features/settings/api";
import { getSupabase } from "@/lib/supabase";
import type { CurrencyCode } from "@/lib/money";
export { canUseExpenses } from "@/features/finance/access";

/** 07.01-07.04: expense categories, expenses and their approval, the transaction register. */
export type ExpenseStatus = "pending" | "approved" | "rejected" | "cancelled" | "paid";
export type Method = "cash" | "mobile_money" | "card" | "bank_transfer";
export interface Category { id: string; name: string; archived: boolean; rowVersion: number }
export interface Expense {
  id: string; expenseNumber: string; facilityId: string; siteName: string; timezone: string; categoryId: string; categoryName: string;
  description: string; amountMinor: number; currency: CurrencyCode; spentOn: string; payee: string | null; status: ExpenseStatus;
  mine: boolean; requestedByName: string; requestedAt: string; decidedByName: string | null; decidedAt: string | null;
  decisionNote: string | null; paidByName: string | null; paidAt: string | null; method: Method | null; provider: string | null;
  reference: string | null; inRegister: boolean; rowVersion: number; canDecide: boolean; canPay: boolean; canCancel: boolean;
  /** How the person who asked says it is paid; undefined on a database older than Home, part 2 (TD-340). */
  paidFrom?: Method | null;
  hasReceipt: boolean;
}
interface ExpenseJson {
  id: string; expense_number: string; facility_id: string; site_name: string; timezone: string; category_id: string;
  category_name: string; description: string; amount_minor: number; currency: CurrencyCode; spent_on: string; payee: string | null;
  status: ExpenseStatus; mine: boolean; requested_by_name: string; requested_at: string; decided_by_name: string | null;
  decided_at: string | null; decision_note: string | null; paid_by_name: string | null; paid_at: string | null; method: Method | null;
  provider: string | null; reference: string | null; in_register: boolean; row_version: number; can_decide: boolean;
  can_pay: boolean; can_cancel: boolean; paid_from?: Method | null; has_receipt?: boolean;
}
const toExpense = (e: ExpenseJson): Expense => ({
  id: e.id, expenseNumber: e.expense_number, facilityId: e.facility_id, siteName: e.site_name, timezone: e.timezone,
  categoryId: e.category_id, categoryName: e.category_name, description: e.description, amountMinor: Number(e.amount_minor),
  currency: e.currency, spentOn: e.spent_on, payee: e.payee, status: e.status, mine: e.mine, requestedByName: e.requested_by_name,
  requestedAt: e.requested_at, decidedByName: e.decided_by_name, decidedAt: e.decided_at, decisionNote: e.decision_note,
  paidByName: e.paid_by_name, paidAt: e.paid_at, method: e.method, provider: e.provider, reference: e.reference,
  inRegister: e.in_register, rowVersion: e.row_version, canDecide: e.can_decide, canPay: e.can_pay, canCancel: e.can_cancel,
  paidFrom: e.paid_from, hasReceipt: e.has_receipt ?? false,
});
const toCategory = (c: { id: string; name: string; archived: boolean; row_version: number }): Category =>
  ({ id: c.id, name: c.name, archived: c.archived, rowVersion: c.row_version });

async function call<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await getSupabase().rpc(name, args);
  if (error) throw error;
  return data as T;
}

export const listCategories = (organizationId: string) =>
  call<{ id: string; name: string; archived: boolean; row_version: number }[]>("list_expense_categories",
    { p_organization_id: organizationId }).then((r) => r.map(toCategory));
export const saveCategory = (organizationId: string, c: { id?: string; rowVersion?: number; name: string; archived?: boolean },
  idempotencyKey: string) =>
  call<{ id: string; name: string; archived: boolean; row_version: number }>("save_expense_category", {
    p_organization_id: organizationId, p_category_id: c.id ?? null, p_row_version: c.rowVersion ?? null, p_name: c.name,
    p_archived: c.archived ?? false, p_idempotency_key: idempotencyKey }).then(toCategory);

export const createExpense = (organizationId: string, e: { facilityId: string; categoryId: string; description: string;
  amountMinor: number; spentOn: string; payee: string }, idempotencyKey: string) =>
  call<ExpenseJson>("create_expense", { p_organization_id: organizationId, p_facility_id: e.facilityId, p_category_id: e.categoryId,
    p_description: e.description, p_amount_minor: e.amountMinor, p_spent_on: e.spentOn, p_payee: e.payee.trim() || null,
    p_idempotency_key: idempotencyKey }).then(toExpense);
/** What the short form offers (09.15). A card is not something the clinic spends from. */
export const PAID_FROM = ["cash", "mobile_money", "bank_transfer"] as const satisfies readonly Method[];
export type PaidFrom = (typeof PAID_FROM)[number];

/**
 * Record expense (09.15): spent today, and how it is paid. A database older than this app has only the long form (TD-340): the
 * expense is recorded all the same, without how it is paid (`paidFrom` is then undefined).
 */
export async function recordExpense(organizationId: string, e: { facilityId: string; categoryId: string; description: string; amountMinor: number;
  paidFrom: PaidFrom; today: string }, idempotencyKey: string): Promise<Expense> {
  try {
    return await call<ExpenseJson>("record_expense", { p_organization_id: organizationId, p_facility_id: e.facilityId, p_category_id: e.categoryId,
      p_description: e.description, p_amount_minor: e.amountMinor, p_paid_from: e.paidFrom, p_idempotency_key: idempotencyKey }).then(toExpense);
  } catch (caught) {
    if ((caught as { code?: unknown } | null)?.code !== "PGRST202") throw caught;
    return createExpense(organizationId, { ...e, spentOn: e.today, payee: "" }, idempotencyKey);
  }
}

const RECEIPT_TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
export const RECEIPT_ACCEPT = Object.keys(RECEIPT_TYPES).join(",");
const RECEIPT_MAX_BYTES = 10 * 1024 * 1024;

/** Upload the photo, then record it. The caller keeps the id and the key for a retry, so a lost answer never makes two. */
export async function addExpenseReceipt(organizationId: string, expenseId: string, photo: File, attempt: { receiptId: string; idempotencyKey: string }) {
  const file = await shrinkPhoto(photo);
  const extension = RECEIPT_TYPES[file.type];
  if (!extension || file.size === 0 || file.size > RECEIPT_MAX_BYTES) throw new Error("INVALID_FILE");
  const path = `org/${organizationId}/expenses/${expenseId}/${attempt.receiptId}.${extension}`;
  const upload = await getSupabase().storage.from(FILES_BUCKET).upload(path, file, { contentType: file.type, upsert: false });
  if (upload.error && !/exists|duplicate/i.test(upload.error.message)) throw upload.error;
  return call<ExpenseJson>("add_expense_receipt", { p_organization_id: organizationId, p_expense_id: expenseId, p_receipt_id: attempt.receiptId,
    p_idempotency_key: attempt.idempotencyKey }).then(toExpense);
}

/** Log the opening, then get a link valid for 5 minutes. */
export async function openExpenseReceipt(organizationId: string, expenseId: string): Promise<string> {
  const { storage_path } = await call<{ storage_path: string }>("open_expense_receipt", { p_organization_id: organizationId, p_expense_id: expenseId });
  const signed = await getSupabase().storage.from(FILES_BUCKET).createSignedUrl(storage_path, 300);
  if (signed.error || !signed.data) throw signed.error ?? new Error("NOT_FOUND");
  return signed.data.signedUrl;
}

/** An expense this person recorded on that day, by the clinic's clock. */
export const isMyExpenseOf = (e: Pick<Expense, "mine" | "requestedAt" | "timezone">, day: string) =>
  e.mine && siteDate(e.requestedAt, e.timezone) === day;

export const decideExpense = (organizationId: string, e: Expense, approve: boolean, note: string, idempotencyKey: string) =>
  call<ExpenseJson>("decide_expense", { p_organization_id: organizationId, p_expense_id: e.id, p_row_version: e.rowVersion,
    p_approve: approve, p_note: note.trim() || null, p_idempotency_key: idempotencyKey }).then(toExpense);
export const cancelExpense = (organizationId: string, e: Expense, idempotencyKey: string) =>
  call<ExpenseJson>("cancel_expense", { p_organization_id: organizationId, p_expense_id: e.id, p_row_version: e.rowVersion,
    p_idempotency_key: idempotencyKey }).then(toExpense);
export const payExpense = (organizationId: string, e: Expense, p: { method: Method; provider: string; reference: string },
  idempotencyKey: string) =>
  call<ExpenseJson>("pay_expense", { p_organization_id: organizationId, p_expense_id: e.id, p_row_version: e.rowVersion,
    p_method: p.method, p_provider: p.method === "mobile_money" ? p.provider : null, p_reference: p.reference.trim() || null,
    p_idempotency_key: idempotencyKey }).then(toExpense);
export const listExpenses = (organizationId: string, facilityId: string | null, from: string, to: string) =>
  call<{ currency: CurrencyCode; expenses: ExpenseJson[] }>("list_expenses", { p_organization_id: organizationId,
    p_facility_id: facilityId, p_from: from, p_to: to }).then((r) => r.expenses.map(toExpense));

export type Account = Method | "patient_revenue" | "patient_refunds" | "expenses";
export const METHOD_ACCOUNTS: Method[] = ["cash", "mobile_money", "card", "bank_transfer"];
export interface Entry {
  id: string; kind: "payment" | "refund" | "reversal" | "expense" | "supplier_payment"; reference: string | null; occurredAt: string; siteName: string;
  timezone: string; byName: string | null; inRegister: boolean;
  lines: { account: Account; debitMinor: number; creditMinor: number; categoryName: string | null }[];
}
export interface Register {
  currency: CurrencyCode; count: number; entries: Entry[];
  totals: Partial<Record<Account, { debitMinor: number; creditMinor: number }>>;
}
export const transactionRegister = (organizationId: string, facilityId: string | null, from: string, to: string) =>
  call<{ currency: CurrencyCode; count: number; totals: Record<string, { debit_minor: number; credit_minor: number }>;
    entries: { id: string; kind: Entry["kind"]; reference: string | null; occurred_at: string; site_name: string; timezone: string;
      by_name: string | null; in_register: boolean;
      lines: { account: Account; debit_minor: number; credit_minor: number; category_name: string | null }[] }[] }>(
    "transaction_register", { p_organization_id: organizationId, p_facility_id: facilityId, p_from: from, p_to: to })
    .then((r): Register => ({
      currency: r.currency, count: Number(r.count),
      totals: Object.fromEntries(Object.entries(r.totals).map(([k, v]) =>
        [k, { debitMinor: Number(v.debit_minor), creditMinor: Number(v.credit_minor) }])),
      entries: r.entries.map((e) => ({ id: e.id, kind: e.kind, reference: e.reference, occurredAt: e.occurred_at, siteName: e.site_name,
        timezone: e.timezone, byName: e.by_name, inRegister: e.in_register,
        lines: e.lines.map((l) => ({ account: l.account, debitMinor: Number(l.debit_minor), creditMinor: Number(l.credit_minor),
          categoryName: l.category_name })) })),
    }));
