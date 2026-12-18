// 02.12 phase 2 (ADR 0009): read one register page photo with the AI reader. Called by the browser with the signed-in
// person's token, for a page of a photo batch. Order:
//   1. the database checks, as that person, that the clinic turned AI reading on and that they may review (claim_import_page);
//   2. the photo is fetched from private storage with the service key, sent to the reader, and never kept here;
//   3. the rows are saved with the service key (save_page_extraction), each waiting for a person's review.
// Free of Deno and Supabase imports so it can be unit-tested (tests/unit/register-page-read.test.ts).
// Never logs the image, the rows or the provider's text.
import { IMAGE_TYPES, type ImageType, type PageReader } from "../_shared/vision/provider.ts";

export interface RpcResult { data: unknown; error: { message: string } | null }

export interface Deps {
  callerUserId(): Promise<string | null>;
  /** As the signed-in person: permission and audit are theirs. */
  callerRpc(name: string, params: Record<string, unknown>): Promise<RpcResult>;
  /** Service key: save what the reader found. */
  adminRpc(name: string, params: Record<string, unknown>): Promise<RpcResult>;
  /** Service key: the photo's bytes from private storage, or null. */
  download(path: string): Promise<Uint8Array | null>;
  /** The reader, or null when page reading is off for this installation. */
  reader(): PageReader | null;
}

interface Claimed { page_id: string; storage_path: string; mime_type: string; register_book: string | null;
  register_page: string | null; claimed_at: string; country_code: string | null }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KNOWN = ["PERMISSION_DENIED", "MFA_REQUIRED", "NOT_FOUND", "AI_OFF", "ALREADY_READ", "READING", "BATCH_UNDONE",
  "INVALID_REQUEST"];
const codeOf = (message: string) => KNOWN.find((code) => message.includes(code)) ?? "INTERNAL";

export function validate(body: unknown): { organizationId: string; pageId: string } | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (typeof b.organizationId !== "string" || !UUID.test(b.organizationId)) return null;
  if (typeof b.pageId !== "string" || !UUID.test(b.pageId)) return null;
  return { organizationId: b.organizationId, pageId: b.pageId };
}

/** Base64 without line breaks, in pieces so that a 10 MB photo does not overflow the call stack. */
export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

type Reply = { status: number; body: Record<string, unknown> };

export async function handlePageRead(body: unknown, deps: Deps): Promise<Reply> {
  if (!(await deps.callerUserId())) return { status: 401, body: { error: "UNAUTHENTICATED" } };
  const request = validate(body);
  if (!request) return { status: 400, body: { error: "INVALID_REQUEST" } };
  const reader = deps.reader();
  // Off for this installation: the same answer as a clinic that has not turned it on.
  if (!reader) return { status: 409, body: { error: "AI_OFF" } };

  const claim = await deps.callerRpc("claim_import_page", { p_organization_id: request.organizationId, p_page_id: request.pageId });
  if (claim.error) {
    const code = codeOf(claim.error.message);
    const status = code === "PERMISSION_DENIED" || code === "MFA_REQUIRED" ? 403 : code === "NOT_FOUND" ? 404
      : code === "INTERNAL" ? 500 : 409;
    return { status, body: { error: code } };
  }
  const page = claim.data as Claimed;
  const fail = async (errorCode: string): Promise<Reply> => {
    await deps.adminRpc("fail_page_extraction", { p_page_id: page.page_id, p_claimed_at: page.claimed_at, p_code: errorCode });
    return { status: 200, body: { page_id: page.page_id, status: "failed", error_code: errorCode } };
  };

  if (!(IMAGE_TYPES as readonly string[]).includes(page.mime_type)) return fail("UNREADABLE");
  const bytes = await deps.download(page.storage_path);
  if (!bytes || bytes.length === 0) return fail("FILE_NOT_FOUND");

  const result = await reader.read({
    data: toBase64(bytes), mediaType: page.mime_type as ImageType, countryCode: page.country_code ?? "",
    registerBook: page.register_book, registerPage: page.register_page,
  });
  if (!result.ok) return fail(result.errorCode);

  const saved = await deps.adminRpc("save_page_extraction", {
    p_page_id: page.page_id, p_claimed_at: page.claimed_at, p_rows: result.rows, p_model: result.model,
    p_input_tokens: result.inputTokens, p_output_tokens: result.outputTokens,
  });
  if (saved.error) {
    const code = codeOf(saved.error.message);
    if (code === "INTERNAL") return fail("SAVE_FAILED");
    return { status: 409, body: { error: code } };
  }
  return { status: 200, body: { page_id: page.page_id, status: "read", rows: (saved.data as { rows: number }).rows,
    provider: reader.name } };
}
