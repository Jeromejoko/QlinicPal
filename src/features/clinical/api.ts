import { getSupabase } from "@/lib/supabase";

export const BACKGROUND_KINDS = ["allergy", "medication", "condition", "surgery", "family"] as const;
export type BackgroundKind = (typeof BACKGROUND_KINDS)[number];
export const ALLERGY_TYPES = ["drug", "food", "other"] as const;
export type AllergyType = (typeof ALLERGY_TYPES)[number];
export const SEVERITIES = ["severe", "moderate", "mild", "unknown"] as const;
export type Severity = (typeof SEVERITIES)[number];
/** Status per kind: allergies are always active; surgery and family history have none. */
export const STATUSES: Partial<Record<BackgroundKind, string[]>> = {
  medication: ["current", "stopped"],
  condition: ["ongoing", "past"],
};

/** The measures of the form, in their display units (°C, kg, mmol/L with one decimal). */
export const MEASURES = ["temperature", "pulse", "respiratory_rate", "systolic", "diastolic", "spo2", "weight", "height", "glucose", "pain"] as const;
export type Measure = (typeof MEASURES)[number];
export type Measures = Partial<Record<Measure, number>>;

export interface VitalSigns extends Record<Measure, number | null> {
  id: string;
  visitId: string;
  ticketNumber: number;
  ticketDate: string;
  facilityName: string;
  recordedAt: string;
  recordedByName: string;
  note: string | null;
  struckAt: string | null;
  struckReason: string | null;
  canStrike: boolean;
}

export interface BackgroundItem {
  id: string;
  kind: BackgroundKind;
  label: string;
  detail: string | null;
  year: number | null;
  status: string | null;
  allergyType: AllergyType | null;
  severity: Severity | null;
  updatedAt: string;
  updatedByName: string | null;
  rowVersion: number;
}

export const PROGRAMMES = ["hypertension", "diabetes", "sickle_cell", "hiv", "asthma", "epilepsy", "other"] as const;
export type Programme = (typeof PROGRAMMES)[number];

/** Targets in display units: blood pressure in mmHg, fasting blood sugar in mmol/L (one decimal). */
export interface ChronicTargets { systolicMax: number | null; diastolicMax: number | null; glucoseMax: number | null }

export interface ChronicFollowup extends ChronicTargets {
  id: string;
  programme: Programme;
  otherName: string | null;
  reviewEveryDays: number;
  facilityName: string;
  enrolledAt: string;
  enrolledByName: string | null;
  lastVisitOn: string | null;
  nextDueOn: string | null;
  overdue: boolean;
  endedAt: string | null;
  endReason: string | null;
  rowVersion: number;
}

export interface PastDiagnosis {
  code: string | null;
  label: string;
  certainty: string | null;
  main: boolean;
  ticketDate: string;
  visitId: string;
}

export interface Clinical {
  noKnownAllergies: { confirmedAt: string; confirmedByName: string } | null;
  items: BackgroundItem[];
  vitals: VitalSigns[];
  chronic: ChronicFollowup[];
  diagnoses: PastDiagnosis[];
  /** By visit: its signed note and checked results in short (get_patient_clinical only; an older database gives none). */
  visits?: Record<string, VisitSummary>;
}
/** One line per visit on the patient's page (screen standard, phase 4). */
export interface VisitSummary {
  noteId: string | null; complaint: string | null; diagnoses: string[];
  /** Medicines on the signed prescription; null without a signed note. */
  medicines: number | null; given: boolean;
  tests: { orderId: string; name: string; flag: string | null }[];
}

export interface ChronicJson {
  id: string; programme: Programme; other_name: string | null; systolic_max: number | null; diastolic_max: number | null;
  glucose_max: number | string | null; review_every_days: number; facility_name: string; enrolled_at: string;
  enrolled_by_name: string | null; last_visit_on: string | null; next_due_on: string | null; overdue: boolean;
  ended_at: string | null; end_reason: string | null; row_version: number;
}

export const toFollowup = (e: ChronicJson): ChronicFollowup => ({
  id: e.id, programme: e.programme, otherName: e.other_name, systolicMax: e.systolic_max, diastolicMax: e.diastolic_max,
  glucoseMax: e.glucose_max === null ? null : Number(e.glucose_max), reviewEveryDays: e.review_every_days,
  facilityName: e.facility_name, enrolledAt: e.enrolled_at, enrolledByName: e.enrolled_by_name, lastVisitOn: e.last_visit_on,
  nextDueOn: e.next_due_on, overdue: e.overdue, endedAt: e.ended_at, endReason: e.end_reason, rowVersion: e.row_version,
});

