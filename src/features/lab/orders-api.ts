import { getSupabase } from "@/lib/supabase";

/** 06.03-06.05: lab orders, their tests and the site's worklist. */
export type ItemStatus = "requested" | "collected" | "resulted" | "validated" | "cancelled";
/** TD-103: a test cancelled after its bill was issued is credited, or its payment is to be (or was) refunded. */
export type ItemBilling = "no_price" | "draft" | "to_pay" | "paid" | "removed" | "credited" | "refund_due" | "refund_asked" | "refunded";
export type ResultFlag = "normal" | "abnormal" | "critical";
export type ValueFlag = "normal" | "low" | "high" | "critical_low" | "critical_high" | "abnormal";
export type OrderSource = "consultation" | "walk_in" | "external";
/** Where a request stands, from its least advanced test (lab redesign). */
export type OrderStage = "to_sample" | "in_progress" | "to_validate" | "done" | "cancelled";
/** The bill of the request's visit. labVisit: a "lab only" visit, paid at the lab. */
export interface LabBill { labVisit: boolean; state: string; dueMinor: number; currency: string }

export interface LabOrderItem {
  id: string;
  testId: string;
  testName: string;
  note: string | null;
  status: ItemStatus;
  priceMinor: number | null;
  billing: ItemBilling;
  cancelReason: string | null;
  specimenId: string | null;
  specimenNumber: string | null;
  /** The worst flag of the latest result (06.10); null when nothing could be compared or no result yet. */
  resultFlag: ResultFlag | null;
  resultVersion: number;
  /** The version doctors and nurses see (06.11); 0 until a first validation. */
  validatedVersion: number;
  rowVersion: number;
}

export interface LabOrder {
  id: string;
  orderNumber: string;
  visitId: string;
  source: OrderSource;
  urgent: boolean;
  clinicalInfo: string | null;
  prescriber: string | null;
  requestedByMe: boolean;
  createdAt: string;
  items: LabOrderItem[];
  /** Validated results (06.13), for the lab, nurses and doctors. */
  results: ValidatedResult[];
  rowVersion: number;
  stage: OrderStage;
  deliveredAt: string | null;
  /** Samples wait for payment (the clinic asks patients to pay first; never for urgent requests). */
  payFirst: boolean;
  bill: LabBill | null;
  /** 03.08d: the Laboratory board's stage, the payment gate's decision, a pending Free request and what is due.
   *  A null stage: the database is older than this app (never guessed). */
  /** The site of the request; null on a database older than the app. */
  facilityId: string | null;
  boardStage: string | null;
  /** The result goes to the doctor who asked for it (ADR 0012); false for a walk-in, who is given it at the lab. */
  forDoctor: boolean;
  gateOutcome: string | null;
  waiver: string | null;
  dueMinor: number;
}

/** The lab sees only what identifies the patient (docs/04). */
export interface LabPatient {
  patientId: string;
  patientNumber: string;
  familyName: string;
  givenNames: string;
  sex: string;
  dateOfBirth: string | null;
  dobIsEstimated: boolean;
  /** To reach the patient (lab redesign); never the address. */
  phonePrimary: string | null;
  registeredAtLab: boolean;
}

/** `serviceLabel`: the patient's L-number of the day (finish-visit.md), when they have one. */
export interface WorklistOrder extends LabOrder, LabPatient { serviceLabel: string | null }
export interface WaitingVisit extends LabPatient { visitId: string; ticketNumber: number; serviceLabel: string | null; checkedInAt: string; priority: string }
export type StageCounts = Record<Exclude<OrderStage, "cancelled">, number>;
export interface Worklist { orders: WorklistOrder[]; waiting: WaitingVisit[]; counts: StageCounts }

interface ItemJson { id: string; test_id: string; test_name: string; note: string | null; status: ItemStatus; price_minor: number | null;
  billing: ItemBilling; cancel_reason: string | null; specimen_id?: string | null; specimen_number?: string | null;
  result_flag?: ResultFlag | null; result_version?: number; validated_version?: number; row_version: number }
