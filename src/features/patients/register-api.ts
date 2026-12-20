import { FILES_BUCKET } from "@/features/settings/api";
import { getSupabase, newIdempotencyKey } from "@/lib/supabase";
import type { ImportRecord, KeyDiagnosis } from "./register-import";

/** 02.12 register import: the server commands (docs/feature-specs/02.12-register-import.md). */
async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await getSupabase().rpc(name, args);
  if (error) throw error;
  return data as T;
}

export type MatchReason = "name" | "phone" | "register";
export interface ImportMatch {
  patientId: string; patientNumber: string; familyName: string; givenNames: string; sex: string;
  dateOfBirth: string | null; dobIsEstimated: boolean; phone: string | null; registerNumber: string | null; registerBook: string | null;
  reasons: MatchReason[];
}
interface MatchJson {
  patient_id: string; patient_number: string; family_name: string; given_names: string; sex: string; date_of_birth: string | null;
  dob_is_estimated: boolean; phone: string | null; legacy_register_number: string | null; register_book: string | null; reasons: MatchReason[];
}

/** The import service's checks and likely matches, before saving. Saves nothing. */
export async function checkPatientImport(organizationId: string, record: ImportRecord): Promise<ImportMatch[]> {
  const r = await rpc<{ matches: MatchJson[] }>("check_patient_import", { p_organization_id: organizationId, p_record: record });
  return r.matches.map((m) => ({ patientId: m.patient_id, patientNumber: m.patient_number, familyName: m.family_name,
    givenNames: m.given_names, sex: m.sex, dateOfBirth: m.date_of_birth, dobIsEstimated: m.dob_is_estimated, phone: m.phone,
    registerNumber: m.legacy_register_number, registerBook: m.register_book, reasons: m.reasons }));
}

export type ImportDecision = { kind: "create"; reason: string | null } | { kind: "use_existing"; patientId: string };

export async function importPatient(organizationId: string, facilityId: string, record: ImportRecord, decision: ImportDecision,
  idempotencyKey: string) {
  return rpc<{ patient_id: string; patient_number: string; import_id: string; decision: string }>("import_patient", {
    p_organization_id: organizationId, p_facility_id: facilityId, p_record: record, p_decision: decision.kind,
    p_patient_id: decision.kind === "use_existing" ? decision.patientId : null,
    p_reason: decision.kind === "create" ? decision.reason : null, p_idempotency_key: idempotencyKey,
  });
}

export const PAGE_TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
export const PAGE_ACCEPT = Object.keys(PAGE_TYPES).join(",");
export const PAGE_MAX_BYTES = 10 * 1024 * 1024;

/** Upload one page photo, then record it. `attempt` is made once per file, so a retry records it once. */
export async function addRegisterPage(organizationId: string, patientId: string, file: File, book: string | null, page: string | null,
  attempt: { documentId: string; idempotencyKey: string }) {
  const extension = PAGE_TYPES[file.type];
  if (!extension || file.size > PAGE_MAX_BYTES || file.size === 0) throw new Error("INVALID_FILE");
  const path = `org/${organizationId}/patients/${patientId}/${attempt.documentId}.${extension}`;
  const upload = await getSupabase().storage.from(FILES_BUCKET).upload(path, file, { contentType: file.type, upsert: false });
  if (upload.error && !/exists|duplicate/i.test(upload.error.message)) throw upload.error;
  return rpc<{ id: string }>("add_register_page", {
    p_organization_id: organizationId, p_patient_id: patientId, p_document_id: attempt.documentId, p_book: book, p_page: page,
    p_idempotency_key: attempt.idempotencyKey,
  });
}

/** A photo waiting to be sent; its document id and key are made once, so a retry records it once (02.12 rule 3). */
export interface PagePhoto { file: File; documentId: string; idempotencyKey: string; failed: boolean }

export function newPagePhoto(file: File): PagePhoto {
  return { file, documentId: crypto.randomUUID(), idempotencyKey: newIdempotencyKey(), failed: false };
}

/** Problems with chosen files (wrong type, too big): the files themselves are left out. */
export function acceptPhotos(files: FileList | File[] | null): { photos: PagePhoto[]; rejected: number } {
  const list = files ? Array.from(files) : [];
  const ok = list.filter((f) => PAGE_TYPES[f.type] && f.size > 0 && f.size <= PAGE_MAX_BYTES);
  return { photos: ok.map(newPagePhoto), rejected: list.length - ok.length };
}

/** Send the photos one by one; returns those that failed (marked), to retry. */
export async function sendPhotos(organizationId: string, patientId: string, photos: PagePhoto[], book: string | null,
  page: string | null): Promise<PagePhoto[]> {
  const failed: PagePhoto[] = [];
  for (const p of photos) {
    try {
      await addRegisterPage(organizationId, patientId, p.file, book, page, p);
    } catch {
      failed.push({ ...p, failed: true });
    }
  }
  return failed;
}

