import { getSupabase } from "@/lib/supabase";
import type { CurrencyCode } from "@/lib/money";
import type { Method } from "./expenses-api";

/** 07.09-07.14: suppliers, supplier bills and payments, receivables, payables, statement, cash flow, export. */
export type BillStatus = "pending" | "approved" | "rejected" | "cancelled" | "partially_paid" | "paid";

async function call<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await getSupabase().rpc(name, args);
  if (error) throw error;
  return data as T;
}

export interface Supplier { id: string; name: string; phone: string | null; note: string | null; archived: boolean; rowVersion: number }
type SupplierJson = { id: string; name: string; phone: string | null; note: string | null; archived: boolean; row_version: number };
const toSupplier = (s: SupplierJson): Supplier =>
  ({ id: s.id, name: s.name, phone: s.phone, note: s.note, archived: s.archived, rowVersion: s.row_version });

export const listSuppliers = (organizationId: string) =>
  call<SupplierJson[]>("list_suppliers", { p_organization_id: organizationId }).then((r) => r.map(toSupplier));
export const saveSupplier = (organizationId: string, s: { id?: string; rowVersion?: number; name: string; phone?: string | null;
  note?: string | null; archived?: boolean }, idempotencyKey: string) =>
  call<SupplierJson>("save_supplier", { p_organization_id: organizationId, p_supplier_id: s.id ?? null, p_row_version: s.rowVersion ?? null,
    p_name: s.name, p_phone: s.phone?.trim() || null, p_note: s.note?.trim() || null, p_archived: s.archived ?? false,
    p_idempotency_key: idempotencyKey }).then(toSupplier);

export interface BillPayment { id: string; amountMinor: number; method: Method; reference: string | null; paidAt: string;
  inRegister: boolean; paidByName: string | null }
export interface Bill {
  id: string; billNumber: string; facilityId: string; siteName: string; timezone: string; supplierId: string; supplierName: string;
  supplierReference: string | null; categoryId: string; categoryName: string; description: string; amountMinor: number;
  paidMinor: number; dueMinor: number; currency: CurrencyCode; billDate: string; dueDate: string; status: BillStatus; mine: boolean;
  requestedByName: string; requestedAt: string; decidedByName: string | null; decidedAt: string | null; decisionNote: string | null;
  rowVersion: number; payments: BillPayment[]; canDecide: boolean; canPay: boolean; canCancel: boolean;
}
interface BillJson {
  id: string; bill_number: string; facility_id: string; site_name: string; timezone: string; supplier_id: string; supplier_name: string;
  supplier_reference: string | null; category_id: string; category_name: string; description: string; amount_minor: number;
  paid_minor: number; due_minor: number; currency: CurrencyCode; bill_date: string; due_date: string; status: BillStatus; mine: boolean;
  requested_by_name: string; requested_at: string; decided_by_name: string | null; decided_at: string | null;
  decision_note: string | null; row_version: number; can_decide: boolean; can_pay: boolean; can_cancel: boolean;
  payments: { id: string; amount_minor: number; method: Method; reference: string | null; paid_at: string; in_register: boolean;
    paid_by_name: string | null }[];
}
const toBill = (b: BillJson): Bill => ({
  id: b.id, billNumber: b.bill_number, facilityId: b.facility_id, siteName: b.site_name, timezone: b.timezone, supplierId: b.supplier_id,
  supplierName: b.supplier_name, supplierReference: b.supplier_reference, categoryId: b.category_id, categoryName: b.category_name,
  description: b.description, amountMinor: Number(b.amount_minor), paidMinor: Number(b.paid_minor), dueMinor: Number(b.due_minor),
  currency: b.currency, billDate: b.bill_date, dueDate: b.due_date, status: b.status, mine: b.mine,
  requestedByName: b.requested_by_name, requestedAt: b.requested_at, decidedByName: b.decided_by_name, decidedAt: b.decided_at,
  decisionNote: b.decision_note, rowVersion: b.row_version, canDecide: b.can_decide, canPay: b.can_pay, canCancel: b.can_cancel,
  payments: b.payments.map((p) => ({ id: p.id, amountMinor: Number(p.amount_minor), method: p.method, reference: p.reference,
    paidAt: p.paid_at, inRegister: p.in_register, paidByName: p.paid_by_name })),
});

export const createBill = (organizationId: string, b: { facilityId: string; supplierId: string; supplierReference: string;
  categoryId: string; description: string; amountMinor: number; billDate: string; dueDate: string }, idempotencyKey: string) =>
  call<BillJson>("create_supplier_bill", { p_organization_id: organizationId, p_facility_id: b.facilityId, p_supplier_id: b.supplierId,
    p_supplier_reference: b.supplierReference.trim() || null, p_category_id: b.categoryId, p_description: b.description,
    p_amount_minor: b.amountMinor, p_bill_date: b.billDate, p_due_date: b.dueDate, p_idempotency_key: idempotencyKey }).then(toBill);
