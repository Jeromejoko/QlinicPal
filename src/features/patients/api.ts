import { toMessageConsent, toNewsConsent, type ConsentAnswer, type ConsentChoice, type MessageConsent, type MessageConsentJson,
  type NewsConsent, type NewsConsentJson } from "./messages-api";
import { getSupabase } from "@/lib/supabase";
import { toVisit, type Visit } from "@/features/visits/api";

export const SEXES = ["female", "male", "other", "unknown"] as const;
export type Sex = (typeof SEXES)[number];
export const IDENTIFIER_TYPES = ["national_id", "passport", "insurance_number", "birth_certificate", "other"] as const;
export type IdentifierType = (typeof IDENTIFIER_TYPES)[number];

export interface PatientSummary {
  id: string;
  patientNumber: string;
  familyName: string;
  givenNames: string;
  sex: Sex;
  dateOfBirth: string | null;
  dobIsEstimated: boolean;
  phone: string | null;
  createdAt: string;
}

interface PatientRow {
  id: string;
  patient_number: string;
  family_name: string;
  given_names: string;
  sex: Sex;
  date_of_birth: string | null;
  dob_is_estimated: boolean;
  phone_primary: string | null;
  created_at: string;
}

const toSummary = (r: PatientRow): PatientSummary => ({
  id: r.id, patientNumber: r.patient_number, familyName: r.family_name, givenNames: r.given_names, sex: r.sex,
  dateOfBirth: r.date_of_birth, dobIsEstimated: r.dob_is_estimated, phone: r.phone_primary, createdAt: r.created_at,
});

export const AGE_GROUPS = {
  child: { min: null, max: 17 },
  adult: { min: 18, max: 59 },
  senior: { min: 60, max: null },
} as const;
export type AgeGroup = keyof typeof AGE_GROUPS;
export const PAGE_SIZE = 25;

export interface PatientFilters {
  /** Name, patient number, phone or document number. */
  query: string;
  sex: Sex | null;
  facilityId: string | null;
  ageGroup: AgeGroup | null;
  sort: "recent" | "name";
  /** An exact age range (a saved filter or a report link); replaces the age group. */
  ageMin?: number | null;
  ageMax?: number | null;
  /** UAT-31: the segment filters (owner and clinic admin; checked on the server). */
  segment?: Record<string, string | number> | null;
}

export interface PatientListItem extends PatientSummary {
  city: string | null;
  facilityId: string;
  /** How a search found this patient (null when not searching). */
  match: "number" | "document" | "phone" | "name" | "register" | null;
  /** Given only when segment filters are used. */
  lastVisit: string | null;
}

/** One page of the patient directory, filtered and searched on the server (02.03, 02.04). */
export async function searchPatients(organizationId: string, f: PatientFilters, offset = 0) {
  const age = f.ageGroup ? AGE_GROUPS[f.ageGroup] : null;
  const { data, error } = await getSupabase().rpc("search_patients", {
    p_organization_id: organizationId,
    p_query: f.query.trim() || null,
    p_sex: f.sex,
    p_facility_id: f.facilityId,
    p_age_min: f.ageMin ?? age?.min ?? null,
    p_age_max: f.ageMax ?? age?.max ?? null,
    p_sort: f.sort,
    p_limit: PAGE_SIZE,
    p_offset: offset,
    p_segment: f.segment && Object.keys(f.segment).length > 0 ? f.segment : null,
  });
  if (error) throw error;
  const rows = (data ?? []) as (Omit<PatientRow, "id"> & { patient_id: string; city: string | null;
    registered_facility_id: string; match: PatientListItem["match"]; last_visit?: string | null; total_count: number })[];
  return {
    total: rows.length ? Number(rows[0]!.total_count) : 0,
    patients: rows.map((r): PatientListItem => ({
      ...toSummary({ ...r, id: r.patient_id }), city: r.city, facilityId: r.registered_facility_id, match: r.match,
      lastVisit: r.last_visit ?? null,
    })),
  };
}

