import type { TranslationKey as MainKey } from "./en";
import type { BillingKey } from "./billing.en";
import type { MessagesKey } from "./messages.en";
import type { OpsKey } from "./ops.en";

export type Locale = "en" | "fr";
/** Keys of the main language file and of the area files (downloaded with their screens). */
export type TranslationKey = MainKey | MessagesKey | BillingKey | OpsKey;
export type Dictionary = Record<MainKey, string>;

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
 * TD-201: texts used by a few screens only live in area files, downloaded the first time such a screen opens.
 * Areas: "messages" (11.03), "billing" (backlog 14 Dec 2026, Phase 2) and "ops" (backlog tasks 14-23).
 */
export type Area = "messages" | "billing" | "ops";
const areaLoaders: Record<Area, Record<Locale, () => Promise<Record<string, string>>>> = {
  messages: {
    en: () => import("./messages.en").then((m) => m.messagesEn),
    fr: () => import("./messages.fr").then((m) => m.messagesFr),
  },
  billing: {
    en: () => import("./billing.en").then((m) => m.billingEn),
    fr: () => import("./billing.fr").then((m) => m.billingFr),
  },
  ops: {
    en: () => import("./ops.en").then((m) => m.opsEn),
    fr: () => import("./ops.fr").then((m) => m.opsFr),
  },
};
const areaTexts: Partial<Record<Locale, Record<string, string>>> = {};
const areaDone = new Set<string>();
const areaPending: Record<string, Promise<void>> = {};

export const isAreaLoaded = (area: Area, locale: Locale): boolean => areaDone.has(`${area}:${locale}`);

/** Downloads an area's texts in one language once; later calls return at once. */
export function loadArea(area: Area, locale: Locale): Promise<void> {
  const id = `${area}:${locale}`;
  if (areaDone.has(id)) return Promise.resolve();
  areaPending[id] ??= areaLoaders[area][locale]().then((texts) => {
    areaTexts[locale] = { ...areaTexts[locale], ...texts };
    areaDone.add(id);
  }, (error: unknown) => {
    delete areaPending[id];
    throw error;
  });
  return areaPending[id];
}

/**
 * Every user-facing string goes through a translation key.
 * `{name}` placeholders are replaced from `params`. Before the language has arrived, the key itself is shown.
 */
export function translate(
  locale: Locale,
  key: TranslationKey,
  params?: Record<string, string | number>,
): string {
  const main = (loaded[locale] ?? loaded.fr ?? loaded.en) as Record<string, string> | undefined;
  const text = main?.[key] ?? areaTexts[locale]?.[key] ?? areaTexts.fr?.[key] ?? areaTexts.en?.[key] ?? key;
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in params ? String(params[name]) : match,
  );
}

export function isTranslationKey(value: string): value is TranslationKey {
  const dictionary = loaded.fr ?? loaded.en;
  return (dictionary !== undefined && Object.hasOwn(dictionary, value))
    || Object.values(areaTexts).some((texts) => Object.hasOwn(texts, value));
}
