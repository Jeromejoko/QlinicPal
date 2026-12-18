import { translate, type Locale } from "@/lib/i18n";
import { format, money } from "@/lib/money";
import type { Receipt } from "./billing-api";

/**
 * 04.12 (receipt on WhatsApp): the short text of a receipt, in the patient's language. Clinic, receipt number, date and
 * time at the site, amount received and balance only: never a service, test or medicine (rule 1). Built when sending and
 * never stored. Needs the "messages" texts in that language.
 */
export function receiptText(receipt: Receipt, lang: Locale): string {
  const intl = lang === "fr" ? "fr-CM" : "en-CM";
  const date = new Intl.DateTimeFormat(lang === "fr" ? "fr-FR" : "en-GB",
    { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
      timeZone: receipt.site.timezone }).format(new Date(receipt.receivedAt));
  const due = receipt.invoices.reduce((sum, i) => sum + i.dueMinor, 0);
  const amount = (minor: number) => format(money(minor, receipt.currency), intl);
  // A waived visit: "Waived", never the reason (it may say why the patient cannot pay).
  if (receipt.waiver) {
    return translate(lang, "msgText.receiptWaived", { clinic: receipt.clinic.name, number: receipt.receiptNumber, date });
  }
  const balance = due > 0
    ? translate(lang, "msgText.receiptBalance", { amount: amount(due) })
    : translate(lang, "msgText.receiptPaid");
  return translate(lang, "msgText.receipt",
    { clinic: receipt.clinic.name, number: receipt.receiptNumber, date, amount: amount(receipt.totalMinor), balance });
}

/** The number to fill in (rule 3): the agreed WhatsApp number, else the main phone (or the buyer's), else empty. */
export function receiptPhone(receipt: Receipt): string {
  return receipt.contact.whatsappPhone ?? receipt.contact.phone ?? "";
}
