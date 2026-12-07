import { CURRENCY_EXPONENTS, parseMajor, type CurrencyCode } from "@/lib/money";

/** A typed amount in the clinic's currency, as whole minor units; null when it is not a valid price. */
export function parseAmount(input: string, currency: CurrencyCode): number | null {
  try {
    const value = parseMajor(input, currency).amountMinor;
    return value >= 0 ? value : null;
  } catch {
    return null;
  }
}

/** Whole minor units as an amount to type in the major unit: 5000 XAF → "5000", 1250 EUR → "12.50". */
export function amountInput(amountMinor: number, currency: CurrencyCode): string {
  const exponent = CURRENCY_EXPONENTS[currency];
  if (exponent === 0) return String(amountMinor);
  const unit = 10 ** exponent;
  return `${Math.trunc(amountMinor / unit)}.${String(amountMinor % unit).padStart(exponent, "0")}`;
}
