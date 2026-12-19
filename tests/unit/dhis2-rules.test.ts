import { describe, expect, it } from "vitest";
import { emptyDraft, ruleSummary, toDraft, toLine, toRule } from "@/features/dhis2/rules";
import { endedMonths } from "@/features/dhis2/api";

const t = (key: string, params?: Record<string, string | number>) =>
  params ? `${key}(${Object.entries(params).map(([k, v]) => `${k}=${v}`).join(",")})` : key;

describe("form line rules (11.12)", () => {
  it("turns an edited line into the rule the server checks, ages in months", () => {
    const d = { ...emptyDraft(), name: " Malaria ", de: "fbfJHSPpUQD", counter: "diagnoses" as const, icd10: "B50-B54, b54 ;A01",
      confirmed: true, sex: "female" as const, ageTo: "5" };
    expect(toLine(d)).toEqual({ name: "Malaria", data_element_uid: "fbfJHSPpUQD", category_option_combo_uid: null,
      rule: { counter: "diagnoses", sex: "female", age_max_months: 60, icd10: ["B50-B54", "b54", "A01"], certainty: "confirmed" } });
  });

  it("keeps a line typed by hand without a rule, and drops an age from 0", () => {
    expect(toRule(emptyDraft())).toBeNull();
    expect(toRule({ ...emptyDraft(), counter: "visits", ageFrom: "0", ageUnit: "months" })).toEqual({ counter: "visits" });
    expect(toRule({ ...emptyDraft(), counter: "lab_tests", testIds: ["t1"], positive: true }))
      .toEqual({ counter: "lab_tests", test_ids: ["t1"], result: "positive" });
  });

  it("refuses an age that is not a whole number", () => {
    expect(() => toRule({ ...emptyDraft(), counter: "visits", ageTo: "2.5" })).toThrow("INVALID_RULE");
  });

  it("shows ages in years when they are whole years, else in months, and back", () => {
    const years = toDraft({ name: "x", data_element_uid: null, category_option_combo_uid: null,
      rule: { counter: "visits", age_min_months: 60, age_max_months: 180 } });
    expect([years.ageUnit, years.ageFrom, years.ageTo]).toEqual(["years", "5", "15"]);
    const months = toDraft({ name: "x", data_element_uid: null, category_option_combo_uid: null,
      rule: { counter: "visits", age_max_months: 6 } });
    expect([months.ageUnit, months.ageTo]).toEqual(["months", "6"]);
    expect(toRule(months)).toEqual({ counter: "visits", age_max_months: 6 });
  });

  it("sums a rule up in one line", () => {
    expect(ruleSummary(null, t as never)).toBe("dhis2.rule.byHand");
    expect(ruleSummary({ counter: "visits", sex: "male", age_min_months: 60 }, t as never))
      .toBe("dhis2.counter.visits · patients.sex.male · dhis2.sum.over(from=dhis2.sum.years(n=5))");
    expect(ruleSummary({ counter: "referrals", outcomes: ["referred"] }, t as never)).toBe("dhis2.counter.referrals · dhis2.rule.referred");
  });

  it("offers only months that have ended at the site", () => {
    // 31 Dec 2026 23:30 UTC is already 1 January 2027 in Douala.
    expect(endedMonths("Africa/Douala", new Date("2026-12-31T23:30:00Z"), 2)).toEqual(["2026-12-01", "2026-11-01"]);
    expect(endedMonths("UTC", new Date("2026-12-31T23:30:00Z"), 2)).toEqual(["2026-11-01", "2026-10-01"]);
    expect(endedMonths("UTC", new Date("2027-01-15T00:00:00Z"), 1)).toEqual(["2026-12-01"]);
  });
});
