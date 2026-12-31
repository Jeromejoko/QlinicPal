import type { TranslationKey as MainKey } from "./en";
import type { BillingKey } from "./billing.en";
import type { Dhis2Key } from "./dhis2.en";
import type { FhirKey } from "./fhir.en";
import type { FinanceKey } from "./finance.en";
import type { ErrorsKey } from "./errors.en";
import type { HomeKey } from "./home.en";
import type { ImportsKey } from "./imports.en";
import type { MessagesKey } from "./messages.en";
import type { OpsKey } from "./ops.en";
import type { QueueKey } from "./queue.en";
import type { StockKey } from "./stock.en";

export type Locale = "en" | "fr";
/** Keys of the main language file and of the area files (downloaded with their screens). */
export type TranslationKey = MainKey | MessagesKey | BillingKey | OpsKey | QueueKey | StockKey | ImportsKey | FhirKey | Dhis2Key | FinanceKey | ErrorsKey | HomeKey;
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
 * Areas: "messages" (11.03), "billing" (backlog 14 Dec 2026, Phase 2), "ops" (backlog tasks 14-23) and "queue"
 * (03.08 queue fixes: its error messages, waivers, receipts, pharmacy pay first), "stock" (the Stock and Pharmacy
 * screens), "imports" (02.12 phase 2: Settings → Import patients), "fhir" (11.13: the FHIR export and API setting) and
 * "dhis2" (11.12: government reporting forms and monthly reports) and "finance" (TD-299: expenses, expense categories,
 * suppliers and finance reports) and "errors" (TD-201: the texts of the error codes, downloaded in the background as soon as
 * the language is ready, see I18nProvider) and "home" (09.15).
 */
export type Area = "messages" | "billing" | "ops" | "queue" | "stock" | "imports" | "fhir" | "dhis2" | "finance" | "errors" | "home";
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
  queue: {
    en: () => import("./queue.en").then((m) => m.queueEn),
    fr: () => import("./queue.fr").then((m) => m.queueFr),
  },
  stock: {
    en: () => import("./stock.en").then((m) => m.stockEn),
    fr: () => import("./stock.fr").then((m) => m.stockFr),
  },
  imports: {
    en: () => import("./imports.en").then((m) => m.importsEn),
    fr: () => import("./imports.fr").then((m) => m.importsFr),
  },
  fhir: {
    en: () => import("./fhir.en").then((m) => m.fhirEn),
    fr: () => import("./fhir.fr").then((m) => m.fhirFr),
  },
  dhis2: {
    en: () => import("./dhis2.en").then((m) => m.dhis2En),
    fr: () => import("./dhis2.fr").then((m) => m.dhis2Fr),
  },
  finance: {
    en: () => import("./finance.en").then((m) => m.financeEn),
    fr: () => import("./finance.fr").then((m) => m.financeFr),
  },
  home: {
    en: () => import("./home.en").then((m) => m.homeEn),
    fr: () => import("./home.fr").then((m) => m.homeFr),
  },
  errors: {
    en: () => import("./errors.en").then((m) => m.errorsEn),
    fr: () => import("./errors.fr").then((m) => m.errorsFr),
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
 * TD-201: an error code's text (`error.*`) whose file has not arrived yet (or is in an area not downloaded) shows the
 * generic error message instead of the key.
 */
export function translate(
  locale: Locale,
  key: TranslationKey,
  params?: Record<string, string | number>,
): string {
  const main = (loaded[locale] ?? loaded.fr ?? loaded.en) as Record<string, string> | undefined;
  const text = main?.[key] ?? areaTexts[locale]?.[key] ?? areaTexts.fr?.[key] ?? areaTexts.en?.[key]
    ?? (key.startsWith("error.") ? main?.["common.error"] : undefined) ?? key;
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
