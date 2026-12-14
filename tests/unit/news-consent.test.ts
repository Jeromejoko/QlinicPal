import { describe, expect, it } from "vitest";
import { fakeProvider } from "../../supabase/functions/_shared/messaging/index";
import { twilioProvider, twilioSignature } from "../../supabase/functions/_shared/messaging/twilio";
import { newsText } from "../../supabase/functions/_shared/messaging/texts";
import { handleInbound, isStop } from "../../supabase/functions/message-inbound/handler";

// Backlog task 20: STOP replies and the unsubscribe line. Synthetic numbers; the token is a test value, not a secret.
const TOKEN = "test-token-not-a-secret";
const URL_ = "https://example.test/functions/v1/message-inbound";

async function signed(fields: Record<string, string>, token = TOKEN) {
  const form = new URLSearchParams(fields);
  const headers = new Headers({ "X-Twilio-Signature": await twilioSignature(token, URL_, form) });
  return { url: URL_, headers, form };
}

describe("STOP replies", () => {
  it("recognises STOP in French and English, alone in the message", () => {
    for (const body of ["STOP", " stop ", "Stop.", "ARRÊT", "arret", "Désabonner", "UNSUBSCRIBE", "stopall"]) expect(isStop(body)).toBe(true);
    for (const body of ["", "merci", "stop sending at night please", "Je ne peux pas venir, stop"]) expect(isStop(body)).toBe(false);
  });

  const provider = () => twilioProvider({ accountSid: "AC_test", authToken: TOKEN, smsFrom: null, whatsappFrom: null,
    statusCallbackUrl: null, fetch: () => Promise.reject(new Error("no network in tests")) });

  it("a signed STOP on WhatsApp unsubscribes that number; other replies change nothing", async () => {
    const calls: Record<string, unknown>[] = [];
    const deps = { provider, adminRpc: async (_: string, p: Record<string, unknown>) => {
      calls.push(p); return { data: { unsubscribed: 1 }, error: null }; } };
    expect(await handleInbound(await signed({ From: "whatsapp:+237677001122", To: "whatsapp:+237699999999", Body: "Stop" }), deps))
      .toEqual({ status: 200, stopped: 1 });
    expect(calls).toEqual([{ p_from: "+237677001122", p_to: "+237699999999" }]);
    expect(await handleInbound(await signed({ From: "+237677001122", Body: "Merci docteur" }), deps)).toEqual({ status: 200 });
    expect(calls).toHaveLength(1);
  });

  it("refuses forged replies, and fake sends accept none", async () => {
    let called = false;
    const deps = { provider, adminRpc: async () => { called = true; return { data: null, error: null }; } };
    expect(await handleInbound(await signed({ From: "+237677001122", Body: "STOP" }, "wrong-token"), deps)).toEqual({ status: 403 });
    expect(await handleInbound({ url: URL_, headers: new Headers(), form: new URLSearchParams({ From: "+237677001122", Body: "STOP" }) },
      { ...deps, provider: () => fakeProvider() })).toEqual({ status: 403 });
    expect(called).toBe(false);
  });

  it("reports a database failure so Twilio tries again", async () => {
    const deps = { provider, adminRpc: async () => ({ data: null, error: { message: "boom" } }) };
    expect(await handleInbound(await signed({ From: "+237677001122", Body: "STOP" }), deps)).toEqual({ status: 500 });
  });
});

describe("news messages", () => {
  it("end with the clinic's name and how to unsubscribe, once", () => {
    expect(newsText("Journée de dépistage samedi.", "Clinique Espoir", "fr"))
      .toBe("Journée de dépistage samedi.\n\nClinique Espoir · Répondez STOP pour vous désabonner.");
    expect(newsText("Free screening on Saturday.", "Clinique Espoir", "en")).toMatch(/Reply STOP to unsubscribe\.$/);
    const once = newsText("x", "C", "fr");
    expect(newsText(once, "C", "fr")).toBe(once);
  });
});
