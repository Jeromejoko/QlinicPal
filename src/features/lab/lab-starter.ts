import type { LabParameter, LabTestDefinition, RangeSex, SampleType, Section } from "./api";

/**
 * 06.01: common tests in Cameroonian outpatient labs, to add one by one and then adjust.
 * The reference ranges are usual adult values for a starting point only. Each laboratory must check them
 * against its own methods and reagents before use (TD-099). No patient data here.
 */
type Text = { fr: string; en: string };
type StarterRange = { sex?: RangeSex; from?: number; to?: number; low?: number; high?: number; cl?: number; ch?: number };
type StarterParameter =
  | { key: string; name: Text; kind: "number"; unit: string; decimals: number; ranges: StarterRange[] }
  | { key: string; name: Text; kind: "choice"; choices: Text[]; abnormal: number[] }
  | { key: string; name: Text; kind: "text" };
export interface StarterTest { code: string; name: Text; section: Section; sample: SampleType; hours: number; parameters: StarterParameter[] }

const ADULT = 6570; // 18 years, in days
const NEG = { fr: "Négatif", en: "Negative" };
const POS = { fr: "Positif", en: "Positive" };
const posNeg = (key: string, name: Text): StarterParameter => ({ key, name, kind: "choice", choices: [NEG, POS], abnormal: [1] });
const DIPSTICK = [NEG, { fr: "Traces", en: "Trace" }, { fr: "+", en: "+" }, { fr: "++", en: "++" }, { fr: "+++", en: "+++" }];
const dip = (key: string, name: Text): StarterParameter => ({ key, name, kind: "choice", choices: DIPSTICK, abnormal: [1, 2, 3, 4] });

