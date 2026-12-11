import { createContext, useContext, useEffect, useState } from "react";
import { isAreaLoaded, loadArea, type Area, type Locale, type TranslationKey } from "./index";

export interface I18nValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  /** Use this language unless the person has chosen one themselves. */
  adoptDefault: (locale: Locale) => void;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
}

export const I18nContext = createContext<I18nValue | null>(null);

export function useI18n(): I18nValue {
  const value = useContext(I18nContext);
  if (!value) throw new Error("useI18n must be used inside I18nProvider");
  return value;
}

/**
 * Makes sure an area's texts (TD-201) are downloaded in the current language, and in `also` (e.g. both languages, for
 * a patient message written in the patient's language). Returns false until they are: show nothing meanwhile.
 */
export function useI18nArea(area: Area, also: readonly Locale[] = []): boolean {
  const { locale } = useI18n();
  const [, setTick] = useState(0);
  const wanted = [...new Set([locale, ...also])];
  const ready = wanted.every((l) => isAreaLoaded(area, l));
  const key = wanted.join(",");
  useEffect(() => {
    if (ready) return;
    let live = true;
    Promise.all(key.split(",").map((l) => loadArea(area, l as Locale)))
      .then(() => { if (live) setTick((n) => n + 1); }, () => undefined);
    return () => { live = false; };
  }, [area, key, ready]);
  return ready;
}
