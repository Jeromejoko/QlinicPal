import { describe, expect, it } from "vitest";
import { clinicSlug, FACILITY_CODE_PATTERN, SLUG_PATTERN, siteCode, slugify, suggestFacilityCode } from "@/lib/slug";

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

describe("names made for the clinic at onboarding", () => {
  it("are always valid, whatever the clinic name", () => {
    for (const name of ["Clinique Espoir", "AB", "Ô", "日本", "Dr X", "C", "x".repeat(80), "Centre Médical Sainte-Thérèse"]) {
      for (const attempt of [0, 1, 2]) expect(SLUG_PATTERN.test(clinicSlug(name, attempt)), `${name} ${attempt}`).toBe(true);
      expect(FACILITY_CODE_PATTERN.test(siteCode(name)), name).toBe(true);
    }
  });

  it("use the plain name first, then add a number when it is taken", () => {
    expect(clinicSlug("Clinique Espoir")).toBe("clinique-espoir");
    expect(clinicSlug("Clinique Espoir", 1)).toMatch(/^clinique-espoir-\d{4}$/);
    expect(clinicSlug("AB")).toBe("ab-clinique");
    expect(siteCode("Clinique Espoir")).toBe("ESP");
    expect(siteCode("日本")).toBe("SITE");
  });
});
