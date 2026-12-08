import { sameDrugFamily } from "./drug-families";

/**
 * 05.07: a short starter list of ICD-10 codes common in outpatient clinics. The codes are WHO ICD-10; the labels are
 * our own short wording. The full list waits for the ICD-10 version and licence decision (docs/02 §9, TD-081).
 * Doctors can always type a diagnosis without a code.
 */
export interface Icd10Entry { code: string; en: string; fr: string }

export const ICD10_STARTER: readonly Icd10Entry[] = [
  { code: "B54", en: "Malaria, unspecified", fr: "Paludisme, sans précision" },
  { code: "B50.9", en: "Falciparum malaria", fr: "Paludisme à P. falciparum" },
  { code: "A01.0", en: "Typhoid fever", fr: "Fièvre typhoïde" },
  { code: "A90", en: "Dengue fever", fr: "Dengue" },
  { code: "A09", en: "Infectious gastroenteritis", fr: "Gastro-entérite infectieuse" },
  { code: "A06.0", en: "Acute amoebic dysentery", fr: "Dysenterie amibienne aiguë" },
  { code: "B82.9", en: "Intestinal parasites", fr: "Parasitose intestinale" },
  { code: "B37.3", en: "Vaginal candidiasis", fr: "Candidose vulvo-vaginale" },
  { code: "B35.4", en: "Ringworm of the body (tinea corporis)", fr: "Dermatophytose du corps (teigne)" },
  { code: "B86", en: "Scabies", fr: "Gale" },
  { code: "B20", en: "HIV disease", fr: "Maladie due au VIH" },
  { code: "A15.0", en: "Pulmonary tuberculosis", fr: "Tuberculose pulmonaire" },
  { code: "A53.9", en: "Syphilis", fr: "Syphilis" },
  { code: "A54.9", en: "Gonorrhoea", fr: "Gonococcie" },
  { code: "J00", en: "Common cold", fr: "Rhinopharyngite (rhume)" },
  { code: "J02.9", en: "Acute pharyngitis", fr: "Pharyngite aiguë" },
  { code: "J03.9", en: "Acute tonsillitis", fr: "Angine (amygdalite aiguë)" },
  { code: "J01.9", en: "Acute sinusitis", fr: "Sinusite aiguë" },
  { code: "J06.9", en: "Upper respiratory infection", fr: "Infection des voies respiratoires hautes" },
  { code: "J11.1", en: "Influenza", fr: "Grippe" },
  { code: "J18.9", en: "Pneumonia", fr: "Pneumonie" },
  { code: "J20.9", en: "Acute bronchitis", fr: "Bronchite aiguë" },
  { code: "J45.9", en: "Asthma", fr: "Asthme" },
  { code: "H10.9", en: "Conjunctivitis", fr: "Conjonctivite" },
  { code: "H66.9", en: "Middle ear infection (otitis media)", fr: "Otite moyenne" },
  { code: "K29.7", en: "Gastritis", fr: "Gastrite" },
  { code: "K30", en: "Dyspepsia", fr: "Dyspepsie" },
  { code: "K21.9", en: "Acid reflux (GERD)", fr: "Reflux gastro-œsophagien" },
  { code: "K59.0", en: "Constipation", fr: "Constipation" },
  { code: "K35.8", en: "Acute appendicitis", fr: "Appendicite aiguë" },
  { code: "N39.0", en: "Urinary tract infection", fr: "Infection urinaire" },
  { code: "N76.0", en: "Acute vaginitis", fr: "Vaginite aiguë" },
  { code: "N73.9", en: "Pelvic inflammatory disease", fr: "Infection génitale haute" },
  { code: "N94.6", en: "Painful periods", fr: "Règles douloureuses (dysménorrhée)" },
  { code: "Z34.9", en: "Normal pregnancy follow-up", fr: "Suivi de grossesse normale" },
  { code: "Z30.0", en: "Contraception advice", fr: "Conseil en contraception" },
  { code: "Z00.0", en: "General check-up", fr: "Bilan de santé" },
  { code: "I10", en: "High blood pressure", fr: "Hypertension artérielle" },
  { code: "E11.9", en: "Type 2 diabetes", fr: "Diabète de type 2" },
  { code: "E10.9", en: "Type 1 diabetes", fr: "Diabète de type 1" },
  { code: "E66.9", en: "Obesity", fr: "Obésité" },
  { code: "E86", en: "Dehydration", fr: "Déshydratation" },
  { code: "D50.9", en: "Iron deficiency anaemia", fr: "Anémie par carence en fer" },
  { code: "D64.9", en: "Anaemia", fr: "Anémie" },
  { code: "D57.0", en: "Sickle cell disease with crisis", fr: "Drépanocytose avec crise" },
  { code: "D57.1", en: "Sickle cell disease without crisis", fr: "Drépanocytose sans crise" },
  { code: "R50.9", en: "Fever", fr: "Fièvre" },
  { code: "R51", en: "Headache", fr: "Céphalée (mal de tête)" },
  { code: "R10.4", en: "Abdominal pain", fr: "Douleur abdominale" },
  { code: "R05", en: "Cough", fr: "Toux" },
  { code: "R11", en: "Nausea and vomiting", fr: "Nausées et vomissements" },
  { code: "M54.5", en: "Low back pain", fr: "Lombalgie" },
  { code: "M25.5", en: "Joint pain", fr: "Douleur articulaire" },
  { code: "M79.1", en: "Muscle pain", fr: "Douleur musculaire (myalgie)" },
  { code: "L30.9", en: "Dermatitis", fr: "Dermatite" },
  { code: "L01.0", en: "Impetigo", fr: "Impétigo" },
  { code: "L50.9", en: "Hives (urticaria)", fr: "Urticaire" },
  { code: "G43.9", en: "Migraine", fr: "Migraine" },
  { code: "F41.9", en: "Anxiety", fr: "Anxiété" },
  { code: "F32.9", en: "Depression", fr: "Dépression" },
  { code: "T14.1", en: "Open wound", fr: "Plaie" },
  { code: "T30.0", en: "Burn", fr: "Brûlure" },
  { code: "S93.4", en: "Ankle sprain", fr: "Entorse de la cheville" },
];

