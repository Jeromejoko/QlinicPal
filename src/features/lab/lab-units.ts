/**
 * UAT-55: the units a clinic picks from for a number result, and how normal and critical values convert when the
 * unit changes. Units of the same kind convert by a factor; mass and molar units convert only for the substances
 * listed here (by molar mass). Old results keep the unit and range they were recorded with (06.09).
 */
type Group = "mass" | "molar" | "count" | "activity" | "other";

/** Each unit's factor to its group's base unit (mass: mg/L, molar: µmol/L, count: /µL, activity: U/L). */
const UNITS: { unit: string; group: Group; factor: number }[] = [
  { unit: "g/dL", group: "mass", factor: 10000 },
  { unit: "g/L", group: "mass", factor: 1000 },
  { unit: "mg/dL", group: "mass", factor: 10 },
  { unit: "mg/L", group: "mass", factor: 1 },
  { unit: "µg/dL", group: "mass", factor: 0.01 },
  { unit: "µg/L", group: "mass", factor: 0.001 },
  { unit: "ng/mL", group: "mass", factor: 0.001 },
  { unit: "pg/mL", group: "mass", factor: 0.000001 },
  { unit: "mmol/L", group: "molar", factor: 1000 },
  { unit: "µmol/L", group: "molar", factor: 1 },
  { unit: "nmol/L", group: "molar", factor: 0.001 },
  { unit: "pmol/L", group: "molar", factor: 0.000001 },
  { unit: "10⁶/µL", group: "count", factor: 1000000 },
  { unit: "10¹²/L", group: "count", factor: 1000000 },
  { unit: "10³/µL", group: "count", factor: 1000 },
  { unit: "10⁹/L", group: "count", factor: 1000 },
  { unit: "/µL", group: "count", factor: 1 },
  { unit: "/mm³", group: "count", factor: 1 },
  { unit: "U/L", group: "activity", factor: 1 },
  { unit: "UI/L", group: "activity", factor: 1 },
  { unit: "%", group: "other", factor: 1 },
  { unit: "fL", group: "other", factor: 1 },
  { unit: "pg", group: "other", factor: 1 },
  { unit: "mm/h", group: "other", factor: 1 },
  { unit: "s", group: "other", factor: 1 },
  { unit: "mEq/L", group: "other", factor: 1 },
  { unit: "mUI/L", group: "other", factor: 1 },
  { unit: "µUI/mL", group: "other", factor: 1 },
  { unit: "mL/min", group: "other", factor: 1 },
  { unit: "g/24h", group: "other", factor: 1 },
];

export const UNIT_GROUPS: Group[] = ["mass", "molar", "count", "activity", "other"];
export const unitsOf = (group: Group) => UNITS.filter((u) => u.group === group).map((u) => u.unit);
export const isListedUnit = (unit: string) => unit === "" || UNITS.some((u) => u.unit === unit);

/** Molar masses (g/mol), found by the result's key or name: mmol/L × molar mass = mg/L. */
const MOLAR_MASS: [RegExp, number][] = [
  [/trigly/i, 885.7],
  [/glucos|glyc[eé]mi/i, 180.16],
  [/creat/i, 113.12],
  [/\bur(ea|[eé]e)\b/i, 60.06],
  [/uric|urique/i, 168.11],
  [/chol|hdl|ldl/i, 386.65],
  [/bili/i, 584.66],
  [/calci/i, 40.08],
];
const molarMass = (hint: string) => MOLAR_MASS.find(([re]) => re.test(hint))?.[1] ?? null;

/** The value in the new unit, or null when the two units do not convert (for this substance). */
export function convertValue(value: number, from: string, to: string, hint: string): number | null {
  if (from === to) return value;
  const a = UNITS.find((u) => u.unit === from);
  const b = UNITS.find((u) => u.unit === to);
  if (!a || !b) return null;
  if (a.group === b.group) return a.group === "other" ? null : (value * a.factor) / b.factor;
  const mm = molarMass(hint);
  if (mm === null) return null;
  // mass base mg/L; molar base µmol/L: µmol/L × g/mol / 1000 = mg/L.
  if (a.group === "molar" && b.group === "mass") return (value * a.factor * mm) / 1000 / b.factor;
  if (a.group === "mass" && b.group === "molar") return (value * a.factor * 1000) / mm / b.factor;
  return null;
}

/** Converted values keep four significant figures, so 5.6 mmol/L becomes 100.9 mg/dL, not 100.88896. */
export const roundForUnit = (n: number) => Number(n.toPrecision(4));
