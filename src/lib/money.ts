/**
 * Money is always an integer number of minor units plus an ISO 4217 currency code.
 * Never use floating point for money (docs/02-Software-Architecture.md §5).
 * XAF has zero decimal places, so 1 500 XAF is { amountMinor: 1500, currency: "XAF" }.
 */

export const CURRENCY_EXPONENTS = {
  XAF: 0,
  XOF: 0,
  NGN: 2,
  GHS: 2,
  KES: 2,
  USD: 2,
  EUR: 2,
} as const;

export type CurrencyCode = keyof typeof CURRENCY_EXPONENTS;

export interface Money {
  readonly amountMinor: number;
  readonly currency: CurrencyCode;
}

export class MoneyError extends Error {}

function assertSafeInteger(value: number): void {
  if (!Number.isSafeInteger(value)) {
    throw new MoneyError(`Amount must be a safe integer of minor units, got ${value}`);
  }
}

export function money(amountMinor: number, currency: CurrencyCode): Money {
  assertSafeInteger(amountMinor);
  return { amountMinor, currency };
}

function assertSameCurrency(a: Money, b: Money): void {
  if (a.currency !== b.currency) {
    throw new MoneyError(`Currency mismatch: ${a.currency} vs ${b.currency}`);
  }
}

export function add(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return money(a.amountMinor + b.amountMinor, a.currency);
}

export function subtract(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return money(a.amountMinor - b.amountMinor, a.currency);
}

export function sum(items: readonly Money[], currency: CurrencyCode): Money {
  return items.reduce((total, item) => add(total, item), money(0, currency));
}

/**
 * Parse a user-typed amount in major units ("1500", "1 500", "12.50") without floats.
 * Rejects more decimal places than the currency allows.
 */
export function parseMajor(input: string, currency: CurrencyCode): Money {
  const exponent = CURRENCY_EXPONENTS[currency];
  const cleaned = input.replace(/\s/g, "").replace(",", ".");
  const match = /^(-)?(\d+)(?:\.(\d+))?$/.exec(cleaned);
  if (!match) throw new MoneyError(`Not a valid amount: "${input}"`);
  const [, sign, whole = "0", fraction = ""] = match;
  if (fraction.length > exponent) {
    throw new MoneyError(`${currency} allows at most ${exponent} decimal places`);
  }
  const minor = Number(whole + fraction.padEnd(exponent, "0"));
  return money(sign ? -minor : minor, currency);
}

export function format(value: Money, locale: string): string {
  const exponent = CURRENCY_EXPONENTS[value.currency];
  const formatter = new Intl.NumberFormat(locale, {
    style: "currency",
    currency: value.currency,
    minimumFractionDigits: exponent,
    maximumFractionDigits: exponent,
  });
  // Division is only for display; stored and computed values stay integers.
  return formatter.format(value.amountMinor / 10 ** exponent);
}
