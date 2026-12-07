import { describe, expect, it } from "vitest";
import { bmi, flag } from "@/features/clinical/ranges";

describe("vital sign marks (05.01)", () => {
  it("marks adult values outside the usual range", () => {
    expect(flag("temperature", 38.4, 30)).toBe("high");
    expect(flag("temperature", 37.5, 30)).toBeNull();
    expect(flag("temperature", 35.2, 30)).toBe("low");
    expect(flag("systolic", 140, 50)).toBe("high");
    expect(flag("spo2", 94, 50)).toBe("low");
    expect(flag("spo2", 100, 50)).toBeNull();
    expect(flag("weight", 140, 50)).toBeNull();
  });
  it("shows no marks for children or unknown ages", () => {
    expect(flag("pulse", 130, 4)).toBeNull();
    expect(flag("pulse", 130, null)).toBeNull();
    expect(flag("pulse", 130, 16)).toBe("high");
  });
  it("works out the body mass index", () => {
    expect(bmi(64.5, 165)).toBe(23.7);
    expect(bmi(64.5, null)).toBeNull();
  });
});
