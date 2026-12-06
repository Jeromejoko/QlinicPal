import { getSupabase } from "@/lib/supabase";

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
}

export interface PatientListItem extends PatientSummary {
  city: string | null;
  facilityId: string;
  /** How a search found this patient (null when not searching). */
  match: "number" | "document" | "phone" | "name" | null;
}

/** One page of the patient directory, filtered and searched on the server (02.03, 02.04). */
export async function searchPatients(organizationId: string, f: PatientFilters, offset = 0) {
  const age = f.ageGroup ? AGE_GROUPS[f.ageGroup] : null;
  const { data, error } = await getSupabase().rpc("search_patients", {
    p_organization_id: organizationId,
    p_query: f.query.trim() || null,
    p_sex: f.sex,
    p_facility_id: f.facilityId,
    p_age_min: age?.min ?? null,
    p_age_max: age?.max ?? null,
    p_sort: f.sort,
    p_limit: PAGE_SIZE,
    p_offset: offset,
  });
  if (error) throw error;
  const rows = (data ?? []) as (Omit<PatientRow, "id"> & { patient_id: string; city: string | null;
    registered_facility_id: string; match: PatientListItem["match"]; total_count: number })[];
  return {
    total: rows.length ? Number(rows[0]!.total_count) : 0,
    patients: rows.map((r): PatientListItem => ({
      ...toSummary({ ...r, id: r.patient_id }), city: r.city, facilityId: r.registered_facility_id, match: r.match,
    })),
  };
}

export interface RegistrationSetup {
  requireDateOfBirth: boolean;
  identifierTypes: IdentifierType[];
  sites: { id: string; name: string; code: string }[];
}

export async function loadRegistrationSetup(organizationId: string): Promise<RegistrationSetup> {
  const supabase = getSupabase();
  const [org, sites] = await Promise.all([
    supabase.from("organizations").select("require_date_of_birth, patient_identifier_types").eq("id", organizationId).single(),
    supabase.from("facilities").select("id, name, code").eq("organization_id", organizationId).is("archived_at", null).order("created_at"),
  ]);
  if (org.error) throw org.error;
  if (sites.error) throw sites.error;
  return {
    requireDateOfBirth: org.data.require_date_of_birth,
    identifierTypes: org.data.patient_identifier_types,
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
