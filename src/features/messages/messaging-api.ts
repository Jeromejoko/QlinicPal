import { getSupabase } from "@/lib/supabase";

/** Backlog task 17: each clinic's sending settings, the message log and test messages (SMS and WhatsApp). */
export type MessageChannel = "sms" | "whatsapp";
export type MessageStatus = "queued" | "sent" | "delivered" | "read" | "failed" | "undelivered";
export type MessageTemplate = "test" | "appointment_confirmation" | "appointment_day_before" | "appointment_hour_before"
  | "follow_up_recall" | "doctor_day_summary";

export interface Messaging {
  smsSenderName: string | null;
  whatsappSender: string | null;
  monthlyBudgetMinor: number | null;
  rowVersion: number;
  /** Backlog task 18: reminders go out automatically (WhatsApp, then SMS). */
  autoSend: boolean;
  prices: Record<MessageChannel, number>;
  month: { spentMinor: number; count: number; leftMinor: number | null };
}

interface MessagingJson { sms_sender_name: string | null; whatsapp_sender: string | null; monthly_budget_minor: number | null;
  row_version: number; auto_send?: boolean; prices: Record<MessageChannel, number>; month: { spent_minor: number; count: number; left_minor: number | null } }

export async function getMessaging(organizationId: string): Promise<Messaging> {
  const { data, error } = await getSupabase().rpc("get_messaging", { p_organization_id: organizationId });
  if (error) throw error;
  const r = data as MessagingJson;
  return { smsSenderName: r.sms_sender_name, whatsappSender: r.whatsapp_sender, monthlyBudgetMinor: r.monthly_budget_minor,
    rowVersion: r.row_version, autoSend: r.auto_send ?? false, prices: r.prices,
    month: { spentMinor: r.month.spent_minor, count: r.month.count, leftMinor: r.month.left_minor } };
}

export async function saveMessagingSettings(organizationId: string, rowVersion: number,
  input: { smsSenderName: string; whatsappSender: string; monthlyBudgetMinor: number | null }, key: string) {
  const { error } = await getSupabase().rpc("save_messaging_settings", {
    p_organization_id: organizationId, p_row_version: rowVersion, p_sms_sender_name: input.smsSenderName.trim() || null,
    p_whatsapp_sender: input.whatsappSender.trim() || null, p_monthly_budget_minor: input.monthlyBudgetMinor,
    p_idempotency_key: key,
  });
  if (error) throw error;
}

export interface LogRow {
  id: string; createdAt: string; channel: MessageChannel; template: MessageTemplate; to: string; status: MessageStatus;
  errorCode: string | null; costMinor: number; patientId: string | null; patientNumber: string | null;
  patientName: string | null; sentBy: string | null;
}
export interface MessageLogPage {
  total: { count: number; costMinor: number; sent: number; delivered: number; failed: number };
  rows: LogRow[];
}
interface LogJson { id: string; created_at: string; channel: MessageChannel; template: MessageTemplate; to: string;
  status: MessageStatus; error_code: string | null; cost_minor: number; patient_id: string | null;
  patient_number: string | null; patient_name: string | null; sent_by: string | null }

export async function listMessageLog(organizationId: string, from: string, to: string, channel: MessageChannel | null)
  : Promise<MessageLogPage> {
  const { data, error } = await getSupabase().rpc("list_message_log",
    { p_organization_id: organizationId, p_from: from, p_to: to, p_channel: channel });
  if (error) throw error;
  const r = data as { total: { count: number; cost_minor: number; sent: number; delivered: number; failed: number }; rows: LogJson[] };
  return {
    total: { count: r.total.count, costMinor: r.total.cost_minor, sent: r.total.sent, delivered: r.total.delivered, failed: r.total.failed },
    rows: r.rows.map((x) => ({ id: x.id, createdAt: x.created_at, channel: x.channel, template: x.template, to: x.to,
      status: x.status, errorCode: x.error_code, costMinor: x.cost_minor, patientId: x.patient_id,
      patientNumber: x.patient_number, patientName: x.patient_name, sentBy: x.sent_by })),
  };
}

export interface TestResult { id: string; status: MessageStatus; errorCode: string | null }

/** Sends a test message through the send-test-message server function. Throws an Error whose message is a code. */
export async function sendTestMessage(organizationId: string, channel: MessageChannel, phone: string, key: string)
  : Promise<TestResult> {
  const { data, error } = await getSupabase().functions.invoke<{ id: string; status: MessageStatus; error_code: string | null }>(
    "send-test-message", { body: { organizationId, channel, phone, idempotencyKey: key } });
  if (error) {
    const context = (error as { context?: unknown }).context;
    if (context instanceof Response) {
      const body = (await context.json().catch(() => null)) as { error?: string } | null;
      if (body?.error) throw new Error(body.error);
    }
    throw new Error("NETWORK");
  }
  return { id: data!.id, status: data!.status, errorCode: data!.error_code };
}

export async function setAutoReminders(organizationId: string, on: boolean, key: string) {
  const { error } = await getSupabase().rpc("set_auto_reminders", { p_organization_id: organizationId, p_on: on, p_idempotency_key: key });
  if (error) throw error;
}
