import type { TranslationKey } from "./en";

export type Locale = "en" | "fr";
export type { TranslationKey };
export type Dictionary = Record<TranslationKey, string>;

export const LOCALE_STORAGE_KEY = "qlinicpal.locale";

/** The language the person chose before, or French. */
export function initialLocale(): Locale {
  const saved = typeof localStorage !== "undefined" ? localStorage.getItem(LOCALE_STORAGE_KEY) : null;
  return saved === "en" || saved === "fr" ? saved : "fr";
}

/**
 * 10.07: only the language in use is downloaded (each is about 30 kB compressed). The English file is the list of
 * keys for the type checker; French must exist for every key (tests/unit/i18n.test.ts).
 */
const loaders: Record<Locale, () => Promise<Dictionary>> = {
  en: () => import("./en").then((m) => m.en),
  fr: () => import("./fr").then((m) => m.fr),
};
const loaded: Partial<Record<Locale, Dictionary>> = {};
const pending: Partial<Record<Locale, Promise<void>>> = {};

/** Downloads a language once; later calls return at once. */
export function loadLocale(locale: Locale): Promise<void> {
  if (loaded[locale]) return Promise.resolve();
  pending[locale] ??= loaders[locale]().then((dictionary) => {
    loaded[locale] = dictionary;
  }, (error: unknown) => {
    delete pending[locale];
    throw error;
  });
  return pending[locale];
}

export const isLocaleLoaded = (locale: Locale): boolean => Boolean(loaded[locale]);

/**
 * Every user-facing string goes through a translation key.
 * `{name}` placeholders are replaced from `params`. Before the language has arrived, the key itself is shown.
 */
export function translate(
  locale: Locale,
  key: TranslationKey,
  params?: Record<string, string | number>,
): string {
  const text = (loaded[locale] ?? loaded.fr ?? loaded.en)?.[key] ?? key;
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in params ? String(params[name]) : match,
  );
}

export function isTranslationKey(value: string): value is TranslationKey {
  const dictionary = loaded.fr ?? loaded.en;
  return dictionary !== undefined && Object.hasOwn(dictionary, value);
}
