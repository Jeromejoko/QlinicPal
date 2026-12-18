import { describe, expect, it } from "vitest";
import { looksLikePhone, matchKey, readBorn } from "@/features/appointments/quick";

// Part D (docs/feature-specs/new-patient-search.md): the quick form's "Age or date of birth" and its live check.
const today = new Date(Date.UTC(2026, 11, 18));

describe("age or date of birth", () => {
  it("reads an age, a year or a date", () => {
    expect(readBorn("", today)).toBeNull();
    expect(readBorn(" 34 ", today)).toEqual({ years: 34, dateOfBirth: null });
    expect(readBorn("0", today)).toEqual({ years: 0, dateOfBirth: null });
    expect(readBorn("1985", today)).toEqual({ years: 41, dateOfBirth: null });
    expect(readBorn("12/05/1985", today)).toEqual({ years: null, dateOfBirth: "1985-05-12" });
    expect(readBorn("1.2.2020", today)).toEqual({ years: null, dateOfBirth: "2020-02-01" });
  });

  it("refuses what cannot be an age or a birth date", () => {
    for (const bad of ["131", "1890", "2027", "31/02/1990", "01/01/2027", "abc", "12/05/85"]) {
      expect(readBorn(bad, today)).toBe("invalid");
    }
  });
});

describe("the live check", () => {
  it("waits for a valid phone or a name of two words", () => {
    expect(matchKey("Fouda", "")).toBe("");
    expect(matchKey("Fouda", "699")).toBe("");
    expect(matchKey("FOUDA  Marie", "")).toBe("|fouda marie");
    expect(matchKey("Fouda", "699 11 22 33")).toBe("+237699112233|");
  });

  it("tells a phone from a name", () => {
    expect(looksLikePhone("00237 699 00 00 01")).toBe(true);
    expect(looksLikePhone("ESP-000001")).toBe(false);
    expect(looksLikePhone("12345")).toBe(false);
  });
});
