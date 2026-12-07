import { fold } from "./icd10-starter";

/**
 * 05.10: a short starter list of common exams, so requests are written the same way. Doctors can always type any
 * exam. The clinic's own test catalogue, with prices, comes with the laboratory (Epic 06).
 */
export type ExamCategory = "lab" | "imaging";
export interface ExamEntry { category: ExamCategory; en: string; fr: string }

export const EXAM_STARTER: readonly ExamEntry[] = [
  { category: "lab", en: "Thick blood smear (malaria)", fr: "Goutte épaisse (paludisme)" },
  { category: "lab", en: "Malaria rapid test", fr: "TDR paludisme" },
  { category: "lab", en: "Full blood count", fr: "Numération formule sanguine (NFS)" },
  { category: "lab", en: "C-reactive protein (CRP)", fr: "Protéine C réactive (CRP)" },
  { category: "lab", en: "Fasting blood sugar", fr: "Glycémie à jeun" },
  { category: "lab", en: "HbA1c", fr: "Hémoglobine glyquée (HbA1c)" },
  { category: "lab", en: "Creatinine", fr: "Créatininémie" },
  { category: "lab", en: "Urea", fr: "Urémie" },
  { category: "lab", en: "Liver enzymes (ALT, AST)", fr: "Transaminases (ALAT, ASAT)" },
  { category: "lab", en: "Electrolytes", fr: "Ionogramme sanguin" },
  { category: "lab", en: "Lipid profile", fr: "Bilan lipidique" },
  { category: "lab", en: "Urine dipstick", fr: "Bandelette urinaire" },
  { category: "lab", en: "Urine culture", fr: "ECBU (examen des urines)" },
  { category: "lab", en: "Pregnancy test (β-hCG)", fr: "Test de grossesse (β-hCG)" },
  { category: "lab", en: "HIV test", fr: "Sérologie VIH" },
  { category: "lab", en: "Hepatitis B (HBsAg)", fr: "Antigène HBs (hépatite B)" },
  { category: "lab", en: "Hepatitis C antibodies", fr: "Anticorps anti-VHC (hépatite C)" },
  { category: "lab", en: "Syphilis (TPHA, VDRL)", fr: "Syphilis (TPHA, VDRL)" },
  { category: "lab", en: "Widal test", fr: "Sérodiagnostic de Widal et Félix" },
  { category: "lab", en: "Stool examination", fr: "Examen des selles (KAOP)" },
  { category: "lab", en: "Blood group and Rh", fr: "Groupe sanguin et rhésus" },
  { category: "lab", en: "Haemoglobin electrophoresis", fr: "Électrophorèse de l'hémoglobine" },
  { category: "lab", en: "Sputum for tuberculosis (GeneXpert)", fr: "Crachats pour tuberculose (GeneXpert)" },
  { category: "imaging", en: "Chest X-ray", fr: "Radiographie du thorax" },
  { category: "imaging", en: "X-ray of a limb", fr: "Radiographie d'un membre" },
  { category: "imaging", en: "Abdominal ultrasound", fr: "Échographie abdominale" },
  { category: "imaging", en: "Pelvic ultrasound", fr: "Échographie pelvienne" },
  { category: "imaging", en: "Pregnancy ultrasound", fr: "Échographie obstétricale" },
  { category: "imaging", en: "Heart ultrasound", fr: "Échographie cardiaque" },
  { category: "imaging", en: "Electrocardiogram (ECG)", fr: "Électrocardiogramme (ECG)" },
  { category: "imaging", en: "Head CT scan", fr: "Scanner cérébral" },
];

/** Exams whose name (in either language) has words starting with every word typed. */
export function searchExams(query: string, limit = 8): ExamEntry[] {
  const words = fold(query.trim()).split(/\s+/).filter(Boolean);
  if (words.join("").length < 2) return [];
  const match = (label: string) => {
    const parts = fold(label).split(/[^a-z0-9]+/);
    return words.every((w) => parts.some((p) => p.startsWith(w)));
  };
  return EXAM_STARTER.filter((e) => match(e.en) || match(e.fr)).slice(0, limit);
}
