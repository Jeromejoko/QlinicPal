/**
 * Phone numbers are stored in international format (+237699000001), as docs/03 §5.1 requires.
 * People type them in many ways: "699 00 00 01", "00237 6 99...", "+237-699...". A local number gets
 * the clinic's country code. Returns null if it cannot be a phone number.
 */
import { getClinicCountry, setClinicCountry } from "./clinic-country";

const COUNTRY_CALLING_CODES: Record<string, string> = { CM: "237", NG: "234", GA: "241", CG: "242", CD: "243", TD: "235", CF: "236", GQ: "240", CI: "225", SN: "221", GH: "233", KE: "254" };

/** The signed-in clinic's country (TD-241), read when the clinic loads, so every phone field reads local numbers the same way. */
export function setClinicPhoneCountry(countryCode: string | null | undefined) {
  setClinicCountry(countryCode);
}

/** `countryCode` defaults to the signed-in clinic's country; an unknown country is read as Cameroon. */
export function normalizePhone(input: string, countryCode = getClinicCountry()): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (/[^\d\s+().-]/.test(trimmed)) return null;
  let digits = trimmed.replace(/[^\d+]/g, "");
  if (digits.startsWith("00")) digits = `+${digits.slice(2)}`;
  if (!digits.startsWith("+")) {
    const calling = COUNTRY_CALLING_CODES[countryCode] ?? "237";
    digits = `+${calling}${digits.replace(/^0+/, "")}`;
  }
  return /^\+[1-9]\d{7,14}$/.test(digits) ? digits : null;
}

/** "+237699000001" -> "+237 699 00 00 01" (Cameroon); other numbers are grouped simply. */
export function formatPhone(phone: string | null | undefined): string {
  if (!phone) return "";
  const cm = /^\+237(\d)(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(phone);
  if (cm) return `+237 ${cm[1]}${cm[2]} ${cm[3]} ${cm[4]} ${cm[5]}`;
  return phone.replace(/^(\+\d{3})(\d+)$/, "$1 $2");
}
