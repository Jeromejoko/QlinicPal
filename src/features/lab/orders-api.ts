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
  result_flag?: ResultFlag | null; result_version?: number; row_version: number }
interface OrderJson { id: string; order_number: string; visit_id: string; source: OrderSource; urgent: boolean; clinical_info: string | null;
  prescriber: string | null; requested_by_me: boolean | null; created_at: string; items: ItemJson[]; row_version: number }
interface PatientJson { patient_id: string; patient_number: string; family_name: string; given_names: string; sex: string;
  date_of_birth: string | null; dob_is_estimated: boolean }

const toOrder = (o: OrderJson): LabOrder => ({
  id: o.id, orderNumber: o.order_number, visitId: o.visit_id, source: o.source, urgent: o.urgent, clinicalInfo: o.clinical_info,
  prescriber: o.prescriber, requestedByMe: o.requested_by_me ?? false, createdAt: o.created_at, rowVersion: o.row_version,
  items: o.items.map((i) => ({ id: i.id, testId: i.test_id, testName: i.test_name, note: i.note, status: i.status,
    priceMinor: i.price_minor === null ? null : Number(i.price_minor), billing: i.billing, cancelReason: i.cancel_reason,
    specimenId: i.specimen_id ?? null, specimenNumber: i.specimen_number ?? null, resultFlag: i.result_flag ?? null,
    resultVersion: i.result_version ?? 0, rowVersion: i.row_version })),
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
}
export interface LabParameterDef {
  key: string; name: string; kind: "number" | "choice" | "text"; unit?: string; decimals?: number; choices?: string[];
}
export interface LabOrderDetail extends LabOrder, LabPatient {
  timezone: string; facilityName: string; specimens: Specimen[]; results: ItemResult[];
}

interface DetailJson extends OrderJson, PatientJson {
  timezone: string; facility_name: string;
  specimens: { id: string; specimen_number: string; sample_type: string; item_ids: string[]; collected_at: string; collected_by_name: string;
    rejected_at: string | null; reject_reason: string | null; row_version: number }[];
  results: { item_id: string; sample_type: string; parameters: LabParameterDef[]; version: number | null; values: ResultValue[] | null;
    flag: ResultFlag | null; comment: string | null; entered_at: string | null; entered_by_name: string | null }[];
}
const toDetail = (d: DetailJson): LabOrderDetail => ({
  ...toOrder(d), ...toPatient(d), timezone: d.timezone, facilityName: d.facility_name,
  specimens: d.specimens.map((s) => ({ id: s.id, specimenNumber: s.specimen_number, sampleType: s.sample_type, itemIds: s.item_ids,
    collectedAt: s.collected_at, collectedByName: s.collected_by_name, rejectedAt: s.rejected_at, rejectReason: s.reject_reason,
    rowVersion: s.row_version })),
  results: d.results.map((r) => ({ itemId: r.item_id, sampleType: r.sample_type, parameters: r.parameters, version: r.version,
    values: r.values, flag: r.flag, comment: r.comment, enteredAt: r.entered_at, enteredByName: r.entered_by_name })),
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
  comment: string, idempotencyKey: string) =>
  call<DetailJson>("enter_lab_result", { p_organization_id: organizationId, p_item_id: item.id, p_row_version: item.rowVersion,
    p_values: values, p_comment: comment.trim() || null, p_idempotency_key: idempotencyKey }).then(toDetail);
