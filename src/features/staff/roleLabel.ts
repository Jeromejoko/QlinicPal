import { isTranslationKey, type TranslationKey } from "@/lib/i18n";

/** Translation key for a role, e.g. "doctor" -> "role.doctor". Unknown (custom) roles show their key. */
export function roleLabel(t: (key: TranslationKey) => string, roleKey: string): string {
  const key = `role.${roleKey}`;
  return isTranslationKey(key) ? t(key) : roleKey;
}

/** Add-on roles that carry a one-line explanation under their checkbox. */
const HINTED = ["discount_approver", "refund_approver", "lab_payments", "lab_prices", "register_import"] as const;
export const hasHint = (roleKey: string): roleKey is (typeof HINTED)[number] => (HINTED as readonly string[]).includes(roleKey);
