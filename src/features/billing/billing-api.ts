import { getSupabase } from "@/lib/supabase";
import type { CurrencyCode } from "@/lib/money";

/** 04.03-04.08, 04.12: invoices of a visit, payments and receipts. */
export const PAYMENT_METHODS = ["cash", "mobile_money", "card", "bank_transfer"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const MOBILE_PROVIDERS = ["mtn", "orange", "other"] as const;
export type MobileProvider = (typeof MOBILE_PROVIDERS)[number];
export type BillingState = "not_billed" | "draft" | "to_pay" | "partly_paid" | "paid";
export type InvoiceStatus = "draft" | "issued" | "partially_paid" | "paid";

/** The full billing view (cashier, owner). Reception's invoice.read only shows "paid / not paid" in the queue. */
export const canViewBilling = (permissions: Set<string> | undefined) =>
  !!permissions?.has("invoice.read") &&
  (permissions.has("invoice.create") || permissions.has("payment.record") || permissions.has("invoice.void"));

export interface InvoiceItem { id: string; serviceId: string; description: string; unitPriceMinor: number; quantity: number; lineTotalMinor: number }
export interface Invoice {
  id: string; visitId: string; invoiceNumber: string | null; status: InvoiceStatus; currency: CurrencyCode;
  totalMinor: number; paidMinor: number; dueMinor: number; createdAt: string; issuedAt: string | null; issuedBy: string | null;
  rowVersion: number; items: InvoiceItem[];
}

interface InvoiceJson {
  id: string; visit_id: string; invoice_number: string | null; status: InvoiceStatus; currency: CurrencyCode;
  total_minor: number; paid_minor: number; due_minor: number; created_at: string; issued_at: string | null; issued_by: string | null;
  row_version: number; items: { id: string; service_id: string; description: string; unit_price_minor: number; quantity: number;
    line_total_minor: number }[];
}
// Amounts arrive as JSON numbers; any realistic amount is far below 2^53.
const toInvoice = (i: InvoiceJson): Invoice => ({
  id: i.id, visitId: i.visit_id, invoiceNumber: i.invoice_number, status: i.status, currency: i.currency,
  totalMinor: Number(i.total_minor), paidMinor: Number(i.paid_minor), dueMinor: Number(i.due_minor), createdAt: i.created_at,
  issuedAt: i.issued_at, issuedBy: i.issued_by, rowVersion: i.row_version,
  items: i.items.map((it) => ({ id: it.id, serviceId: it.service_id, description: it.description,
    unitPriceMinor: Number(it.unit_price_minor), quantity: it.quantity, lineTotalMinor: Number(it.line_total_minor) })),
});

export interface DeskVisit {
  visitId: string; ticketNumber: number; visitStatus: string; priority: string; checkedInAt: string;
  patient: { id: string; patientNumber: string; familyName: string; givenNames: string };
  billingState: BillingState; totalMinor: number; paidMinor: number; dueMinor: number; currency: CurrencyCode;
}

/** The billing desk: today's visits at a site (in the site's timezone) and their payment state. */
export async function listBillingVisits(organizationId: string, facilityId: string, date?: string): Promise<DeskVisit[]> {
  const { data, error } = await getSupabase().rpc("list_billing_visits", {
    p_organization_id: organizationId, p_facility_id: facilityId, ...(date ? { p_date: date } : {}),
  });
  if (error) throw error;
  return ((data ?? []) as Record<string, string | number>[]).map((r) => ({
    visitId: String(r.visit_id), ticketNumber: Number(r.ticket_number), visitStatus: String(r.visit_status), priority: String(r.priority),
    checkedInAt: String(r.checked_in_at),
    patient: { id: String(r.patient_id), patientNumber: String(r.patient_number), familyName: String(r.family_name), givenNames: String(r.given_names) },
    billingState: r.billing_state as BillingState, totalMinor: Number(r.total_minor), paidMinor: Number(r.paid_minor),
    dueMinor: Number(r.due_minor), currency: r.currency as CurrencyCode,
  }));
}

export interface VisitBilling {
  visit: { id: string; ticketNumber: number; ticketDate: string; status: string; priority: string; facilityName: string; timezone: string };
  patient: { id: string; patientNumber: string; familyName: string; givenNames: string };
  billingState: BillingState;
  paymentRequired: boolean;
  currency: CurrencyCode;
  /** What the patient still owes on their other visits (04.09). */
  otherDueMinor: number;
  invoices: Invoice[];
  receipts: { id: string; receiptNumber: string; totalMinor: number; receivedAt: string }[];
}

export async function getVisitBilling(organizationId: string, visitId: string): Promise<VisitBilling> {
  const { data, error } = await getSupabase().rpc("get_visit_billing", { p_organization_id: organizationId, p_visit_id: visitId });
  if (error) throw error;
  const r = data as {
    visit: { id: string; ticket_number: number; ticket_date: string; status: string; priority: string; facility_name: string; timezone: string };
    patient: { id: string; patient_number: string; family_name: string; given_names: string };
    billing_state: BillingState; payment_required: boolean; currency: CurrencyCode; other_due_minor: number; invoices: InvoiceJson[];
    receipts: { id: string; receipt_number: string; total_minor: number; received_at: string }[];
  };
  return {
    visit: { id: r.visit.id, ticketNumber: r.visit.ticket_number, ticketDate: r.visit.ticket_date, status: r.visit.status,
      priority: r.visit.priority, facilityName: r.visit.facility_name, timezone: r.visit.timezone },
    patient: { id: r.patient.id, patientNumber: r.patient.patient_number, familyName: r.patient.family_name, givenNames: r.patient.given_names },
    billingState: r.billing_state, paymentRequired: r.payment_required, currency: r.currency,
    otherDueMinor: Number(r.other_due_minor ?? 0), invoices: r.invoices.map(toInvoice),
    receipts: r.receipts.map((x) => ({ id: x.id, receiptNumber: x.receipt_number, totalMinor: Number(x.total_minor), receivedAt: x.received_at })),
  };
}

async function invoiceCall(name: string, args: Record<string, unknown>): Promise<Invoice> {
  const { data, error } = await getSupabase().rpc(name, args);
  if (error) throw error;
  return toInvoice(data as InvoiceJson);
}

export const startInvoice = (organizationId: string, visitId: string, idempotencyKey: string) =>
  invoiceCall("start_invoice", { p_organization_id: organizationId, p_visit_id: visitId, p_idempotency_key: idempotencyKey });

export const addInvoiceItem = (organizationId: string, invoice: Invoice, serviceId: string, quantity: number, idempotencyKey: string) =>
  invoiceCall("add_invoice_item", { p_organization_id: organizationId, p_invoice_id: invoice.id, p_row_version: invoice.rowVersion,
    p_service_id: serviceId, p_quantity: quantity, p_idempotency_key: idempotencyKey });

export const removeInvoiceItem = (organizationId: string, invoice: Invoice, itemId: string, idempotencyKey: string) =>
  invoiceCall("remove_invoice_item", { p_organization_id: organizationId, p_invoice_id: invoice.id, p_row_version: invoice.rowVersion,
    p_item_id: itemId, p_idempotency_key: idempotencyKey });

export const issueInvoice = (organizationId: string, invoice: Invoice, idempotencyKey: string) =>
  invoiceCall("issue_invoice", { p_organization_id: organizationId, p_invoice_id: invoice.id, p_row_version: invoice.rowVersion,
    p_idempotency_key: idempotencyKey });

export interface PaymentPart { method: PaymentMethod; amountMinor: number; provider: MobileProvider | null; reference: string }

export async function recordPayment(organizationId: string, invoice: Invoice, parts: PaymentPart[], idempotencyKey: string) {
  const { data, error } = await getSupabase().rpc("record_payment", {
    p_organization_id: organizationId, p_invoice_id: invoice.id, p_row_version: invoice.rowVersion,
    p_parts: parts.map((p) => ({
      method: p.method, amount_minor: p.amountMinor,
      ...(p.method === "mobile_money" ? { provider: p.provider } : {}),
      ...(p.reference.trim() ? { reference: p.reference.trim() } : {}),
    })),
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
  const r = data as { receipt_id: string; receipt_number: string; invoice: InvoiceJson };
  return { receiptId: r.receipt_id, receiptNumber: r.receipt_number, invoice: toInvoice(r.invoice) };
}

export interface Receipt {
  id: string; receiptNumber: string; currency: CurrencyCode; totalMinor: number; receivedAt: string; receivedBy: string | null;
  clinic: { name: string; logoPath: string | null };
  site: { name: string; address: string | null; phone: string | null; timezone: string };
  patient: { patientNumber: string; familyName: string; givenNames: string };
  parts: { method: PaymentMethod; provider: MobileProvider | null; reference: string | null; amountMinor: number }[];
  invoices: (Invoice & { paidNowMinor: number })[];
}

export async function getReceipt(organizationId: string, receiptId: string): Promise<Receipt> {
  const { data, error } = await getSupabase().rpc("get_receipt", { p_organization_id: organizationId, p_receipt_id: receiptId });
  if (error) throw error;
  const r = data as {
    id: string; receipt_number: string; currency: CurrencyCode; total_minor: number; received_at: string; received_by: string | null;
    clinic: { name: string; logo_path: string | null }; site: { name: string; address: string | null; phone: string | null; timezone: string };
    patient: { patient_number: string; family_name: string; given_names: string };
    parts: { method: PaymentMethod; provider: MobileProvider | null; reference: string | null; amount_minor: number }[];
    invoices: (InvoiceJson & { paid_now_minor: number })[];
  };
  return {
    id: r.id, receiptNumber: r.receipt_number, currency: r.currency, totalMinor: Number(r.total_minor), receivedAt: r.received_at,
    receivedBy: r.received_by, clinic: { name: r.clinic.name, logoPath: r.clinic.logo_path }, site: r.site,
    patient: { patientNumber: r.patient.patient_number, familyName: r.patient.family_name, givenNames: r.patient.given_names },
    parts: r.parts.map((p) => ({ method: p.method, provider: p.provider, reference: p.reference, amountMinor: Number(p.amount_minor) })),
    invoices: r.invoices.map((i) => ({ ...toInvoice(i), paidNowMinor: Number(i.paid_now_minor) })),
  };
}

export type PaymentTiming = "before_doctor" | "after_visit";

export async function updateBillingSettings(organizationId: string, rowVersion: number, timing: PaymentTiming, idempotencyKey: string) {
  const { data, error } = await getSupabase().rpc("update_billing_settings", {
    p_organization_id: organizationId, p_row_version: rowVersion, p_payment_timing: timing, p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
  return data as { payment_timing: PaymentTiming; row_version: number };
}

/** At most this many unpaid invoices are shown; the server sends one more to tell that there are more. */
export const UNPAID_LIMIT = 500;

export interface UnpaidInvoice {
  invoiceId: string; invoiceNumber: string; status: InvoiceStatus; issuedAt: string; visitId: string; ticketDate: string;
  ticketNumber: number; facilityId: string; facilityName: string;
  patient: { id: string; patientNumber: string; familyName: string; givenNames: string };
  totalMinor: number; paidMinor: number; dueMinor: number; currency: CurrencyCode;
}

/** 04.09: every invoice still owed at one site, or at every site the person works at, oldest first. */
export async function listUnpaidInvoices(organizationId: string, facilityId: string | null = null): Promise<UnpaidInvoice[]> {
  const { data, error } = await getSupabase().rpc("list_unpaid_invoices", { p_organization_id: organizationId, p_facility_id: facilityId });
  if (error) throw error;
  return ((data ?? []) as Record<string, string | number>[]).map((r) => ({
    invoiceId: String(r.invoice_id), invoiceNumber: String(r.invoice_number), status: r.status as InvoiceStatus,
    issuedAt: String(r.issued_at), visitId: String(r.visit_id), ticketDate: String(r.ticket_date), ticketNumber: Number(r.ticket_number),
    facilityId: String(r.facility_id), facilityName: String(r.facility_name),
    patient: { id: String(r.patient_id), patientNumber: String(r.patient_number), familyName: String(r.family_name), givenNames: String(r.given_names) },
    totalMinor: Number(r.total_minor), paidMinor: Number(r.paid_minor), dueMinor: Number(r.due_minor), currency: r.currency as CurrencyCode,
  }));
}

export interface PatientBilling {
  patient: { id: string; patientNumber: string; familyName: string; givenNames: string; status: string };
  currency: CurrencyCode;
  dueMinor: number;
  invoices: { id: string; visitId: string; invoiceNumber: string | null; status: InvoiceStatus; ticketDate: string; facilityName: string;
    timezone: string; createdAt: string; issuedAt: string | null; totalMinor: number; paidMinor: number; dueMinor: number; itemCount: number }[];
  receipts: { id: string; receiptNumber: string; receivedAt: string; totalMinor: number; facilityName: string; timezone: string;
    methods: PaymentMethod[] }[];
}

/** 04.13: a patient's invoices and receipts and what is still owed. Opening it is recorded in the audit log. */
export async function getPatientBilling(organizationId: string, patientId: string): Promise<PatientBilling> {
  const { data, error } = await getSupabase().rpc("get_patient_billing", { p_organization_id: organizationId, p_patient_id: patientId });
  if (error) throw error;
  const r = data as {
    patient: { id: string; patient_number: string; family_name: string; given_names: string; status: string };
    currency: CurrencyCode; due_minor: number;
    invoices: { id: string; visit_id: string; invoice_number: string | null; status: InvoiceStatus; ticket_date: string; facility_name: string;
      timezone: string; created_at: string; issued_at: string | null; total_minor: number; paid_minor: number; due_minor: number; item_count: number }[];
    receipts: { id: string; receipt_number: string; received_at: string; total_minor: number; facility_name: string; timezone: string;
      methods: PaymentMethod[] | null }[];
  };
  return {
    patient: { id: r.patient.id, patientNumber: r.patient.patient_number, familyName: r.patient.family_name,
      givenNames: r.patient.given_names, status: r.patient.status },
    currency: r.currency, dueMinor: Number(r.due_minor),
    invoices: r.invoices.map((i) => ({ id: i.id, visitId: i.visit_id, invoiceNumber: i.invoice_number, status: i.status,
      ticketDate: i.ticket_date, facilityName: i.facility_name, timezone: i.timezone, createdAt: i.created_at, issuedAt: i.issued_at,
      totalMinor: Number(i.total_minor), paidMinor: Number(i.paid_minor), dueMinor: Number(i.due_minor), itemCount: Number(i.item_count) })),
    receipts: r.receipts.map((x) => ({ id: x.id, receiptNumber: x.receipt_number, receivedAt: x.received_at, totalMinor: Number(x.total_minor),
      facilityName: x.facility_name, timezone: x.timezone, methods: x.methods ?? [] })),
  };
}
