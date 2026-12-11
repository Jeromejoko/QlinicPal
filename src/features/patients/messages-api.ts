import { getSupabase } from "@/lib/supabase";

/**
 * 11.03: patient message consent and the clinic's WhatsApp sender. Nothing is sent yet (see the spec): this records who
 * agreed to receive appointment reminders, on which number and in which language.
 */
export type ConsentAnswer = "yes" | "no";
export type MessageChannel = "whatsapp" | "none";
export type MessageLanguage = "fr" | "en";

export interface MessageConsent {
  /** null: not asked yet. */
  consent: ConsentAnswer | null;
  /** "none": the patient agrees but has no WhatsApp, so the clinic calls instead. */
  channel: MessageChannel | null;
  whatsappPhone: string | null;
  language: MessageLanguage | null;
  recordedAt: string | null;
  recordedBy: string | null;
}

export interface MessageConsentJson {
  consent: ConsentAnswer | null; channel: MessageChannel | null; whatsapp_phone: string | null;
  language: MessageLanguage | null; recorded_at: string | null; recorded_by: string | null;
}

export const NOT_ASKED: MessageConsent = {
  consent: null, channel: null, whatsappPhone: null, language: null, recordedAt: null, recordedBy: null,
};

export const toMessageConsent = (m: MessageConsentJson | undefined): MessageConsent => (m ? {
  consent: m.consent, channel: m.channel, whatsappPhone: m.whatsapp_phone, language: m.language,
  recordedAt: m.recorded_at, recordedBy: m.recorded_by,
} : NOT_ASKED);

/** D2: WhatsApp messages go to Cameroon mobile numbers only (+237 6XX XX XX XX). */
export const isWhatsAppNumber = (phone: string | null): boolean => phone !== null && /^\+2376\d{8}$/.test(phone);

/** What the consent form sends: the answer, and with "yes" the channel, number and language. */
export interface ConsentChoice {
  consent: ConsentAnswer;
  channel: MessageChannel | null;
  whatsappPhone: string | null;
  language: MessageLanguage | null;
}

/** The sender named in the consent text and the messages: QlinicPal for the clinic, or the clinic's own WhatsApp. */
export interface MessageSender {
  kind: "platform" | "own";
  /** The clinic's own WhatsApp name, once QlinicPal has set it up (even before it is active). */
  displayName: string | null;
  ownStatus: "pending" | "active" | "suspended" | null;
}

export async function getMessageSender(organizationId: string): Promise<MessageSender> {
  const { data, error } = await getSupabase().rpc("get_message_sender", { p_organization_id: organizationId });
  if (error) throw error;
  const r = data as { kind: MessageSender["kind"]; display_name: string | null; own_status: MessageSender["ownStatus"] };
  return { kind: r.kind, displayName: r.display_name, ownStatus: r.own_status };
}

/**
 * The address the premium "Contact us" button writes to. Not set yet (TD-199): until it is, Settings say to contact the
 * QlinicPal team. A plain constant, not a VITE_ setting: only the Supabase URL and anon key may reach the browser.
 */
export const SUPPORT_EMAIL: string | null = null;