export interface OrderJson { id: string; order_number: string; visit_id: string; source: OrderSource; urgent: boolean; clinical_info: string | null;
  prescriber: string | null; requested_by_me: boolean | null; created_at: string; items: ItemJson[]; row_version: number;
  results?: ValidatedJson[]; stage?: OrderStage; delivered_at?: string | null; pay_first?: boolean;
  facility_id?: string; board_stage?: string; for_doctor?: boolean; gate_outcome?: string | null; waiver?: string | null; due_minor?: number | string | null;
  bill?: { lab_visit: boolean; state: string; due_minor: number | string; currency: string } | null }
interface ValidatedJson { item_id: string; test_name: string; specimen_number: string | null; collected_at: string | null; version: number;
  values: ResultValue[]; flag: ResultFlag | null; comment: string | null; validated_at: string; validated_by_name: string; correcting: boolean }
interface PatientJson { patient_id: string; patient_number: string; family_name: string; given_names: string; sex: string;
  date_of_birth: string | null; dob_is_estimated: boolean; phone_primary?: string | null; registered_at_lab?: boolean }

export const toOrder = (o: OrderJson): LabOrder => ({
  id: o.id, orderNumber: o.order_number, visitId: o.visit_id, source: o.source, urgent: o.urgent, clinicalInfo: o.clinical_info,
  prescriber: o.prescriber, requestedByMe: o.requested_by_me ?? false, createdAt: o.created_at, rowVersion: o.row_version,
  items: o.items.map((i) => ({ id: i.id, testId: i.test_id, testName: i.test_name, note: i.note, status: i.status,
    priceMinor: i.price_minor === null ? null : Number(i.price_minor), billing: i.billing, cancelReason: i.cancel_reason,
    specimenId: i.specimen_id ?? null, specimenNumber: i.specimen_number ?? null, resultFlag: i.result_flag ?? null,
    resultVersion: i.result_version ?? 0, validatedVersion: i.validated_version ?? 0, rowVersion: i.row_version })),
  results: (o.results ?? []).map(toValidated),
  stage: o.stage ?? stageOf(o.items.map((i) => i.status)), deliveredAt: o.delivered_at ?? null, payFirst: o.pay_first ?? false,
  bill: o.bill ? { labVisit: o.bill.lab_visit, state: o.bill.state, dueMinor: Number(o.bill.due_minor), currency: o.bill.currency } : null,
  facilityId: o.facility_id ?? null, boardStage: o.board_stage ?? null, forDoctor: o.for_doctor ?? (o.source === "consultation"), gateOutcome: o.gate_outcome ?? null, waiver: o.waiver ?? null,
  dueMinor: Number(o.due_minor ?? 0),
});

/** The same rule as private.lab_order_stage, for answers that do not carry it. */
export function stageOf(statuses: ItemStatus[]): OrderStage {
  const live = statuses.filter((s) => s !== "cancelled");
  if (live.length === 0) return "cancelled";
  if (live.includes("requested")) return "to_sample";
  if (live.includes("collected")) return "in_progress";
  if (live.includes("resulted")) return "to_validate";
  return "done";
}
const toValidated = (r: ValidatedJson): ValidatedResult => ({
  itemId: r.item_id, testName: r.test_name, specimenNumber: r.specimen_number, collectedAt: r.collected_at, version: r.version,
  values: r.values, flag: r.flag, comment: r.comment, validatedAt: r.validated_at, validatedByName: r.validated_by_name,
  correcting: r.correcting,
});
const toPatient = (p: PatientJson): LabPatient => ({
  patientId: p.patient_id, patientNumber: p.patient_number, familyName: p.family_name, givenNames: p.given_names, sex: p.sex,
  dateOfBirth: p.date_of_birth, dobIsEstimated: p.dob_is_estimated, phonePrimary: p.phone_primary ?? null,
  registeredAtLab: p.registered_at_lab ?? false,
});

async function call<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await getSupabase().rpc(name, args);
  if (error) throw error;
  return data as T;
}

/** Opening the worklist is audited with counts only. */
/** UAT-46: requests with a result that waits for a doctor at this site (not normal); doctors only. */
export async function listLabToConfirm(organizationId: string, facilityId: string): Promise<WorklistOrder[]> {
  const r = await call<{ orders: (OrderJson & PatientJson)[] }>("list_lab_to_confirm",
    { p_organization_id: organizationId, p_facility_id: facilityId });
  return r.orders.map((o) => ({ ...toOrder(o), ...toPatient(o), serviceLabel: null }));
}

