// Backlog task 17: send a test SMS or WhatsApp message from Settings → Messages, to check the sending set-up.
// Free of Deno and Supabase imports so it can be unit-tested (tests/unit/messaging-provider.test.ts).
// Order: the database checks the permission and the budget and logs the message BEFORE anything is sent.
import { PHONE, type Channel, type MessagingProvider } from "../_shared/messaging/provider.ts";

export interface RpcResult { data: unknown; error: { message: string } | null }

export interface Deps {
  callerUserId(): Promise<string | null>;
  /** As the signed-in person: permission, audit and budget are theirs. */
  callerRpc(name: string, params: Record<string, unknown>): Promise<RpcResult>;
  /** Service key: report what the provider answered. */
  adminRpc(name: string, params: Record<string, unknown>): Promise<RpcResult>;
  provider(): MessagingProvider;
}

interface Request { organizationId: string; channel: Channel; phone: string; idempotencyKey: string }
interface Begun { id: string; status: string; error_code: string | null; sms_sender_name: string | null;
  whatsapp_sender: string | null; clinic_name: string; language: string | null; repeated?: boolean }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KNOWN = ["PERMISSION_DENIED", "INVALID_REQUEST", "NOT_FOUND", "MFA_REQUIRED"];

export function validate(body: unknown): Request | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const phone = typeof b.phone === "string" ? b.phone.replace(/[\s.-]/g, "") : "";
  if (typeof b.organizationId !== "string" || !UUID.test(b.organizationId)) return null;
  if (b.channel !== "sms" && b.channel !== "whatsapp") return null;
  if (!PHONE.test(phone)) return null;
  if (typeof b.idempotencyKey !== "string" || b.idempotencyKey.length < 8 || b.idempotencyKey.length > 200) return null;
  return { organizationId: b.organizationId, channel: b.channel, phone, idempotencyKey: b.idempotencyKey };
}

/** The test text, in the clinic's language. Nothing about any patient. */
export function testText(clinic: string, language: string | null): string {
  return language === "en"
    ? `QlinicPal for ${clinic}: this is a test message. Sending works.`
    : `QlinicPal pour ${clinic} : ceci est un message de test. L'envoi fonctionne.`;
}

const codeOf = (message: string) => KNOWN.find((code) => message.includes(code)) ?? "INTERNAL";

export async function handleTestMessage(body: unknown, deps: Deps): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!(await deps.callerUserId())) return { status: 401, body: { error: "UNAUTHENTICATED" } };
  const request = validate(body);
  if (!request) return { status: 400, body: { error: "INVALID_REQUEST" } };

  const begun = await deps.callerRpc("begin_test_message", {
    p_organization_id: request.organizationId, p_channel: request.channel, p_phone: request.phone,
    p_idempotency_key: request.idempotencyKey,
  });
  if (begun.error) {
    const code = codeOf(begun.error.message);
    return { status: code === "PERMISSION_DENIED" || code === "MFA_REQUIRED" ? 403 : code === "INTERNAL" ? 500 : 400, body: { error: code } };
  }
  const row = begun.data as Begun;
  // Over budget, or a retry of a message already handled: nothing (more) to send.
  if (row.status !== "queued" || row.repeated) {
    return { status: 200, body: { id: row.id, status: row.status, error_code: row.error_code } };
  }

  const provider = deps.provider();
  const message = { to: request.phone, body: testText(row.clinic_name, row.language) };
  const result = request.channel === "sms"
    ? await provider.sendSms({ ...message, from: row.sms_sender_name })
    : await provider.sendWhatsApp({ ...message, from: row.whatsapp_sender });
  const finished = await deps.adminRpc("finish_message", {
    p_message_id: row.id, p_provider: provider.name,
    p_provider_message_id: result.ok ? result.providerMessageId : null, p_error_code: result.ok ? null : result.errorCode,
  });
  if (finished.error) return { status: 500, body: { error: "INTERNAL" } };
  return { status: 200, body: { id: row.id, status: result.ok ? "sent" : "failed", error_code: result.ok ? null : result.errorCode,
    provider: provider.name } };
}
