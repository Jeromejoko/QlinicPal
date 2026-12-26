import { describe, expect, it } from "vitest";
import type { PatientRecord } from "@/features/patients/api";
import { messagingStatus } from "@/features/patients/messaging-status";

type Answer = "yes" | "no" | null;
const status = (reminders: Answer, news: Answer, source: string | null = "staff") => messagingStatus({
  messages: { consent: reminders, channel: reminders === "yes" ? "whatsapp" : null }, news: { consent: news, source },
} as unknown as PatientRecord);

describe("what the record says about messages", () => {
  it("TD-301: never says no while clinic news can still reach the patient", () => {
    expect(status("no", "yes")).toEqual({ label: "rec.msg.newsNoReminders", tone: "neutral", agreed: true });
    expect(status("no", "no")).toMatchObject({ label: "msg.status.no", agreed: false });
    expect(status("no", null)).toMatchObject({ label: "msg.status.no", agreed: false });
  });

  it("keeps the other answers", () => {
    expect(status(null, null).label).toBe("msg.status.notAsked");
    expect(status("yes", "yes").label).toBe("msg.status.whatsapp");
    expect(status("yes", null).label).toBe("rec.msg.remindersOnly");
    expect(status(null, "yes").label).toBe("rec.msg.newsOnly");
    expect(status("no", "no", "stop_reply").label).toBe("rec.msg.stop");
  });
});
