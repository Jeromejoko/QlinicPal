// 02.12 phase 2 (ADR 0009): the register page reader. A photo of a handwritten register page goes in; rows with the
// template's fields come out, each field with how sure the reader is. Nothing it reads is imported until a person has
// reviewed every row. Free of Deno and Supabase imports so it can be unit-tested (tests/unit/register-page-read.test.ts).
// Never log the image, the rows or the provider's text: only codes and token counts.

export type VisionProviderName = "anthropic" | "fake";

/** The fields of the import template (docs/feature-specs/02.12-register-import-phase-2.md). */
export const FIELDS = [
  "family_name", "given_names", "sex", "date_of_birth", "estimated_age_years", "phone", "legacy_register_number",
  "register_book", "register_page", "first_visit_on", "first_visit_approximate", "history_summary", "key_diagnoses",
  "other_conditions",
] as const;
export type Field = (typeof FIELDS)[number];

export const DIAGNOSES = ["hypertension", "diabetes", "sickle_cell", "hiv", "asthma", "epilepsy"] as const;
/** Other conditions from the register (TD-241): at most this many (private.import_conditions). */
export const MAX_CONDITIONS = 5;
export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];

export interface PageImage {
  /** Base64, no line breaks. */
  data: string;
  mediaType: ImageType;
  /** The clinic's country (ISO 3166 alpha-2), to write local phone numbers in international form. */
  countryCode: string;
  /** What staff typed for the page, used only when a line does not say. */
  registerBook: string | null;
  registerPage: string | null;
}

export interface ReadRow {
  record: Partial<Record<Field, string | number | boolean | string[]>>;
  confidence: Partial<Record<Field, number>>;
  illegible: Field[];
}

export type ReadResult =
  | { ok: true; rows: ReadRow[]; model: string; inputTokens: number; outputTokens: number }
  | { ok: false; errorCode: string };

export interface PageReader {
  readonly name: VisionProviderName;
  readonly model: string;
  read(page: PageImage): Promise<ReadResult>;
}

/** At most this many rows a page (the server refuses more). */
export const MAX_ROWS = 60;

const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: "null" }] });

/** The answer the reader must give (structured output). Every field is present; null when the line has no value. */
export const ROWS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["rows"],
  properties: {
    rows: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["record", "confidence", "illegible"],
        properties: {
          record: {
            type: "object",
            additionalProperties: false,
            required: [...FIELDS],
            properties: {
              family_name: nullable({ type: "string" }),
              given_names: nullable({ type: "string" }),
              sex: nullable({ type: "string", enum: ["female", "male"] }),
              date_of_birth: nullable({ type: "string", format: "date" }),
              estimated_age_years: nullable({ type: "integer" }),
              phone: nullable({ type: "string" }),
              legacy_register_number: nullable({ type: "string" }),
              register_book: nullable({ type: "string" }),
              register_page: nullable({ type: "string" }),
              first_visit_on: nullable({ type: "string", format: "date" }),
              first_visit_approximate: nullable({ type: "boolean" }),
              history_summary: nullable({ type: "string" }),
              key_diagnoses: { type: "array", items: { type: "string", enum: [...DIAGNOSES] } },
              other_conditions: { type: "array", items: { type: "string" } },
            },
          },
          confidence: {
            type: "object",
            additionalProperties: false,
            required: [...FIELDS],
            properties: Object.fromEntries(FIELDS.map((f) => [f, nullable({ type: "number" })])),
          },
          illegible: { type: "array", items: { type: "string", enum: [...FIELDS] } },
        },
      },
    },
  },
} as const;