export interface RegisterImport {
  id: string; registerNumber: string | null; registerBook: string | null; registerPage: string | null; decision: string;
  importedAt: string; importedBy: string | null; rowVersion: number;
  /** Nurses and doctors only. */
  firstVisitOn?: string | null; firstVisitApproximate?: boolean; historySummary?: string | null; keyDiagnoses?: KeyDiagnosis[];
  otherConditions?: string[]; overrideReason?: string | null; updatedAt?: string | null; updatedBy?: string | null;
}
export interface RegisterInfo {
  rowVersion: number; registerNumber: string | null; registerBook: string | null; registerPage: string | null;
  source: "qlinicpal" | "register"; importedAt: string | null; importedBy: string | null; pageCount: number;
  withHistory: boolean; imports: RegisterImport[];
}
interface ImportJson {
  id: string; legacy_register_number: string | null; register_book: string | null; register_page: string | null; decision: string;
  imported_at: string; imported_by: string | null; row_version: number; first_visit_on?: string | null;
  first_visit_approximate?: boolean; history_summary?: string | null; key_diagnoses?: KeyDiagnosis[]; override_reason?: string | null;
  other_conditions?: string[]; updated_at?: string | null; updated_by?: string | null;
}
const toImport = (r: ImportJson): RegisterImport => ({
  id: r.id, registerNumber: r.legacy_register_number, registerBook: r.register_book, registerPage: r.register_page, decision: r.decision,
  importedAt: r.imported_at, importedBy: r.imported_by, rowVersion: r.row_version, firstVisitOn: r.first_visit_on,
  firstVisitApproximate: r.first_visit_approximate, historySummary: r.history_summary, keyDiagnoses: r.key_diagnoses,
  otherConditions: r.other_conditions, overrideReason: r.override_reason, updatedAt: r.updated_at, updatedBy: r.updated_by,
});

/** The register part of a record. Reading the history (nurses, doctors) is logged by the server. */
export async function getRegisterInfo(organizationId: string, patientId: string): Promise<RegisterInfo> {
  const r = await rpc<{ row_version: number; legacy_register_number: string | null; register_book: string | null;
    register_page: string | null; source: "qlinicpal" | "register"; imported_at: string | null; imported_by: string | null;
    page_count: number; with_history: boolean; imports: ImportJson[] }>("get_register_info",
    { p_organization_id: organizationId, p_patient_id: patientId });
  return { rowVersion: r.row_version, registerNumber: r.legacy_register_number, registerBook: r.register_book,
    registerPage: r.register_page, source: r.source, importedAt: r.imported_at, importedBy: r.imported_by, pageCount: r.page_count,
    withHistory: r.with_history, imports: r.imports.map(toImport) };
}

export async function setPatientRegister(organizationId: string, patientId: string, rowVersion: number,
  value: { number: string; book: string; page: string }, idempotencyKey: string) {
  return rpc<{ row_version: number }>("set_patient_register", {
    p_organization_id: organizationId, p_patient_id: patientId, p_row_version: rowVersion, p_number: value.number || null,
    p_book: value.book || null, p_page: value.page || null, p_idempotency_key: idempotencyKey,
  });
}

export async function updateRegisterImport(organizationId: string, imp: RegisterImport,
  value: { firstVisitOn: string | null; firstVisitApproximate: boolean; history: string | null; diagnoses: KeyDiagnosis[];
    conditions: string[] },
  idempotencyKey: string): Promise<RegisterImport> {
  return toImport(await rpc<ImportJson>("update_register_import", {
    p_organization_id: organizationId, p_import_id: imp.id, p_row_version: imp.rowVersion, p_first_visit_on: value.firstVisitOn,
    p_first_visit_approximate: value.firstVisitApproximate, p_history_summary: value.history, p_key_diagnoses: value.diagnoses,
    p_idempotency_key: idempotencyKey, p_other_conditions: value.conditions,
  }));
}

export interface WaitingDiagnosis {
  patientId: string; patientNumber: string; familyName: string; givenNames: string; programme: KeyDiagnosis; importedAt: string;
}
/** Key diagnoses from the register without a chronic follow-up yet (nurses, doctors). */
export async function listRegisterDiagnoses(organizationId: string, patientId: string | null = null): Promise<WaitingDiagnosis[]> {
  const rows = await rpc<{ patient_id: string; patient_number: string; family_name: string; given_names: string; programme: KeyDiagnosis;
    imported_at: string }[]>("list_register_diagnoses", { p_organization_id: organizationId, p_patient_id: patientId });
  return rows.map((r) => ({ patientId: r.patient_id, patientNumber: r.patient_number, familyName: r.family_name,
    givenNames: r.given_names, programme: r.programme, importedAt: r.imported_at }));
}

/** Server codes of the import service, shown with the form's own messages (key "imp.code.<code>"). */
export const IMPORT_CODES = ["POSSIBLE_DUPLICATE", "REASON_REQUIRED", "SEX_REQUIRED", "DOB_OR_AGE_REQUIRED", "DOB_OR_AGE",
  "PHONE_OR_REGISTER_REQUIRED", "INVALID_PHONE", "INVALID_REGISTER", "INVALID_DIAGNOSIS", "INVALID_NAME", "INVALID_FILE",
  "DATE_OF_BIRTH_REQUIRED"] as const;
export type ImportCode = (typeof IMPORT_CODES)[number];
export function importCode(error: unknown): ImportCode | null {
  const message = typeof error === "object" && error !== null && "message" in error ? String((error as { message: unknown }).message) : String(error);
  return IMPORT_CODES.find((c) => message.includes(c)) ?? null;
}
