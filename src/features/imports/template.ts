import { readBorn } from "@/features/appointments/quick";
import { readConditions, readFirstVisit, type KeyDiagnosis } from "@/features/patients/register-import";
import type { Locale } from "@/lib/i18n";
import { normalizePhone } from "@/lib/phone";

/**
 * 02.12 phase 2: the import template (.xlsx and .csv) and reading a filled-in file
 * (docs/feature-specs/02.12-register-import-phase-2.md). The columns are the phase-1 fields. Headers may be in English
 * or French. Each line becomes the record the shared import service checks (private.import_check); a value this module
 * cannot read is sent as written, so the server refuses the line, and the preview says why in plain words.
 */

export const COLUMNS = ["family_name", "given_names", "sex", "born", "phone", "legacy_register_number", "register_book",
  "register_page", "first_visit", "history_summary", "key_diagnoses", "other_conditions"] as const;
export type Column = (typeof COLUMNS)[number];

const HEADERS: Record<Locale, Record<Column, string>> = {
  en: {
    family_name: "Family name", given_names: "Given names", sex: "Sex (F/M)", born: "Age or date of birth", phone: "Phone",
    legacy_register_number: "Register number", register_book: "Register book", register_page: "Page", first_visit: "First visit",
    history_summary: "History", key_diagnoses: "Key diagnoses", other_conditions: "Other conditions",
  },
  fr: {
    family_name: "Nom", given_names: "Prénoms", sex: "Sexe (F/M)", born: "Âge ou date de naissance", phone: "Téléphone",
    legacy_register_number: "Numéro registre", register_book: "Registre", register_page: "Page", first_visit: "Première visite",
    history_summary: "Antécédents", key_diagnoses: "Diagnostics clés", other_conditions: "Autres affections",
  },
};

/** How to fill each column, for the template's help sheet. */
const HELP: Record<Locale, Record<Column, string>> = {
  en: {
    family_name: "Required.", given_names: "Required.", sex: "Required: F or M.",
    born: "Required: an age (34), a birth year (1990) or a date (1990-05-12 or 12/05/1990).",
    phone: "A phone or the register number is required. Local numbers are fine.", legacy_register_number: "As written in the book.",
    register_book: "Optional.", register_page: "Optional.", first_visit: "Optional: 2015-06-12, 12/06/2015, 06/2015 or 2015.",
    history_summary: "Optional, as written. Only nurses and doctors can read it.",
    key_diagnoses: "Optional, separated by ; : hypertension, diabetes, sickle_cell, hiv, asthma, epilepsy.",
    other_conditions: "Optional: up to 5 other conditions as written, separated by ; (2 to 80 characters each). Only nurses and doctors can read them.",
  },
  fr: {
    family_name: "Obligatoire.", given_names: "Obligatoire.", sex: "Obligatoire : F ou M.",
    born: "Obligatoire : un âge (34), une année de naissance (1990) ou une date (1990-05-12 ou 12/05/1990).",
    phone: "Un téléphone ou le numéro du registre est obligatoire. Les numéros locaux sont acceptés.",
    legacy_register_number: "Tel qu'écrit dans le registre.", register_book: "Facultatif.", register_page: "Facultatif.",
    first_visit: "Facultatif : 2015-06-12, 12/06/2015, 06/2015 ou 2015.",
    history_summary: "Facultatif, tel qu'écrit. Seuls les infirmiers et médecins peuvent le lire.",
    key_diagnoses: "Facultatif, séparés par ; : hypertension, diabete, drepanocytose, vih, asthme, epilepsie.",
    other_conditions: "Facultatif : jusqu'à 5 autres affections telles qu'écrites, séparées par ; (2 à 80 caractères chacune). Seuls les infirmiers et médecins peuvent les lire.",
  },
};

export const headers = (locale: Locale): string[] => COLUMNS.map((c) => HEADERS[locale][c]);
export const helpRows = (locale: Locale): [string, string][] => COLUMNS.map((c) => [HEADERS[locale][c], HELP[locale][c]]);

/** At most this many lines in one file (the server refuses more), sent 100 at a time. */
export const MAX_LINES = 2000;
export const CHUNK = 100;

const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\(.*?\)/g, "")
  .replace(/[^a-z0-9]/g, "");