export interface ClinicalJson {
  visits?: Record<string, { note_id: string | null; complaint: string | null; diagnoses: string[]; medicines: number | null; given: boolean;
    tests: { order_id: string; name: string; flag: string | null }[] }>;
  no_known_allergies: { confirmed_at: string; confirmed_by_name: string } | null;
  items: { id: string; kind: BackgroundKind; label: string; detail: string | null; year: number | null; status: string | null;
    allergy_type: AllergyType | null; severity: Severity | null; updated_at: string; updated_by_name: string | null; row_version: number }[];
  vitals: (Record<Measure, number | null> & { id: string; visit_id: string; ticket_number: number; ticket_date: string;
    facility_name: string; recorded_at: string; recorded_by_name: string; note: string | null; struck_at: string | null;
    struck_reason: string | null; can_strike: boolean })[];
  chronic?: ChronicJson[];
  diagnoses?: { code: string | null; label: string; certainty: string | null; main: boolean; ticket_date: string; visit_id: string }[];
}

export const toClinical = (r: ClinicalJson): Clinical => ({
  noKnownAllergies: r.no_known_allergies && { confirmedAt: r.no_known_allergies.confirmed_at, confirmedByName: r.no_known_allergies.confirmed_by_name },
  items: r.items.map((i) => ({ id: i.id, kind: i.kind, label: i.label, detail: i.detail, year: i.year, status: i.status,
    allergyType: i.allergy_type, severity: i.severity, updatedAt: i.updated_at, updatedByName: i.updated_by_name, rowVersion: i.row_version })),
  vitals: r.vitals.map((v) => ({
    ...Object.fromEntries(MEASURES.map((m) => [m, v[m] === null ? null : Number(v[m])])) as Record<Measure, number | null>,
    id: v.id, visitId: v.visit_id, ticketNumber: v.ticket_number, ticketDate: v.ticket_date, facilityName: v.facility_name,
    recordedAt: v.recorded_at, recordedByName: v.recorded_by_name, note: v.note, struckAt: v.struck_at, struckReason: v.struck_reason,
    canStrike: v.can_strike,
  })),
  chronic: (r.chronic ?? []).map(toFollowup),
  diagnoses: (r.diagnoses ?? []).map((d) => ({ code: d.code, label: d.label, certainty: d.certainty, main: d.main,
    ticketDate: d.ticket_date, visitId: d.visit_id })),
  ...(r.visits ? { visits: Object.fromEntries(Object.entries(r.visits).map(([id, v]): [string, VisitSummary] => [id, { noteId: v.note_id,
    complaint: v.complaint, diagnoses: v.diagnoses, medicines: v.medicines, given: v.given,
    tests: v.tests.map((x) => ({ orderId: x.order_id, name: x.name, flag: x.flag })) }])) } : {}),
});

async function rpc(name: string, args: Record<string, unknown>): Promise<Clinical> {
  const { data, error } = await getSupabase().rpc(name, args);
  if (error) throw error;
  return toClinical(data as ClinicalJson);
}

/** Opening the card is written to the audit log; changes return the card again, so there is no need to reopen it. */
export const getPatientClinical = (organizationId: string, patientId: string) =>
  rpc("get_patient_clinical", { p_organization_id: organizationId, p_patient_id: patientId });

export const recordVitalSigns = (organizationId: string, visitId: string, measures: Measures, note: string, idempotencyKey: string) =>
  rpc("record_vital_signs", { p_organization_id: organizationId, p_visit_id: visitId, p_measures: measures,
    p_note: note.trim() || null, p_idempotency_key: idempotencyKey });

export const strikeVitalSigns = (organizationId: string, id: string, reason: string, idempotencyKey: string) =>
  rpc("strike_vital_signs", { p_organization_id: organizationId, p_vital_signs_id: id, p_reason: reason, p_idempotency_key: idempotencyKey });

export interface ItemFields {
  label: string;
  detail: string;
  year: number | null;
  status: string | null;
  allergyType: AllergyType | null;
  severity: Severity | null;
}
const fieldArgs = (f: ItemFields) => ({
  p_label: f.label, p_detail: f.detail.trim() || null, p_year: f.year, p_status: f.status, p_allergy_type: f.allergyType,
  p_severity: f.severity,
});

