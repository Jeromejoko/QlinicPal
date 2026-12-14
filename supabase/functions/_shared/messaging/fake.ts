// Backlog task 17: a provider that sends nothing, for development and tests ("fake sends"). Used until the Twilio
// keys are added, and whenever MESSAGING_PROVIDER=fake. A number ending in 0000 fails, to try the failure path.
import type { IncomingReport, MessagingProvider, OutgoingMessage, SendResult, StatusUpdate } from "./provider.ts";

export interface FakeSent { channel: "sms" | "whatsapp"; to: string; from: string | null; providerMessageId: string;
  template: string | null }

export function fakeProvider(sent: FakeSent[] = []): MessagingProvider & { sent: FakeSent[] } {
  let count = 0;
  const send = (channel: FakeSent["channel"], m: OutgoingMessage): SendResult => {
    if (m.to.endsWith("0000")) return { ok: false, errorCode: "FAKE_FAILED" };
    const providerMessageId = `FAKE-${Date.now().toString(36)}-${(++count).toString(36)}`;
    sent.push({ channel, to: m.to, from: m.from ?? null, providerMessageId, template: m.template?.contentSid ?? null });
    return { ok: true, providerMessageId };
  };
  return {
    name: "fake",
    sent,
    sendSms: (m) => Promise.resolve(send("sms", m)),
    sendWhatsApp: (m) => Promise.resolve(send("whatsapp", m)),
    // Reports for fake messages can be posted by hand (curl) to try the webhook; only FAKE- ids are accepted.
    parseStatus(report: IncomingReport): Promise<StatusUpdate | null> {
      const id = report.form.get("MessageSid") ?? "";
      const status = report.form.get("MessageStatus") ?? "";
      if (!id.startsWith("FAKE-") || !["sent", "delivered", "read", "failed", "undelivered"].includes(status)) {
        return Promise.resolve(null);
      }
      return Promise.resolve({ providerMessageId: id, status: status as StatusUpdate["status"],
        errorCode: report.form.get("ErrorCode") || null });
    },
    // Fake sends receive no replies: nothing unsigned may change a patient's consent.
    parseInbound: () => Promise.resolve(null),
  };
}
