import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { fakeProvider, MessagingNotConfigured, providerFromEnv, statusUrl, twilioProvider, twilioSignature }
  from "../../supabase/functions/_shared/messaging/index";
import { handleTestMessage, testText, validate, type Deps } from "../../supabase/functions/send-test-message/handler";
import { handleStatus } from "../../supabase/functions/message-status/handler";

// Backlog task 17: the provider layer, Twilio requests and signatures, the test-message and status functions.
// Synthetic numbers and a made-up account only.
const ORG = "11111111-2222-3333-4444-555555555555";
const env = (values: Record<string, string>) => (name: string) => values[name];

describe("provider choice", () => {
  it("uses fake sends unless Twilio is chosen, and needs both Twilio keys", () => {
    expect(providerFromEnv(env({})).name).toBe("fake");
    expect(providerFromEnv(env({ MESSAGING_PROVIDER: "twilio", TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "t" })).name).toBe("twilio");
    expect(() => providerFromEnv(env({ MESSAGING_PROVIDER: "twilio", TWILIO_ACCOUNT_SID: "AC1" }))).toThrow(MessagingNotConfigured);
    expect(statusUrl(env({ SUPABASE_URL: "https://x.supabase.co/" }))).toBe("https://x.supabase.co/functions/v1/message-status");
    expect(statusUrl(env({ MESSAGE_STATUS_URL: "https://hooks.example/status", SUPABASE_URL: "https://x" }))).toBe("https://hooks.example/status");
  });
});

describe("Twilio", () => {
  const ok = () => vi.fn(async () => new Response(JSON.stringify({ sid: "SM123", status: "queued" }), { status: 201 }));

  it("sends an SMS and a WhatsApp message with the right fields", async () => {
    const fetch = ok();
    const twilio = twilioProvider({ accountSid: "AC1", authToken: "secret", smsFrom: "QlinicPal", whatsappFrom: "+14155550100",
      statusCallbackUrl: "https://x/functions/v1/message-status", fetch });
    expect(await twilio.sendSms({ to: "+237677001122", body: "Bonjour" })).toEqual({ ok: true, providerMessageId: "SM123" });
    expect(await twilio.sendWhatsApp({ to: "+237677001122", body: "Bonjour", from: "+237699000111",
      template: { contentSid: "HX1", variables: { 1: "Hélène" } } })).toEqual({ ok: true, providerMessageId: "SM123" });

    const [url, init] = fetch.mock.calls[0]! as unknown as [string, RequestInit];
    expect(url).toBe("https://api.twilio.com/2010-04-01/Accounts/AC1/Messages.json");
    expect((init.headers as Record<string, string>).Authorization).toBe(`Basic ${btoa("AC1:secret")}`);
    expect(Object.fromEntries(new URLSearchParams(init.body as string))).toEqual({ To: "+237677001122", From: "QlinicPal",
      Body: "Bonjour", StatusCallback: "https://x/functions/v1/message-status" });
    const wa = Object.fromEntries(new URLSearchParams((fetch.mock.calls[1]! as unknown as [string, RequestInit])[1].body as string));
    expect(wa).toEqual({ To: "whatsapp:+237677001122", From: "whatsapp:+237699000111", ContentSid: "HX1",
      ContentVariables: JSON.stringify({ 1: "Hélène" }), StatusCallback: "https://x/functions/v1/message-status" });
  });

  it("returns the provider's error code, never throws", async () => {
    const refused = vi.fn(async () => new Response(JSON.stringify({ code: 21211, message: "Invalid 'To'" }), { status: 400 }));
    const twilio = twilioProvider({ accountSid: "AC1", authToken: "t", smsFrom: "Q", fetch: refused });
    expect(await twilio.sendSms({ to: "+237677001122", body: "x" })).toEqual({ ok: false, errorCode: "21211" });
    const down = vi.fn(async () => { throw new TypeError("network"); });
    expect(await twilioProvider({ accountSid: "AC1", authToken: "t", smsFrom: "Q", fetch: down })
      .sendSms({ to: "+237677001122", body: "x" })).toEqual({ ok: false, errorCode: "NETWORK" });
    // No sender configured anywhere: nothing is sent.
    expect(await twilioProvider({ accountSid: "AC1", authToken: "t", fetch: ok() })
      .sendWhatsApp({ to: "+237677001122", body: "x" })).toEqual({ ok: false, errorCode: "NO_SENDER" });
  });

  it("accepts only delivery reports signed with the account's key", async () => {
    const url = "https://x.supabase.co/functions/v1/message-status";
    const form = new URLSearchParams({ MessageSid: "SM123", MessageStatus: "delivered", AccountSid: "AC1", To: "+237677001122" });
    // Same algorithm as Twilio's documentation, computed independently.
    const data = url + [...form.keys()].sort().map((k) => k + form.get(k)).join("");
    const expected = createHmac("sha1", "secret").update(data).digest("base64");
    expect(await twilioSignature("secret", url, form)).toBe(expected);

    const twilio = twilioProvider({ accountSid: "AC1", authToken: "secret" });
    const headers = (signature: string) => new Headers({ "X-Twilio-Signature": signature });
    expect(await twilio.parseStatus({ url, form, headers: headers(expected) }))
      .toEqual({ providerMessageId: "SM123", status: "delivered", errorCode: null });
    expect(await twilio.parseStatus({ url, form, headers: headers("forged=") })).toBeNull();
    expect(await twilio.parseStatus({ url, form, headers: new Headers() })).toBeNull();
    const queued = new URLSearchParams({ MessageSid: "SM123", MessageStatus: "queued" });
    expect(await twilio.parseStatus({ url, form: queued, headers: headers(await twilioSignature("secret", url, queued)) })).toBeNull();
  });
});

