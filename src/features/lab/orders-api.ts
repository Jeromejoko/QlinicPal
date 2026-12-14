import { getSupabase } from "@/lib/supabase";

/** 06.03-06.05: lab orders, their tests and the site's worklist. */
export type ItemStatus = "requested" | "collected" | "resulted" | "validated" | "cancelled";
export type ItemBilling = "no_price" | "draft" | "to_pay" | "paid" | "removed";
export type ResultFlag = "normal" | "abnormal" | "critical";
export type ValueFlag = "normal" | "low" | "high" | "critical_low" | "critical_high" | "abnormal";
export type OrderSource = "consultation" | "walk_in" | "external";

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
}

export interface WorklistOrder extends LabOrder, LabPatient {}
export interface WaitingVisit extends LabPatient { visitId: string; ticketNumber: number; checkedInAt: string; priority: string }
export interface Worklist { orders: WorklistOrder[]; waiting: WaitingVisit[] }

interface ItemJson { id: string; test_id: string; test_name: string; note: string | null; status: ItemStatus; price_minor: number | null;
  billing: ItemBilling; cancel_reason: string | null; specimen_id?: string | null; specimen_number?: string | null;
  result_flag?: ResultFlag | null; result_version?: number; validated_version?: number; row_version: number }
export interface OrderJson { id: string; order_number: string; visit_id: string; source: OrderSource; urgent: boolean; clinical_info: string | null;
  prescriber: string | null; requested_by_me: boolean | null; created_at: string; items: ItemJson[]; row_version: number;
  results?: ValidatedJson[] }
interface ValidatedJson { item_id: string; test_name: string; specimen_number: string | null; collected_at: string | null; version: number;
  values: ResultValue[]; flag: ResultFlag | null; comment: string | null; validated_at: string; validated_by_name: string; correcting: boolean }
interface PatientJson { patient_id: string; patient_number: string; family_name: string; given_names: string; sex: string;
  date_of_birth: string | null; dob_is_estimated: boolean }

export const toOrder = (o: OrderJson): LabOrder => ({
  id: o.id, orderNumber: o.order_number, visitId: o.visit_id, source: o.source, urgent: o.urgent, clinicalInfo: o.clinical_info,
  prescriber: o.prescriber, requestedByMe: o.requested_by_me ?? false, createdAt: o.created_at, rowVersion: o.row_version,
  items: o.items.map((i) => ({ id: i.id, testId: i.test_id, testName: i.test_name, note: i.note, status: i.status,
    priceMinor: i.price_minor === null ? null : Number(i.price_minor), billing: i.billing, cancelReason: i.cancel_reason,
    specimenId: i.specimen_id ?? null, specimenNumber: i.specimen_number ?? null, resultFlag: i.result_flag ?? null,
    resultVersion: i.result_version ?? 0, validatedVersion: i.validated_version ?? 0, rowVersion: i.row_version })),
  results: (o.results ?? []).map(toValidated),
});
const toValidated = (r: ValidatedJson): ValidatedResult => ({
  itemId: r.item_id, testName: r.test_name, specimenNumber: r.specimen_number, collectedAt: r.collected_at, version: r.version,
  values: r.values, flag: r.flag, comment: r.comment, validatedAt: r.validated_at, validatedByName: r.validated_by_name,
  correcting: r.correcting,
});
const toPatient = (p: PatientJson): LabPatient => ({
  patientId: p.patient_id, patientNumber: p.patient_number, familyName: p.family_name, givenNames: p.given_names, sex: p.sex,
  dateOfBirth: p.date_of_birth, dobIsEstimated: p.dob_is_estimated,
});

async function call<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await getSupabase().rpc(name, args);
  if (error) throw error;
  return data as T;
}

/** Opening the worklist is audited with counts only. */
export async function listLabWorklist(organizationId: string, facilityId: string): Promise<Worklist> {
  const r = await call<{ orders: (OrderJson & PatientJson)[]; waiting: ({ visit_id: string; ticket_number: number; checked_in_at: string;
    priority: string } & PatientJson)[] }>("list_lab_worklist", { p_organization_id: organizationId, p_facility_id: facilityId });
  return {
    orders: r.orders.map((o) => ({ ...toOrder(o), ...toPatient(o) })),
    waiting: r.waiting.map((v) => ({ ...toPatient(v), visitId: v.visit_id, ticketNumber: v.ticket_number, checkedInAt: v.checked_in_at,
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
export interface LabOrderDetail extends LabOrder, LabPatient {
  timezone: string; facilityName: string; secondValidation: boolean; specimens: Specimen[]; entries: ItemResult[];
}

interface DetailJson extends Omit<OrderJson, "results">, PatientJson {
  timezone: string; facility_name: string; second_validation?: boolean;
  specimens: { id: string; specimen_number: string; sample_type: string; item_ids: string[]; collected_at: string; collected_by_name: string;
    rejected_at: string | null; reject_reason: string | null; row_version: number }[];
  results: { item_id: string; sample_type: string; parameters: LabParameterDef[]; version: number | null; values: ResultValue[] | null;
    flag: ResultFlag | null; comment: string | null; entered_at: string | null; entered_by_name: string | null;
    entered_by_me?: boolean | null; correction_reason?: string | null; validated_version?: number; validated_at?: string | null;
    validated_by_name?: string | null }[];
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
}
export const getLabReport = (organizationId: string, orderId: string) =>
  call<OrderJson & PatientJson & Pick<LabReport, "clinic" | "site" | "pending">>("get_lab_report",
    { p_organization_id: organizationId, p_order_id: orderId })
    .then((r): LabReport => ({ ...toOrder(r), ...toPatient(r), clinic: r.clinic, site: r.site, pending: r.pending }));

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
