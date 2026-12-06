import { parseMajor, type CurrencyCode } from "@/lib/money";

/** A typed amount in the clinic's currency, as whole minor units; null when it is not a valid price. */
export function parseAmount(input: string, currency: CurrencyCode): number | null {
  try {
    const value = parseMajor(input, currency).amountMinor;
    return value >= 0 ? value : null;
  } catch {
    return null;
  }
}
