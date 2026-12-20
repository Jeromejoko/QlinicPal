import { EMPTY_DRAFT, IMPORT_SEXES, KEY_DIAGNOSES, type ImportDraft, type ImportField,
  type KeyDiagnosis } from "@/features/patients/register-import";
import { useI18n } from "@/lib/i18n/context";
import { isTranslationKey, type TranslationKey } from "@/lib/i18n";
import type { Batch, BatchRow, RowState } from "./api";

/** 02.12 phase 2: helpers shared by the import screens (kept apart from components for fast refresh). */

export function useDateTime(timeZone: string | undefined) {
  const { locale } = useI18n();
  return (iso: string) => new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB",
    { dateStyle: "medium", timeStyle: "short", timeZone: timeZone ?? "UTC" }).format(new Date(iso));
}

export function batchStatus(b: Batch): { key: TranslationKey; tone: "success" | "neutral" | "warning" | "brand" } {
  if (b.undone_at) return { key: "impb.status.undone", tone: "neutral" };
  if (b.first_imported_at) return { key: "impb.status.imported", tone: "success" };
  if (b.counts.to_review > 0) return { key: "impb.status.toReview", tone: "warning" };
  return { key: "impb.status.open", tone: "brand" };
}

export const STATE_TONE: Record<RowState, "success" | "neutral" | "warning" | "danger" | "brand"> = {
  ready: "brand", imported: "success", duplicate: "warning", error: "danger", skipped: "neutral", rejected: "neutral",
};

/** The message for a line's problem: the phase-1 message for the check, or a general one. */
export function rowCodeKey(code: string | null): TranslationKey {
  const key = `imp.code.${code}`;
  return code && isTranslationKey(key) ? key : "impb.code.other";
}

export const personName = (row: BatchRow) =>
  [row.record?.family_name, row.record?.given_names].filter((v) => typeof v === "string" && v).join(" ") || "—";

const pad = (n: string) => n.padStart(2, "0");
const dmy = (iso: string) => { const [y, m, d] = iso.split("-"); return `${pad(d ?? "")}/${pad(m ?? "")}/${y}`; };

/** A row as the phase-1 form fields. */
export function draftFromRecord(r: Record<string, unknown> | undefined): ImportDraft {
  const s = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
  const visit = typeof r?.first_visit_on === "string" && /^\d{4}-\d{2}-\d{2}$/.test(r.first_visit_on) ? r.first_visit_on : null;
  const born = typeof r?.date_of_birth === "string" && /^\d{4}-\d{2}-\d{2}$/.test(r.date_of_birth) ? dmy(r.date_of_birth)
    : s(r?.estimated_age_years ?? r?.date_of_birth);
  const sex = (IMPORT_SEXES as readonly string[]).includes(s(r?.sex)) ? s(r?.sex) as ImportDraft["sex"] : "";
  return {
    ...EMPTY_DRAFT, familyName: s(r?.family_name), givenNames: s(r?.given_names), sex, born, phone: s(r?.phone),
    number: s(r?.legacy_register_number), book: s(r?.register_book), page: s(r?.register_page),
    firstVisit: visit ? (r?.first_visit_approximate ? `${visit.slice(5, 7)}/${visit.slice(0, 4)}` : dmy(visit)) : s(r?.first_visit_on),
    firstVisitApproximate: !!r?.first_visit_approximate, history: s(r?.history_summary),
    diagnoses: Array.isArray(r?.key_diagnoses) ? (r.key_diagnoses as unknown[]).filter((d): d is KeyDiagnosis =>
      (KEY_DIAGNOSES as readonly string[]).includes(d as string)) : [],
    conditions: Array.isArray(r?.other_conditions) ? (r.other_conditions as unknown[]).map(s).filter(Boolean).join("\n") : "",
  };
}

/** The record fields behind each form field, to say which ones the reader was unsure of. */
const FIELD_KEYS: Record<ImportField | "diagnoses", string[]> = {
  familyName: ["family_name"], givenNames: ["given_names"], sex: ["sex"], born: ["date_of_birth", "estimated_age_years"],
  phone: ["phone"], number: ["legacy_register_number"], book: ["register_book"], page: ["register_page"],
  firstVisit: ["first_visit_on"], history: ["history_summary"], diagnoses: ["key_diagnoses"], conditions: ["other_conditions"],
};

/** Fields to check: those the reader could not read, or read with less confidence than the clinic's threshold. */
export function flaggedFields(row: Pick<BatchRow, "source" | "confidence" | "illegible" | "record">, threshold: number) {
  const out: Partial<Record<ImportField | "diagnoses", { illegible: boolean; confidence: number | null }>> = {};
  if (row.source !== "ai") return out;
  for (const [field, keys] of Object.entries(FIELD_KEYS) as [ImportField | "diagnoses", string[]][]) {
    const illegible = keys.some((k) => row.illegible?.includes(k));
    const present = keys.filter((k) => row.record?.[k] !== undefined && row.record?.[k] !== null);
    const values = present.map((k) => row.confidence?.[k]).filter((c): c is number => typeof c === "number");
    const confidence = values.length > 0 ? Math.min(...values) : null;
    // Book and page are filled from the page's own label when the reader gave none: only flagged if it read them unsure.
    const fromPage = (field === "book" || field === "page") && confidence === null;
    if (illegible || (present.length > 0 && !fromPage && (confidence === null || confidence < threshold))) out[field] = { illegible, confidence };
  }
  return out;
}

