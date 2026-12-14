// Backlog task 17: picks the provider from the server function's settings (Supabase → Edge Functions → Secrets).
//   MESSAGING_PROVIDER     twilio | fake (default: fake, so nothing is sent until the owner of the account says so)
//   TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN   the Twilio account (never in the code or the repository)
//   TWILIO_SMS_FROM, TWILIO_WHATSAPP_FROM   QlinicPal's default senders
//   MESSAGE_STATUS_URL     the public address of the message-status function, if not the usual one
import { fakeProvider } from "./fake.ts";
import type { MessagingProvider } from "./provider.ts";
import { twilioProvider } from "./twilio.ts";

export * from "./provider.ts";
export { fakeProvider } from "./fake.ts";
export { twilioProvider, twilioSignature } from "./twilio.ts";

export class MessagingNotConfigured extends Error {
  constructor(missing: string[]) {
    super(`Messaging not configured: ${missing.join(", ")}`);
    this.name = "MessagingNotConfigured";
  }
}

/** The status webhook's address: MESSAGE_STATUS_URL, or <SUPABASE_URL>/functions/v1/message-status. */
export function statusUrl(get: (name: string) => string | undefined): string | null {
  const explicit = get("MESSAGE_STATUS_URL");
  if (explicit) return explicit;
  const base = get("SUPABASE_URL");
  return base ? `${base.replace(/\/$/, "")}/functions/v1/message-status` : null;
}

/** The public address of the reply webhook (backlog task 20), which Twilio signs. */
export function inboundUrl(get: (name: string) => string | undefined): string | null {
  const explicit = get("MESSAGE_INBOUND_URL");
  if (explicit) return explicit;
  const base = get("SUPABASE_URL");
  return base ? `${base.replace(/\/$/, "")}/functions/v1/message-inbound` : null;
}

export function providerFromEnv(get: (name: string) => string | undefined, doFetch?: typeof fetch): MessagingProvider {
  const choice = (get("MESSAGING_PROVIDER") ?? "fake").toLowerCase();
  if (choice !== "twilio") return fakeProvider();
  const accountSid = get("TWILIO_ACCOUNT_SID");
  const authToken = get("TWILIO_AUTH_TOKEN");
  const missing = [!accountSid && "TWILIO_ACCOUNT_SID", !authToken && "TWILIO_AUTH_TOKEN"].filter(Boolean) as string[];
  if (missing.length > 0) throw new MessagingNotConfigured(missing);
  return twilioProvider({
    accountSid: accountSid!, authToken: authToken!, smsFrom: get("TWILIO_SMS_FROM") ?? null,
    whatsappFrom: get("TWILIO_WHATSAPP_FROM") ?? null, statusCallbackUrl: statusUrl(get), fetch: doFetch,
  });
}
