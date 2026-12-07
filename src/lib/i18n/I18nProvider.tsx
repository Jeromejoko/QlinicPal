import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { I18nContext } from "./context";
import { initialLocale, isLocaleLoaded, loadLocale, LOCALE_STORAGE_KEY as STORAGE_KEY, translate, type Locale,
  type TranslationKey } from "./index";

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(initialLocale);
  const [ready, setReady] = useState(() => isLocaleLoaded(locale));
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (ready) return;
    let live = true;
    loadLocale(locale).then(() => live && setReady(true), () => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [locale, ready]);

  // The new language is downloaded first, so the screen never shows keys while switching.
  const switchTo = useCallback((next: Locale) => {
    void loadLocale(next).then(() => {
      setLocaleState(next);
      document.documentElement.lang = next;
    }, () => undefined);
  }, []);

  const setLocale = useCallback((next: Locale) => {
    localStorage.setItem(STORAGE_KEY, next);
    switchTo(next);
  }, [switchTo]);

  const adoptDefault = useCallback((next: Locale) => {
    if (localStorage.getItem(STORAGE_KEY)) return;
    switchTo(next);
  }, [switchTo]);

  const value = useMemo(
    () => ({
      locale,
      setLocale,
      adoptDefault,
      t: (key: TranslationKey, params?: Record<string, string | number>) => translate(locale, key, params),
    }),
    [locale, setLocale, adoptDefault],
  );

  // Nothing to say yet in either language: a blank, busy page for the fraction of a second the language takes.
  // If it cannot be fetched (connection lost on the very first visit), say so in both languages.
  if (failed) {
    return (
      <p role="alert" className="p-6 text-center text-muted">
        Connexion impossible. Vérifiez la connexion puis rechargez la page. / Cannot connect. Check the connection, then reload.
      </p>
    );
  }
  if (!ready) return <div role="status" aria-busy="true" className="min-h-screen" />;
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}