const HEADER_INDEX = new Map<string, Column>(
  (["en", "fr"] as const).flatMap((l) => COLUMNS.map((c) => [fold(HEADERS[l][c]), c] as const))
    .concat(COLUMNS.map((c) => [fold(c), c] as const)),
);

const SEXES = new Map<string, "female" | "male" | "other">([
  ["f", "female"], ["female", "female"], ["femme", "female"], ["feminin", "female"], ["w", "female"],
  ["m", "male"], ["h", "male"], ["male", "male"], ["homme", "male"], ["masculin", "male"],
  ["other", "other"], ["autre", "other"],
]);
const DIAGNOSES = new Map<string, KeyDiagnosis>([
  ["hypertension", "hypertension"], ["hta", "hypertension"], ["diabetes", "diabetes"], ["diabete", "diabetes"],
  ["sicklecell", "sickle_cell"], ["drepanocytose", "sickle_cell"], ["hiv", "hiv"], ["vih", "hiv"], ["asthma", "asthma"],
  ["asthme", "asthma"], ["epilepsy", "epilepsy"], ["epilepsie", "epilepsy"],
]);

export type Cell = string | number | boolean | Date | null | undefined;
/** Problems this module found itself, by column: each is a message key "impb.local.<problem>". */
export type LocalProblem = "born" | "firstVisit" | "sex" | "diagnoses";

export interface FileLine {
  /** The line in the file (the headers are line 1). */
  line: number;
  /** What is written, by column, for the preview and the error report. */
  values: Record<Column, string>;
  /** What the server receives (keys of private.import_check). */
  record: Record<string, unknown>;
  problems: Partial<Record<Column, LocalProblem>>;
}

export type ReadFile = { lines: FileLine[] } | { error: "empty" | "notTemplate" | "tooMany" };

const isoDate = (d: Date) => d.toISOString().slice(0, 10);
/** Excel keeps dates as days since 30 December 1899 when a cell is not formatted as a date. */
const excelDate = (n: number) => new Date(Date.UTC(1899, 11, 30) + Math.round(n) * 86_400_000);

export function cellText(cell: Cell): string {
  if (cell === null || cell === undefined) return "";
  if (cell instanceof Date) return Number.isNaN(cell.getTime()) ? "" : isoDate(cell);
  return String(cell).trim();
}

/** "1990-05-12" → "12/05/1990", the form the phase-1 readers take; anything else unchanged. */
const dayFirst = (v: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : v;
};

function readLine(cells: Cell[], columns: (Column | null)[], line: number, countryCode: string, today: Date): FileLine | null {
  const raw: Partial<Record<Column, Cell>> = {};
  columns.forEach((c, i) => { if (c && raw[c] === undefined) raw[c] = cells[i]; });
  const values = Object.fromEntries(COLUMNS.map((c) => [c, cellText(raw[c])])) as Record<Column, string>;
  if (COLUMNS.every((c) => values[c] === "")) return null;
  const problems: FileLine["problems"] = {};
  const text = (c: Column) => values[c].replace(/\s+/g, " ") || null;
  const record: Record<string, unknown> = {
    family_name: text("family_name"), given_names: text("given_names"),
    legacy_register_number: text("legacy_register_number"), register_book: text("register_book"),
    register_page: text("register_page"), history_summary: values.history_summary || null,
  };

  const sex = values.sex ? SEXES.get(fold(values.sex)) : undefined;
  if (values.sex && !sex) problems.sex = "sex";
  record.sex = sex ?? (values.sex || null);

  const bornCell = raw.born;
  if (bornCell instanceof Date || (typeof bornCell === "number" && bornCell > 20000)) {
    const date = bornCell instanceof Date ? bornCell : excelDate(bornCell);
    if (date > today) problems.born = "born";
    record.date_of_birth = isoDate(date);
  } else if (values.born) {
    const born = readBorn(dayFirst(values.born), today);
    if (born && born !== "invalid") {
      record.date_of_birth = born.dateOfBirth;
      record.estimated_age_years = born.years;
    } else {
      problems.born = "born";
      record.date_of_birth = values.born; // refused by the server too
    }
  }

  // A number may have lost its leading 0 in Excel; the clinic's country code is added to local numbers.
  record.phone = values.phone ? (normalizePhone(values.phone, countryCode) ?? values.phone) : null;

  const visitCell = raw.first_visit;
  if (visitCell instanceof Date || (typeof visitCell === "number" && visitCell > 20000)) {
    record.first_visit_on = isoDate(visitCell instanceof Date ? visitCell : excelDate(visitCell));
    record.first_visit_approximate = false;
  } else if (values.first_visit) {
    const first = readFirstVisit(dayFirst(values.first_visit), today);
    if (first && first !== "invalid") {
      record.first_visit_on = first.on;
      record.first_visit_approximate = first.approximate;
    } else {
      problems.first_visit = "firstVisit";
      record.first_visit_on = values.first_visit;
    }
  }

  const tokens = values.key_diagnoses.split(/[;,/+]/).map((s) => s.trim()).filter(Boolean);
  // An unknown name is sent as written, so the server refuses the line (INVALID_DIAGNOSIS).
  const diagnoses = tokens.map((s) => DIAGNOSES.get(fold(s)) ?? s);
  if (tokens.some((s) => !DIAGNOSES.has(fold(s)))) problems.key_diagnoses = "diagnoses";
  record.key_diagnoses = [...new Set(diagnoses)];
  // Checked by the server (INVALID_CONDITION), which explains it in the preview.
  record.other_conditions = readConditions(values.other_conditions);
  return { line, values, record, problems };
}

