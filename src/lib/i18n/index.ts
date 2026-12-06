import { en, type TranslationKey } from "./en";
import { fr } from "./fr";

export type Locale = "en" | "fr";
export type { TranslationKey };

const dictionaries: Record<Locale, Record<TranslationKey, string>> = { en, fr };

/**
 * Every user-facing string goes through a translation key; French must exist for every key.
 * `{name}` placeholders are replaced from `params`.
 */
export function translate(
  locale: Locale,
  key: TranslationKey,
  params?: Record<string, string | number>,
): string {
  const text = dictionaries[locale][key];
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in params ? String(params[name]) : match,
  );
}

export function isTranslationKey(value: string): value is TranslationKey {
  return value in en;
}