export const decideBill = (organizationId: string, b: Bill, approve: boolean, note: string, idempotencyKey: string) =>
  call<BillJson>("decide_supplier_bill", { p_organization_id: organizationId, p_bill_id: b.id, p_row_version: b.rowVersion,
    p_approve: approve, p_note: note.trim() || null, p_idempotency_key: idempotencyKey }).then(toBill);
export const cancelBill = (organizationId: string, b: Bill, idempotencyKey: string) =>
  call<BillJson>("cancel_supplier_bill", { p_organization_id: organizationId, p_bill_id: b.id, p_row_version: b.rowVersion,
    p_idempotency_key: idempotencyKey }).then(toBill);
export const payBill = (organizationId: string, b: Bill, p: { amountMinor: number; method: Method; provider: string; reference: string },
  idempotencyKey: string) =>
  call<BillJson>("pay_supplier_bill", { p_organization_id: organizationId, p_bill_id: b.id, p_row_version: b.rowVersion,
    p_amount_minor: p.amountMinor, p_method: p.method, p_provider: p.method === "mobile_money" ? p.provider : null,
    p_reference: p.reference.trim() || null, p_idempotency_key: idempotencyKey }).then(toBill);
export const listBills = (organizationId: string, facilityId: string | null, from: string, to: string) =>
  call<{ bills: BillJson[] }>("list_supplier_bills", { p_organization_id: organizationId, p_facility_id: facilityId,
    p_from: from, p_to: to }).then((r) => r.bills.map(toBill));

// Reports: amounts come back as numbers (bigint in JSON); Number() guards against strings.
const num = (v: unknown) => Number(v ?? 0);
export interface Receivables {
  currency: CurrencyCode; totalMinor: number; count: number; buckets: Record<"d0_30" | "d31_60" | "d61_90" | "d90_plus", number>;
  /** patientNumber is null on a counter sale (11.01 part 2). */
  invoices: { id: string; invoiceNumber: string; patientNumber: string | null; issuedAt: string; siteName: string; timezone: string;
    totalMinor: number; paidMinor: number; dueMinor: number; days: number }[];
}
export const RECEIVABLE_BUCKETS = ["d0_30", "d31_60", "d61_90", "d90_plus"] as const;
export const PAYABLE_BUCKETS = ["not_due", "d1_30", "d31_60", "d61_90", "d90_plus"] as const;
const buckets = <K extends string>(keys: readonly K[], raw: Record<string, unknown>) =>
  Object.fromEntries(keys.map((k) => [k, num(raw[k])])) as Record<K, number>;

export const accountsReceivable = (organizationId: string, facilityId: string | null) =>
  call<{ currency: CurrencyCode; total_minor: number; count: number; buckets: Record<string, number>;
    invoices: { id: string; invoice_number: string; patient_number: string | null; issued_at: string; site_name: string; timezone: string;
      total_minor: number; paid_minor: number; due_minor: number; days: number }[] }>("accounts_receivable",
    { p_organization_id: organizationId, p_facility_id: facilityId })
    .then((r): Receivables => ({ currency: r.currency, totalMinor: num(r.total_minor), count: num(r.count),
      buckets: buckets(RECEIVABLE_BUCKETS, r.buckets),
      invoices: r.invoices.map((i) => ({ id: i.id, invoiceNumber: i.invoice_number, patientNumber: i.patient_number, issuedAt: i.issued_at,
        siteName: i.site_name, timezone: i.timezone, totalMinor: num(i.total_minor), paidMinor: num(i.paid_minor),
        dueMinor: num(i.due_minor), days: num(i.days) })) }));

