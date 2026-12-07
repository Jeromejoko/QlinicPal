import { isTranslationKey, type TranslationKey } from "@/lib/i18n";

/** Stable codes raised by the database commands (docs/feature-specs/01.04-tenant-foundation.md). */
const KNOWN_CODES = [
  "PERMISSION_DENIED",
  "OWNER_ONLY",
  "LAST_OWNER",
  "CANNOT_CHANGE_OWN_ROLES",
  "CANNOT_CHANGE_OWN_STATUS",
  "ROLES_REQUIRED",
  "SLUG_TAKEN",
  // Before NOT_FOUND, which it contains.
  "FILE_NOT_FOUND",
  "NOT_FOUND",
  "ALREADY_INVITED",
  "ALREADY_A_MEMBER",
  "INVITATION_PENDING",
  "NO_PENDING_INVITATION",
  "EMAIL_NOT_SENT",
  "INVALID_REQUEST",
  "CONFLICT",
  // Before CODE_TAKEN, which it contains.
  "SERVICE_CODE_TAKEN",
  "CODE_TAKEN",
  "INVALID_FACILITY_CODE",
  "INVALID_TIMEZONE",
  "INVALID_PHONE",
  "INVALID_EMAIL",
  "INVALID_ADDRESS",
  "INVALID_NAME",
  "INVALID_LOGO",
  "INVALID_CURRENCY",
  "INVALID_LOCALE",
  "NAME_TAKEN",
  "IDENTIFIER_TAKEN",
  "INVALID_IDENTIFIER_TYPE",
  "INVALID_IDENTIFIER",
  "INVALID_SEX",
  "INVALID_DATE_OF_BIRTH",
  "DATE_OF_BIRTH_REQUIRED",
  "DOB_OR_AGE",
  "UNKNOWN_SPECIALTY",
  "PATIENT_MERGED",
  "INVALID_RELATIONSHIP",
  "INVALID_INSURER",
  "INVALID_POLICY_NUMBER",
  "INVALID_COVERAGE",
  "ALREADY_CHECKED_IN",
  "INVALID_VISIT_TYPE",
  "UNKNOWN_DEPARTMENT",
  "UNKNOWN_CLINICIAN",
  "INVALID_TRANSITION",
  "VISIT_NOT_ACTIVE",
  "INVALID_CATEGORY",
  "INVALID_TITLE",
  "INVALID_FILE",
  "ALREADY_EXISTS",
  "SAME_PATIENT",
  "REASON_REQUIRED",
  "PATIENT_IN_VISIT",
  "INVALID_SERVICE_CATEGORY",
  "INVALID_CODE",
  "INVALID_AMOUNT",
  "SERVICE_ARCHIVED",
  "CURRENCY_LOCKED",
  "VISIT_CANCELLED",
  "INVOICE_NOT_DRAFT",
  "INVALID_QUANTITY",
  "TOO_MANY_LINES",
  "INVOICE_EMPTY",
  "INVOICE_NOT_PAYABLE",
  "INVALID_PAYMENT",
  "PROVIDER_REQUIRED",
  "REFERENCE_REQUIRED",
  "INVALID_REFERENCE",
  "AMOUNT_TOO_HIGH",
  "PAYMENT_REQUIRED",
  "ADJUSTMENT_PENDING",
  "ADJUSTMENT_DECIDED",
  "ADJUSTMENT_STALE",
  "DISCOUNT_TOO_HIGH",
  "DISCOUNT_NEEDS_APPROVAL",
  "INVALID_REASON",
  "INVOICE_NOT_VOIDABLE",
  "INVOICE_HAS_PAYMENTS",
  "NOTHING_TO_REFUND",
  "REFUND_TOO_HIGH",
  "RECEIPT_REVERSED",
  "RECEIPT_REFUNDED",
  "SELF_APPROVAL",
  "INVALID_PERCENT",
  "INVALID_SCHEDULE",
  "INVALID_SLOT_LENGTH",
  "SCHEDULE_OVERLAP",
  "OUTSIDE_SCHEDULE",
  "CLINICIAN_OFF",
  "SLOT_TAKEN",
  "PATIENT_BUSY",
  "IN_THE_PAST",
  "TOO_FAR_AHEAD",
  "NOT_TODAY",
  "APPOINTMENT_CLOSED",
  "NOTHING_TO_CHANGE",
  "TOO_EARLY",
  "NOTE_TOO_LONG",
  "OUTCOME_REQUIRED",
  "INVALID_OUTCOME",
  "INVALID_FOLLOW_UP_DATE",
  "NOT_LEFT_OPEN",
  "REOPEN_TOO_LATE",
  "FOLLOW_UP_CLOSED",
  // Before INVALID_DATE, which it contains.
  "INVALID_DATES",
  // After INVALID_DATE_OF_BIRTH, which contains it (TD-018).
  "INVALID_DATE",
] as const;

/** Turn any error (Supabase, network, our command codes) into a translation key the UI can show. */
export function errorMessageKey(error: unknown): TranslationKey {
  const message =
    typeof error === "object" && error !== null && "message" in error
      ? String((error as { message: unknown }).message)
      : String(error);
  for (const code of KNOWN_CODES) {
    const key = `error.${code}`;
    if (message.includes(code) && isTranslationKey(key)) return key;
  }
  if (/invalid login credentials/i.test(message)) return "auth.invalidCredentials";
  if (/email not confirmed/i.test(message)) return "auth.emailNotConfirmed";
  if (/different from the old password/i.test(message)) return "auth.samePassword";
  if (/password should be at least|weak password/i.test(message)) return "auth.passwordTooShort";
  if (/only request this after|rate limit|too many requests/i.test(message)) return "auth.tooManyRequests";
  return "common.error";
}
