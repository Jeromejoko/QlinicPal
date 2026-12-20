import type { Locale } from "@/lib/i18n";
import { getSupabase } from "@/lib/supabase";
import { COLUMNS, csvFile, headers, helpRows, parseCsv, templateCsv, type Cell, type Column } from "./template";

/**
 * 02.12 phase 2: reading and writing files in the browser. The Excel libraries are downloaded only when a person
 * chooses a file or a template, never with the app.
 */

export const SPREADSHEET_ACCEPT = ".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** The cells of the first sheet of an .xlsx file, or of a .csv file. */
export async function readSpreadsheetFile(file: File): Promise<Cell[][]> {
  if (/\.csv$/i.test(file.name) || file.type === "text/csv") return parseCsv(await file.text());
  if (/\.xlsx$/i.test(file.name)) {
    const { readSheet } = await import("read-excel-file/browser");
    return (await readSheet(file)) as Cell[][];
  }
  throw new Error("INVALID_SPREADSHEET");
}

/** Saves a file the page made (a template, an error report) through the browser's download. */
export function saveFile(content: Blob | string, fileName: string, type = "text/csv;charset=utf-8") {
  const blob = typeof content === "string" ? new Blob([content], { type }) : content;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** The empty template: the headers in the person's language, and for Excel a second sheet saying how to fill each column. */
export async function downloadTemplate(kind: "xlsx" | "csv", locale: Locale, names: { file: string; sheet: string; help: string }) {
  if (kind === "csv") {
    saveFile(templateCsv(locale), `${names.file}.csv`);
    return;
  }
  const { default: writeXlsxFile } = await import("write-excel-file/browser");
  await writeXlsxFile([
    { sheet: names.sheet, stickyRowsCount: 1, data: [headers(locale).map((h) => ({ value: h, fontWeight: "bold" as const }))] },
    { sheet: names.help, data: helpRows(locale).map(([h, help]) => [{ value: h, fontWeight: "bold" as const }, help]) },
  ]).toFile(`${names.file}.xlsx`);
}

/** The template columns of a record the server holds (for the error report). */
export function recordValues(record: Record<string, unknown> | undefined): Record<Column, string> {
  const r = record ?? {};
  const s = (v: unknown) => (v === null || v === undefined ? "" : Array.isArray(v) ? v.join("; ") : String(v));
  const values: Record<Column, string> = {
    family_name: s(r.family_name), given_names: s(r.given_names), sex: s(r.sex),
    born: s(r.date_of_birth ?? r.estimated_age_years), phone: s(r.phone), legacy_register_number: s(r.legacy_register_number),
    register_book: s(r.register_book), register_page: s(r.register_page), first_visit: s(r.first_visit_on),
    history_summary: s(r.history_summary), key_diagnoses: s(r.key_diagnoses), other_conditions: s(r.other_conditions),
  };
  return Object.fromEntries(COLUMNS.map((c) => [c, values[c]])) as Record<Column, string>;
}

export { csvFile };

export interface ImportSite { id: string; name: string; code: string; timezone: string }
export interface ImportSetup { countryCode: string; sites: ImportSite[] }

/** The clinic's country (for local phone numbers) and its sites, with their time zones. */
export async function loadImportSetup(organizationId: string): Promise<ImportSetup> {
  const supabase = getSupabase();
  const [org, sites] = await Promise.all([
    supabase.from("organizations").select("country_code").eq("id", organizationId).single(),
    supabase.from("facilities").select("id, name, code, timezone").eq("organization_id", organizationId).is("archived_at", null)
      .order("created_at"),
  ]);
  if (org.error) throw org.error;
  if (sites.error) throw sites.error;
  return { countryCode: org.data.country_code, sites: sites.data ?? [] };
}
