import type { ReminderType } from "@/features/patients/messages-api";
import { getSupabase } from "@/lib/supabase";

/** 11.03 part 3: reminders sent by hand from the clinic's own WhatsApp (wa.me) or by phone, and the sending log. */
export interface MessageToSend {
  id: string;
  type: ReminderType;
  channel: "whatsapp" | "call";
  status: "scheduled" | "sent" | "failed";
  /** The appointment's start, or the follow-up date. */
  targetAt: string;
  errorCode: string | null;
  doneBy: string | null;
  patient: { id: string; patientNumber: string; familyName: string; givenNames: string; firstName: string };
  phone: string | null;
  language: "fr" | "en";
}
export interface MessagesToSend {
  clinicName: string; sitePhone: string | null; timeZone: string; due: MessageToSend[]; done: MessageToSend[];
  /** Reception flow C: reminders go out by themselves; the page hides its "Reminders to send" tab. */
  autoSend: boolean;
}

interface ItemJson { id: string; type: ReminderType; channel: MessageToSend["channel"]; status: MessageToSend["status"];
  target_at: string; error_code: string | null; done_by: string | null; patient_id: string; patient_number: string;
  family_name: string; given_names: string; first_name: string; phone: string | null; language: "fr" | "en" | null }
const toItem = (r: ItemJson): MessageToSend => ({
  id: r.id, type: r.type, channel: r.channel, status: r.status, targetAt: r.target_at, errorCode: r.error_code, doneBy: r.done_by,
  patient: { id: r.patient_id, patientNumber: r.patient_number, familyName: r.family_name, givenNames: r.given_names,
    firstName: r.first_name },
  phone: r.phone, language: r.language ?? "fr",
});

export async function listMessagesToSend(organizationId: string, facilityId: string): Promise<MessagesToSend> {
  const { data, error } = await getSupabase().rpc("list_messages_to_send",
    { p_organization_id: organizationId, p_facility_id: facilityId });
  if (error) throw error;
  const r = data as { clinic_name: string; site_phone: string | null; timezone: string; due: ItemJson[]; done: ItemJson[];
    auto_send?: boolean };
  return { clinicName: r.clinic_name, sitePhone: r.site_phone, timeZone: r.timezone, due: r.due.map(toItem), done: r.done.map(toItem),
    autoSend: r.auto_send ?? false };
}

export async function markMessageSent(organizationId: string, id: string, outcome: "sent" | "no_answer", key: string) {
  const { error } = await getSupabase().rpc("mark_message_sent",
    { p_organization_id: organizationId, p_notification_id: id, p_outcome: outcome, p_idempotency_key: key });
  if (error) throw error;
}

export async function undoMessageSent(organizationId: string, id: string, key: string) {
  const { error } = await getSupabase().rpc("undo_message_sent",
    { p_organization_id: organizationId, p_notification_id: id, p_idempotency_key: key });
  if (error) throw error;
}

export interface MessageLog {
  today: { whatsapp: number; called: number; failed: number; missed: number; waiting: number };
  month: { manual: number; platform: number; clinic: number; called: number; failed: number };
  /** Percent delivered among automatic messages this month; null before automatic sending (part 4). */
  deliveryRate: number | null;
  failures: { id: string; type: ReminderType; channel: "whatsapp" | "call"; at: string; errorCode: string | null; timeZone: string }[];
}

export async function getMessageLog(organizationId: string): Promise<MessageLog> {
  const { data, error } = await getSupabase().rpc("get_message_log", { p_organization_id: organizationId });
  if (error) throw error;
  const r = data as { today: MessageLog["today"]; month: MessageLog["month"]; delivery_rate: number | null;
    failures: { id: string; type: ReminderType; channel: "whatsapp" | "call"; at: string; error_code: string | null; timezone: string }[] };
  return { today: r.today, month: r.month, deliveryRate: r.delivery_rate,
    failures: r.failures.map((f) => ({ id: f.id, type: f.type, channel: f.channel, at: f.at, errorCode: f.error_code, timeZone: f.timezone })) };
}