export async function listLabWorklist(organizationId: string, facilityId: string): Promise<Worklist> {
  const r = await call<{ orders: (OrderJson & PatientJson & { service_label?: string | null })[]; waiting: ({ visit_id: string; ticket_number: number; service_label?: string | null;
    checked_in_at: string; priority: string } & PatientJson)[]; counts?: Record<string, number | string> }>("list_lab_worklist",
    { p_organization_id: organizationId, p_facility_id: facilityId });
  const orders = r.orders.map((o) => ({ ...toOrder(o), ...toPatient(o), serviceLabel: o.service_label ?? null }));
  const count = (stage: OrderStage) => r.counts?.[stage] !== undefined ? Number(r.counts[stage]) : orders.filter((o) => o.stage === stage).length;
  return {
    counts: { to_sample: count("to_sample"), in_progress: count("in_progress"), to_validate: count("to_validate"), done: count("done") },
    orders,
    waiting: r.waiting.map((v) => ({ ...toPatient(v), visitId: v.visit_id, ticketNumber: v.ticket_number,
      serviceLabel: v.service_label ?? null, checkedInAt: v.checked_in_at,
      priority: v.priority })),
  };
}

export const listVisitLabOrders = (organizationId: string, visitId: string) =>
  call<OrderJson[]>("list_visit_lab_orders", { p_organization_id: organizationId, p_visit_id: visitId }).then((r) => r.map(toOrder));

export const createLabOrder = (organizationId: string, visitId: string, o: { source: "walk_in" | "external"; prescriber: string;
  clinicalInfo: string; urgent: boolean; testIds: string[] }, idempotencyKey: string) =>
  call<OrderJson>("create_lab_order", { p_organization_id: organizationId, p_visit_id: visitId, p_source: o.source,
    p_prescriber: o.source === "external" ? o.prescriber : null, p_clinical_info: o.clinicalInfo.trim() || null, p_urgent: o.urgent,
    p_test_ids: o.testIds, p_idempotency_key: idempotencyKey }).then(toOrder);

export const cancelLabItem = (organizationId: string, item: LabOrderItem, reason: string, idempotencyKey: string) =>
  call<OrderJson>("cancel_lab_item", { p_organization_id: organizationId, p_item_id: item.id, p_row_version: item.rowVersion,
    p_reason: reason, p_idempotency_key: idempotencyKey }).then(toOrder);

/** 06.06: a sample, one per sample type of the tests taken together. */
export interface Specimen {
  id: string; specimenNumber: string; sampleType: string; itemIds: string[]; collectedAt: string; collectedByName: string;
  rejectedAt: string | null; rejectReason: string | null; rowVersion: number;
}
/** A value as saved: name, unit and range copied from the catalogue when entered, with its flag. */
export interface ResultValue {
  key: string; name: string; kind: "number" | "choice" | "text"; unit: string | null; value: number | string | null;
  range: { low: number | null; high: number | null; critical_low: number | null; critical_high: number | null } | null;
  flag: ValueFlag | null;
}
/** What the test measures today (06.01), and its latest saved result if any. */
export interface ItemResult {
  itemId: string; sampleType: string; parameters: LabParameterDef[]; version: number | null; values: ResultValue[] | null;
  flag: ResultFlag | null; comment: string | null; enteredAt: string | null; enteredByName: string | null;
  /** For D9: the person who entered the current version may not validate it when the setting is on. */
  enteredByMe: boolean; correctionReason: string | null; validatedVersion: number; validatedAt: string | null;
  validatedByName: string | null;
}
/** A validated version, as doctors, nurses and the report see it. correcting: a new version waits for validation. */
export interface ValidatedResult {
  itemId: string; testName: string; specimenNumber: string | null; collectedAt: string | null; version: number;
  values: ResultValue[]; flag: ResultFlag | null; comment: string | null; validatedAt: string; validatedByName: string;
  correcting: boolean;
}
export interface LabParameterDef {
  key: string; name: string; kind: "number" | "choice" | "text"; unit?: string; decimals?: number; choices?: string[];
}
export interface LabDelivery { method: "print" | "given" | "sms" | "whatsapp"; status: "done" | "queued"; deliveredAt: string; deliveredByName: string }
export interface LabOrderDetail extends LabOrder, LabPatient {
  timezone: string; facilityName: string; secondValidation: boolean; specimens: Specimen[]; entries: ItemResult[];
  deliveries: LabDelivery[];
}

