// 11.13: the mapper's input, as the database builds it (private.fhir_record_source, private.fhir_patient_json,
// private.fhir_encounter_json in supabase/migrations/20270301000001_fhir_alignment.sql). snake_case, as stored.
// Free of Deno, browser and Supabase imports: used by the edge function, the browser and the tests.

export interface SourceOrganization { id: string; name: string; country_code: string | null; currency: string | null }

export interface SourceFacility {
  id: string; name: string; code: string | null; address: string | null; phone: string | null; timezone: string | null;
}

export interface SourcePractitioner { id: string; name: string; job_title: string | null; reg_no: string | null }

export const IDENTIFIER_TYPES = ["national_id", "passport", "insurance_number", "birth_certificate", "other"] as const;
export type IdentifierType = (typeof IDENTIFIER_TYPES)[number];

export interface SourcePatient {
  id: string;
  patient_number: string;
  family_name: string;
  given_names: string;
  sex: "female" | "male" | "other" | "unknown";
  date_of_birth: string | null;
  dob_is_estimated: boolean;
  phone_primary: string | null;
  phone_secondary: string | null;
  address_text: string | null;
  city: string | null;
  preferred_language: "fr" | "en" | null;
  occupation: string | null;
  status: "active" | "deceased" | "merged";
  merged_into_id: string | null;
  registered_facility_id: string;
  updated_at: string;
  identifiers: { id: string; type: IdentifierType; value: string }[];
  contacts: { id: string; full_name: string; relationship: string | null; phone: string | null }[];
}

export interface SourceAllergy {
  id: string; label: string; allergy_type: "drug" | "food" | "other"; severity: "mild" | "moderate" | "severe" | "unknown";
  detail: string | null; recorded_at: string;
}

export const VISIT_TYPES = ["consultation", "follow_up", "emergency", "lab_only", "procedure", "pharmacy_only", "imaging_only"] as const;
export const VISIT_STATUSES = ["checked_in", "in_care", "clinically_closed", "cancelled"] as const;

export interface SourceEncounter {
  id: string;
  patient_id: string;
  facility_id: string;
  facility_name: string | null;
  visit_type: (typeof VISIT_TYPES)[number];
  service: "consultation" | "lab" | "pharmacy" | "imaging" | null;
  priority: "normal" | "urgent";
  status: (typeof VISIT_STATUSES)[number];
  outcome: "home" | "referred" | "transferred" | "other" | "left_open" | null;
  ticket: string;
  ticket_date: string;
  checked_in_at: string;
  closed_at: string | null;
  cancelled_at: string | null;
  cancel_reason: "left_without_being_seen" | "checked_in_by_mistake" | "other" | null;
  assigned_id: string | null;
  assigned_name: string | null;
}

export const MEASURES = ["temperature", "pulse", "respiratory_rate", "systolic", "diastolic", "spo2", "weight", "height", "glucose", "pain"] as const;
export type Measure = (typeof MEASURES)[number];

export type SourceVitals = {
  id: string; visit_id: string; recorded_at: string; performer_id: string | null; note: string | null;
  struck: boolean; struck_reason: string | null;
} & Record<Measure, number | null>;

export interface SourceCondition {
  id: string; note_id: string; visit_id: string; position: number; recorded_at: string; recorder_id: string | null;
  code: string | null; label: string; certainty: "provisional" | "confirmed";
}

export interface SourceMedication {
  id: string; note_id: string; visit_id: string; position: number; authored_at: string; requester_id: string | null;
  medicine: string; strength: string | null; form: string | null; dose: string; route: string | null; frequency: string;
  duration_days: number | null; quantity: string | null; instructions: string | null;
}

export interface SourceRequest {
  id: string;
  /** "note": an exam asked for in a signed consultation; "lab_order": a test the clinic's lab received. */
  source: "note" | "lab_order";
  note_id: string | null;
  visit_id: string;
  position: number | null;
  category: "lab" | "imaging";
  test: string;
  test_code: string | null;
  urgent: boolean;
  note: string | null;
  /** Lab order items only: requested, collected, resulted, validated, cancelled. */
  status: "requested" | "collected" | "resulted" | "validated" | "cancelled" | null;
  requisition: string | null;
  authored_at: string;
  requester_id: string | null;
}

export interface SourceLabValue {
  key: string; name: string; kind: string; unit: string | null; value: number | string | null;
  flag: "normal" | "abnormal" | "critical" | null;
  range: { low: number | null; high: number | null; critical_low: number | null; critical_high: number | null } | null;
}

export interface SourceLabReport {
  id: string; visit_id: string; test: string; test_code: string | null; validated_at: string; performer_id: string | null;
  flag: "normal" | "abnormal" | "critical" | null; comment: string | null; version: number; collected_at: string | null;
  specimen_number: string | null; values: SourceLabValue[];
}

export const INVOICE_STATUSES = ["draft", "issued", "partially_paid", "paid", "void"] as const;

export interface SourceInvoice {
  id: string; visit_id: string | null; facility_id: string; invoice_number: string | null;
  status: (typeof INVOICE_STATUSES)[number]; currency: string;
  total_minor: number; paid_minor: number; discount_minor: number; refunded_minor: number;
  issued_at: string | null; created_at: string; void_reason: string | null;
  lines: { id: string; description: string; unit_price_minor: number; quantity: number; line_total_minor: number }[];
}

/** One patient's whole record (the export). */
export interface RecordSource {
  generated_at: string;
  organization: SourceOrganization;
  facilities: SourceFacility[];
  practitioners: SourcePractitioner[];
  patient: SourcePatient;
  allergies: SourceAllergy[];
  encounters: SourceEncounter[];
  vitals: SourceVitals[];
  conditions: SourceCondition[];
  medications: SourceMedication[];
  requests: SourceRequest[];
  lab_reports: SourceLabReport[];
  invoices: SourceInvoice[];
}
