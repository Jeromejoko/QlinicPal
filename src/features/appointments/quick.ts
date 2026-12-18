import { normalizePhone } from "@/lib/phone";

/** A search text that is a phone number rather than a name (6 digits or more, and only phone characters). */
export const looksLikePhone = (q: string) => /^[\d\s+().-]+$/.test(q) && q.replace(/\D/g, "").length >= 6;
/**
 * The quick form's "Age or date of birth" (new-patient-search.md rule 1): "34" is an age, "1985" a year of birth (both
 * estimated), "12/05/1985" the date of birth. Null when empty; "invalid" otherwise.
 */
export function readBorn(text: string, today = new Date()): { years: number | null; dateOfBirth: string | null } | null | "invalid" {
  const v = text.trim();
  if (!v) return null;
  const year = today.getUTCFullYear();
  if (/^\d{1,3}$/.test(v)) return Number(v) <= 130 ? { years: Number(v), dateOfBirth: null } : "invalid";
  if (/^\d{4}$/.test(v)) {
    const y = Number(v);
    return y >= year - 130 && y <= year ? { years: year - y, dateOfBirth: null } : "invalid";
  }
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(v);
  if (!m) return "invalid";
  const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCDate() !== d || date.getUTCMonth() !== mo - 1 || date > today || y < year - 130) return "invalid";
  return { years: null, dateOfBirth: date.toISOString().slice(0, 10) };
}

/** What the quick form's live check looks for: the phone once valid, the name once it has two words; "" for nothing yet. */
export function matchKey(name: string, phone: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const normalized = normalizePhone(phone);
  if (!normalized && words.length < 2) return "";
  return `${normalized ?? ""}|${words.length >= 2 ? words.join(" ").toLowerCase() : ""}`;
}
