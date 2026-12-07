import { useClinic } from "@/lib/clinic-context";
import { useI18n } from "@/lib/i18n/context";
import { format, money, type CurrencyCode } from "@/lib/money";
import type { BillingState, InvoiceStatus } from "./billing-api";

export const STATE_TONE: Record<BillingState, "success" | "neutral" | "danger" | "brand"> = {
  not_billed: "neutral", draft: "neutral", to_pay: "danger", partly_paid: "brand", paid: "success",
};

/** Formats whole minor units in the clinic's currency, in the screen's language: "5 000 FCFA". */
export function useMoney() {
  const { locale } = useI18n();
  const { clinic } = useClinic();
  return (amountMinor: number, currency?: CurrencyCode | null) =>
    format(money(amountMinor, currency ?? clinic?.defaultCurrency ?? "XAF"), locale === "fr" ? "fr-CM" : "en-CM");
}

export const INVOICE_TONE: Record<InvoiceStatus, "success" | "neutral" | "danger" | "brand"> = {
  draft: "neutral", issued: "danger", partially_paid: "brand", paid: "success",
};
