import { createContext, useCallback, useContext, useEffect, useState } from "react";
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

export type AreaStatus = "loading" | "ready" | "failed";

/**
 * Makes sure areas' texts (TD-201) are downloaded in the current language, and in `also`. "failed" when a download
 * failed (connection lost): `retry` asks again. Several areas are waited for together.
 */
export function useI18nAreaStatus(areas: Area | readonly Area[], also: readonly Locale[] = []):
  { status: AreaStatus; retry: () => void } {
  const { locale } = useI18n();
  const [, setTick] = useState(0);
  const [failedFor, setFailedFor] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const list = typeof areas === "string" ? [areas] : areas;
  const wanted = [...new Set([locale, ...also])];
  const ready = list.every((area) => wanted.every((l) => isAreaLoaded(area, l)));
  const key = `${list.join(",")}|${wanted.join(",")}`;
  useEffect(() => {
    if (ready) return;
    let live = true;
    const [names, locales] = key.split("|") as [string, string];
    Promise.all(names.split(",").flatMap((area) => locales.split(",").map((l) => loadArea(area as Area, l as Locale))))
      .then(() => { if (live) setTick((n) => n + 1); }, () => { if (live) setFailedFor(`${key}#${attempt}`); });
    return () => { live = false; };
  }, [key, ready, attempt]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  if (ready) return { status: "ready", retry };
  return { status: failedFor === `${key}#${attempt}` ? "failed" : "loading", retry };
}

/**
 * Makes sure an area's texts (TD-201) are downloaded in the current language, and in `also` (e.g. both languages, for
 * a patient message written in the patient's language). Returns false until they are: show nothing meanwhile.
 */
export function useI18nArea(area: Area, also: readonly Locale[] = []): boolean {
  return useI18nAreaStatus(area, also).status === "ready";
}
