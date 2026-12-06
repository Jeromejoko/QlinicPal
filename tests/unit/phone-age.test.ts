import { describe, expect, it } from "vitest";
import { ageInYears } from "@/lib/age";
import { formatPhone, normalizePhone } from "@/lib/phone";

describe("normalizePhone", () => {
  it("accepts the ways people write Cameroon numbers", () => {
    for (const input of ["699000001", "699 00 00 01", "+237 699 00 00 01", "00237699000001", "+237-699-00-00-01", "(+237) 699.00.00.01"]) {
      expect(normalizePhone(input)).toBe("+237699000001");
    }
  });
  it("uses the clinic's country for local numbers and keeps foreign ones", () => {
    expect(normalizePhone("0803 000 0001", "NG")).toBe("+2348030000001");
    expect(normalizePhone("+33 6 12 34 56 78")).toBe("+33612345678");
  });
  it("refuses what cannot be a phone number", () => {
    expect(normalizePhone("")).toBeNull();
    expect(normalizePhone("call me")).toBeNull();
    expect(normalizePhone("12")).toBeNull();
  });
  it("formats for reading", () => {
    expect(formatPhone("+237699000001")).toBe("+237 699 00 00 01");
    expect(formatPhone(null)).toBe("");
  });
});

describe("ageInYears", () => {
  const today = new Date(2026, 11, 6);
  it("counts birthdays already passed this year", () => {
    expect(ageInYears("1990-12-06", today)).toBe(36);
    expect(ageInYears("1990-12-07", today)).toBe(35);
    expect(ageInYears("2026-01-01", today)).toBe(0);
  });
});