describe("send-test-message", () => {
  const deps = (overrides: Partial<Deps> = {}) => {
    const fake = fakeProvider();
    const calls: { name: string; params: Record<string, unknown> }[] = [];
    const d: Deps = {
      callerUserId: async () => "user-1",
      callerRpc: async (name, params) => {
        calls.push({ name, params });
        return { data: { id: "msg-1", status: "queued", error_code: null, sms_sender_name: "Espoir", whatsapp_sender: null,
          clinic_name: "Clinique Espoir", language: "fr" }, error: null };
      },
      adminRpc: async (name, params) => {
        calls.push({ name, params });
        return { data: { id: "msg-1", status: "sent" }, error: null };
      },
      provider: () => fake,
      ...overrides,
    };
    return { d, fake, calls };
  };
  const body = { organizationId: ORG, channel: "sms", phone: "+237 677 00 11 22", idempotencyKey: "key-12345678" };

  it("checks in the database first, sends, then records the provider's answer", async () => {
    const { d, fake, calls } = deps();
    expect(await handleTestMessage(body, d)).toEqual({ status: 200,
      body: { id: "msg-1", status: "sent", error_code: null, provider: "fake" } });
    expect(calls.map((c) => c.name)).toEqual(["begin_test_message", "finish_message"]);
    expect(calls[0]!.params).toMatchObject({ p_phone: "+237677001122", p_channel: "sms" });
    expect(fake.sent).toEqual([expect.objectContaining({ channel: "sms", to: "+237677001122", from: "Espoir" })]);
    expect(calls[1]!.params).toMatchObject({ p_message_id: "msg-1", p_provider: "fake", p_error_code: null });
  });

  it("sends nothing when refused, over budget, or already handled", async () => {
    expect((await handleTestMessage(body, deps({ callerUserId: async () => null }).d)).status).toBe(401);
    expect(await handleTestMessage({ ...body, phone: "677001122" }, deps().d)).toEqual({ status: 400, body: { error: "INVALID_REQUEST" } });
    const refused = deps({ callerRpc: async () => ({ data: null, error: { message: "PERMISSION_DENIED" } }) });
    expect(await handleTestMessage(body, refused.d)).toEqual({ status: 403, body: { error: "PERMISSION_DENIED" } });
    expect(refused.fake.sent).toEqual([]);
    const over = deps({ callerRpc: async () => ({ data: { id: "m", status: "failed", error_code: "BUDGET_EXCEEDED" }, error: null }) });
    expect(await handleTestMessage(body, over.d)).toEqual({ status: 200, body: { id: "m", status: "failed", error_code: "BUDGET_EXCEEDED" } });
    expect(over.fake.sent).toEqual([]);
    const again = deps({ callerRpc: async () => ({ data: { id: "m", status: "sent", error_code: null, repeated: true }, error: null }) });
    expect((await handleTestMessage(body, again.d)).body).toMatchObject({ status: "sent" });
    expect(again.fake.sent).toEqual([]);
  });

  it("records a provider failure", async () => {
    const { d, calls } = deps();
    expect((await handleTestMessage({ ...body, phone: "+237677000000" }, d)).body).toMatchObject({ status: "failed", error_code: "FAKE_FAILED" });
    expect(calls[1]!.params).toMatchObject({ p_provider_message_id: null, p_error_code: "FAKE_FAILED" });
  });

  it("validates input and writes a test text without patient details", () => {
    expect(validate({ ...body, organizationId: "x" })).toBeNull();
    expect(validate({ ...body, channel: "email" })).toBeNull();
    expect(testText("Clinique Espoir", "fr")).toBe("QlinicPal pour Clinique Espoir : ceci est un message de test. L'envoi fonctionne.");
    expect(testText("Clinique Espoir", "en")).toContain("test message");
  });
});

describe("message-status", () => {
  it("records a genuine report and refuses a forged one", async () => {
    const calls: Record<string, unknown>[] = [];
    const adminRpc = async (_: string, params: Record<string, unknown>) => { calls.push(params); return { data: {}, error: null }; };
    const report = (form: Record<string, string>) => ({ url: "https://x", headers: new Headers(), form: new URLSearchParams(form) });
    expect(await handleStatus(report({ MessageSid: "FAKE-1", MessageStatus: "read" }), { provider: () => fakeProvider(), adminRpc }))
      .toEqual({ status: 204 });
    expect(calls).toEqual([{ p_provider: "fake", p_provider_message_id: "FAKE-1", p_status: "read", p_error_code: null }]);
    expect(await handleStatus(report({ MessageSid: "SM1", MessageStatus: "read" }), { provider: () => fakeProvider(), adminRpc }))
      .toEqual({ status: 403 });
    expect(await handleStatus(report({ MessageSid: "FAKE-2", MessageStatus: "delivered" }),
      { provider: () => fakeProvider(), adminRpc: async () => ({ data: null, error: { message: "x" } }) })).toEqual({ status: 500 });
  });
});
