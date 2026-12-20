import { FILES_BUCKET } from "@/features/settings/api";
import { getSupabase, newIdempotencyKey } from "@/lib/supabase";

/** 02.12 phase 2: the server commands for bulk import (docs/feature-specs/02.12-register-import-phase-2.md). */
async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await getSupabase().rpc(name, args);
  if (error) throw error;
  return data as T;
}

export type BatchKind = "spreadsheet" | "photos";
export type RowState = "error" | "duplicate" | "ready" | "imported" | "skipped" | "rejected";
export type RowSource = "file" | "ai" | "manual";
export type ReviewResult = "as_read" | "corrected" | "typed" | "rejected";
export type UndoResult = "removed" | "kept" | "unlinked";
export type PageStatus = "uploaded" | "reading" | "read" | "failed";

export interface RowMatch {
  patient_id: string; patient_number: string; family_name: string; given_names: string; sex: string;
  date_of_birth: string | null; dob_is_estimated: boolean; phone: string | null; legacy_register_number: string | null;
  register_book: string | null; reasons: ("name" | "phone" | "register")[];
}
export interface InFileMatch { row_id: string; line: number; reasons: ("name" | "phone" | "register")[] }

export interface BatchRow {
  id: string; line: number; page_id: string | null; source: RowSource; state: RowState; error_code: string | null;
  decision: "create" | "use_existing" | null; decision_patient_id: string | null; reviewed: boolean;
  review_result: ReviewResult | null; patient_id: string | null; patient_number: string | null;
  undo_result: UndoResult | null; row_version: number;
  // Only for people allowed to read them (see get_import_batch).
  record?: Record<string, unknown>; matches?: RowMatch[]; in_file?: InFileMatch[]; decision_reason?: string | null;
  confidence?: Record<string, number> | null; illegible?: string[]; reject_reason?: string | null; reviewed_by?: string | null;
}

export interface BatchCounts {
  rows: number; error: number; duplicate: number; ready: number; imported: number; skipped: number; rejected: number;
  reviewed: number; to_review: number; removed: number; kept: number; unlinked: number;
}
export interface PageCounts { total: number; read: number; failed: number; reading: number; input_tokens: number; output_tokens: number }

export interface ImportPage {
  id: string; position: number; register_book: string | null; register_page: string | null; mime_type: string;
  status: PageStatus; error_code: string | null; read_at: string | null; model: string | null;
  input_tokens: number | null; output_tokens: number | null; rows: number;
}

export interface Batch {
  id: string; kind: BatchKind; file_name: string | null; facility_id: string; created_at: string; created_by: string | null;
  first_imported_at: string | null; undo_until: string | null; undone_at: string | null; undo_reason: string | null;
  row_version: number; counts: BatchCounts; page_counts: PageCounts;
}
export interface BatchDetail extends Batch {
  with_rows: boolean; ai_enabled: boolean; threshold: number; pages: ImportPage[]; rows: BatchRow[];
}

export interface ImportOverview {
  ai_enabled: boolean; threshold: number; ai_enabled_at: string | null; ai_enabled_by: string | null;
  can_review: boolean; can_set_ai: boolean; batches: Batch[];
}

export const listImportBatches = (organizationId: string) =>
  rpc<ImportOverview>("list_import_batches", { p_organization_id: organizationId });

export const getImportBatch = (organizationId: string, batchId: string) =>
  rpc<BatchDetail>("get_import_batch", { p_organization_id: organizationId, p_batch_id: batchId });

export const createImportBatch = (organizationId: string, facilityId: string, kind: BatchKind, fileName: string | null,
  idempotencyKey: string) =>
  rpc<Batch>("create_import_batch", { p_organization_id: organizationId, p_facility_id: facilityId, p_kind: kind,
    p_file_name: fileName, p_idempotency_key: idempotencyKey });

export const stageImportRows = (organizationId: string, batchId: string, rows: { line: number; record: Record<string, unknown> }[],
  idempotencyKey: string) =>
  rpc<{ rows: BatchRow[]; batch: Batch }>("stage_import_rows", { p_organization_id: organizationId, p_batch_id: batchId,
    p_rows: rows, p_idempotency_key: idempotencyKey });

export type RowDecision = { kind: "create"; reason: string } | { kind: "use_existing"; patientId: string } | { kind: "skip" }
  | { kind: "include" };

export const decideImportRow = (organizationId: string, row: Pick<BatchRow, "id" | "row_version">, decision: RowDecision,
  idempotencyKey: string) =>
  rpc<BatchRow>("decide_import_row", { p_organization_id: organizationId, p_row_id: row.id, p_row_version: row.row_version,
    p_decision: decision.kind, p_patient_id: decision.kind === "use_existing" ? decision.patientId : null,
    p_reason: decision.kind === "create" ? decision.reason : null, p_idempotency_key: idempotencyKey });

export const confirmImportBatch = (organizationId: string, batchId: string, rowIds: string[] | null, idempotencyKey: string) =>
  rpc<{ imported: number; duplicate: number; error: number; batch: Batch }>("confirm_import_batch", {
    p_organization_id: organizationId, p_batch_id: batchId, p_row_ids: rowIds, p_idempotency_key: idempotencyKey });

export const undoImportBatch = (organizationId: string, batchId: string, reason: string, idempotencyKey: string) =>
  rpc<Batch>("undo_import_batch", { p_organization_id: organizationId, p_batch_id: batchId, p_reason: reason,
    p_idempotency_key: idempotencyKey });

