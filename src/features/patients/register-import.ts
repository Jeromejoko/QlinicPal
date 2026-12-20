import { readBorn } from "@/features/appointments/quick";
import { normalizePhone } from "@/lib/phone";

/**
 * 02.12 register import: the checks every import route shares (docs/feature-specs/02.12-register-import.md, rule 1).
 * The database runs the same checks (private.import_check); this module gives the form its messages before saving.
 */

/** Key diagnoses: the chronic follow-up list without "other" (chronic_enrolments.programme). */
export const KEY_DIAGNOSES = ["hypertension", "diabetes", "sickle_cell", "hiv", "asthma", "epilepsy"] as const;
export type KeyDiagnosis = (typeof KEY_DIAGNOSES)[number];
export const IMPORT_SEXES = ["female", "male", "other"] as const;
export type ImportSex = (typeof IMPORT_SEXES)[number];

export interface ImportDraft {
  familyName: string;
  givenNames: string;
  sex: ImportSex | "";
  /** "34" (age), "1985" (year) or "12/05/1985" (date). */
  born: string;
  phone: string;
  number: string;
  book: string;
  page: string;
  /** "12/06/2015", "06/2015" or "2015"; a month or a year alone is approximate. */
  firstVisit: string;
  firstVisitApproximate: boolean;
  history: string;
  diagnoses: KeyDiagnosis[];
  /** Other conditions from the register (TD-241): one per line or separated by ";". */
  conditions: string;
}

export const EMPTY_DRAFT: ImportDraft = {
  familyName: "", givenNames: "", sex: "", born: "", phone: "", number: "", book: "", page: "", firstVisit: "",
  firstVisitApproximate: false, history: "", diagnoses: [], conditions: "",
};

/** At most this many other conditions, each of 2 to 80 characters (private.import_conditions). */
export const MAX_CONDITIONS = 5;

/** "Goitre; ulcère" or one per line → the list the database keeps: spaces tidied, each once (case ignored). */
export function readConditions(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of text.split(/[;\n]/)) {
    const v = part.trim().replace(/\s+/g, " ");
    if (v && !seen.has(v.toLowerCase())) { seen.add(v.toLowerCase()); out.push(v); }
  }
  return out;
}

/** What the import service receives (keys of private.import_check). */
export interface ImportRecord {
  family_name: string; given_names: string; sex: ImportSex; date_of_birth: string | null; estimated_age_years: number | null;
  phone: string | null; legacy_register_number: string | null; register_book: string | null; register_page: string | null;
  first_visit_on: string | null; first_visit_approximate: boolean; history_summary: string | null; key_diagnoses: KeyDiagnosis[];
  other_conditions: string[];
}

export type ImportField = "familyName" | "givenNames" | "sex" | "born" | "phone" | "number" | "book" | "page" | "firstVisit" | "history"
  | "conditions";
/** Each is a message key "imp.err.<code>". */
export type ImportProblem = "required" | "sexRequired" | "bornRequired" | "bornInvalid" | "phoneOrNumber" | "phoneInvalid"
  | "tooLong" | "dateInvalid" | "conditionsInvalid";

/** "12/06/2015" → exact; "06/2015" → first of the month, approximate; "2015" → 1 January, approximate. */
export function readFirstVisit(text: string, today = new Date()): { on: string; approximate: boolean } | null | "invalid" {
  const v = text.trim();
  if (!v) return null;
  let d: number, m: number, y: number, approximate = false;
  let match: RegExpExecArray | null;
  if ((match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(v))) [d, m, y] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else if ((match = /^(\d{1,2})[/.-](\d{4})$/.exec(v))) { [d, m, y] = [1, Number(match[1]), Number(match[2])]; approximate = true; }
  else if ((match = /^(\d{4})$/.exec(v))) { [d, m, y] = [1, 1, Number(match[1])]; approximate = true; }
  else return "invalid";
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCDate() !== d || date.getUTCMonth() !== m - 1 || y < 1900 || date > today) return "invalid";
  return { on: date.toISOString().slice(0, 10), approximate };
}

/** The record to send, or the problems by field. `countryCode`: the clinic's country, for local phone numbers. */
export function checkImportDraft(draft: ImportDraft, countryCode: string, today = new Date()):
  { record: ImportRecord; problems?: undefined } | { record?: undefined; problems: Partial<Record<ImportField, ImportProblem>> } {
  const problems: Partial<Record<ImportField, ImportProblem>> = {};
  const clean = (s: string) => s.trim().replace(/\s+/g, " ");
  const family = clean(draft.familyName);
  const given = clean(draft.givenNames);
  if (!family) problems.familyName = "required";
  else if (family.length > 100) problems.familyName = "tooLong";
  if (!given) problems.givenNames = "required";
  else if (given.length > 150) problems.givenNames = "tooLong";
  if (!draft.sex) problems.sex = "sexRequired";
  const born = readBorn(draft.born, today);
  if (born === null) problems.born = "bornRequired";
  else if (born === "invalid") problems.born = "bornInvalid";
  const phone = draft.phone.trim() ? normalizePhone(draft.phone, countryCode) : null;
  if (draft.phone.trim() && !phone) problems.phone = "phoneInvalid";
  const number = clean(draft.number);
  if (!draft.phone.trim() && !number) problems.number = "phoneOrNumber";
  if (number.length > 40) problems.number = "tooLong";
  if (clean(draft.book).length > 60) problems.book = "tooLong";
  if (clean(draft.page).length > 20) problems.page = "tooLong";
  const first = readFirstVisit(draft.firstVisit, today);
  if (first === "invalid") problems.firstVisit = "dateInvalid";
  if (draft.history.trim().length > 2000) problems.history = "tooLong";
  const conditions = readConditions(draft.conditions);
  if (conditions.length > MAX_CONDITIONS || conditions.some((c) => c.length < 2 || c.length > 80)) problems.conditions = "conditionsInvalid";
  if (Object.keys(problems).length > 0 || born === null || born === "invalid" || first === "invalid") return { problems };
  return {
    record: {
      family_name: family, given_names: given, sex: draft.sex as ImportSex,
      date_of_birth: born.dateOfBirth, estimated_age_years: born.years, phone,
      legacy_register_number: number || null, register_book: clean(draft.book) || null, register_page: clean(draft.page) || null,
      first_visit_on: first?.on ?? null, first_visit_approximate: !!first && (first.approximate || draft.firstVisitApproximate),
      history_summary: draft.history.trim() || null, key_diagnoses: [...new Set(draft.diagnoses)],
      other_conditions: conditions,
    },
  };
}
