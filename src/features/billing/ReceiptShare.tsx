import { useState, type MouseEvent } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/Field";
import { buttonClass } from "@/components/ui/styles";
import { whatsAppLink } from "@/features/messages/text";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { formatPhone, normalizePhone } from "@/lib/phone";
import { newIdempotencyKey } from "@/lib/supabase";
import { recordReceiptShared, type Receipt } from "./billing-api";
import { receiptPhone, receiptText } from "./receipt-text";

/**
 * 04.12: send a receipt on WhatsApp by hand. Opens WhatsApp on the clinic's own phone or computer (wa.me) with a short
 * text already written; the cashier presses Send there. Each opening is recorded in the audit log, without the number.
 */
export function ReceiptShare({ organizationId, receipt, onClose }: { organizationId: string; receipt: Receipt; onClose: () => void }) {
  const { t, locale } = useI18n();
  const lang = receipt.contact.language ?? locale;
  const textReady = useI18nArea("messages", [lang]);
  const onFile = receiptPhone(receipt);
  const [number, setNumber] = useState(formatPhone(onFile));
  const [invalid, setInvalid] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);

  if (!textReady) return <p className="text-muted print:hidden">{t("common.loading")}</p>;

  const phone = normalizePhone(number);
  const text = receiptText(receipt, lang);
  const send = (event: MouseEvent) => {
    if (!phone) { event.preventDefault(); setInvalid(true); return; }
    setError(null);
    // Not awaited: WhatsApp must open in the same click, or the browser blocks it (rule 6).
    recordReceiptShared(organizationId, receipt.id, phone === onFile, newIdempotencyKey())
      .catch((caught: unknown) => setError(errorMessageKey(caught)));
  };

  return (
    <section className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4 print:hidden" aria-labelledby="receipt-share"
      data-testid="receipt-share">
      <h2 id="receipt-share" className="text-base font-semibold">{t("receiptShare.title")}</h2>
      {error && <Alert>{t(error)}</Alert>}
      <TextField label={t("receiptShare.number")} hint={t("receiptShare.hint")} type="tel" autoComplete="off" value={number}
        error={invalid && !phone ? t("receiptShare.invalid") : undefined}
        onChange={(e) => { setNumber(e.target.value); setInvalid(false); }} />
      <div className="flex flex-col gap-1">
        <p className="text-sm font-semibold">{t("receiptShare.preview")}</p>
        <p className="rounded-lg bg-canvas p-3 text-[15px]" data-testid="receipt-share-text">{text}</p>
        <p className="text-sm text-muted">{t("receiptShare.privacy")}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <a href={phone ? whatsAppLink(phone, text) : "#"} target="_blank" rel="noopener noreferrer" className={buttonClass()}
          onClick={send}>
          {t("receiptShare.open")}
        </a>
        <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
      </div>
    </section>
  );
}
