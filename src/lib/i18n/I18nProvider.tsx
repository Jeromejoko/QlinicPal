import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { I18nContext } from "./context";
import { initialLocale, isAreaLoaded, isLocaleLoaded, loadArea, loadLocale, LOCALE_STORAGE_KEY as STORAGE_KEY, translate, type Locale,
  type TranslationKey } from "./index";

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(initialLocale);
  const [ready, setReady] = useState(() => isLocaleLoaded(locale));
  const [failed, setFailed] = useState(false);
  // TD-201: the error texts arrive in the background once the language is ready; screens re-render with them.
  const [errorTexts, setErrorTexts] = useState(0);

  useEffect(() => {
    if (ready) return;
    let live = true;
    loadLocale(locale).then(() => live && setReady(true), () => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [locale, ready]);

  useEffect(() => {
    if (!ready || isAreaLoaded("errors", locale)) return;
    let live = true;
    const fetchTexts = () => loadArea("errors", locale).then(() => { if (live) setErrorTexts((n) => n + 1); },
      // Connection lost: try again when it is back. Until then errors show the generic message.
      () => live && window.addEventListener("online", fetchTexts, { once: true }));
    void fetchTexts();
    return () => {
      live = false;
      window.removeEventListener("online", fetchTexts);
    };
  }, [ready, locale]);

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
    // errorTexts: a new t once the error texts arrive, so messages already on screen take their own wording.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [locale, setLocale, adoptDefault, errorTexts],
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
