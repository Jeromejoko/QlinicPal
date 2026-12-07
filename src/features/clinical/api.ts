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

export interface Clinical {
  noKnownAllergies: { confirmedAt: string; confirmedByName: string } | null;
  items: BackgroundItem[];
  vitals: VitalSigns[];
}

interface ClinicalJson {
  no_known_allergies: { confirmed_at: string; confirmed_by_name: string } | null;
  items: { id: string; kind: BackgroundKind; label: string; detail: string | null; year: number | null; status: string | null;
    allergy_type: AllergyType | null; severity: Severity | null; updated_at: string; updated_by_name: string | null; row_version: number }[];
  vitals: (Record<Measure, number | null> & { id: string; visit_id: string; ticket_number: number; ticket_date: string;
    facility_name: string; recorded_at: string; recorded_by_name: string; note: string | null; struck_at: string | null;
    struck_reason: string | null; can_strike: boolean })[];
}

const toClinical = (r: ClinicalJson): Clinical => ({
  noKnownAllergies: r.no_known_allergies && { confirmedAt: r.no_known_allergies.confirmed_at, confirmedByName: r.no_known_allergies.confirmed_by_name },
  items: r.items.map((i) => ({ id: i.id, kind: i.kind, label: i.label, detail: i.detail, year: i.year, status: i.status,
    allergyType: i.allergy_type, severity: i.severity, updatedAt: i.updated_at, updatedByName: i.updated_by_name, rowVersion: i.row_version })),
  vitals: r.vitals.map((v) => ({
    ...Object.fromEntries(MEASURES.map((m) => [m, v[m] === null ? null : Number(v[m])])) as Record<Measure, number | null>,
    id: v.id, visitId: v.visit_id, ticketNumber: v.ticket_number, ticketDate: v.ticket_date, facilityName: v.facility_name,
    recordedAt: v.recorded_at, recordedByName: v.recorded_by_name, note: v.note, struckAt: v.struck_at, struckReason: v.struck_reason,
    canStrike: v.can_strike,
  })),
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
