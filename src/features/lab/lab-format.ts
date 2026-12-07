import type { LabTestDefinition } from "./api";

// Pure helpers, without the browser client, so database tests can use them too.

/** The definition as the server expects it. */
export const definitionJson = (d: LabTestDefinition) => ({
  name: d.name, code: d.code?.trim() || null, section: d.section, sample_type: d.sampleType, turnaround_hours: d.turnaroundHours,
  service_id: d.serviceId,
  parameters: d.parameters.map((p) => ({
    key: p.key, name: p.name, kind: p.kind,
    ...(p.kind === "number" ? { unit: p.unit?.trim() || null, decimals: p.decimals ?? 0, ranges: (p.ranges ?? []).map((r) => ({
      sex: r.sex, age_from_days: r.ageFromDays, age_to_days: r.ageToDays, low: r.low, high: r.high, critical_low: r.criticalLow,
      critical_high: r.criticalHigh })) } : {}),
    ...(p.kind === "choice" ? { choices: p.choices ?? [], abnormal: p.abnormal ?? [] } : {}),
  })),
});

/** A stable key for a new result, made from its name ("Hémoglobine" → "hemoglobine"), unique in the test. */
export function parameterKey(name: string, taken: string[]): string {
  const base = name.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "").slice(0, 26) || "result";
  let k = base;
  for (let i = 2; taken.includes(k); i++) k = `${base}_${i}`;
  return k;
}