export interface RegistrationSetup {
  requireDateOfBirth: boolean;
  identifierTypes: IdentifierType[];
  /** The clinic's country (ISO 3166-1 alpha-2): local phone numbers are read with its calling code. */
  countryCode: string;
  sites: { id: string; name: string; code: string }[];
}

export async function loadRegistrationSetup(organizationId: string): Promise<RegistrationSetup> {
  const supabase = getSupabase();
  const [org, sites] = await Promise.all([
    supabase.from("organizations").select("require_date_of_birth, patient_identifier_types, country_code").eq("id", organizationId).single(),
    supabase.from("facilities").select("id, name, code").eq("organization_id", organizationId).is("archived_at", null).order("created_at"),
  ]);
  if (org.error) throw org.error;
  if (sites.error) throw sites.error;
  return {
    requireDateOfBirth: org.data.require_date_of_birth,
    identifierTypes: org.data.patient_identifier_types,
    countryCode: org.data.country_code ?? "CM",
    sites: sites.data ?? [],
  };
}

export interface NewPatient {
  facilityId: string;
  familyName: string;
  givenNames: string;
  sex: Sex;
  /** Exactly one of dateOfBirth and estimatedAgeYears, or neither when the clinic allows it. */
  dateOfBirth: string | null;
  estimatedAgeYears: number | null;
  phonePrimary: string | null;
  phoneSecondary: string | null;
  addressText: string | null;
  city: string | null;
  preferredLanguage: "fr" | "en" | null;
  occupation: string | null;
  identifiers: { type: IdentifierType; value: string }[];
}

export interface SimilarPatient extends PatientSummary {
  reason: "identifier" | "phone" | "name";
}

export async function findSimilarPatients(organizationId: string, p: NewPatient): Promise<SimilarPatient[]> {
  const { data, error } = await getSupabase().rpc("find_similar_patients", {
    p_organization_id: organizationId,
    p_family_name: p.familyName,
    p_given_names: p.givenNames,
    p_date_of_birth: p.dateOfBirth,
    p_phone: p.phonePrimary,
    p_identifiers: p.identifiers,
  });
  if (error) throw error;
  return ((data ?? []) as (Omit<PatientRow, "id" | "created_at"> & { patient_id: string; reason: SimilarPatient["reason"] })[])
    .map((r) => ({ ...toSummary({ ...r, id: r.patient_id, created_at: "" }), reason: r.reason }));
}

/** Reception flow A: which of these patients are "Incomplete" (no address). At most 100 ids. */
export async function incompletePatients(organizationId: string, patientIds: string[]): Promise<Set<string>> {
  if (patientIds.length === 0) return new Set();
  const { data, error } = await getSupabase().rpc("incomplete_patients", { p_organization_id: organizationId, p_patient_ids: patientIds });
  if (error) throw error;
  return new Set(((data ?? []) as (string | { incomplete_patients: string })[]).map((x) => (typeof x === "string" ? x : x.incomplete_patients)));
}