/** Lower case without accents, for searching. */
export const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Codes that start with the query, or whose label (in either language) has words starting with every word typed. */
export function searchIcd10(query: string, limit = 8): Icd10Entry[] {
  const q = fold(query.trim());
  if (q.length < 2) return [];
  const code = q.replace(/\./g, "").toUpperCase();
  const words = q.split(/\s+/);
  const byLabel = (label: string) => {
    const parts = fold(label).split(/[^a-z0-9]+/);
    return words.every((w) => parts.some((p) => p.startsWith(w)));
  };
  const hits = ICD10_STARTER.filter((e) => e.code.replace(".", "").startsWith(code) || byLabel(e.en) || byLabel(e.fr));
  const codeFirst = (e: Icd10Entry) => Number(!e.code.replace(".", "").startsWith(code));
  return [...hits].sort((a, b) => codeFirst(a) - codeFirst(b)).slice(0, limit);
}

/**
 * The patient's allergies a medicine name seems to match: the same name, or a word of 4 letters or more of one found
 * in the other, ignoring accents and case; or a medicine of the same drug family, or of a family with known
 * cross-reactions (TD-083, `drug-families.ts`). A help only: allergies are free text (TD-072).
 */
export function allergyMatches(medicine: string, allergies: readonly string[]): string[] {
  const m = fold(medicine);
  const mWords = m.split(/[^a-z0-9]+/).filter((w) => w.length >= 4);
  return allergies.filter((a) => {
    const f = fold(a);
    return f.trim() === m.trim() || f.split(/[^a-z0-9]+/).some((w) => w.length >= 4 && m.includes(w)) || mWords.some((w) => f.includes(w))
      || sameDrugFamily(medicine, a);
  });
}
