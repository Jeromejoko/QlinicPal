import { describe, expect, it } from "vitest";
import { acceptPhotos, importCode } from "@/features/patients/register-api";
import { checkImportDraft, EMPTY_DRAFT, readConditions, readFirstVisit, type ImportDraft } from "@/features/patients/register-import";

// 02.12 register import: the checks the form runs before calling the import service (same rules as private.import_check).
const today = new Date("2026-12-18T10:00:00Z");
const draft = (over: Partial<ImportDraft>): ImportDraft => ({
  ...EMPTY_DRAFT, familyName: "Ndzi", givenNames: "Aline", sex: "female", born: "34", phone: "677 00 00 01", ...over,
});

describe("register import checks", () => {
  it("builds the record: estimated age, phone in the clinic's country, register fields", () => {
    const r = checkImportDraft(draft({ number: " 2019/045 ", book: "2019-A", page: "12", firstVisit: "06/2015", diagnoses: ["hypertension", "hypertension"] }), "CM", today);
    expect(r.problems).toBeUndefined();
    expect(r.record).toMatchObject({
      family_name: "Ndzi", given_names: "Aline", sex: "female", estimated_age_years: 34, date_of_birth: null,
      phone: "+237677000001", legacy_register_number: "2019/045", register_book: "2019-A", register_page: "12",
      first_visit_on: "2015-06-01", first_visit_approximate: true, key_diagnoses: ["hypertension"], history_summary: null,
    });
  });

  it("reads local numbers with the clinic's own country code", () => {
    expect(checkImportDraft(draft({ phone: "0803 123 4567" }), "NG", today).record?.phone).toBe("+2348031234567");
  });

  it("requires name, sex and age or date of birth", () => {
    const r = checkImportDraft(draft({ familyName: " ", givenNames: "", sex: "", born: "" }), "CM", today);
    expect(r.problems).toEqual({ familyName: "required", givenNames: "required", sex: "sexRequired", born: "bornRequired" });
  });

  it("requires a phone or the old register number", () => {
    expect(checkImportDraft(draft({ phone: "" }), "CM", today).problems).toEqual({ number: "phoneOrNumber" });
    expect(checkImportDraft(draft({ phone: "", number: "R-88" }), "CM", today).record?.phone).toBeNull();
    expect(checkImportDraft(draft({ phone: "12" }), "CM", today).problems).toEqual({ phone: "phoneInvalid" });
  });

  it("accepts a date of birth, refuses a bad one and a future first visit", () => {
    expect(checkImportDraft(draft({ born: "12/05/1990" }), "CM", today).record?.date_of_birth).toBe("1990-05-12");
    expect(checkImportDraft(draft({ born: "31/02/1990" }), "CM", today).problems).toEqual({ born: "bornInvalid" });
    expect(checkImportDraft(draft({ firstVisit: "2030" }), "CM", today).problems).toEqual({ firstVisit: "dateInvalid" });
  });

  it("reads a first visit as a day, a month or a year", () => {
    expect(readFirstVisit("12/06/2015", today)).toEqual({ on: "2015-06-12", approximate: false });
    expect(readFirstVisit("2015", today)).toEqual({ on: "2015-01-01", approximate: true });
    expect(readFirstVisit("", today)).toBeNull();
    expect(readFirstVisit("June", today)).toBe("invalid");
  });

  it("keeps the approximate box when the date is exact", () => {
    expect(checkImportDraft(draft({ firstVisit: "12/06/2015", firstVisitApproximate: true }), "CM", today).record?.first_visit_approximate).toBe(true);
    expect(checkImportDraft(draft({ firstVisitApproximate: true }), "CM", today).record?.first_visit_approximate).toBe(false);
  });

  it("refuses text that is too long", () => {
    expect(checkImportDraft(draft({ number: "x".repeat(41), history: "y".repeat(2001) }), "CM", today).problems)
      .toEqual({ number: "tooLong", history: "tooLong" });
  });
});

describe("register page photos", () => {
  it("keeps only images up to 10 MB", () => {
    const ok = new File(["a"], "page.jpg", { type: "image/jpeg" });
    const pdf = new File(["a"], "page.pdf", { type: "application/pdf" });
    const empty = new File([], "empty.png", { type: "image/png" });
    const r = acceptPhotos([ok, pdf, empty]);
    expect(r.rejected).toBe(2);
    expect(r.photos.map((p) => p.file.name)).toEqual(["page.jpg"]);
    expect(r.photos[0]!.documentId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("names the import service's codes", () => {
    expect(importCode({ message: "POSSIBLE_DUPLICATE" })).toBe("POSSIBLE_DUPLICATE");
    expect(importCode(new Error("PHONE_OR_REGISTER_REQUIRED: x"))).toBe("PHONE_OR_REGISTER_REQUIRED");
    expect(importCode({ message: "CONFLICT" })).toBeNull();
  });
});

describe("other conditions from the register (TD-241)", () => {
  it("are read one per line or separated by ;, tidied and kept once", () => {
    expect(readConditions(" Goitre ;goitre\nUlcère   gastrique;; ")).toEqual(["Goitre", "Ulcère gastrique"]);
    expect(checkImportDraft(draft({ conditions: "Goitre; Hernie" }), "CM", today).record?.other_conditions).toEqual(["Goitre", "Hernie"]);
    expect(checkImportDraft(draft({}), "CM", today).record?.other_conditions).toEqual([]);
  });

  it("are limited to 5, of 2 to 80 characters each", () => {
    expect(checkImportDraft(draft({ conditions: "a1;b2;c3;d4;e5;f6" }), "CM", today).problems?.conditions).toBe("conditionsInvalid");
    expect(checkImportDraft(draft({ conditions: "x" }), "CM", today).problems?.conditions).toBe("conditionsInvalid");
    expect(checkImportDraft(draft({ conditions: "y".repeat(81) }), "CM", today).problems?.conditions).toBe("conditionsInvalid");
  });
});