/** The instructions. No patient data: the page itself is the only patient content sent. */
export function instructions(page: Pick<PageImage, "countryCode">): string {
  return [
    "You transcribe one photographed page of a clinic's handwritten patient register into rows, one row per patient line.",
    "Copy what is written; never guess a value that is not on the page. Leave a field null when the line has no value,",
    "and list it in `illegible` when there is writing you cannot read. Skip crossed-out lines, headings and totals.",
    "For each field give `confidence` from 0 to 1: how sure you are that the value is exactly what is written (null when the field is null).",
    "Fields: family_name and given_names as written (the register may write the family name first, often in capitals);",
    "sex female or male only if written (F/M, H, Féminin, Masculin...); date_of_birth as YYYY-MM-DD only when a full date is written;",
    "otherwise estimated_age_years when an age is written; phone in international form (+ and digits) using the country code",
    `of ${page.countryCode} when the number is written without one; legacy_register_number as written in the number column;`,
    "register_book and register_page only if the line itself says so; first_visit_on as YYYY-MM-DD for the line's date, with",
    "first_visit_approximate true when only a month or year is written (use the first day); history_summary: a short copy of",
    "the complaint or notes, at most 300 characters; key_diagnoses only from the allowed list, and only when clearly written",
    "(e.g. HTA → hypertension, DS/diabète → diabetes, drépanocytose/SS → sickle_cell, VIH/HIV → hiv, asthme → asthma, épilepsie → epilepsy);",
    `other_conditions: other conditions or diagnoses clearly written on the line that are not in that list, as written, at most ${MAX_CONDITIONS},`,
    "each 2 to 80 characters (e.g. goitre, ulcère gastrique); never symptoms or the complaint alone.",
    `At most ${MAX_ROWS} rows. If the image is not a register page, return no rows.`,
  ].join(" ");
}

const text = (value: unknown, max: number) =>
  typeof value === "string" && value.trim() !== "" ? value.trim().replace(/\s+/g, " ").slice(0, max) : undefined;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Checks what the reader answered and keeps only the template fields with values of the right kind. The server checks
 * again (and every row is reviewed); this is so that nothing unexpected is stored.
 */
export function cleanRows(answer: unknown): ReadRow[] | null {
  if (!answer || typeof answer !== "object" || !Array.isArray((answer as { rows?: unknown }).rows)) return null;
  const rows: ReadRow[] = [];
  for (const raw of (answer as { rows: unknown[] }).rows.slice(0, MAX_ROWS)) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as { record?: Record<string, unknown>; confidence?: Record<string, unknown>; illegible?: unknown };
    const src = r.record ?? {};
    const record: ReadRow["record"] = {};
    const put = (field: Field, value: string | number | boolean | string[] | undefined) => {
      if (value !== undefined) record[field] = value;
    };
    put("family_name", text(src.family_name, 100));
    put("given_names", text(src.given_names, 100));
    put("sex", src.sex === "female" || src.sex === "male" ? src.sex : undefined);
    put("date_of_birth", typeof src.date_of_birth === "string" && DATE.test(src.date_of_birth) ? src.date_of_birth : undefined);
    put("estimated_age_years", Number.isInteger(src.estimated_age_years) && (src.estimated_age_years as number) >= 0
      && (src.estimated_age_years as number) <= 130 ? src.estimated_age_years as number : undefined);
    put("phone", text(src.phone, 20)?.replace(/[\s.()-]/g, ""));
    put("legacy_register_number", text(src.legacy_register_number, 30));
    put("register_book", text(src.register_book, 60));
    put("register_page", text(src.register_page, 20));
    put("first_visit_on", typeof src.first_visit_on === "string" && DATE.test(src.first_visit_on) ? src.first_visit_on : undefined);
    put("first_visit_approximate", typeof src.first_visit_approximate === "boolean" ? src.first_visit_approximate : undefined);
    put("history_summary", text(src.history_summary, 300));
    const diagnoses = Array.isArray(src.key_diagnoses)
      ? [...new Set(src.key_diagnoses.filter((d): d is string => (DIAGNOSES as readonly string[]).includes(d as string)))] : [];
    if (diagnoses.length > 0) put("key_diagnoses", diagnoses);
    const seen = new Set<string>();
    const conditions = Array.isArray(src.other_conditions)
      ? src.other_conditions.map((c) => text(c, 80)).filter((c): c is string => !!c && c.length >= 2
        && !seen.has(c.toLowerCase()) && !!seen.add(c.toLowerCase())).slice(0, MAX_CONDITIONS) : [];
    if (conditions.length > 0) put("other_conditions", conditions);

    const confidence: ReadRow["confidence"] = {};
    for (const field of FIELDS) {
      const c = r.confidence?.[field];
      if (typeof c === "number" && Number.isFinite(c) && field in record) confidence[field] = Math.min(1, Math.max(0, c));
    }
    const illegible = Array.isArray(r.illegible)
      ? [...new Set(r.illegible.filter((f): f is Field => (FIELDS as readonly string[]).includes(f as string)))] : [];
    // A line with nothing read at all is dropped.
    if (Object.keys(record).length === 0 && illegible.length === 0) continue;
    rows.push({ record, confidence, illegible });
  }
  return rows;
}
