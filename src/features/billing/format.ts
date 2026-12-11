import { useClinic } from "@/lib/clinic-context";
import { useI18n } from "@/lib/i18n/context";
import { format, money, type CurrencyCode } from "@/lib/money";
import type { Adjustment, BillingState, CounterSaleState, Invoice, InvoiceStatus } from "./billing-api";

export const STATE_TONE: Record<BillingState, "success" | "neutral" | "danger" | "brand"> = {
  not_billed: "neutral", draft: "neutral", to_pay: "danger", partly_paid: "brand", paid: "success",
};

/** 11.01 part 2: where a counter sale stands. */
export const COUNTER_TONE: Record<CounterSaleState, "success" | "neutral" | "danger" | "brand"> = {
  to_pay: "danger", paid: "brand", handed_over: "success", cancelled: "neutral", refunded: "neutral",
};

/** Formats whole minor units in the clinic's currency, in the screen's language: "5 000 FCFA". */
export function useMoney() {
  const { locale } = useI18n();
  const { clinic } = useClinic();
  return (amountMinor: number, currency?: CurrencyCode | null) =>
    format(money(amountMinor, currency ?? clinic?.defaultCurrency ?? "XAF"), locale === "fr" ? "fr-CM" : "en-CM");
}

export const INVOICE_TONE: Record<InvoiceStatus, "success" | "neutral" | "danger" | "brand"> = {
  draft: "neutral", issued: "danger", partially_paid: "brand", paid: "success", void: "neutral",
};

/** One line describing a request, e.g. "Refund of 2 000 FCFA (Orange Money)". */
export function describe(t: ReturnType<typeof useI18n>["t"], money: ReturnType<typeof useMoney>, a: Adjustment,
  invoice: { currency: Invoice["currency"] }) {
  const amount = a.amountMinor === null ? "" : money(a.amountMinor, invoice.currency);
  if (a.kind === "discount") return t("adjust.kind.discount", { amount });
  if (a.kind === "void") return t("adjust.kind.void");
  if (a.kind === "refund") {
    return t("adjust.kind.refund", { amount, method: t(`paymentMethod.${a.method ?? "cash"}`) });
  }
  return t("adjust.kind.reversal", { number: a.receiptNumber ?? "" });
}
