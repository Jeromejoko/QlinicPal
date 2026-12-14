import { describe, expect, it } from "vitest";
import { fakeProvider } from "../../supabase/functions/_shared/messaging/index";
import { reminderText, type ReminderType } from "../../supabase/functions/_shared/messaging/texts";
import { handleReminders, parseTemplates, type Deps, type Job } from "../../supabase/functions/send-reminders/handler";
import { loadArea } from "../../src/lib/i18n";
import { messageText } from "../../src/features/messages/text";

// Backlog task 18: automatic reminder texts and the send-reminders function. Synthetic people and numbers only.
const job = (over: Partial<Job> = {}): Job => ({
  message_id: "msg-1", notification_id: "n-1", type: "appointment_day_before", channel: "whatsapp", phone: "+237677001122",
  language: "fr", first_name: "Hélène", target_at: "2027-01-12T08:30:00Z", clinic_name: "Clinique Espoir",
  site_phone: "+237233000111", timezone: "Africa/Douala", sms_sender_name: "ESPOIR", whatsapp_sender: null, ...over,
});

describe("reminder texts", () => {
  it("are word for word the texts reception sends by hand", async () => {
    await loadArea("messages", "fr");
    await loadArea("messages", "en");
    const types: ReminderType[] = ["appointment_confirmation", "appointment_day_before", "appointment_hour_before", "follow_up_recall"];
    for (const type of types) {
      for (const language of ["fr", "en"] as const) {
        for (const sitePhone of ["+237233000111", null]) {
          const server = reminderText({ type, language, clinicName: "Clinique Espoir", firstName: "Hélène",
            targetAt: "2027-01-12T08:30:00Z", timezone: "Africa/Douala", sitePhone });
          const browser = messageText({ id: "n", type, channel: "whatsapp", status: "scheduled", targetAt: "2027-01-12T08:30:00Z",
            errorCode: null, doneBy: null, phone: null, language,
            patient: { id: "p", patientNumber: "ESP-1", familyName: "Ngo Testa", givenNames: "Hélène", firstName: "Hélène" } },
          "Clinique Espoir", sitePhone, "Africa/Douala");
          expect(server).toBe(browser);
        }
      }
    }
    expect(reminderText({ type: "appointment_day_before", language: "fr", clinicName: "Clinique Espoir", firstName: "Hélène",
      targetAt: "2027-01-12T08:30:00Z", timezone: "Africa/Douala", sitePhone: "+237233000111" }))
      .toBe("Bonjour, ici Clinique Espoir. Rappel : Hélène a rendez-vous le mardi 12 janvier à 09:30. Questions : appelez le +237 233 00 01 11.");
  });
});

describe("send-reminders", () => {
  const deps = (jobs: Job[], over: Partial<Deps> = {}) => {
    const fake = fakeProvider();
    const finished: Record<string, unknown>[] = [];
    const d: Deps = {
      callerRpc: async () => ({ data: jobs, error: null }),
      adminRpc: async (_, params) => { finished.push(params); return { data: {}, error: null }; },
      provider: () => fake,
      templates: {},
      allowFake: true,
      ...over,
    };
    return { d, fake, finished };
  };

  it("sends WhatsApp and SMS reminders and records each answer", async () => {
    const { d, fake, finished } = deps([job(), job({ message_id: "msg-2", channel: "sms", phone: "+237699000123", language: "en" }),
      job({ message_id: "msg-3", phone: "+237677000000" })]);
    expect(await handleReminders(d)).toEqual({ status: 200, body: { claimed: 3, sent: 2, failed: 1, provider: "fake" } });
    expect(fake.sent.map((s) => [s.channel, s.to, s.from])).toEqual([["whatsapp", "+237677001122", null], ["sms", "+237699000123", "ESPOIR"]]);
    expect(finished.map((f) => [f.p_message_id, f.p_error_code])).toEqual([["msg-1", null], ["msg-2", null], ["msg-3", "FAKE_FAILED"]]);
  });

  it("uses an approved WhatsApp template when there is one", async () => {
    const { d, fake } = deps([job()], { templates: parseTemplates('{"appointment_day_before:fr": "HX123", "bad": 4}') });
    await handleReminders(d);
    expect(fake.sent[0]!.template).toBe("HX123");
    expect(parseTemplates("not json")).toEqual({});
  });

  it("does nothing with fake sends unless allowed, so reminders stay on the manual list", async () => {
    let claimed = false;
    const { d } = deps([job()], { allowFake: false, callerRpc: async () => { claimed = true; return { data: [], error: null }; } });
    expect(await handleReminders(d)).toEqual({ status: 200, body: { claimed: 0, skipped: "NO_PROVIDER" } });
    expect(claimed).toBe(false);
  });

  it("refuses callers who may not claim reminders, before sending anything", async () => {
    const { d, fake } = deps([], { callerRpc: async () => ({ data: null, error: { message: "permission denied for function claim_due_reminders" } }) });
    expect(await handleReminders(d)).toEqual({ status: 403, body: { error: "PERMISSION_DENIED" } });
    expect(fake.sent).toEqual([]);
  });
});
