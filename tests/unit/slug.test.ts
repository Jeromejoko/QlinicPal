import { describe, expect, it } from "vitest";
import { FACILITY_CODE_PATTERN, SLUG_PATTERN, slugify, suggestFacilityCode } from "@/lib/slug";

describe("slugify", () => {
  it("removes accents, spaces and punctuation", () => {
    expect(slugify("Clinique Espoir de Douala")).toBe("clinique-espoir-de-douala");
    expect(slugify("  Centre Médical Sainte-Thérèse ! ")).toBe("centre-medical-sainte-therese");
  });

  it("produces values the database accepts", () => {
    expect(SLUG_PATTERN.test(slugify("Clinique Espoir"))).toBe(true);
    expect(slugify("x".repeat(60)).length).toBe(40);
  });
});

describe("suggestFacilityCode", () => {
  it("skips generic words", () => {
    expect(suggestFacilityCode("Clinique Espoir")).toBe("ESP");
    expect(suggestFacilityCode("Centre Médical Saint Luc")).toBe("SL");
    expect(suggestFacilityCode("Kintsugi Clinics Bonapriso")).toBe("KCB");
  });

  it("always returns a valid code for a non-empty name", () => {
    for (const name of ["Clinique", "Dr Mbarga & Associés", "Cabinet 2000"]) {
      expect(FACILITY_CODE_PATTERN.test(suggestFacilityCode(name)), name).toBe(true);
    }
  });
});
