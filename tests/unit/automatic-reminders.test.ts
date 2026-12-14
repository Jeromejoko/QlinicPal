import { describe, expect, it } from "vitest";
import { fakeProvider } from "../../supabase/functions/_shared/messaging/index";
import { dayText, reminderText, type ReminderType } from "../../supabase/functions/_shared/messaging/texts";
import { handleReminders, parseTemplates, type DayJob, type Deps, type Job, type NewsJob } from "../../supabase/functions/send-reminders/handler";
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
  const deps = (jobs: Job[], over: Partial<Deps> = {}, dayJobs: DayJob[] = [], newsJobs: NewsJob[] = []) => {
    const fake = fakeProvider();
    const finished: Record<string, unknown>[] = [];
    const d: Deps = {
      callerRpc: async (name) => ({ data: name === "claim_due_reminders" ? jobs : name === "claim_news" ? newsJobs : dayJobs, error: null }),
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
    expect(await handleReminders(d)).toEqual({ status: 200, body: { claimed: 3, sent: 2, summaries: 0, news: 0, failed: 1, provider: "fake" } });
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

  it("sends each doctor's morning summary by WhatsApp, with counts and times only", async () => {
    const day: DayJob = { message_id: "day-1", phone: "+237677009988", language: "fr", name: "Dr Daniel Synth",
      clinic_name: "Clinique Espoir", timezone: "Africa/Douala", count: 3, first_at: "2027-01-12T07:30:00Z",
      last_at: "2027-01-12T14:00:00Z", whatsapp_sender: null };
    const { d, fake, finished } = deps([], { templates: { "doctor_day_summary:fr": "HX9" } }, [day]);
    expect(await handleReminders(d)).toEqual({ status: 200, body: { claimed: 1, sent: 0, summaries: 1, news: 0, failed: 0, provider: "fake" } });
    expect(fake.sent.map((s) => [s.channel, s.to, s.template])).toEqual([["whatsapp", "+237677009988", "HX9"]]);
    expect(finished[0]).toMatchObject({ p_message_id: "day-1", p_error_code: null });
  });
});

describe("News messages (backlog task 22)", () => {
  it("sends the clinic's text with its name and the STOP line, by WhatsApp (template if approved) or SMS", async () => {
    const news = (over: Partial<NewsJob>): NewsJob => ({ message_id: "news-1", channel: "whatsapp", phone: "+237677001234", language: "fr",
      clinic_name: "Clinique Espoir", body: "Journée de dépistage samedi.", sms_sender_name: "ESPOIR", whatsapp_sender: null, ...over });
    const fake = fakeProvider();
    const finished: Record<string, unknown>[] = [];
    const d: Deps = {
      callerRpc: async (name) => ({ data: name === "claim_news"
        ? [news({}), news({ message_id: "news-2", channel: "sms", phone: "+237699001234", language: "en" })] : [], error: null }),
      adminRpc: async (_, params) => { finished.push(params); return { data: {}, error: null }; },
      provider: () => fake, templates: { "news:fr": "HXN" }, allowFake: true,
    };
    expect(await handleReminders(d)).toEqual({ status: 200, body: { claimed: 2, sent: 0, summaries: 0, news: 2, failed: 0, provider: "fake" } });
    expect(fake.sent.map((s) => [s.channel, s.to, s.template ?? null])).toEqual([["whatsapp", "+237677001234", "HXN"], ["sms", "+237699001234", null]]);
    expect(finished.map((f) => f.p_message_id)).toEqual(["news-1", "news-2"]);
  });
});

describe("morning summary text", () => {
  const facts = { name: "Dr Daniel Synth", clinicName: "Clinique Espoir", count: 3, firstAt: "2027-01-12T07:30:00Z",
    lastAt: "2027-01-12T14:00:00Z", timezone: "Africa/Douala" };
  it("reads well in French and English, for one or several appointments", () => {
    expect(dayText({ ...facts, language: "fr" }))
      .toBe("Bonjour Dr Daniel Synth, votre journée à Clinique Espoir : 3 rendez-vous, de 08:30 à 15:00. Détails dans QlinicPal.");
    expect(dayText({ ...facts, language: "en", count: 1, name: null }))
      .toBe("Good morning, your day at Clinique Espoir: 1 appointment, at 08:30. Details in QlinicPal.");
  });
});
