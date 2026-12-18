import { getSupabase } from "@/lib/supabase";
import { FILES_BUCKET } from "@/features/settings/api";

/** 02.09: files attached to a patient's record (scans, referral letters, outside results…). */
export const DOCUMENT_CATEGORIES = [
  "identity", "insurance_card", "referral", "external_result", "imaging", "consent", "prescription", "other",
] as const;
export type DocumentCategory = (typeof DOCUMENT_CATEGORIES)[number];
export const REMOVE_REASONS = ["wrong_patient", "duplicate", "unreadable", "other"] as const;
export type RemoveReason = (typeof REMOVE_REASONS)[number];
export const DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;
const DOCUMENT_TYPES: Record<string, string> = {
  "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp",
};
export const DOCUMENT_ACCEPT = Object.keys(DOCUMENT_TYPES).join(",");

export interface PatientDocument {
  id: string;
  /** "register_page": a photo of a paper register page (02.12), shown under "Register pages", not here. */
  category: DocumentCategory | "register_page";
  title: string;
  mimeType: string;
  sizeBytes: number;
  uploadedAt: string;
  uploadedBy: string | null;
  registerBook?: string | null;
  registerPage?: string | null;
}

interface DocumentJson { id: string; category: PatientDocument["category"]; title: string; mime_type: string; size_bytes: number;
  uploaded_at: string; uploaded_by: string | null; register_book?: string | null; register_page?: string | null }
export const toDocument = (d: DocumentJson): PatientDocument => ({
  id: d.id, category: d.category, title: d.title, mimeType: d.mime_type, sizeBytes: d.size_bytes,
  uploadedAt: d.uploaded_at, uploadedBy: d.uploaded_by, registerBook: d.register_book ?? null, registerPage: d.register_page ?? null,
});

/** Nurses and doctors only. */
export async function listPatientDocuments(organizationId: string, patientId: string): Promise<PatientDocument[]> {
  const { data, error } = await getSupabase().rpc("list_patient_documents", {
    p_organization_id: organizationId, p_patient_id: patientId,
  });
  if (error) throw error;
  return ((data ?? []) as DocumentJson[]).map(toDocument);
}

/**
 * Upload the file, then record it. The document id and key are made once per attempt by the caller,
 * so a retry after a lost answer records the same document once.
 */
export async function addPatientDocument(
  organizationId: string, patientId: string, file: File, category: DocumentCategory, title: string,
  attempt: { documentId: string; idempotencyKey: string },
): Promise<PatientDocument> {
  const extension = DOCUMENT_TYPES[file.type];
  if (!extension || file.size > DOCUMENT_MAX_BYTES || file.size === 0) throw new Error("INVALID_FILE");
  const path = `org/${organizationId}/patients/${patientId}/${attempt.documentId}.${extension}`;
  const upload = await getSupabase().storage.from(FILES_BUCKET).upload(path, file, { contentType: file.type, upsert: false });
  // Already there from an earlier attempt: go on and record it.
  if (upload.error && !/exists|duplicate/i.test(upload.error.message)) throw upload.error;
  const { data, error } = await getSupabase().rpc("add_patient_document", {
    p_organization_id: organizationId, p_patient_id: patientId, p_document_id: attempt.documentId,
    p_category: category, p_title: title, p_idempotency_key: attempt.idempotencyKey,
  });
  if (error) throw error;
  return toDocument(data as DocumentJson);
}

/** Log the opening, then get a link valid for 5 minutes. */
export async function openPatientDocument(organizationId: string, documentId: string): Promise<string> {
  const { data, error } = await getSupabase().rpc("open_patient_document", {
    p_organization_id: organizationId, p_document_id: documentId,
  });
  if (error) throw error;
  const path = (data as { storage_path: string }).storage_path;
  const signed = await getSupabase().storage.from(FILES_BUCKET).createSignedUrl(path, 300);
  if (signed.error || !signed.data) throw signed.error ?? new Error("NOT_FOUND");
  return signed.data.signedUrl;
}

export async function removePatientDocument(organizationId: string, documentId: string, reason: RemoveReason, idempotencyKey: string) {
  const { error } = await getSupabase().rpc("remove_patient_document", {
    p_organization_id: organizationId, p_document_id: documentId, p_reason: reason, p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
}
