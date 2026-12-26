import type { TranslationKey } from "@/lib/i18n";
import type { PatientRecord } from "./api";

export type Tone = "success" | "neutral" | "danger" | "warning";

/**
 * UAT-33: what the patient answered to "Can the clinic message you?". One answer covers reminders and clinic messages;
 * a patient who answered under the earlier, reminders-only text is asked again before any clinic message.
 */
export function messagingStatus(record: PatientRecord): { label: TranslationKey; tone: Tone; agreed: boolean } {
  const m = record.messages.consent;
  const n = record.news.consent;
  if (record.news.source === "stop_reply") return { label: "rec.msg.stop", tone: "danger", agreed: false };
  if (m === null && n === null) return { label: "msg.status.notAsked", tone: "danger", agreed: false };
  // TD-301: under the two earlier questions a patient could refuse reminders and accept clinic news. Both answers are clear
  // (nothing to ask again), and clinic messages do reach them, so the record must not say "Does not want messages".
  if (m === "no" && n === "yes") return { label: "rec.msg.newsNoReminders", tone: "neutral", agreed: true };
  if (m === "no") return { label: "msg.status.no", tone: "neutral", agreed: false };
  if (m === "yes" && n !== "yes") return { label: "rec.msg.remindersOnly", tone: "warning", agreed: false };
  if (m !== "yes" && n === "yes") return { label: "rec.msg.newsOnly", tone: "warning", agreed: true };
  return { label: record.messages.channel === "none" ? "msg.status.call" : "msg.status.whatsapp", tone: "success", agreed: true };
}