export const LAB_STARTER: StarterTest[] = [
  { code: "NFS", name: { fr: "Numération formule sanguine (NFS)", en: "Full blood count (FBC)" }, section: "haematology", sample: "blood",
    hours: 4, parameters: [
      { key: "hb", name: { fr: "Hémoglobine", en: "Haemoglobin" }, kind: "number", unit: "g/dL", decimals: 1, ranges: [
        { sex: "male", from: ADULT, low: 13, high: 17, cl: 7, ch: 20 }, { sex: "female", from: ADULT, low: 12, high: 16, cl: 7, ch: 20 },
        { to: ADULT, low: 11, high: 15, cl: 7, ch: 20 }] },
      { key: "wbc", name: { fr: "Globules blancs", en: "White cells" }, kind: "number", unit: "10³/µL", decimals: 1,
        ranges: [{ low: 4, high: 10, cl: 2, ch: 30 }] },
      { key: "platelets", name: { fr: "Plaquettes", en: "Platelets" }, kind: "number", unit: "10³/µL", decimals: 0,
        ranges: [{ low: 150, high: 400, cl: 50, ch: 1000 }] },
      { key: "hct", name: { fr: "Hématocrite", en: "Haematocrit" }, kind: "number", unit: "%", decimals: 0, ranges: [
        { sex: "male", from: ADULT, low: 40, high: 52 }, { sex: "female", from: ADULT, low: 36, high: 48 }] },
      { key: "mcv", name: { fr: "VGM", en: "MCV" }, kind: "number", unit: "fL", decimals: 0, ranges: [{ low: 80, high: 100 }] },
    ] },
  { code: "GE", name: { fr: "Goutte épaisse", en: "Thick blood smear" }, section: "parasitology", sample: "blood", hours: 2, parameters: [
    posNeg("result", { fr: "Résultat", en: "Result" }),
    { key: "density", name: { fr: "Densité parasitaire", en: "Parasite density" }, kind: "number", unit: "/µL", decimals: 0,
      ranges: [{ high: 0 }] },
    { key: "species", name: { fr: "Espèce", en: "Species" }, kind: "text" },
  ] },
  { code: "TDR-PALU", name: { fr: "Test rapide du paludisme", en: "Malaria rapid test" }, section: "parasitology", sample: "blood", hours: 1,
    parameters: [posNeg("result", { fr: "Résultat", en: "Result" })] },
  { code: "GLY", name: { fr: "Glycémie à jeun", en: "Fasting blood sugar" }, section: "biochemistry", sample: "blood", hours: 1,
    parameters: [{ key: "glucose", name: { fr: "Glucose", en: "Glucose" }, kind: "number", unit: "mmol/L", decimals: 1,
      ranges: [{ low: 3.9, high: 6.1, cl: 2.8, ch: 25 }] }] },
  { code: "HBA1C", name: { fr: "Hémoglobine glyquée (HbA1c)", en: "HbA1c" }, section: "biochemistry", sample: "blood", hours: 24,
    parameters: [{ key: "hba1c", name: { fr: "HbA1c", en: "HbA1c" }, kind: "number", unit: "%", decimals: 1, ranges: [{ low: 4, high: 6 }] }] },
  { code: "CREAT", name: { fr: "Créatinine", en: "Creatinine" }, section: "biochemistry", sample: "serum", hours: 4,
    parameters: [{ key: "creatinine", name: { fr: "Créatinine", en: "Creatinine" }, kind: "number", unit: "µmol/L", decimals: 0, ranges: [
      { sex: "male", from: ADULT, low: 62, high: 106, ch: 500 }, { sex: "female", from: ADULT, low: 44, high: 80, ch: 500 }] }] },
  { code: "UREE", name: { fr: "Urée", en: "Urea" }, section: "biochemistry", sample: "serum", hours: 4,
    parameters: [{ key: "urea", name: { fr: "Urée", en: "Urea" }, kind: "number", unit: "mmol/L", decimals: 1, ranges: [{ low: 2.5, high: 7.5 }] }] },
  { code: "ALAT", name: { fr: "Transaminases ALAT", en: "ALT" }, section: "biochemistry", sample: "serum", hours: 4,
    parameters: [{ key: "alt", name: { fr: "ALAT", en: "ALT" }, kind: "number", unit: "U/L", decimals: 0, ranges: [{ high: 40 }] }] },
  { code: "ASAT", name: { fr: "Transaminases ASAT", en: "AST" }, section: "biochemistry", sample: "serum", hours: 4,
    parameters: [{ key: "ast", name: { fr: "ASAT", en: "AST" }, kind: "number", unit: "U/L", decimals: 0, ranges: [{ high: 40 }] }] },
  { code: "CRP", name: { fr: "Protéine C réactive (CRP)", en: "C-reactive protein (CRP)" }, section: "biochemistry", sample: "serum", hours: 2,
    parameters: [{ key: "crp", name: { fr: "CRP", en: "CRP" }, kind: "number", unit: "mg/L", decimals: 0, ranges: [{ high: 5 }] }] },
  { code: "WIDAL", name: { fr: "Sérodiagnostic de Widal", en: "Widal test" }, section: "serology", sample: "serum", hours: 4, parameters: [
    ...(["to", "th"] as const).map((k): StarterParameter => ({ key: k, name: { fr: `Titre ${k.toUpperCase()}`, en: `${k.toUpperCase()} titre` },
      kind: "choice", choices: [NEG, { fr: "1/80", en: "1/80" }, { fr: "1/160", en: "1/160" }, { fr: "1/320", en: "1/320" }], abnormal: [2, 3] })),
  ] },
  { code: "VIH", name: { fr: "Test VIH", en: "HIV test" }, section: "serology", sample: "blood", hours: 1, parameters: [
    { key: "result", name: { fr: "Résultat", en: "Result" }, kind: "choice", choices: [NEG, POS, { fr: "Indéterminé", en: "Indeterminate" }],
      abnormal: [1, 2] }] },
  { code: "AGHBS", name: { fr: "Antigène HBs (hépatite B)", en: "Hepatitis B surface antigen" }, section: "serology", sample: "serum",
    hours: 1, parameters: [posNeg("result", { fr: "Résultat", en: "Result" })] },
  { code: "GS-RH", name: { fr: "Groupe sanguin et rhésus", en: "Blood group and rhesus" }, section: "haematology", sample: "blood", hours: 1,
    parameters: [
      { key: "abo", name: { fr: "Groupe ABO", en: "ABO group" }, kind: "choice",
        choices: ["A", "B", "AB", "O"].map((g) => ({ fr: g, en: g })), abnormal: [] },
      { key: "rh", name: { fr: "Rhésus", en: "Rhesus" }, kind: "choice", choices: [POS, NEG], abnormal: [] },
    ] },
  { code: "BU", name: { fr: "Bandelette urinaire", en: "Urine dipstick" }, section: "urine_stool", sample: "urine", hours: 1, parameters: [
    dip("glucose", { fr: "Glucose", en: "Glucose" }), dip("protein", { fr: "Protéines", en: "Protein" }),
    dip("blood", { fr: "Sang", en: "Blood" }), dip("leukocytes", { fr: "Leucocytes", en: "Leukocytes" }),
    posNeg("nitrites", { fr: "Nitrites", en: "Nitrites" }),
  ] },
  { code: "KAOP", name: { fr: "Examen parasitologique des selles", en: "Stool examination" }, section: "urine_stool", sample: "stool",
    hours: 24, parameters: [
      { key: "aspect", name: { fr: "Aspect", en: "Appearance" }, kind: "text" },
      { key: "parasites", name: { fr: "Parasites", en: "Parasites" }, kind: "text" },
    ] },
];

/** A starter test in the user's language, ready to save. It is not linked to a price yet. */
export function starterDefinition(s: StarterTest, locale: "fr" | "en"): LabTestDefinition {
  const pick = (x: Text) => x[locale];
  return {
    name: pick(s.name), code: s.code, section: s.section, sampleType: s.sample, turnaroundHours: s.hours, serviceId: null,
    parameters: s.parameters.map((p): LabParameter => {
      if (p.kind === "number") {
        return { key: p.key, name: pick(p.name), kind: "number", unit: p.unit, decimals: p.decimals, ranges: p.ranges.map((r) => ({
          sex: r.sex ?? "any", ageFromDays: r.from ?? 0, ageToDays: r.to ?? null, low: r.low ?? null, high: r.high ?? null,
          criticalLow: r.cl ?? null, criticalHigh: r.ch ?? null })) };
      }
      if (p.kind === "choice") {
        return { key: p.key, name: pick(p.name), kind: "choice", choices: p.choices.map(pick), abnormal: p.abnormal.map((i) => pick(p.choices[i]!)) };
      }
      return { key: p.key, name: pick(p.name), kind: "text" };
    }),
  };
}
