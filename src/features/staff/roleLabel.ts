import { isTranslationKey, type TranslationKey } from "@/lib/i18n";

/** Translation key for a role, e.g. "doctor" -> "role.doctor". Unknown (custom) roles show their key. */
export function roleLabel(t: (key: TranslationKey) => string, roleKey: string): string {
  const key = `role.${roleKey}`;
  return isTranslationKey(key) ? t(key) : roleKey;
}
