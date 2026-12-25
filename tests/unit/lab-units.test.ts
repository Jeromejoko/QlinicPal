import { describe, expect, it } from "vitest";
import { convertValue, isListedUnit, roundForUnit } from "@/features/lab/lab-units";

// UAT-55: normal and critical values convert with the unit.
describe("lab units", () => {
  const conv = (v: number, from: string, to: string, hint = "") => {
    const c = convertValue(v, from, to, hint);
    return c === null ? null : roundForUnit(c);
  };
  it("converts units of the same kind by a factor", () => {
    expect(conv(12, "g/dL", "g/L")).toBe(120);
    expect(conv(4, "10³/µL", "10⁹/L")).toBe(4);
    expect(conv(150, "10³/µL", "/µL")).toBe(150000);
    expect(conv(40, "U/L", "UI/L")).toBe(40);
  });
  it("converts moles to mass only for substances it knows", () => {
    expect(conv(5.6, "mmol/L", "mg/dL", "glucose Glucose")).toBe(100.9);
    expect(conv(88.4, "µmol/L", "mg/dL", "creatinine Créatinine")).toBe(1);
    expect(conv(7.5, "mmol/L", "mg/dL", "urea Urée")).toBe(45.05);
    expect(conv(1.7, "mmol/L", "mg/dL", "tg Triglycérides")).toBe(150.6);
    expect(conv(5, "mmol/L", "mg/dL", "x Inconnu")).toBeNull();
  });
  it("never converts between unrelated units", () => {
    expect(conv(5, "%", "fL")).toBeNull();
    expect(conv(5, "g/dL", "/µL")).toBeNull();
    expect(conv(5, "mmol/L", "mmol/L")).toBe(5);
  });
  it("knows its list; an old typed unit is not on it", () => {
    expect(isListedUnit("g/dL")).toBe(true);
    expect(isListedUnit("")).toBe(true);
    expect(isListedUnit("gouttes")).toBe(false);
  });
});
