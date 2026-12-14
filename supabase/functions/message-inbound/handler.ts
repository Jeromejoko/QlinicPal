// Backlog task 20: replies from patients. A reply that says STOP turns News (and reminders) off for that number. Twilio
// posts replies here; the signature is checked first. Any other reply is ignored: nobody reads this inbox, and the
// text is never stored or logged. Free of Deno and Supabase imports (tests/unit/news-consent.test.ts).
import type { IncomingReport, MessagingProvider } from "../_shared/messaging/provider.ts";
import type { RpcResult } from "../send-test-message/handler.ts";

export interface Deps {
  provider(): MessagingProvider;
  adminRpc(name: string, params: Record<string, unknown>): Promise<RpcResult>;
}

/** STOP and its usual French and English forms, alone in the message (any case, accents, spaces or punctuation). */
const STOP_WORDS = new Set(["stop", "stopall", "arret", "arreter", "unsubscribe", "desabonner", "desinscrire", "cancel", "end", "quit"]);
export function isStop(body: string): boolean {
  const word = body.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z]/g, "");
  return STOP_WORDS.has(word);
}

/** An empty TwiML answer: Twilio sends nothing back (its own STOP handling for SMS may still confirm). */
export const EMPTY_TWIML = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';

export async function handleInbound(report: IncomingReport, deps: Deps): Promise<{ status: number; stopped?: number }> {
  const message = await deps.provider().parseInbound(report);
  if (!message) return { status: 403 };
  if (!isStop(message.body)) return { status: 200 };
  const result = await deps.adminRpc("record_stop_reply", { p_from: message.from, p_to: message.to });
  // Twilio retries on errors, so a database failure is reported as one: the STOP is not lost.
  if (result.error) return { status: 500 };
  return { status: 200, stopped: (result.data as { unsubscribed?: number } | null)?.unsubscribed ?? 0 };
}
