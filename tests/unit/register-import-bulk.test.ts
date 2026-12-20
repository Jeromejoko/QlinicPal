import { describe, expect, it } from "vitest";
import { recordValues } from "@/features/imports/files";
import { draftFromRecord, flaggedFields } from "@/features/imports/rows";
import { csvLine, errorReportCsv, headers, parseCsv, readTemplate, templateCsv, type Cell } from "@/features/imports/template";
import { checkImportDraft } from "@/features/patients/register-import";

// 02.12 phase 2: the import template and the review helpers. Synthetic data only.
const TODAY = new Date("2026-12-18T12:00:00Z");

describe("the import template", () => {
  it("has the phase-1 fields in English and French, with no example person", () => {
    expect(headers("en")).toEqual(["Family name", "Given names", "Sex (F/M)", "Age or date of birth", "Phone", "Register number",
      "Register book", "Page", "First visit", "History", "Key diagnoses", "Other conditions"]);
    expect(headers("fr")[0]).toBe("Nom");
    const csv = templateCsv("fr");
    expect(csv.startsWith("\uFEFFNom;Prénoms;")).toBe(true);
    expect(csv.trim().split("\r\n")).toHaveLength(1);
  });

  it("reads lines with headers in either language, any column order, and the clinic's phone country", () => {
    const rows: Cell[][] = [
      [],
      ["Prénoms", "NOM", "sexe", "Âge ou date de naissance", "Téléphone", "Numéro registre", "Première visite", "Diagnostics clés", "Other"],
      ["Synthia", "Exemple", "F", "34", "690 11 22 33", "R-1", "06/2015", "HTA; diabète", "ignored"],
      ["Bruno", "Test", "homme", new Date(Date.UTC(1980, 4, 12)), 690112244, "", "2015-06-12", "", ""],
      ["", "", "", "", "", "", "", "", ""],
      ["Ange", "Essai", "M", "1990", "", "R-3", 42000, "", ""],
    ];
    const read = readTemplate(rows, "CM", TODAY);
    if (!("lines" in read)) throw new Error("expected lines");
    expect(read.lines.map((l) => l.line)).toEqual([3, 4, 6]);
    expect(read.lines[0]!.record).toMatchObject({ family_name: "Exemple", given_names: "Synthia", sex: "female",
      estimated_age_years: 34, date_of_birth: null, phone: "+237690112233", legacy_register_number: "R-1",
      first_visit_on: "2015-06-01", first_visit_approximate: true, key_diagnoses: ["hypertension", "diabetes"] });
    expect(read.lines[1]!.record).toMatchObject({ sex: "male", date_of_birth: "1980-05-12", phone: "+237690112244",
      first_visit_on: "2015-06-12", first_visit_approximate: false, legacy_register_number: null });
    // A birth year gives an estimated age; an Excel day number is a date.
    expect(read.lines[2]!.record).toMatchObject({ estimated_age_years: 36, first_visit_on: "2014-12-27" });
  });

  it("sends what it cannot read as written, so the server refuses the line", () => {
    const read = readTemplate([headers("en"), ["Exemple", "Douteux", "X", "soon", "123", "", "", "", "31/02/2015", "", "flu"]], "CM", TODAY);
    if (!("lines" in read)) throw new Error("expected lines");
    const l = read.lines[0]!;
    expect(l.record).toMatchObject({ sex: "X", date_of_birth: "soon", phone: "123", first_visit_on: "31/02/2015", key_diagnoses: ["flu"] });
  });

  it("refuses files that are empty, not the template, or too long", () => {
    expect(readTemplate([], "CM")).toEqual({ error: "empty" });
    expect(readTemplate([["Name", "Phone"], ["A", "B"]], "CM")).toEqual({ error: "notTemplate" });
    expect(readTemplate([headers("en")], "CM")).toEqual({ error: "empty" });
    const many = [headers("en"), ...Array.from({ length: 2001 }, (_, i) => ["A", `B${i}`, "F", "30", "", `R-${i}`])];
    expect(readTemplate(many, "CM")).toEqual({ error: "tooMany" });
  });

  it("reads CSV with either separator and quotes", () => {
    expect(parseCsv("\uFEFFa;b;c\r\n\"x;y\";\"say \"\"hi\"\"\";\n")).toEqual([["a", "b", "c"], ["x;y", "say \"hi\"", ""]]);
    expect(parseCsv("a,b\n1,2")).toEqual([["a", "b"], ["1", "2"]]);
  });

  it("writes an error report that a spreadsheet cannot run as formulas", () => {
    expect(csvLine(["=1+1", "ok", "a;b"], "fr")).toBe("'=1+1;ok;\"a;b\"");
    const report = errorReportCsv([{ line: 7, values: recordValues({ family_name: "Exemple", given_names: "Rejet", key_diagnoses: ["hiv"] }),
      reason: "No phone" }], "en", { line: "Line", reason: "Why" });
    const [head, row] = report.replace("\uFEFF", "").trim().split("\r\n");
    expect(head!.startsWith("Line,Family name,")).toBe(true);
    expect(head!.endsWith(",Why")).toBe(true);
    expect(row).toBe("7,Exemple,Rejet,,,,,,,,,hiv,,No phone");
  });
});

describe("checking a row read from a photo", () => {
  const row = {
    source: "ai" as const, illegible: ["phone"],
    confidence: { family_name: 0.95, given_names: 0.6, sex: 0.99, estimated_age_years: 0.9 },
    record: { family_name: "Exemple", given_names: "Peu Sûr", sex: "female", estimated_age_years: 40, legacy_register_number: "P-1" },
  };

  it("highlights fields read with less confidence than the threshold, or not read at all", () => {
    const flags = flaggedFields(row, 0.8);
    expect(Object.keys(flags).sort()).toEqual(["givenNames", "number", "phone"]);
    expect(flags.givenNames).toEqual({ illegible: false, confidence: 0.6 });
    expect(flags.phone).toEqual({ illegible: true, confidence: null });
    // A value with no confidence given is highlighted too; typed rows never are.
    expect(flags.number).toEqual({ illegible: false, confidence: null });
    expect(flaggedFields({ ...row, source: "manual" }, 0.8)).toEqual({});
    expect(Object.keys(flaggedFields(row, 0.5)).sort()).toEqual(["number", "phone"]);
    // Book and page filled from the page's label are not flagged; read unsure, they are.
    const tagged = { ...row, record: { ...row.record, register_book: "B", register_page: "4" } };
    expect(flaggedFields(tagged, 0.8).book).toBeUndefined();
    expect(flaggedFields({ ...tagged, confidence: { ...row.confidence, register_page: 0.3 } }, 0.8).page).toEqual({ illegible: false, confidence: 0.3 });
  });

  it("turns the row into the form and back into the same record", () => {
    const draft = draftFromRecord({ ...row.record, first_visit_on: "2015-06-01", first_visit_approximate: true, date_of_birth: null,
      key_diagnoses: ["asthma", "nope"] });
    expect(draft).toMatchObject({ familyName: "Exemple", born: "40", firstVisit: "06/2015", diagnoses: ["asthma"] });
    const checked = checkImportDraft(draft, "CM", TODAY);
    expect(checked.record).toMatchObject({ family_name: "Exemple", estimated_age_years: 40, first_visit_on: "2015-06-01",
      first_visit_approximate: true, legacy_register_number: "P-1" });
    expect(draftFromRecord({ date_of_birth: "1980-05-12" }).born).toBe("12/05/1980");
  });
});