interface DetailJson extends Omit<OrderJson, "results">, PatientJson {
  timezone: string; facility_name: string; second_validation?: boolean;
  specimens: { id: string; specimen_number: string; sample_type: string; item_ids: string[]; collected_at: string; collected_by_name: string;
    rejected_at: string | null; reject_reason: string | null; row_version: number }[];
  results: { item_id: string; sample_type: string; parameters: LabParameterDef[]; version: number | null; values: ResultValue[] | null;
    flag: ResultFlag | null; comment: string | null; entered_at: string | null; entered_by_name: string | null;
    entered_by_me?: boolean | null; correction_reason?: string | null; validated_version?: number; validated_at?: string | null;
    validated_by_name?: string | null }[];
  deliveries?: { method: LabDelivery["method"]; status: LabDelivery["status"]; delivered_at: string; delivered_by_name: string }[];
}
const toDetail = (d: DetailJson): LabOrderDetail => ({
  ...toOrder({ ...d, results: [] }), ...toPatient(d), timezone: d.timezone, facilityName: d.facility_name, secondValidation: d.second_validation ?? false,
  specimens: d.specimens.map((s) => ({ id: s.id, specimenNumber: s.specimen_number, sampleType: s.sample_type, itemIds: s.item_ids,
    collectedAt: s.collected_at, collectedByName: s.collected_by_name, rejectedAt: s.rejected_at, rejectReason: s.reject_reason,
    rowVersion: s.row_version })),
  entries: d.results.map((r) => ({ itemId: r.item_id, sampleType: r.sample_type, parameters: r.parameters, version: r.version,
    values: r.values, flag: r.flag, comment: r.comment, enteredAt: r.entered_at, enteredByName: r.entered_by_name,
    enteredByMe: r.entered_by_me ?? false, correctionReason: r.correction_reason ?? null, validatedVersion: r.validated_version ?? 0,
    validatedAt: r.validated_at ?? null, validatedByName: r.validated_by_name ?? null })),
  deliveries: (d.deliveries ?? []).map((x) => ({ method: x.method, status: x.status, deliveredAt: x.delivered_at,
    deliveredByName: x.delivered_by_name })),
});

/** Opening an order is written to the patient's access list. */
export const getLabOrder = (organizationId: string, orderId: string) =>
  call<DetailJson>("get_lab_order", { p_organization_id: organizationId, p_order_id: orderId }).then(toDetail);

export const collectLabSamples = (organizationId: string, orderId: string, itemIds: string[], idempotencyKey: string) =>
  call<DetailJson>("collect_lab_samples", { p_organization_id: organizationId, p_order_id: orderId, p_item_ids: itemIds,
    p_idempotency_key: idempotencyKey }).then(toDetail);

export const rejectLabSample = (organizationId: string, specimen: Specimen, reason: string, idempotencyKey: string) =>
  call<DetailJson>("reject_lab_sample", { p_organization_id: organizationId, p_specimen_id: specimen.id,
    p_row_version: specimen.rowVersion, p_reason: reason, p_idempotency_key: idempotencyKey }).then(toDetail);

/** Values by result key: a number, a choice, a text or null. The server checks, rounds and flags them. */
export const enterLabResult = (organizationId: string, item: LabOrderItem, values: Record<string, number | string | null>,
  comment: string, reason: string | null, idempotencyKey: string) =>
  call<DetailJson>("enter_lab_result", { p_organization_id: organizationId, p_item_id: item.id, p_row_version: item.rowVersion,
    p_values: values, p_comment: comment.trim() || null, p_reason: reason?.trim() || null, p_idempotency_key: idempotencyKey }).then(toDetail);