export async function registerPatient(organizationId: string, p: NewPatient, idempotencyKey: string) {
  const { data, error } = await getSupabase().rpc("register_patient", {
    p_organization_id: organizationId,
    p_facility_id: p.facilityId,
    p_family_name: p.familyName,
    p_given_names: p.givenNames,
    p_sex: p.sex,
    p_date_of_birth: p.dateOfBirth,
    p_estimated_age_years: p.estimatedAgeYears,
    p_phone_primary: p.phonePrimary,
    p_phone_secondary: p.phoneSecondary,
    p_address_text: p.addressText,
    p_city: p.city,
    p_preferred_language: p.preferredLanguage,
    p_occupation: p.occupation,
    p_identifiers: p.identifiers,
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
  return data as { patient_id: string; patient_number: string };
}

export const RELATIONSHIPS = ["parent", "spouse", "child", "sibling", "other_family", "friend", "guardian", "other"] as const;
export type Relationship = (typeof RELATIONSHIPS)[number];

export interface EmergencyContact { fullName: string; relationship: Relationship; phone: string }
export interface InsurancePolicy {
  insurerName: string;
  policyNumber: string;
  policyHolder: string | null;
  /** Whole percentage 0 to 100, or null when not known. Information only: billing comes with Epic 04. */
  coveragePercent: number | null;
  /** yyyy-mm-dd, or null when open-ended. */
  validUntil: string | null;
}

export interface PatientRecord extends PatientSummary {
  phoneSecondary: string | null;
  addressText: string | null;
  city: string | null;
  preferredLanguage: "fr" | "en" | null;
  occupation: string | null;
  status: "active" | "deceased" | "merged";
  mergedIntoNumber: string | null;
  rowVersion: number;
  updatedAt: string;
  registeredSite: { id: string; name: string; code: string; timezone: string } | null;
  registeredBy: string | null;
  updatedBy: string | null;
  identifiers: { id: string; type: IdentifierType; value: string }[];
  emergencyContacts: (EmergencyContact & { id: string })[];
  insurance: (InsurancePolicy & { id: string })[];
  /** 11.03: whether the patient agreed to receive appointment reminders, and how. */
  messages: MessageConsent;
  /** Backlog task 20: news and campaigns (separate from reminders). */
  news: NewsConsent;
  /** Added at the laboratory with the minimum (lab redesign); cleared when reception completes the file. */
  registeredAtLab: boolean;
  /** The visit under way (waiting or in care), if any. */
  activeVisit: (Visit & { facilityName: string }) | null;
}

export interface RecordJson extends PatientRow {
  phone_secondary: string | null; address_text: string | null; city: string | null; preferred_language: "fr" | "en" | null;
  occupation: string | null; status: PatientRecord["status"]; merged_into_number: string | null; row_version: number;
  updated_at: string; registered_site: PatientRecord["registeredSite"]; registered_by: string | null; updated_by?: string | null;
  identifiers: PatientRecord["identifiers"];
  emergency_contacts?: { id: string; full_name: string; relationship: Relationship; phone: string }[];
  insurance?: { id: string; insurer_name: string; policy_number: string; policy_holder: string | null;
    coverage_percent: number | null; valid_until: string | null }[];
  active_visit?: (Parameters<typeof toVisit>[0] & { facility_name: string }) | null;
  messages?: MessageConsentJson;
  news?: NewsConsentJson;
  registered_at_lab?: boolean;
}

export const toRecord = (r: RecordJson): PatientRecord => ({
  ...toSummary(r), phoneSecondary: r.phone_secondary, addressText: r.address_text, city: r.city,
  preferredLanguage: r.preferred_language, occupation: r.occupation, status: r.status, mergedIntoNumber: r.merged_into_number,
  rowVersion: r.row_version, updatedAt: r.updated_at, registeredSite: r.registered_site,
  registeredBy: r.registered_by || null, updatedBy: r.updated_by || null, identifiers: r.identifiers,
  emergencyContacts: (r.emergency_contacts ?? []).map((c) => ({ id: c.id, fullName: c.full_name, relationship: c.relationship, phone: c.phone })),
  insurance: (r.insurance ?? []).map((n) => ({
    id: n.id, insurerName: n.insurer_name, policyNumber: n.policy_number, policyHolder: n.policy_holder,
    coveragePercent: n.coverage_percent, validUntil: n.valid_until,
  })),
  activeVisit: r.active_visit ? { ...toVisit(r.active_visit), facilityName: r.active_visit.facility_name } : null,
  messages: toMessageConsent(r.messages),
  news: toNewsConsent(r.news),
  registeredAtLab: r.registered_at_lab ?? false,
});

/** Open a patient's full record. The server logs every opening (decision D7). */
export async function openPatientRecord(organizationId: string, patientId: string): Promise<PatientRecord> {
  const { data, error } = await getSupabase().rpc("open_patient_record", {
    p_organization_id: organizationId,
    p_patient_id: patientId,
  });
  if (error) throw error;
  return toRecord(data as RecordJson);
}

/** 02.06: save identity, contact details and documents. Refused with CONFLICT if someone saved first. */
export async function updatePatient(organizationId: string, current: PatientRecord, p: NewPatient, idempotencyKey: string) {
  const { data, error } = await getSupabase().rpc("update_patient", {
    p_organization_id: organizationId,
    p_patient_id: current.id,
    p_row_version: current.rowVersion,
    p_family_name: p.familyName,
    p_given_names: p.givenNames,
    p_sex: p.sex,
    p_date_of_birth: p.dateOfBirth,
    p_estimated_age_years: p.estimatedAgeYears,
    p_phone_primary: p.phonePrimary,
    p_phone_secondary: p.phoneSecondary,
    p_address_text: p.addressText,
    p_city: p.city,
    p_preferred_language: p.preferredLanguage,
    p_occupation: p.occupation,
    p_identifiers: p.identifiers,
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
  const r = data as { changed_fields: string[]; record: RecordJson };
  return { changedFields: r.changed_fields, record: toRecord(r.record) };
}

/** 02.07: replace the emergency contacts (up to 3, first one called first). */
export async function setEmergencyContacts(organizationId: string, current: PatientRecord, contacts: EmergencyContact[], idempotencyKey: string) {
  const { data, error } = await getSupabase().rpc("set_patient_emergency_contacts", {
    p_organization_id: organizationId,
    p_patient_id: current.id,
    p_row_version: current.rowVersion,
    p_contacts: contacts.map((c) => ({ full_name: c.fullName, relationship: c.relationship, phone: c.phone })),
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
  return toRecord((data as { record: RecordJson }).record);
}

/** 02.08: replace the insurance policies (up to 3, main one first). */
export async function setInsurance(organizationId: string, current: PatientRecord, policies: InsurancePolicy[], idempotencyKey: string) {
  const { data, error } = await getSupabase().rpc("set_patient_insurance", {
    p_organization_id: organizationId,
    p_patient_id: current.id,
    p_row_version: current.rowVersion,
    p_policies: policies.map((n) => ({
      insurer_name: n.insurerName, policy_number: n.policyNumber, policy_holder: n.policyHolder,
      coverage_percent: n.coveragePercent, valid_until: n.validUntil,
    })),
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
  return toRecord((data as { record: RecordJson }).record);
}

export interface AccessEntry { occurredAt: string; actorName: string; action: string; section: string | null; fields: string[] }

/** Who opened or changed this record, most recent first (people with audit.read). */
export async function listPatientAccess(organizationId: string, patientId: string): Promise<AccessEntry[]> {
  const { data, error } = await getSupabase().rpc("list_patient_access", {
    p_organization_id: organizationId,
    p_patient_id: patientId,
  });
  if (error) throw error;
  return ((data ?? []) as { occurred_at: string; actor_name: string; action: string; section: string | null; fields: string[] | null }[])
    .map((r) => ({ occurredAt: r.occurred_at, actorName: r.actor_name, action: r.action, section: r.section, fields: r.fields ?? [] }));
}

/** 11.03: record the patient's message consent. Refused with CONFLICT if someone saved the record first. */
export async function setMessageConsent(organizationId: string, patientId: string, rowVersion: number, choice: ConsentChoice,
  idempotencyKey: string) {
  const { data, error } = await getSupabase().rpc("set_patient_message_consent", {
    p_organization_id: organizationId,
    p_patient_id: patientId,
    p_row_version: rowVersion,
    p_consent: choice.consent,
    p_channel: choice.channel,
    p_whatsapp_phone: choice.whatsappPhone,
    p_language: choice.language,
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
  return toRecord((data as { record: RecordJson }).record);
}

/** Backlog task 20: record whether the patient wants news and campaigns. CONFLICT if someone saved the record first. */
export async function setNewsConsent(organizationId: string, patientId: string, rowVersion: number, consent: ConsentAnswer,
  idempotencyKey: string) {
  const { data, error } = await getSupabase().rpc("set_patient_news_consent", {
    p_organization_id: organizationId, p_patient_id: patientId, p_row_version: rowVersion, p_consent: consent,
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
  return toRecord((data as { record: RecordJson }).record);
}
