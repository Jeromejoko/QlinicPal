import { getSupabase } from "@/lib/supabase";
import type { CurrencyCode } from "@/lib/money";
import { GATE_OUTCOMES, oneOf, UNPAID_REASONS, type GateOutcome, type UnpaidReason } from "@/features/board/stages";
export { canViewBilling } from "@/features/finance/access";

/** 04.03-04.08, 04.12: invoices of a visit, payments and receipts. */
export const PAYMENT_METHODS = ["cash", "mobile_money", "card", "bank_transfer"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const MOBILE_PROVIDERS = ["mtn", "orange", "other"] as const;
export type MobileProvider = (typeof MOBILE_PROVIDERS)[number];
export type BillingState = "not_billed" | "draft" | "to_pay" | "partly_paid" | "paid";
export type InvoiceStatus = "draft" | "issued" | "partially_paid" | "paid" | "void";

export interface InvoiceItem { id: string; serviceId: string; description: string; unitPriceMinor: number; quantity: number; lineTotalMinor: number }
export type AdjustmentKind = "discount" | "void" | "refund" | "reversal";
export type AdjustmentStatus = "pending" | "approved" | "rejected" | "cancelled";
export interface Adjustment {
  id: string; invoiceId: string; kind: AdjustmentKind; status: AdjustmentStatus; amountMinor: number | null; reason: string;
  method: PaymentMethod | null; provider: MobileProvider | null; reference: string | null; receiptId: string | null;
  receiptNumber: string | null; requestedBy: string; requestedByName: string | null; requestedAt: string;
  decidedByName: string | null; decidedAt: string | null; decisionNote: string | null;
}
interface AdjustmentJson {
  id: string; invoice_id: string; kind: AdjustmentKind; status: AdjustmentStatus; amount_minor: number | null; reason: string;
  method: PaymentMethod | null; provider: MobileProvider | null; reference: string | null; receipt_id: string | null;
  receipt_number: string | null; requested_by: string; requested_by_name: string | null; requested_at: string;
  decided_by_name: string | null; decided_at: string | null; decision_note: string | null;
}
const toAdjustment = (a: AdjustmentJson): Adjustment => ({
  id: a.id, invoiceId: a.invoice_id, kind: a.kind, status: a.status, amountMinor: a.amount_minor === null ? null : Number(a.amount_minor),
  reason: a.reason, method: a.method, provider: a.provider, reference: a.reference, receiptId: a.receipt_id, receiptNumber: a.receipt_number,
  requestedBy: a.requested_by, requestedByName: a.requested_by_name, requestedAt: a.requested_at, decidedByName: a.decided_by_name,
  decidedAt: a.decided_at, decisionNote: a.decision_note,
});

export type InvoiceKind = "visit" | "counter" | "patient";

/** "New bill" for a patient (task 9): on the open visit if there is one, else a bill for the patient alone. */
export const newBillPath = (patientId: string, openVisitId: string | null) =>
  openVisitId ? `/finance/invoices/visits/${openVisitId}` : `/finance/invoices/bills/new?patient=${patientId}`;

/** Where a bill is handled: its visit's page, the counter sale page, or a patient bill without a visit (task 9). */
export function billPath(b: { kind: InvoiceKind; visitId: string | null; invoiceId: string }): string {
  if (b.kind === "visit" && b.visitId) return `/finance/invoices/visits/${b.visitId}`;
  return b.kind === "patient" ? `/finance/invoices/bills/${b.invoiceId}` : `/finance/invoices/counter/${b.invoiceId}`;
}
export interface Invoice {
  /** A counter bill (11.01 part 2) has no visit and no patient; it may name the buyer. */
  id: string; visitId: string | null; kind: InvoiceKind; buyerName: string | null; invoiceNumber: string | null; status: InvoiceStatus; currency: CurrencyCode;
  subtotalMinor: number; discountMinor: number; discountReason: string | null;
  totalMinor: number; paidMinor: number; dueMinor: number; refundedMinor: number; voidedAt: string | null; voidReason: string | null;
  createdAt: string; issuedAt: string | null; issuedBy: string | null;
  rowVersion: number; items: InvoiceItem[]; adjustments: Adjustment[];
  /** TD-103: tests cancelled after the bill was issued, and what was taken off or is to be given back. */
  creditedMinor: number; credits: InvoiceCredit[];
}

export type CreditState = "credited" | "refund_due" | "refund_asked" | "refunded";
export interface InvoiceCredit {
  id: string; invoiceItemId: string; description: string; valueMinor: number; creditedMinor: number; refundDueMinor: number;
  state: CreditState; createdAt: string;
}
interface CreditJson {
  id: string; invoice_item_id: string; description: string; value_minor: number; credited_minor: number; refund_due_minor: number;
  state: CreditState; created_at: string;
}

interface InvoiceJson {
  id: string; visit_id: string | null; kind?: InvoiceKind; buyer_name?: string | null; invoice_number: string | null; status: InvoiceStatus; currency: CurrencyCode;
  subtotal_minor?: number; discount_minor?: number; discount_reason?: string | null; refunded_minor?: number;
  voided_at?: string | null; void_reason?: string | null; adjustments?: AdjustmentJson[];
  credited_minor?: number; credits?: CreditJson[];
  total_minor: number; paid_minor: number; due_minor: number; created_at: string; issued_at: string | null; issued_by: string | null;
  row_version: number; items: { id: string; service_id: string; description: string; unit_price_minor: number; quantity: number;
    line_total_minor: number }[];
}
// Amounts arrive as JSON numbers; any realistic amount is far below 2^53.
const toInvoice = (i: InvoiceJson): Invoice => ({
  id: i.id, visitId: i.visit_id, kind: i.kind ?? "visit", buyerName: i.buyer_name ?? null, invoiceNumber: i.invoice_number, status: i.status, currency: i.currency,
  subtotalMinor: Number(i.subtotal_minor ?? i.total_minor), discountMinor: Number(i.discount_minor ?? 0),
  discountReason: i.discount_reason ?? null, refundedMinor: Number(i.refunded_minor ?? 0), voidedAt: i.voided_at ?? null,
  voidReason: i.void_reason ?? null, adjustments: (i.adjustments ?? []).map(toAdjustment),
  creditedMinor: Number(i.credited_minor ?? 0),
  credits: (i.credits ?? []).map((c) => ({ id: c.id, invoiceItemId: c.invoice_item_id, description: c.description,
    valueMinor: Number(c.value_minor), creditedMinor: Number(c.credited_minor), refundDueMinor: Number(c.refund_due_minor),
    state: c.state, createdAt: c.created_at })),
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
  /** D8: a discount above this needs a second person. */
  discountThreshold: { percent: number; fixedMinor: number | null };
  invoices: Invoice[];
  receipts: { id: string; receiptNumber: string; totalMinor: number; receivedAt: string; reversed: boolean; invoiceIds: string[] }[];
  /** 03.08d: how the visit, and each of its lab requests, passed the payment gate; the visit's own first. */
  decisions: GateDecision[];
}

/** One decision at the payment gate, as Finance shows it (who decided and when). */
export interface GateDecision {
  id: string;
  labOrderId: string | null; labOrderNumber: string | null;
  outcome: GateOutcome;
  /** Money paid in advance settled it. */
  prepaid: boolean;
  source: string;
  reason: string | null; reasonCode: UnpaidReason | null;
  payerKind: UnpaidInvoice["payerKind"]; payerName: string | null; dueOn: string | null;
  amountMinor: number | null; method: string | null;
  decidedAt: string; decidedByName: string | null; requestedByName: string | null;
}

type GateDecisionJson = { id: string; lab_order_id: string | null; lab_order_number: string | null; outcome: string; prepaid?: boolean; source: string;
  reason: string | null; reason_code?: string | null; payer_kind: string | null; payer_name: string | null; due_on: string | null; amount_minor: number | null;
  method: string | null; decided_at: string; decided_by_name: string | null; requested_by_name: string | null };

const toGateDecision = (d: GateDecisionJson): GateDecision => ({
  id: d.id, labOrderId: d.lab_order_id, labOrderNumber: d.lab_order_number,
  outcome: oneOf(GATE_OUTCOMES, d.outcome) ?? "before_gate", prepaid: d.prepaid === true, source: d.source, reason: d.reason, reasonCode: oneOf(UNPAID_REASONS, d.reason_code),
  payerKind: (d.payer_kind ?? null) as UnpaidInvoice["payerKind"], payerName: d.payer_name, dueOn: d.due_on,
  amountMinor: d.amount_minor == null ? null : Number(d.amount_minor), method: d.method,
  decidedAt: d.decided_at, decidedByName: d.decided_by_name, requestedByName: d.requested_by_name,
});

export async function getVisitBilling(organizationId: string, visitId: string): Promise<VisitBilling> {
  const { data, error } = await getSupabase().rpc("get_visit_billing", { p_organization_id: organizationId, p_visit_id: visitId });
  if (error) throw error;
  const r = data as {
    visit: { id: string; ticket_number: number; ticket_date: string; status: string; priority: string; facility_name: string; timezone: string };
    patient: { id: string; patient_number: string; family_name: string; given_names: string };
    billing_state: BillingState; payment_required: boolean; currency: CurrencyCode; other_due_minor: number; invoices: InvoiceJson[];
    discount_threshold?: { percent: number; fixed_minor: number | null };
    receipts: { id: string; receipt_number: string; total_minor: number; received_at: string; reversed?: boolean; invoice_ids?: string[] | null }[];
    decisions?: GateDecisionJson[];
  };
  return {
    visit: { id: r.visit.id, ticketNumber: r.visit.ticket_number, ticketDate: r.visit.ticket_date, status: r.visit.status,
      priority: r.visit.priority, facilityName: r.visit.facility_name, timezone: r.visit.timezone },
    patient: { id: r.patient.id, patientNumber: r.patient.patient_number, familyName: r.patient.family_name, givenNames: r.patient.given_names },
    billingState: r.billing_state, paymentRequired: r.payment_required, currency: r.currency,
    otherDueMinor: Number(r.other_due_minor ?? 0), invoices: r.invoices.map(toInvoice),
    discountThreshold: { percent: r.discount_threshold?.percent ?? 10,
      fixedMinor: r.discount_threshold?.fixed_minor == null ? null : Number(r.discount_threshold.fixed_minor) },
    receipts: r.receipts.map((x) => ({ id: x.id, receiptNumber: x.receipt_number, totalMinor: Number(x.total_minor), receivedAt: x.received_at,
      reversed: !!x.reversed, invoiceIds: x.invoice_ids ?? [] })),
    decisions: (r.decisions ?? []).map(toGateDecision),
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
  reversedAt: string | null;
  clinic: { name: string; logoPath: string | null };
  site: { name: string; address: string | null; phone: string | null; timezone: string };
  /** Null on a counter sale's receipt, which may name the buyer instead. */
  patient: { patientNumber: string; familyName: string; givenNames: string } | null;
  counterSale: boolean;
  buyerName: string | null;
  parts: { method: PaymentMethod; provider: MobileProvider | null; reference: string | null; amountMinor: number }[];
  invoices: (Invoice & { paidNowMinor: number })[];
  /** Where to send the receipt (04.12 on WhatsApp): the agreed WhatsApp number, the main phone (or buyer's), the language. */
  contact: { whatsappPhone: string | null; phone: string | null; language: "fr" | "en" | null };
  /** The visit's ticket (C-001), when the receipt is for a visit (03.08-queue-fixes.md). */
  ticket: string | null;
  /** A 0 receipt for a waived visit: the reason and who approved it. */
  waiver: { reason: string; approvedBy: string | null; requestedBy: string | null; approvedAt: string | null } | null;
}

export async function getReceipt(organizationId: string, receiptId: string): Promise<Receipt> {
  const { data, error } = await getSupabase().rpc("get_receipt", { p_organization_id: organizationId, p_receipt_id: receiptId });
  if (error) throw error;
  const r = data as {
    id: string; receipt_number: string; currency: CurrencyCode; total_minor: number; received_at: string; received_by: string | null;
    reversed_at?: string | null;
    clinic: { name: string; logo_path: string | null }; site: { name: string; address: string | null; phone: string | null; timezone: string };
    patient: { patient_number: string; family_name: string; given_names: string } | null;
    counter_sale?: boolean; buyer_name?: string | null;
    contact?: { whatsapp_phone: string | null; phone: string | null; language: "fr" | "en" | null } | null;
    parts: { method: PaymentMethod; provider: MobileProvider | null; reference: string | null; amount_minor: number }[];
    invoices: (InvoiceJson & { paid_now_minor: number })[];
    ticket?: string | null;
    waiver?: { reason: string; approved_by: string | null; requested_by: string | null; approved_at: string | null } | null;
  };
  return {
    id: r.id, receiptNumber: r.receipt_number, currency: r.currency, totalMinor: Number(r.total_minor), receivedAt: r.received_at,
    receivedBy: r.received_by, reversedAt: r.reversed_at ?? null, clinic: { name: r.clinic.name, logoPath: r.clinic.logo_path }, site: r.site,
    patient: r.patient ? { patientNumber: r.patient.patient_number, familyName: r.patient.family_name, givenNames: r.patient.given_names } : null,
    counterSale: !!r.counter_sale, buyerName: r.buyer_name ?? null,
    parts: r.parts.map((p) => ({ method: p.method, provider: p.provider, reference: p.reference, amountMinor: Number(p.amount_minor) })),
    invoices: r.invoices.map((i) => ({ ...toInvoice(i), paidNowMinor: Number(i.paid_now_minor) })),
    contact: { whatsappPhone: r.contact?.whatsapp_phone ?? null, phone: r.contact?.phone ?? null, language: r.contact?.language ?? null },
    ticket: r.ticket ?? null,
    waiver: r.waiver ? { reason: r.waiver.reason, approvedBy: r.waiver.approved_by, requestedBy: r.waiver.requested_by,
      approvedAt: r.waiver.approved_at } : null,
  };
}

/** 04.12: records that the receipt was opened in WhatsApp to be sent; never the number or the text. */
export async function recordReceiptShared(organizationId: string, receiptId: string, numberOnFile: boolean, idempotencyKey: string) {
  const { error } = await getSupabase().rpc("record_receipt_shared", {
    p_organization_id: organizationId, p_receipt_id: receiptId, p_channel: "whatsapp", p_number_on_file: numberOnFile,
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
}


/** At most this many unpaid invoices are shown; the server sends one more to tell that there are more. */
export const UNPAID_LIMIT = 500;

export interface UnpaidInvoice {
  /** UAT-12: an open (draft) visit bill is owed too; it has no number yet and issuedAt is when it was opened. */
  invoiceId: string; invoiceNumber: string | null; billOpen: boolean; status: InvoiceStatus; issuedAt: string; kind: InvoiceKind;
  buyerName: string | null;
  /** Null on a counter bill. */
  visitId: string | null; ticketDate: string | null; ticketNumber: number | null; facilityId: string; facilityName: string;
  patient: { id: string; patientNumber: string; familyName: string; givenNames: string } | null;
  totalMinor: number; paidMinor: number; dueMinor: number; currency: CurrencyCode;
  /** Queue flow: billed to pay later ("Invoiced"): who pays and by when. */
  payerKind: "patient" | "insurer" | "employer" | "family" | null; payerName: string | null; dueOn: string | null;
  /** 03.08d: how the bill passed the payment gate (Billed to invoice, Emergency pay later…) and the reason given. */
  gateOutcome: GateOutcome | null; gateReason: string | null;
  /** ADR 0018: why it was left unpaid (chosen from a list, with a note) and who let it. */
  unpaidReason: UnpaidReason | null; unpaidNote: string | null; approvedBy: string | null;
  /** What the bill is for (screen standard, phase 2); empty on a database older than the app. */
  billFor: BillFor[];
}
const BILL_FOR = ["consultation", "tests", "medicines", "other"] as const;
export type BillFor = (typeof BILL_FOR)[number];

/** 04.09: every invoice still owed at one site, or at every site the person works at, oldest first. */
export async function listUnpaidInvoices(organizationId: string, facilityId: string | null = null): Promise<UnpaidInvoice[]> {
  const { data, error } = await getSupabase().rpc("list_unpaid_invoices", { p_organization_id: organizationId, p_facility_id: facilityId });
  if (error) throw error;
  return ((data ?? []) as Record<string, string | number | null>[]).map((r) => ({
    invoiceId: String(r.invoice_id), invoiceNumber: r.invoice_number == null ? null : String(r.invoice_number),
    billOpen: (r.bill_open as unknown) === true, status: r.status as InvoiceStatus,
    issuedAt: String(r.issued_at), kind: (r.invoice_kind ?? "visit") as InvoiceKind, buyerName: r.buyer_name == null ? null : String(r.buyer_name),
    visitId: r.visit_id == null ? null : String(r.visit_id), ticketDate: r.ticket_date == null ? null : String(r.ticket_date),
    ticketNumber: r.ticket_number == null ? null : Number(r.ticket_number),
    facilityId: String(r.facility_id), facilityName: String(r.facility_name),
    patient: r.patient_id == null ? null
      : { id: String(r.patient_id), patientNumber: String(r.patient_number), familyName: String(r.family_name), givenNames: String(r.given_names) },
    totalMinor: Number(r.total_minor), paidMinor: Number(r.paid_minor), dueMinor: Number(r.due_minor), currency: r.currency as CurrencyCode,
    billFor: BILL_FOR.filter((k) => ((r.bill_for as unknown as string[] | null | undefined) ?? []).includes(k)),
    payerKind: (r.payer_kind ?? null) as UnpaidInvoice["payerKind"], payerName: r.payer_name == null ? null : String(r.payer_name),
    dueOn: r.due_on == null ? null : String(r.due_on),
    gateOutcome: oneOf(GATE_OUTCOMES, r.gate_outcome), gateReason: r.gate_reason == null ? null : String(r.gate_reason),
    unpaidReason: oneOf(UNPAID_REASONS, r.unpaid_reason), unpaidNote: r.unpaid_note == null ? null : String(r.unpaid_note),
    approvedBy: r.approved_by == null ? null : String(r.approved_by),
  }));
}

/** A visit that went on without a known price (Emergency, pay later) and still has no service on a bill (ADR 0016). */
export interface UnbilledVisit {
  visitId: string; ticketDate: string; serviceLabel: string; facilityId: string; facilityName: string; visitType: string;
  patient: { id: string; patientNumber: string; familyName: string; givenNames: string };
  reason: string | null;
  /** Why it went on unpaid (ADR 0019). */
  unpaidReason: UnpaidReason | null;
}
export const UNBILLED_LIMIT = 200;

/** The visits with no bill yet, oldest first; none on a database older than the app (TD-325). */
export async function listUnbilledVisits(organizationId: string): Promise<UnbilledVisit[]> {
  const { data, error } = await getSupabase().rpc("list_unbilled_visits", { p_organization_id: organizationId, p_facility_id: null });
  if (error?.code === "PGRST202") return [];
  if (error) throw error;
  return ((data ?? []) as Record<string, string | null>[]).map((r) => ({
    visitId: String(r.visit_id), ticketDate: String(r.ticket_date), serviceLabel: r.service_label ?? "", facilityId: String(r.facility_id),
    facilityName: r.facility_name ?? "", visitType: r.visit_type ?? "consultation", reason: r.gate_reason ?? null,
    unpaidReason: oneOf(UNPAID_REASONS, r.unpaid_reason),
    patient: { id: String(r.patient_id), patientNumber: r.patient_number ?? "", familyName: r.family_name ?? "", givenNames: r.given_names ?? "" },
  }));
}

export interface PatientBilling {
  patient: { id: string; patientNumber: string; familyName: string; givenNames: string; status: string };
  currency: CurrencyCode;
  dueMinor: number;
  invoices: { id: string; kind: InvoiceKind; visitId: string | null; invoiceNumber: string | null; status: InvoiceStatus; ticketDate: string; facilityName: string;
    timezone: string; createdAt: string; issuedAt: string | null; totalMinor: number; paidMinor: number; dueMinor: number;
    refundedMinor: number; itemCount: number }[];
  receipts: { id: string; receiptNumber: string; receivedAt: string; totalMinor: number; facilityName: string; timezone: string;
    methods: PaymentMethod[]; reversed: boolean }[];
}

/** 04.13: a patient's invoices and receipts and what is still owed. Opening it is recorded in the audit log. */
export async function getPatientBilling(organizationId: string, patientId: string): Promise<PatientBilling> {
  const { data, error } = await getSupabase().rpc("get_patient_billing", { p_organization_id: organizationId, p_patient_id: patientId });
  if (error) throw error;
  const r = data as {
    patient: { id: string; patient_number: string; family_name: string; given_names: string; status: string };
    currency: CurrencyCode; due_minor: number;
    invoices: { id: string; kind?: InvoiceKind; visit_id: string | null; invoice_number: string | null; status: InvoiceStatus; ticket_date: string; facility_name: string;
      timezone: string; created_at: string; issued_at: string | null; total_minor: number; paid_minor: number; due_minor: number;
      refunded_minor?: number; item_count: number }[];
    receipts: { id: string; receipt_number: string; received_at: string; total_minor: number; facility_name: string; timezone: string;
      methods: PaymentMethod[] | null; reversed?: boolean }[];
  };
  return {
    patient: { id: r.patient.id, patientNumber: r.patient.patient_number, familyName: r.patient.family_name,
      givenNames: r.patient.given_names, status: r.patient.status },
    currency: r.currency, dueMinor: Number(r.due_minor),
    invoices: r.invoices.map((i) => ({ id: i.id, kind: i.kind ?? "visit", visitId: i.visit_id, invoiceNumber: i.invoice_number, status: i.status,
      ticketDate: i.ticket_date, facilityName: i.facility_name, timezone: i.timezone, createdAt: i.created_at, issuedAt: i.issued_at,
      totalMinor: Number(i.total_minor), paidMinor: Number(i.paid_minor), dueMinor: Number(i.due_minor),
      refundedMinor: Number(i.refunded_minor ?? 0), itemCount: Number(i.item_count) })),
    receipts: r.receipts.map((x) => ({ id: x.id, receiptNumber: x.receipt_number, receivedAt: x.received_at, totalMinor: Number(x.total_minor),
      facilityName: x.facility_name, timezone: x.timezone, methods: x.methods ?? [], reversed: !!x.reversed })),
  };
}

/** The permission that approves each kind of request (docs/04). */
export const APPROVE_PERMISSION: Record<AdjustmentKind, string> = {
  discount: "discount.approve", void: "invoice.void", refund: "refund.issue", reversal: "refund.issue",
};
export const canRequestAdjustment = (permissions: Set<string> | undefined, kind: AdjustmentKind) =>
  !!permissions && (permissions.has("billing.adjustment.request") || permissions.has(APPROVE_PERMISSION[kind]));
export const canApproveSomething = (permissions: Set<string> | undefined) =>
  !!permissions && Object.values(APPROVE_PERMISSION).some((p) => permissions.has(p));

/** D8: does this discount need a second person? Mirrors private.discount_needs_approval. */
export const discountNeedsApproval = (threshold: { percent: number; fixedMinor: number | null }, subtotalMinor: number, amountMinor: number) =>
  amountMinor * 100 > subtotalMinor * threshold.percent || (threshold.fixedMinor !== null && amountMinor > threshold.fixedMinor);

/** 04.10: a discount within the threshold, applied at once (0 removes it). */
export const applyDiscount = (organizationId: string, invoice: Invoice, amountMinor: number, reason: string, idempotencyKey: string) =>
  invoiceCall("apply_discount", { p_organization_id: organizationId, p_invoice_id: invoice.id, p_row_version: invoice.rowVersion,
    p_amount_minor: amountMinor, p_reason: reason, p_idempotency_key: idempotencyKey });

export interface AdjustmentRequest {
  kind: AdjustmentKind; amountMinor?: number | null; reason: string; method?: PaymentMethod | null; provider?: MobileProvider | null;
  reference?: string | null; receiptId?: string | null;
}

/** 04.10 / 04.11: ask a second person. */
export async function requestAdjustment(organizationId: string, invoice: Invoice, request: AdjustmentRequest, idempotencyKey: string) {
  const { data, error } = await getSupabase().rpc("request_adjustment", {
    p_organization_id: organizationId, p_invoice_id: invoice.id, p_row_version: invoice.rowVersion, p_kind: request.kind,
    p_amount_minor: request.amountMinor ?? null, p_reason: request.reason, p_method: request.method ?? null,
    p_provider: request.provider ?? null, p_reference: request.reference?.trim() || null, p_receipt_id: request.receiptId ?? null,
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
  return toAdjustment(data as AdjustmentJson);
}

/** TD-103: ask a second person to give back what was paid for a cancelled test (exactly its refund due). */
export async function requestCreditRefund(organizationId: string, creditId: string,
  payment: { method: PaymentMethod; provider?: MobileProvider | null; reference?: string | null }, idempotencyKey: string) {
  const { data, error } = await getSupabase().rpc("request_credit_refund", {
    p_organization_id: organizationId, p_credit_id: creditId, p_method: payment.method, p_provider: payment.provider ?? null,
    p_reference: payment.reference?.trim() || null, p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
  return toAdjustment(data as AdjustmentJson);
}

export async function cancelAdjustment(organizationId: string, adjustmentId: string, idempotencyKey: string) {
  const { data, error } = await getSupabase().rpc("cancel_adjustment", {
    p_organization_id: organizationId, p_adjustment_id: adjustmentId, p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
  return toAdjustment(data as AdjustmentJson);
}

export async function decideAdjustment(organizationId: string, adjustmentId: string, approve: boolean, note: string, idempotencyKey: string) {
  const { data, error } = await getSupabase().rpc("decide_adjustment", {
    p_organization_id: organizationId, p_adjustment_id: adjustmentId, p_approve: approve, p_note: note.trim() || null,
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
  return toAdjustment(data as AdjustmentJson);
}

export interface PendingAdjustment {
  adjustment: Adjustment; invoiceId: string; invoiceNumber: string | null; invoiceStatus: InvoiceStatus; visitId: string | null;
  facilityName: string; kind: InvoiceKind; buyerName: string | null;
  /** Null on a counter bill. */
  patient: { id: string; patientNumber: string; familyName: string; givenNames: string } | null; currency: CurrencyCode; canDecide: boolean;
}

/** Requests waiting for a second person, oldest first. */
export async function listPendingAdjustments(organizationId: string): Promise<PendingAdjustment[]> {
  const { data, error } = await getSupabase().rpc("list_adjustments", { p_organization_id: organizationId, p_status: "pending" });
  if (error) throw error;
  return ((data ?? []) as { adjustment: AdjustmentJson; invoice_number: string | null; invoice_status: InvoiceStatus; visit_id: string | null;
    facility_name: string; patient_id: string | null; patient_number: string; family_name: string; given_names: string; currency: CurrencyCode;
    can_decide: boolean; invoice_kind?: InvoiceKind; buyer_name?: string | null }[]).map((r) => ({
    adjustment: toAdjustment(r.adjustment), invoiceId: r.adjustment.invoice_id, invoiceNumber: r.invoice_number,
    invoiceStatus: r.invoice_status, visitId: r.visit_id, facilityName: r.facility_name, kind: r.invoice_kind ?? "visit",
    buyerName: r.buyer_name ?? null,
    patient: r.patient_id == null ? null : { id: r.patient_id, patientNumber: r.patient_number, familyName: r.family_name, givenNames: r.given_names },
    currency: r.currency, canDecide: r.can_decide,
  }));
}

/** D8: the discount threshold (owners). */
export async function updateDiscountSettings(organizationId: string, rowVersion: number, percent: number, fixedMinor: number | null,
  idempotencyKey: string) {
  const { error } = await getSupabase().rpc("update_discount_settings", {
    p_organization_id: organizationId, p_row_version: rowVersion, p_percent: percent, p_fixed_minor: fixedMinor,
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
}

/** Where a counter sale stands (11.01 part 2). */
export type CounterSaleState = "to_pay" | "paid" | "handed_over" | "cancelled" | "refunded";

export interface CounterBillRow {
  invoiceId: string; invoiceNumber: string; status: InvoiceStatus; state: CounterSaleState; issuedAt: string; timezone: string;
  buyerName: string | null; currency: CurrencyCode; totalMinor: number; paidMinor: number; dueMinor: number; items: number;
}

/** The cashier's counter sales at one site: those of a day and every one still unpaid. */
export async function listCounterBills(organizationId: string, facilityId: string, date?: string): Promise<CounterBillRow[]> {
  const { data, error } = await getSupabase().rpc("list_counter_bills", {
    p_organization_id: organizationId, p_facility_id: facilityId, ...(date ? { p_date: date } : {}),
  });
  if (error) throw error;
  return ((data ?? []) as Record<string, string | number | null>[]).map((r) => ({
    invoiceId: String(r.invoice_id), invoiceNumber: String(r.invoice_number), status: r.status as InvoiceStatus,
    state: r.state as CounterSaleState, issuedAt: String(r.issued_at), timezone: String(r.timezone),
    buyerName: r.buyer_name == null ? null : String(r.buyer_name), currency: r.currency as CurrencyCode,
    totalMinor: Number(r.total_minor), paidMinor: Number(r.paid_minor), dueMinor: Number(r.due_minor), items: Number(r.items),
  }));
}

export interface CounterBill {
  invoice: Invoice; state: CounterSaleState; facilityName: string; timezone: string;
  receipts: { id: string; receiptNumber: string; totalMinor: number; receivedAt: string; reversed: boolean }[];
}

/** One counter bill for the cashier. */
export async function getCounterBill(organizationId: string, invoiceId: string): Promise<CounterBill> {
  const { data, error } = await getSupabase().rpc("get_counter_bill", { p_organization_id: organizationId, p_invoice_id: invoiceId });
  if (error) throw error;
  const r = data as { invoice: InvoiceJson; state: CounterSaleState; facility_name: string; timezone: string;
    receipts: { id: string; receipt_number: string; total_minor: number; received_at: string; reversed?: boolean }[] };
  return {
    invoice: toInvoice(r.invoice), state: r.state, facilityName: r.facility_name, timezone: r.timezone,
    receipts: r.receipts.map((x) => ({ id: x.id, receiptNumber: x.receipt_number, totalMinor: Number(x.total_minor),
      receivedAt: x.received_at, reversed: !!x.reversed })),
  };
}

/** Task 9: one bill for a patient without a visit (certificate, copy of the record, any service). */
export interface PatientBill {
  invoice: Invoice; facilityName: string; timezone: string; currency: CurrencyCode;
  patient: { id: string; patientNumber: string; familyName: string; givenNames: string };
  discountThreshold: { percent: number; fixedMinor: number | null };
  receipts: { id: string; receiptNumber: string; totalMinor: number; receivedAt: string; reversed: boolean }[];
}

export async function getPatientBill(organizationId: string, invoiceId: string): Promise<PatientBill> {
  const { data, error } = await getSupabase().rpc("get_patient_bill", { p_organization_id: organizationId, p_invoice_id: invoiceId });
  if (error) throw error;
  const r = data as { invoice: InvoiceJson; facility_name: string; timezone: string; currency: CurrencyCode;
    patient: { id: string; patient_number: string; family_name: string; given_names: string };
    discount_threshold: { percent: number; fixed_minor: number | null };
    receipts: { id: string; receipt_number: string; total_minor: number; received_at: string; reversed?: boolean }[] };
  return {
    invoice: toInvoice(r.invoice), facilityName: r.facility_name, timezone: r.timezone, currency: r.currency,
    patient: { id: r.patient.id, patientNumber: r.patient.patient_number, familyName: r.patient.family_name, givenNames: r.patient.given_names },
    discountThreshold: { percent: r.discount_threshold.percent,
      fixedMinor: r.discount_threshold.fixed_minor == null ? null : Number(r.discount_threshold.fixed_minor) },
    receipts: r.receipts.map((x) => ({ id: x.id, receiptNumber: x.receipt_number, totalMinor: Number(x.total_minor),
      receivedAt: x.received_at, reversed: !!x.reversed })),
  };
}

/** Task 9: start (or reopen) the patient's draft bill without a visit at a site. */
export async function startPatientBill(organizationId: string, facilityId: string, patientId: string, idempotencyKey: string): Promise<Invoice> {
  const { data, error } = await getSupabase().rpc("start_patient_bill", { p_organization_id: organizationId,
    p_facility_id: facilityId, p_patient_id: patientId, p_idempotency_key: idempotencyKey });
  if (error) throw error;
  return toInvoice(data as InvoiceJson);
}