export const addBackgroundItem = (organizationId: string, patientId: string, kind: BackgroundKind, f: ItemFields, idempotencyKey: string) =>
  rpc("add_background_item", { p_organization_id: organizationId, p_patient_id: patientId, p_kind: kind, ...fieldArgs(f),
    p_idempotency_key: idempotencyKey });

export const updateBackgroundItem = (organizationId: string, item: BackgroundItem, f: ItemFields, idempotencyKey: string) =>
  rpc("update_background_item", { p_organization_id: organizationId, p_item_id: item.id, p_row_version: item.rowVersion, ...fieldArgs(f),
    p_idempotency_key: idempotencyKey });

export const removeBackgroundItem = (organizationId: string, item: BackgroundItem, reason: string, idempotencyKey: string) =>
  rpc("remove_background_item", { p_organization_id: organizationId, p_item_id: item.id, p_row_version: item.rowVersion,
    p_reason: reason, p_idempotency_key: idempotencyKey });

export const confirmNoKnownAllergies = (organizationId: string, patientId: string, idempotencyKey: string) =>
  rpc("confirm_no_known_allergies", { p_organization_id: organizationId, p_patient_id: patientId, p_idempotency_key: idempotencyKey });

/** Nurses and doctors. The lab's limited view comes with Epic 06. */
export const canReadClinical = (p: Set<string> | undefined) => !!p && p.has("clinical.read") && p.has("clinical.write");

const targetArgs = (t: ChronicTargets) => {
  const out: Record<string, number> = {};
  if (t.systolicMax !== null) out.systolic_max = t.systolicMax;
  if (t.diastolicMax !== null) out.diastolic_max = t.diastolicMax;
  if (t.glucoseMax !== null) out.glucose_max = t.glucoseMax;
  return Object.keys(out).length ? out : null;
};

/** 05.15: doctors only (visit.close_clinical); the server checks every rule again. */
export const enrolChronic = (organizationId: string, patientId: string, facilityId: string, programme: Programme,
  otherName: string, targets: ChronicTargets, reviewEveryDays: number, idempotencyKey: string) =>
  rpc("enrol_chronic", { p_organization_id: organizationId, p_patient_id: patientId, p_facility_id: facilityId,
    p_programme: programme, p_other_name: programme === "other" ? otherName : null, p_targets: targetArgs(targets),
    p_review_every_days: reviewEveryDays, p_idempotency_key: idempotencyKey });

export const updateChronic = (organizationId: string, f: ChronicFollowup, targets: ChronicTargets, reviewEveryDays: number,
  idempotencyKey: string) =>
  rpc("update_chronic", { p_organization_id: organizationId, p_enrolment_id: f.id, p_row_version: f.rowVersion,
    p_targets: targetArgs(targets), p_review_every_days: reviewEveryDays, p_idempotency_key: idempotencyKey });

export const endChronic = (organizationId: string, f: ChronicFollowup, reason: string, idempotencyKey: string) =>
  rpc("end_chronic", { p_organization_id: organizationId, p_enrolment_id: f.id, p_row_version: f.rowVersion,
    p_reason: reason, p_idempotency_key: idempotencyKey });

export interface ChronicDue extends ChronicFollowup {
  patientId: string;
  patientNumber: string;
  familyName: string;
  givenNames: string;
  sex: string;
  dateOfBirth: string | null;
  dobIsEstimated: boolean;
  phonePrimary: string | null;
}

/** Patients of a site due within N days (0-60) or overdue. Audited with the count only. */
export async function listChronicDue(organizationId: string, facilityId: string, withinDays: number): Promise<ChronicDue[]> {
  const { data, error } = await getSupabase().rpc("list_chronic_due", { p_organization_id: organizationId,
    p_facility_id: facilityId, p_within_days: withinDays });
  if (error) throw error;
  return (data as (ChronicJson & { patient_id: string; patient_number: string; family_name: string; given_names: string;
    sex: string; date_of_birth: string | null; dob_is_estimated: boolean; phone_primary: string | null })[]).map((r) => ({
    ...toFollowup(r), patientId: r.patient_id, patientNumber: r.patient_number, familyName: r.family_name,
    givenNames: r.given_names, sex: r.sex, dateOfBirth: r.date_of_birth, dobIsEstimated: r.dob_is_estimated,
    phonePrimary: r.phone_primary,
  }));
}
