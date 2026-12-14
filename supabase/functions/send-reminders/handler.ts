// Backlog task 18: send the due patient reminders. Run every few minutes (.github/workflows/send-reminders.yml).
// WhatsApp first; a WhatsApp message that fails is sent again by SMS on the next run (the database decides).
// Free of Deno and Supabase imports so it can be unit-tested (tests/unit/automatic-reminders.test.ts).
import type { MessagingProvider, WhatsAppTemplate } from "../_shared/messaging/provider.ts";
import { dayText, dayValues, newsText, reminderText, reminderValues, type ReminderType } from "../_shared/messaging/texts.ts";
import type { RpcResult } from "../send-test-message/handler.ts";

export interface Deps {
  /** As the caller: only the service key may claim reminders, so this is also the check of who calls. */
  callerRpc(name: string, params: Record<string, unknown>): Promise<RpcResult>;
  adminRpc(name: string, params: Record<string, unknown>): Promise<RpcResult>;
  provider(): MessagingProvider;
  /** Approved WhatsApp templates by "type:language", e.g. {"appointment_day_before:fr": "HX…"} (TWILIO_CONTENT_SIDS). */
  templates: Record<string, string>;
  /** Fake sends would mark real reminders as sent: only where ALLOW_FAKE_REMINDERS=true (development). */
  allowFake?: boolean;
}

export interface Job {
  message_id: string; notification_id: string; type: ReminderType; channel: "sms" | "whatsapp"; phone: string;
  language: string; first_name: string; target_at: string; clinic_name: string; site_phone: string | null; timezone: string;
  sms_sender_name: string | null; whatsapp_sender: string | null;
}

/** A doctor's morning summary (backlog task 19). Counts and times only. */
export interface DayJob {
  message_id: string; phone: string; language: string; name: string | null; clinic_name: string; timezone: string;
  count: number; first_at: string; last_at: string; whatsapp_sender: string | null;
}

/** A News message (backlog task 22): the clinic's own text, to a patient who agreed to News. */
export interface NewsJob {
  message_id: string; channel: "sms" | "whatsapp"; phone: string; language: string; clinic_name: string; body: string;
  sms_sender_name: string | null; whatsapp_sender: string | null;
}

/** Parses TWILIO_CONTENT_SIDS; anything unreadable means "no templates" (plain text is sent). */
export function parseTemplates(raw: string | undefined): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    return Object.fromEntries(Object.entries(parsed as Record<string, unknown>).filter(([, v]) => typeof v === "string")) as Record<string, string>;
  } catch {
    return {};
  }
}

export async function handleReminders(deps: Deps, limit = 50): Promise<{ status: number; body: Record<string, unknown> }> {
  // First, so a missing provider key stops the run before any reminder is handed out.
  const provider = deps.provider();
  // Without a real provider, leave every reminder on the manual list rather than pretend it was sent.
  if (provider.name === "fake" && !deps.allowFake) return { status: 200, body: { claimed: 0, skipped: "NO_PROVIDER" } };
  const claimed = await deps.callerRpc("claim_due_reminders", { p_limit: limit });
  if (claimed.error) {
    const denied = /permission denied|PERMISSION_DENIED|JWT|401/i.test(claimed.error.message);
    return { status: denied ? 403 : 500, body: { error: denied ? "PERMISSION_DENIED" : "INTERNAL" } };
  }
  const jobs = (claimed.data ?? []) as Job[];
  let sent = 0;
  let failed = 0;
  for (const job of jobs) {
    const facts = { type: job.type, language: job.language, clinicName: job.clinic_name, firstName: job.first_name,
      targetAt: job.target_at, timezone: job.timezone, sitePhone: job.site_phone };
    const body = reminderText(facts);
    let result;
    if (job.channel === "whatsapp") {
      const sid = deps.templates[`${job.type}:${job.language === "en" ? "en" : "fr"}`];
      const v = reminderValues(facts);
      const template: WhatsAppTemplate | null = sid ? { contentSid: sid, variables: { 1: v.clinic, 2: v.name, 3: v.date, 4: v.time, 5: v.call } } : null;
      result = await provider.sendWhatsApp({ to: job.phone, body, from: job.whatsapp_sender, template });
    } else {
      result = await provider.sendSms({ to: job.phone, body, from: job.sms_sender_name });
    }
    const done = await deps.adminRpc("finish_message", {
      p_message_id: job.message_id, p_provider: provider.name,
      p_provider_message_id: result.ok ? result.providerMessageId : null, p_error_code: result.ok ? null : result.errorCode,
    });
    // If recording fails, the attempt stays "queued" and is retried after 15 minutes.
    if (result.ok && !done.error) sent++;
    else failed++;
  }

  // Then the doctors' morning summaries (WhatsApp only, one try a day: they are also in the app's bell).
  const days = await deps.callerRpc("claim_day_summaries", { p_limit: limit });
  const dayJobs = days.error ? [] : ((days.data ?? []) as DayJob[]);
  let summaries = 0;
  for (const job of dayJobs) {
    const facts = { language: job.language, name: job.name, clinicName: job.clinic_name, count: job.count,
      firstAt: job.first_at, lastAt: job.last_at, timezone: job.timezone };
    const sid = deps.templates[`doctor_day_summary:${job.language === "en" ? "en" : "fr"}`];
    const v = dayValues(facts);
    const template: WhatsAppTemplate | null = sid
      ? { contentSid: sid, variables: { 1: v.name, 2: v.clinic, 3: v.count, 4: v.first, 5: v.last } } : null;
    const result = await provider.sendWhatsApp({ to: job.phone, body: dayText(facts), from: job.whatsapp_sender, template });
    const done = await deps.adminRpc("finish_message", {
      p_message_id: job.message_id, p_provider: provider.name,
      p_provider_message_id: result.ok ? result.providerMessageId : null, p_error_code: result.ok ? null : result.errorCode,
    });
    if (result.ok && !done.error) summaries++;
    else failed++;
  }
  // Last, the News messages (backlog task 22): the clinic's text with its name and "reply STOP" added.
  const news = await deps.callerRpc("claim_news", { p_limit: limit });
  const newsJobs = news.error ? [] : ((news.data ?? []) as NewsJob[]);
  let newsSent = 0;
  for (const job of newsJobs) {
    const body = newsText(job.body, job.clinic_name, job.language);
    let result;
    if (job.channel === "whatsapp") {
      const sid = deps.templates[`news:${job.language === "en" ? "en" : "fr"}`];
      const template: WhatsAppTemplate | null = sid ? { contentSid: sid, variables: { 1: job.clinic_name, 2: job.body.trim() } } : null;
      result = await provider.sendWhatsApp({ to: job.phone, body, from: job.whatsapp_sender, template });
    } else {
      result = await provider.sendSms({ to: job.phone, body, from: job.sms_sender_name });
    }
    const done = await deps.adminRpc("finish_message", {
      p_message_id: job.message_id, p_provider: provider.name,
      p_provider_message_id: result.ok ? result.providerMessageId : null, p_error_code: result.ok ? null : result.errorCode,
    });
    if (result.ok && !done.error) newsSent++;
    else failed++;
  }
  return { status: 200, body: { claimed: jobs.length + dayJobs.length + newsJobs.length, sent, summaries, news: newsSent, failed,
    provider: provider.name } };
}
