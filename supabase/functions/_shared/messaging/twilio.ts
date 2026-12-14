// Backlog task 17: Twilio, one API for SMS and WhatsApp (docs/runbooks/messaging-twilio.md).
// https://www.twilio.com/docs/messaging/api/message-resource and .../webhooks-security
import type { DeliveryStatus, IncomingReport, InboundMessage, MessagingProvider, OutgoingMessage, SendResult, StatusUpdate } from "./provider.ts";
import { PHONE } from "./provider.ts";

export interface TwilioConfig {
  accountSid: string;
  authToken: string;
  /** Platform default SMS sender (a Twilio number or a registered sender name). */
  smsFrom?: string | null;
  /** Platform default WhatsApp number, e.g. +14155238886. */
  whatsappFrom?: string | null;
  /** Where Twilio posts delivery reports (the message-status server function). */
  statusCallbackUrl?: string | null;
  fetch?: typeof fetch;
}

const API = "https://api.twilio.com/2010-04-01";
const STATUSES: Record<string, DeliveryStatus> = {
  sent: "sent", delivered: "delivered", read: "read", failed: "failed", undelivered: "undelivered",
};

function basicAuth(user: string, password: string): string {
  return `Basic ${btoa(`${user}:${password}`)}`;
}

/** Twilio's signature: HMAC-SHA1 of the full URL followed by each posted field (sorted by name) as name+value. */
export async function twilioSignature(authToken: string, url: string, form: URLSearchParams): Promise<string> {
  const names = [...new Set(form.keys())].sort();
  let data = url;
  for (const name of names) for (const value of form.getAll(name)) data += name + value;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(authToken), { name: "HMAC", hash: "SHA-1" },
    false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data)));
  return btoa(String.fromCharCode(...signature));
}

/** Compares in constant time, so the check does not leak how much of a forged signature matched. */
function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function twilioProvider(config: TwilioConfig): MessagingProvider {
  const doFetch = config.fetch ?? fetch;

  async function send(to: string, from: string | null | undefined, message: OutgoingMessage): Promise<SendResult> {
    if (!from) return { ok: false, errorCode: "NO_SENDER" };
    const form = new URLSearchParams({ To: to, From: from });
    if (message.template) {
      form.set("ContentSid", message.template.contentSid);
      form.set("ContentVariables", JSON.stringify(message.template.variables));
    } else {
      form.set("Body", message.body);
    }
    if (config.statusCallbackUrl) form.set("StatusCallback", config.statusCallbackUrl);
    let response: Response;
    try {
      response = await doFetch(`${API}/Accounts/${encodeURIComponent(config.accountSid)}/Messages.json`, {
        method: "POST",
        headers: { Authorization: basicAuth(config.accountSid, config.authToken), "Content-Type": "application/x-www-form-urlencoded" },
        body: form.toString(),
      });
    } catch {
      return { ok: false, errorCode: "NETWORK" };
    }
    const json = (await response.json().catch(() => ({}))) as { sid?: string; code?: number | string; status?: string };
    if (response.ok && json.sid) return { ok: true, providerMessageId: json.sid };
    return { ok: false, errorCode: json.code ? String(json.code).slice(0, 40) : `HTTP_${response.status}` };
  }

  return {
    name: "twilio",
    sendSms: (m) => send(m.to, m.from ?? config.smsFrom, m),
    sendWhatsApp: (m) => {
      const from = m.from ?? config.whatsappFrom;
      return send(`whatsapp:${m.to}`, from ? `whatsapp:${from}` : null, m);
    },
    async parseStatus(report: IncomingReport): Promise<StatusUpdate | null> {
      const given = report.headers.get("X-Twilio-Signature") ?? "";
      const expected = await twilioSignature(config.authToken, report.url, report.form);
      if (!given || !same(given, expected)) return null;
      const sid = report.form.get("MessageSid") ?? report.form.get("SmsSid");
      const status = STATUSES[report.form.get("MessageStatus") ?? report.form.get("SmsStatus") ?? ""];
      if (!sid || !status) return null;
      const code = report.form.get("ErrorCode");
      return { providerMessageId: sid, status, errorCode: code ? code.slice(0, 40) : null };
    },
    async parseInbound(report: IncomingReport): Promise<InboundMessage | null> {
      const given = report.headers.get("X-Twilio-Signature") ?? "";
      const expected = await twilioSignature(config.authToken, report.url, report.form);
      if (!given || !same(given, expected)) return null;
      const number = (raw: string | null) => {
        const n = (raw ?? "").replace(/^whatsapp:/, "");
        return PHONE.test(n) ? n : null;
      };
      const from = number(report.form.get("From"));
      if (!from) return null;
      return { from, to: number(report.form.get("To")), body: report.form.get("Body") ?? "" };
    },
  };
}
