import { translate, type Locale } from "@/lib/i18n";
import { formatPhone } from "@/lib/phone";
import type { MessageToSend } from "./api";

/**
 * 11.03 part 3 (D6, D7): the text of a reminder sent by hand, in the patient's language, in the clinic's own voice:
 * clinic name, first name only, date and time at the site, the site's phone. Never a doctor, department, reason or
 * anything medical. Built at the moment of sending and never stored. Needs the "messages" texts in both languages.
 */
export function messageText(item: MessageToSend, clinicName: string, sitePhone: string | null, timeZone: string): string {
  const lang: Locale = item.language;
  const intl = lang === "fr" ? "fr-FR" : "en-GB";
  const when = new Date(item.targetAt);
  const date = new Intl.DateTimeFormat(intl, { weekday: "long", day: "numeric", month: "long", timeZone }).format(when);
  const time = new Intl.DateTimeFormat(intl, { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(when);
  const call = sitePhone
    ? translate(lang, "msgText.callPhone", { phone: formatPhone(sitePhone) })
    : translate(lang, "msgText.callClinic");
  return translate(lang, `msgText.${item.type}`, { clinic: clinicName, name: item.patient.firstName, date, time, call });
}

/** The wa.me link that opens WhatsApp with the text written; the number without "+" or spaces. */
export function whatsAppLink(phone: string, text: string): string {
  return `https://wa.me/${phone.replace(/\D/g, "")}?text=${encodeURIComponent(text)}`;
}
