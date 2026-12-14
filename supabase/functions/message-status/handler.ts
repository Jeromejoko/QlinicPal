// Backlog task 17: the provider's delivery reports (sent, delivered, read, failed). Twilio posts them here; the
// signature is checked before anything is recorded. Free of Deno and Supabase imports (tests/unit/messaging-provider.test.ts).
import type { IncomingReport, MessagingProvider } from "../_shared/messaging/provider.ts";
import type { RpcResult } from "../send-test-message/handler.ts";

export interface Deps {
  provider(): MessagingProvider;
  adminRpc(name: string, params: Record<string, unknown>): Promise<RpcResult>;
}

export async function handleStatus(report: IncomingReport, deps: Deps): Promise<{ status: number }> {
  const provider = deps.provider();
  const update = await provider.parseStatus(report);
  // Forged, or a step we do not keep (queued, sending): say nothing more.
  if (!update) return { status: 403 };
  const result = await deps.adminRpc("record_message_status", {
    p_provider: provider.name, p_provider_message_id: update.providerMessageId, p_status: update.status,
    p_error_code: update.errorCode,
  });
  // Twilio retries on errors, so a database failure is reported as one.
  return { status: result.error ? 500 : 204 };
}
