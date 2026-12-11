import { useEffect, useState } from "react";
import { useClinic } from "@/lib/clinic-context";
import type { TranslationKey } from "@/lib/i18n";
import { formatPhone, normalizePhone } from "@/lib/phone";
import {
  getMessageSender, isWhatsAppNumber,
  type ConsentAnswer, type ConsentChoice, type MessageConsent, type MessageLanguage, type MessageSender,
} from "./messages-api";

/** What the form holds while it is being filled in. answer "" = not asked (registration only). */
export interface ConsentDraft {
  answer: ConsentAnswer | "";
  whatsapp: boolean;
  phone: string;
  language: MessageLanguage | "";
}

export const emptyDraft = (language: MessageLanguage | ""): ConsentDraft => ({ answer: "", whatsapp: true, phone: "", language });

export function draftFrom(consent: MessageConsent, fallbackPhone: string | null, fallbackLanguage: MessageLanguage): ConsentDraft {
  const phone = consent.whatsappPhone ?? (isWhatsAppNumber(fallbackPhone) ? fallbackPhone : null);
  return {
    answer: consent.consent ?? "",
    whatsapp: consent.channel !== "none",
    phone: phone ? formatPhone(phone) : "",
    language: consent.language ?? fallbackLanguage,
  };
}

/** Checks the draft. Returns what to save (null when not asked), or the error to show under the number. */
export function readDraft(draft: ConsentDraft): { choice: ConsentChoice | null; error: TranslationKey | null } {
  if (draft.answer === "") return { choice: null, error: null };
  if (draft.answer === "no") return { choice: { consent: "no", channel: null, whatsappPhone: null, language: null }, error: null };
  if (!draft.language) return { choice: null, error: "error.INVALID_LOCALE" };
  if (!draft.whatsapp) return { choice: { consent: "yes", channel: "none", whatsappPhone: null, language: draft.language }, error: null };
  const phone = normalizePhone(draft.phone);
  if (!isWhatsAppNumber(phone)) return { choice: null, error: "msg.invalidWhatsApp" };
  return { choice: { consent: "yes", channel: "whatsapp", whatsappPhone: phone, language: draft.language }, error: null };
}

/** The clinic's sender, for the consent text. Until it loads, the text names QlinicPal (the default sender). */
export function useMessageSender(): MessageSender | null {
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const [sender, setSender] = useState<MessageSender | null>(null);
  useEffect(() => {
    if (!organizationId) return;
    getMessageSender(organizationId).then(setSender, () => setSender(null));
  }, [organizationId]);
  return sender;
}

