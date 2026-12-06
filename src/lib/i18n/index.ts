import { en, type TranslationKey } from "./en";
import { fr } from "./fr";

export type Locale = "en" | "fr";
export type { TranslationKey };

const dictionaries: Record<Locale, Record<TranslationKey, string>> = { en, fr };

/** Every user-facing string goes through a translation key; French must exist for every key. */
export function translate(locale: Locale, key: TranslationKey): string {
  return dictionaries[locale][key];
}
