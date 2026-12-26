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

/** Backlog task 20: news and campaigns, separate from appointment reminders. source "stop_reply": the patient replied STOP. */
export interface NewsConsent {
  consent: ConsentAnswer | null; recordedAt: string | null; recordedBy: string | null; source: "staff" | "stop_reply" | null;
}
export interface NewsConsentJson {
  consent: ConsentAnswer | null; recorded_at: string | null; recorded_by: string | null; source: NewsConsent["source"];
}
export const toNewsConsent = (n: NewsConsentJson | undefined): NewsConsent => (n
  ? { consent: n.consent, recordedAt: n.recorded_at, recordedBy: n.recorded_by, source: n.source }
  : { consent: null, recordedAt: null, recordedBy: null, source: null });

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
 * The address the premium "Contact us" button writes to. A plain constant, not a VITE_ setting: only the Supabase URL
 * and anon key may reach the browser.
 */
export const SUPPORT_EMAIL = "hello@qlinicpal.com";

// 11.03 part 2: the reminders planned for a patient (nothing is sent yet).
export type ReminderType = "appointment_confirmation" | "appointment_day_before" | "appointment_hour_before" | "follow_up_recall";
export type ReminderStatus = "scheduled" | "sent" | "delivered" | "read" | "failed" | "cancelled" | "expired";
export type CancelReason = "appointment_moved" | "appointment_cancelled" | "appointment_checked_in" | "appointment_no_show"
  | "opted_out" | "consent_changed" | "settings_changed" | "follow_up_booked" | "follow_up_closed" | "patient_merged"
  | "patient_inactive";
export interface Reminder {
  id: string;
  type: ReminderType;
  channel: "whatsapp" | "call";
  status: ReminderStatus;
  /** The appointment's start, or the follow-up date. */
  targetAt: string;
  scheduledAt: string;
  cancelReason: CancelReason | null;
  timeZone: string;
}

export async function listPatientReminders(organizationId: string, patientId: string): Promise<Reminder[]> {
  const { data, error } = await getSupabase().rpc("list_patient_notifications",
    { p_organization_id: organizationId, p_patient_id: patientId });
  if (error) throw error;
  return (data as { id: string; type: ReminderType; channel: Reminder["channel"]; status: ReminderStatus; target_at: string;
    scheduled_at: string; cancel_reason: CancelReason | null; timezone: string }[]).map((r) => ({
    id: r.id, type: r.type, channel: r.channel, status: r.status, targetAt: r.target_at, scheduledAt: r.scheduled_at,
    cancelReason: r.cancel_reason, timeZone: r.timezone }));
}

/** UAT-32: a message to a patient, newest first. kind "news": a message from the clinic, with its text. */
export interface PatientMessage {
  kind: "news" | "test" | ReminderType | "doctor_day_summary";
  body: string | null;
  at: string;
  status: "pending" | "skipped" | "queued" | "sent" | "delivered" | "read" | "failed" | "undelivered";
  channel: "sms" | "whatsapp" | null;
  to: string | null;
  by: string | null;
}

export async function listPatientMessages(organizationId: string, patientId: string): Promise<PatientMessage[]> {
  const { data, error } = await getSupabase().rpc("list_patient_messages", { p_organization_id: organizationId, p_patient_id: patientId });
  if (error) throw error;
  return (data ?? []) as PatientMessage[];
}