/** Reads the cells of a filled-in template (first sheet, headers on the first non-empty line). */
export function readTemplate(rows: Cell[][], countryCode: string, today = new Date()): ReadFile {
  const start = rows.findIndex((r) => r.some((c) => cellText(c) !== ""));
  if (start < 0) return { error: "empty" };
  const columns = rows[start]!.map((c) => HEADER_INDEX.get(fold(cellText(c))) ?? null);
  if (!columns.includes("family_name") || !columns.includes("given_names")) return { error: "notTemplate" };
  const lines: FileLine[] = [];
  for (let i = start + 1; i < rows.length; i++) {
    const read = readLine(rows[i]!, columns, i + 1, countryCode, today);
    if (read) lines.push(read);
  }
  if (lines.length === 0) return { error: "empty" };
  if (lines.length > MAX_LINES) return { error: "tooMany" };
  return { lines };
}

/** Comma, semicolon or tab, whichever the header line uses most. */
function delimiter(firstLine: string): string {
  const counts = [",", ";", "\t"].map((d) => [d, firstLine.split(d).length] as const);
  return counts.sort((a, b) => b[1] - a[1])[0]![0];
}

/** A CSV file's cells (RFC 4180 quotes, any line ending, a leading byte-order mark). */
export function parseCsv(text: string): string[][] {
  const body = text.replace(/^\uFEFF/, "");
  const sep = delimiter(body.split(/\r?\n/, 1)[0] ?? "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (quoted) {
      if (ch === "\"" && body[i + 1] === "\"") { cell += "\""; i++; }
      else if (ch === "\"") quoted = false;
      else cell += ch;
    } else if (ch === "\"") quoted = true;
    else if (ch === sep) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && body[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length > 0) { row.push(cell); rows.push(row); }
  return rows;
}

/** One CSV line; French Excel expects semicolons. A leading =, +, - or @ is quoted so it is never run as a formula. */
export function csvLine(cells: string[], locale: Locale): string {
  const sep = locale === "fr" ? ";" : ",";
  return cells.map((c) => {
    const safe = /^[=+\-@]/.test(c) ? `'${c}` : c;
    return /[",;\n\r]/.test(safe) ? `"${safe.replace(/"/g, "\"\"")}"` : safe;
  }).join(sep);
}

export const csvFile = (rows: string[][], locale: Locale): string => `\uFEFF${rows.map((r) => csvLine(r, locale)).join("\r\n")}\r\n`;

/** The template as CSV: the headers only (no example person, so nothing synthetic is imported by mistake). */
export const templateCsv = (locale: Locale): string => csvFile([headers(locale)], locale);

/** The error report: the rejected lines as written, with the line number and why. */
export function errorReportCsv(lines: { line: number; values: Record<Column, string>; reason: string }[], locale: Locale,
  labels: { line: string; reason: string }): string {
  return csvFile([[labels.line, ...headers(locale), labels.reason],
    ...lines.map((l) => [String(l.line), ...COLUMNS.map((c) => l.values[c]), l.reason])], locale);
}