export interface Payables {
  currency: CurrencyCode; totalMinor: number; count: number; buckets: Record<(typeof PAYABLE_BUCKETS)[number], number>;
  suppliers: { supplierName: string; bills: number; dueMinor: number; overdueMinor: number }[];
  bills: { id: string; billNumber: string; supplierName: string; supplierReference: string | null; dueDate: string;
    amountMinor: number; paidMinor: number; dueMinor: number; lateDays: number }[];
}
export const accountsPayable = (organizationId: string, facilityId: string | null) =>
  call<{ currency: CurrencyCode; total_minor: number; count: number; buckets: Record<string, number>;
    suppliers: { supplier_name: string; bills: number; due_minor: number; overdue_minor: number }[];
    bills: { id: string; bill_number: string; supplier_name: string; supplier_reference: string | null; due_date: string;
      amount_minor: number; paid_minor: number; due_minor: number; late_days: number }[] }>("accounts_payable",
    { p_organization_id: organizationId, p_facility_id: facilityId })
    .then((r): Payables => ({ currency: r.currency, totalMinor: num(r.total_minor), count: num(r.count),
      buckets: buckets(PAYABLE_BUCKETS, r.buckets),
      suppliers: r.suppliers.map((s) => ({ supplierName: s.supplier_name, bills: num(s.bills), dueMinor: num(s.due_minor),
        overdueMinor: num(s.overdue_minor) })),
      bills: r.bills.map((b) => ({ id: b.id, billNumber: b.bill_number, supplierName: b.supplier_name,
        supplierReference: b.supplier_reference, dueDate: b.due_date, amountMinor: num(b.amount_minor), paidMinor: num(b.paid_minor),
        dueMinor: num(b.due_minor), lateDays: num(b.late_days) })) }));

export interface Statement {
  currency: CurrencyCode; receivedMinor: number; reversedMinor: number; refundedMinor: number; netRevenueMinor: number;
  expenses: { categoryName: string; amountMinor: number }[]; expensesMinor: number; resultMinor: number;
  billed: { category: string; amountMinor: number }[]; discountsMinor: number;
}
export const financeStatement = (organizationId: string, facilityId: string | null, from: string, to: string) =>
  call<Record<string, unknown> & { currency: CurrencyCode; expenses: { category_name: string; amount_minor: number }[];
    billed: { category: string; amount_minor: number }[] }>("finance_statement",
    { p_organization_id: organizationId, p_facility_id: facilityId, p_from: from, p_to: to })
    .then((r): Statement => ({ currency: r.currency, receivedMinor: num(r.received_minor), reversedMinor: num(r.reversed_minor),
      refundedMinor: num(r.refunded_minor), netRevenueMinor: num(r.net_revenue_minor), expensesMinor: num(r.expenses_minor),
      resultMinor: num(r.result_minor), discountsMinor: num(r.discounts_minor),
      expenses: r.expenses.map((e) => ({ categoryName: e.category_name, amountMinor: num(e.amount_minor) })),
      billed: r.billed.map((b) => ({ category: b.category, amountMinor: num(b.amount_minor) })) }));

export interface CashFlow {
  currency: CurrencyCode; grain: "day" | "month";
  rows: { period: string; inMinor: number; outMinor: number; netMinor: number; runningMinor: number;
    methods: Partial<Record<Method, { inMinor: number; outMinor: number }>> }[];
}
export const cashFlow = (organizationId: string, facilityId: string | null, from: string, to: string) =>
  call<{ currency: CurrencyCode; grain: "day" | "month"; rows: { period: string; in_minor: number; out_minor: number; net_minor: number;
    running_minor: number; methods: Record<string, { in_minor: number; out_minor: number }> }[] }>("cash_flow",
    { p_organization_id: organizationId, p_facility_id: facilityId, p_from: from, p_to: to })
    .then((r): CashFlow => ({ currency: r.currency, grain: r.grain,
      rows: r.rows.map((x) => ({ period: x.period, inMinor: num(x.in_minor), outMinor: num(x.out_minor), netMinor: num(x.net_minor),
        runningMinor: num(x.running_minor),
        methods: Object.fromEntries(Object.entries(x.methods).map(([k, v]) => [k, { inMinor: num(v.in_minor), outMinor: num(v.out_minor) }])) })) }));

export type ExportKind = "transactions" | "expenses" | "supplier_bills" | "receivables";
export const EXPORT_KINDS: ExportKind[] = ["transactions", "expenses", "supplier_bills", "receivables"];
export const exportFinance = (organizationId: string, kind: ExportKind, facilityId: string | null, from: string, to: string) =>
  call<{ columns: string[]; rows: unknown[][] }>("export_finance", { p_organization_id: organizationId, p_kind: kind,
    p_facility_id: facilityId, p_from: from, p_to: to });

/**
 * A CSV a spreadsheet opens: `;` in French (Excel's French separator), `,` in English; quoted when needed; BOM for accents.
 * Text starting with = + - @ gets a leading ' so a spreadsheet never runs it as a formula.
 */
export function toCsv(columns: string[], rows: unknown[][], separator: ";" | ","): string {
  const cell = (v: unknown) => {
    let s = v === null || v === undefined ? "" : String(v);
    if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /["\r\n]/.test(s) || s.includes(separator) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return "\uFEFF" + [columns, ...rows].map((r) => r.map(cell).join(separator)).join("\r\n") + "\r\n";
}