/** TD-244: discard a batch nothing was imported from (lines and pages deleted), then delete its page photos. */
export async function discardImportBatch(organizationId: string, batchId: string, idempotencyKey: string) {
  const r = await rpc<{ rows: number; pages: number; paths: string[] }>("discard_import_batch", {
    p_organization_id: organizationId, p_batch_id: batchId, p_idempotency_key: idempotencyKey });
  // The batch is discarded either way; a photo left behind can be read by no one.
  let filesLeft = false;
  if (r.paths.length > 0) {
    const removed = await getSupabase().storage.from(FILES_BUCKET).remove(r.paths).catch(() => ({ error: true }));
    filesLeft = !!removed.error;
  }
  return { ...r, filesLeft };
}

/** TD-245: stop a reading that is stuck; the page can be read again. */
export const stopImportPage = (organizationId: string, pageId: string, idempotencyKey: string) =>
  rpc<ImportPage>("stop_import_page", { p_organization_id: organizationId, p_page_id: pageId, p_idempotency_key: idempotencyKey });

export const setImportAi = (organizationId: string, enabled: boolean, threshold: number, idempotencyKey: string) =>
  rpc<{ ai_enabled: boolean; threshold: number }>("set_import_ai", { p_organization_id: organizationId, p_enabled: enabled,
    p_threshold: threshold, p_idempotency_key: idempotencyKey });

export const addPageRow = (organizationId: string, pageId: string, record: Record<string, unknown>, idempotencyKey: string) =>
  rpc<BatchRow>("add_page_row", { p_organization_id: organizationId, p_page_id: pageId, p_record: record,
    p_idempotency_key: idempotencyKey });

export const reviewImportRow = (organizationId: string, row: Pick<BatchRow, "id" | "row_version">,
  action: { kind: "confirm"; record: Record<string, unknown> | null } | { kind: "reject"; reason: string | null },
  idempotencyKey: string) =>
  rpc<BatchRow>("review_import_row", { p_organization_id: organizationId, p_row_id: row.id, p_row_version: row.row_version,
    p_action: action.kind, p_record: action.kind === "confirm" ? action.record : null,
    p_reason: action.kind === "reject" ? action.reason : null, p_idempotency_key: idempotencyKey });

/** Log the opening of a page photo, then get a link valid for 5 minutes. */
export async function openImportPage(organizationId: string, pageId: string): Promise<string> {
  const page = await rpc<{ storage_path: string }>("open_import_page", { p_organization_id: organizationId, p_page_id: pageId });
  const signed = await getSupabase().storage.from(FILES_BUCKET).createSignedUrl(page.storage_path, 300);
  if (signed.error || !signed.data) throw signed.error ?? new Error("NOT_FOUND");
  return signed.data.signedUrl;
}

/** Have the AI reader read a page (server function register-page-read). Nothing is imported: rows wait for review. */
export async function readImportPage(organizationId: string, pageId: string) {
  const { data, error } = await getSupabase().functions.invoke("register-page-read", { body: { organizationId, pageId } });
  if (error) {
    // The function answers with {error: CODE}; pass the code on so the screen can explain it.
    const context = (error as { context?: Response }).context;
    const body = context && typeof context.json === "function" ? await context.json().catch(() => null) as { error?: string } | null : null;
    throw new Error(body?.error ?? error.message);
  }
  return data as { page_id: string; status: "read" | "failed"; rows?: number; error_code?: string };
}

export const PHOTO_TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
export const PHOTO_ACCEPT = Object.keys(PHOTO_TYPES).join(",");
export const PHOTO_MAX_BYTES = 10 * 1024 * 1024;
export const MAX_PAGES = 50;
/** Larger photos are made smaller before sending: the reader sees no more than this, and the upload is lighter. */
export const PHOTO_MAX_EDGE = 2576;

/** A page photo waiting to be sent, with its book and page. Its ids are made once, so a retry records it once. */
export interface PendingPage { file: File; pageId: string; idempotencyKey: string; book: string; page: string; failed: boolean }

export function newPendingPage(file: File, book = "", page = ""): PendingPage {
  return { file, pageId: crypto.randomUUID(), idempotencyKey: newIdempotencyKey(), book, page, failed: false };
}

/** Makes a photo at most PHOTO_MAX_EDGE pixels on its long side (JPEG); the original if it is small enough or on failure. */
export async function shrinkPhoto(file: File): Promise<File> {
  try {
    if (typeof createImageBitmap !== "function" || typeof OffscreenCanvas === "undefined") return file;
    const bitmap = await createImageBitmap(file);
    const scale = PHOTO_MAX_EDGE / Math.max(bitmap.width, bitmap.height);
    if (scale >= 1) { bitmap.close(); return file; }
    const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.9 });
    return new File([blob], file.name.replace(/\.\w+$/, ".jpg"), { type: "image/jpeg" });
  } catch {
    return file;
  }
}

/** Upload one page photo into the batch's private folder, then record it with its book and page. */
export async function addImportPage(organizationId: string, batchId: string, pending: PendingPage) {
  const file = await shrinkPhoto(pending.file);
  const extension = PHOTO_TYPES[file.type];
  if (!extension || file.size === 0 || file.size > PHOTO_MAX_BYTES) throw new Error("INVALID_FILE");
  const path = `org/${organizationId}/imports/${batchId}/${pending.pageId}.${extension}`;
  const upload = await getSupabase().storage.from(FILES_BUCKET).upload(path, file, { contentType: file.type, upsert: false });
  if (upload.error && !/exists|duplicate/i.test(upload.error.message)) throw upload.error;
  return rpc<ImportPage>("add_import_page", { p_organization_id: organizationId, p_batch_id: batchId, p_page_id: pending.pageId,
    p_book: pending.book.trim() || null, p_page: pending.page.trim() || null, p_idempotency_key: pending.idempotencyKey });
}