/** 06.11: validate the entered version of a test. */
export const validateLabResult = (organizationId: string, item: LabOrderItem, idempotencyKey: string) =>
  call<DetailJson>("validate_lab_result", { p_organization_id: organizationId, p_item_id: item.id, p_row_version: item.rowVersion,
    p_idempotency_key: idempotencyKey }).then(toDetail);

/** 06.12: the printable report. Opening it is written to the patient's access list. */
export interface LabReport extends LabOrder, LabPatient {
  clinic: { name: string }; site: { name: string; address: string | null; phone: string | null; timezone: string }; pending: string[];
  /** UAT-53: the language the report is printed in (the patient's, else the clinic's). */
  language: "fr" | "en";
  /** UAT-53: per test (item id), the normal answers of each choice result. */
  choiceNormals: Record<string, Record<string, string[]>>;
}
export const getLabReport = (organizationId: string, orderId: string) =>
  call<OrderJson & PatientJson & Pick<LabReport, "clinic" | "site" | "pending"> & { language?: string | null;
    choice_normals?: Record<string, Record<string, string[]>> }>("get_lab_report", { p_organization_id: organizationId, p_order_id: orderId })
    .then((r): LabReport => ({ ...toOrder(r), ...toPatient(r), clinic: r.clinic, site: r.site, pending: r.pending,
      language: r.language === "en" ? "en" : "fr", choiceNormals: r.choice_normals ?? {} }));

/** 06.13: every order of the patient with validated results, newest first. */
export const listPatientLabResults = (organizationId: string, patientId: string) =>
  call<(OrderJson & { timezone: string; facility_name: string })[]>("list_patient_lab_results",
    { p_organization_id: organizationId, p_patient_id: patientId })
    .then((r) => r.map((o) => ({ ...toOrder(o), timezone: o.timezone, facilityName: o.facility_name })));

/** 06.14: per test, for a period and a site (null: all sites). Amounts in minor units, list prices before discounts. */
export interface RevenueRow {
  testId: string; testName: string; done: number; billedMinor: number; paidMinor: number; toPayMinor: number; noPrice: number;
  notBilled: number; validated: number; avgTurnaroundHours: number | null;
}
export const labRevenue = (organizationId: string, facilityId: string | null, from: string, to: string) =>
  call<{ currency: string; tests: { test_id: string; test_name: string; done: number; billed_minor: number; paid_minor: number;
    to_pay_minor: number; no_price: number; not_billed: number; validated: number; avg_turnaround_hours: number | null }[] }>(
    "lab_revenue", { p_organization_id: organizationId, p_facility_id: facilityId, p_from: from, p_to: to })
    .then((r) => ({ currency: r.currency, tests: r.tests.map((x): RevenueRow => ({ testId: x.test_id, testName: x.test_name,
      done: Number(x.done), billedMinor: Number(x.billed_minor), paidMinor: Number(x.paid_minor), toPayMinor: Number(x.to_pay_minor),
      noPrice: Number(x.no_price), notBilled: Number(x.not_billed), validated: Number(x.validated),
      avgTurnaroundHours: x.avg_turnaround_hours === null ? null : Number(x.avg_turnaround_hours) })) }));

/** Backlog task 15: reagents used again for a rerun or a failed test; they leave the laboratory stock like the first run. */
export interface ExtraUse { used: { itemName: string; unit: string; quantity: number; missing: number }[]; noLaboratory: boolean }
export const recordLabExtraUse = (organizationId: string, itemId: string, reason: "rerun" | "failed", note: string,
  idempotencyKey: string) =>
  call<{ used: { item_name: string; unit: string; quantity: number | string; missing: number | string }[]; no_laboratory: boolean }>(
    "record_lab_extra_use", { p_organization_id: organizationId, p_item_id: itemId, p_reason: reason, p_note: note.trim() || null,
      p_idempotency_key: idempotencyKey })
    .then((r): ExtraUse => ({ noLaboratory: r.no_laboratory, used: r.used.map((u) => ({ itemName: u.item_name, unit: u.unit,
      quantity: Number(u.quantity), missing: Number(u.missing) })) }));

