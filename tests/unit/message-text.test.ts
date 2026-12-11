import { beforeAll, describe, expect, it } from "vitest";
import type { MessageToSend } from "@/features/messages/api";
import { messageText, whatsAppLink } from "@/features/messages/text";
import { loadArea } from "@/lib/i18n";

// 11.03 part 3: the text of a reminder sent by hand. Synthetic patient.
beforeAll(async () => {
  await Promise.all([loadArea("messages", "fr"), loadArea("messages", "en")]);
});

const item = (over: Partial<MessageToSend> = {}): MessageToSend => ({
  id: "n-1", type: "appointment_confirmation", channel: "whatsapp", status: "scheduled",
  targetAt: "2027-03-16T13:30:00Z", errorCode: null, doneBy: null,
  patient: { id: "p-1", patientNumber: "ESP-000001", familyName: "Ngo Testa", givenNames: "Hélène Synthia", firstName: "Hélène" },
  phone: "+237677001122", language: "fr", ...over,
});

describe("reminder text (D6, D7)", () => {
  it("is in the patient's language, in the clinic's voice, with the first name and the site time", () => {
    expect(messageText(item(), "Clinique Espoir", "+237233000111", "Africa/Douala")).toBe(
      "Bonjour, ici Clinique Espoir. Le rendez-vous de Hélène est fixé au mardi 16 mars à 14:30. Pour le modifier, appelez le +237 233 00 01 11.");
    expect(messageText(item({ language: "en", type: "appointment_day_before" }), "Clinique Espoir", "+237233000111", "Africa/Douala")).toBe(
      "Hello, this is Clinique Espoir. Reminder: Hélène has an appointment on Tuesday 16 March at 14:30. Questions: call +237 233 00 01 11.");
  });

  it("says 'the clinic' without a site phone; never QlinicPal, reply codes, other names or a footer", () => {
    const recall = messageText(item({ type: "follow_up_recall", targetAt: "2027-04-19T23:00:00Z" }), "Clinique Espoir", null, "Africa/Douala");
    expect(recall).toBe("Bonjour, ici Clinique Espoir. Le médecin souhaite revoir Hélène vers le mardi 20 avril. Pour fixer l'heure, appelez la clinique.");
    for (const type of ["appointment_confirmation", "appointment_day_before", "appointment_hour_before", "follow_up_recall"] as const) {
      for (const language of ["fr", "en"] as const) {
        const text = messageText(item({ type, language }), "Clinique Espoir", "+237233000111", "Africa/Douala");
        expect(text).not.toMatch(/QlinicPal|STOP|Répondez|Reply|Synthia|Ngo Testa|\{/);
      }
    }
    expect(messageText(item({ type: "appointment_hour_before", language: "en" }), "Clinique Espoir", null, "Africa/Douala"))
      .toBe("Hello, this is Clinique Espoir. The appointment for Hélène is today at 14:30. If you cannot come, please call the clinic.");
  });

  it("opens WhatsApp on the patient's number with the text", () => {
    expect(whatsAppLink("+237677001122", "Bonjour, ici Clinique Espoir.")).toBe(
      "https://wa.me/237677001122?text=Bonjour%2C%20ici%20Clinique%20Espoir.");
  });
});
