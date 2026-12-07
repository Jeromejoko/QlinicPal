import { describe, expect, it } from "vitest";
import { allergyMatches, ICD10_STARTER, searchIcd10 } from "@/features/clinical/icd10-starter";

describe("ICD-10 starter list (05.07)", () => {
  it("has well-formed, unique codes", () => {
    for (const e of ICD10_STARTER) expect(e.code).toMatch(/^[A-Z][0-9]{2}(\.[0-9A-Z]{1,4})?$/);
    expect(new Set(ICD10_STARTER.map((e) => e.code)).size).toBe(ICD10_STARTER.length);
  });

  it("finds by code or by the start of words, in French or English, ignoring accents", () => {
    expect(searchIcd10("palu").map((e) => e.code)).toEqual(["B54", "B50.9"]);
    expect(searchIcd10("malaria").map((e) => e.code)).toContain("B54");
    expect(searchIcd10("j03")[0]!.code).toBe("J03.9");
    expect(searchIcd10("J039")[0]!.code).toBe("J03.9");
    expect(searchIcd10("cephalee").map((e) => e.code)).toEqual(["R51"]);
    expect(searchIcd10("infection uri").map((e) => e.code)).toEqual(["N39.0"]);
    expect(searchIcd10("a")).toEqual([]);
  });

  it("warns when a medicine matches an allergy", () => {
    expect(allergyMatches("Pénicilline V 500 mg", ["Penicilline", "Arachide"])).toEqual(["Penicilline"]);
    expect(allergyMatches("Aspirine", ["Aspirine (urticaire)"])).toEqual(["Aspirine (urticaire)"]);
    expect(allergyMatches("Paracétamol", ["Pénicilline"])).toEqual([]);
    expect(allergyMatches("Fer", ["fer"])).toEqual(["fer"]);
    expect(allergyMatches("Fer", ["Ferrite"])).toEqual([]);
  });
});

describe("exam starter list (05.10)", () => {
  it("finds exams by the start of words in either language", async () => {
    const { searchExams } = await import("@/features/clinical/exam-starter");
    expect(searchExams("goutte").map((e) => e.fr)).toEqual(["Goutte épaisse (paludisme)"]);
    expect(searchExams("chest").map((e) => e.category)).toEqual(["imaging"]);
    expect(searchExams("echo").length).toBe(4);
    expect(searchExams("x")).toEqual([]);
  });
});