// ---------------------------------------------------------------------------
// Lab redesign: the lab on its own (walk-ins, payment, delivery, history, prices)
// ---------------------------------------------------------------------------
export interface LabPatientMatch extends LabPatient { match: "number" | "phone" | "name" }

/** Patients for the walk-in screen: name, number or phone (at least 2 characters). Basic details only. */
export const searchLabPatients = (organizationId: string, query: string) =>
  call<(PatientJson & { match: LabPatientMatch["match"] })[]>("search_lab_patients",
    { p_organization_id: organizationId, p_query: query, p_sex: null, p_limit: 10 })
    .then((r) => r.map((p): LabPatientMatch => ({ ...toPatient(p), match: p.match })));

export interface NewLabPatient {
  familyName: string; givenNames: string; sex: string; dateOfBirth: string | null; estimatedAgeYears: number | null; phone: string | null;
}

/** A walk-in: an existing patient or a minimal new one, the tests, an optional outside doctor. Returns the request. */
export const createWalkInLabRequest = (organizationId: string, facilityId: string, o: {
  patientId: string | null; newPatient: NewLabPatient | null; testIds: string[]; prescriber: string; urgent: boolean; confirmNew: boolean;
}, idempotencyKey: string) =>
  call<DetailJson & { patient_created: boolean }>("create_walk_in_lab_request", {
    p_organization_id: organizationId, p_facility_id: facilityId, p_patient_id: o.patientId,
    p_new_patient: o.newPatient && { family_name: o.newPatient.familyName, given_names: o.newPatient.givenNames, sex: o.newPatient.sex,
      date_of_birth: o.newPatient.dateOfBirth, estimated_age_years: o.newPatient.estimatedAgeYears, phone: o.newPatient.phone },
    p_test_ids: o.testIds, p_prescriber: o.prescriber.trim() || null, p_urgent: o.urgent, p_confirm_new_patient: o.confirmNew,
    p_idempotency_key: idempotencyKey,
  }).then(toDetail);

/** Cancel every test of a request not yet sampled, with a reason. */
export const cancelLabOrder = (organizationId: string, order: LabOrder, reason: string, idempotencyKey: string) =>
  call<DetailJson>("cancel_lab_order", { p_organization_id: organizationId, p_order_id: order.id, p_row_version: order.rowVersion,
    p_reason: reason, p_idempotency_key: idempotencyKey }).then(toDetail);

/** Printed, or sent by SMS or WhatsApp (recorded as queued: sending is not built yet, TD-217). */
export const recordLabDelivery = (organizationId: string, orderId: string, method: LabDelivery["method"], idempotencyKey: string) =>
  call<DetailJson>("record_lab_delivery", { p_organization_id: organizationId, p_order_id: orderId, p_method: method,
    p_idempotency_key: idempotencyKey }).then(toDetail);

export type PaymentPart = { method: "cash" | "mobile_money" | "card" | "bank_transfer"; amount_minor: number; provider?: string; reference?: string };

/** The lab takes payment for a "lab only" visit: the bill is issued and paid. */
export const takeLabPayment = (organizationId: string, orderId: string, parts: PaymentPart[], idempotencyKey: string) =>
  call<DetailJson & { receipt: { receipt_id: string | null; receipt_number: string | null } }>("take_lab_payment",
    { p_organization_id: organizationId, p_order_id: orderId, p_parts: parts, p_idempotency_key: idempotencyKey })
    .then((r) => ({ order: toDetail(r), receiptId: r.receipt.receipt_id, receiptNumber: r.receipt.receipt_number }));

/** Finished requests of a site, newest first: by patient, test or number, and dates. */
export const listLabHistory = (organizationId: string, facilityId: string, o: { query: string; from: string; to: string; offset: number }) =>
  call<{ orders: (OrderJson & PatientJson)[]; total: number | string; timezone: string }>("list_lab_history", {
    p_organization_id: organizationId, p_facility_id: facilityId, p_query: o.query.trim() || null, p_from: o.from || null,
    p_to: o.to || null, p_limit: 50, p_offset: o.offset,
  }).then((r) => ({ orders: r.orders.map((x): WorklistOrder => ({ ...toOrder(x), ...toPatient(x), serviceLabel: null })), total: Number(r.total) }));
