import { useEffect, useMemo, useState, type ReactNode } from "react";
import { I18nContext, useI18n } from "./context";
import { isLocaleLoaded, loadLocale, translate, type Locale } from "./index";

/**
 * UAT-53: a printed document in one language, the patient's own, whatever the language of the screen. The language
 * is downloaded first; if it cannot be, the screen's language is used.
 */
export function DocumentLanguage({ locale, children }: { locale: Locale; children: ReactNode }) {
  const parent = useI18n();
  const [loaded, setLoaded] = useState<Locale | null>(() => (isLocaleLoaded(locale) ? locale : null));
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (loaded === locale) return;
    let live = true;
    loadLocale(locale).then(() => live && setLoaded(locale), () => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [locale, loaded]);
  const value = useMemo(() => ({ ...parent, locale,
    t: (key: Parameters<typeof parent.t>[0], params?: Record<string, string | number>) => translate(locale, key, params) }), [parent, locale]);
  if (failed) return <>{children}</>;
  if (loaded !== locale) return null;
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}
