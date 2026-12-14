// Backlog task 17: the messaging provider layer. Every server function sends SMS and WhatsApp messages through this
// interface, so the provider can change (e.g. a local SMS route such as Camoo, paid by mobile money) without touching
// the callers. Free of Deno and Supabase imports so it can be unit-tested (tests/unit/messaging-provider.test.ts).
// Never log a phone number or a message text.

export type Channel = "sms" | "whatsapp";
export type ProviderName = "twilio" | "fake";

/** A pre-approved WhatsApp template (needed to write first to a patient): the provider's id and its numbered values. */
export interface WhatsAppTemplate { contentSid: string; variables: Record<string, string> }

export interface OutgoingMessage {
  /** International form, e.g. +237677001122. */
  to: string;
  /** The text. For WhatsApp with a template, the provider uses the template and this is a fallback for the log only. */
  body: string;
  /** The sender: an SMS sender name or number, or a WhatsApp number; empty uses the platform default. */
  from?: string | null;
  template?: WhatsAppTemplate | null;
}

export type SendResult = { ok: true; providerMessageId: string } | { ok: false; errorCode: string };

export type DeliveryStatus = "sent" | "delivered" | "read" | "failed" | "undelivered";
export interface StatusUpdate { providerMessageId: string; status: DeliveryStatus; errorCode: string | null }

/** A delivery report as the webhook received it. */
export interface IncomingReport { url: string; headers: Headers; form: URLSearchParams }

/** A message a patient sent back (backlog task 20: STOP). Numbers in international form. */
export interface InboundMessage { from: string; to: string | null; body: string }

export interface MessagingProvider {
  readonly name: ProviderName;
  sendSms(message: OutgoingMessage): Promise<SendResult>;
  sendWhatsApp(message: OutgoingMessage): Promise<SendResult>;
  /** Checks the report really comes from the provider; null when it does not, or when it says nothing we keep. */
  parseStatus(report: IncomingReport): Promise<StatusUpdate | null>;
  /** Checks a reply really comes from the provider; null when it does not. */
  parseInbound(report: IncomingReport): Promise<InboundMessage | null>;
}

export const PHONE = /^\+[1-9][0-9]{7,14}$/;
