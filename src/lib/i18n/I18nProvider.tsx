import { useCallback, useMemo, useState, type ReactNode } from "react";
import { I18nContext } from "./context";
import { translate, type Locale, type TranslationKey } from "./index";

const STORAGE_KEY = "qlinicpal.locale";

function initialLocale(): Locale {
  const saved = typeof localStorage !== "undefined" ? localStorage.getItem(STORAGE_KEY) : null;
  return saved === "en" || saved === "fr" ? saved : "fr";
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(initialLocale);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    localStorage.setItem(STORAGE_KEY, next);
    document.documentElement.lang = next;
  }, []);

  const adoptDefault = useCallback((next: Locale) => {
    if (localStorage.getItem(STORAGE_KEY)) return;
    setLocaleState(next);
    document.documentElement.lang = next;
  }, []);

  const value = useMemo(
    () => ({
      locale,
      setLocale,
      adoptDefault,
      t: (key: TranslationKey, params?: Record<string, string | number>) => translate(locale, key, params),
    }),
    [locale, setLocale, adoptDefault],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}
