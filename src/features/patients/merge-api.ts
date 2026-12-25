import { getSupabase } from "@/lib/supabase";
import type { Sex } from "./api";

/** 02.10: records that may be the same person, and merging them. */
export interface DuplicateSide {
  id: string; patientNumber: string; familyName: string; givenNames: string; sex: Sex;
  dateOfBirth: string | null; dobIsEstimated: boolean; phone: string | null;
}
export interface PossibleDuplicate { a: DuplicateSide; b: DuplicateSide; reason: "name" | "phone" | "register" }

type Row = Record<string, string | boolean | null>;
const side = (r: Row, p: "a" | "b"): DuplicateSide => ({
  id: r[`patient_${p}`] as string,
  patientNumber: r[`${p}_number`] as string,
  familyName: r[`${p}_family_name`] as string,
  givenNames: r[`${p}_given_names`] as string,
  sex: r[`${p}_sex`] as Sex,
  dateOfBirth: r[`${p}_date_of_birth`] as string | null,
  dobIsEstimated: r[`${p}_dob_is_estimated`] as boolean,
  phone: r[`${p}_phone`] as string | null,
});

export async function listPossibleDuplicates(organizationId: string): Promise<PossibleDuplicate[]> {
  const { data, error } = await getSupabase().rpc("list_possible_duplicates", { p_organization_id: organizationId });
  if (error) throw error;
  return ((data ?? []) as Row[]).map((r) => ({ a: side(r, "a"), b: side(r, "b"), reason: r.reason as PossibleDuplicate["reason"] }));
}

export async function dismissPossibleDuplicate(organizationId: string, a: string, b: string) {
  const { error } = await getSupabase().rpc("dismiss_possible_duplicate", {
    p_organization_id: organizationId, p_patient_a: a, p_patient_b: b,
  });
  if (error) throw error;
}

/** UAT-26: which of these patients (at most 100) have a possible duplicate, and with whom. Staff who may merge. */
export async function possibleDuplicatePatients(organizationId: string, patientIds: string[]): Promise<Map<string, string>> {
  if (patientIds.length === 0) return new Map();
  const { data, error } = await getSupabase().rpc("possible_duplicate_patients", {
    p_organization_id: organizationId, p_patient_ids: patientIds.slice(0, 100),
  });
  if (error) throw error;
  return new Map(((data ?? []) as { patient_id: string; other_id: string }[]).map((r) => [r.patient_id, r.other_id]));
}

export interface MergeResult { visits: string[]; documents: string[]; identifiers: string[]; fieldsFilled: string[] }

export async function mergePatients(
  organizationId: string,
  keep: { id: string; rowVersion: number },
  merge: { id: string; rowVersion: number },
  reason: string,
  idempotencyKey: string,
): Promise<MergeResult> {
  const { data, error } = await getSupabase().rpc("merge_patients", {
    p_organization_id: organizationId,
    p_keep_id: keep.id, p_keep_version: keep.rowVersion,
    p_merge_id: merge.id, p_merge_version: merge.rowVersion,
    p_reason: reason, p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
  const m = (data as { moved: { visits: string[]; documents: string[]; identifiers: string[]; fields_filled: string[] } }).moved;
  return { visits: m.visits, documents: m.documents, identifiers: m.identifiers, fieldsFilled: m.fields_filled };
}
