/**
 * TD-083: a starter list of drug families, so the allergy warning also catches a medicine of the same family as an
 * allergy (an allergy to "Pénicilline" warns for "Amoxicilline 500 mg"). Allergies and medicines are still free text
 * (TD-072): this is a help for the prescriber, never a guarantee. The list must be reviewed by a pharmacist or doctor
 * before it is relied on (TD-180).
 *
 * Every stem is lowercase without accents and is matched against the START of a word, so one stem covers the French
 * and English spellings ("amoxicillin" matches "amoxicilline"). `exact` words must be the whole word (short ones such as
 * "ains" that would otherwise match other words). `related` families also warn, because of possible cross-reactions.
 */
export interface DrugFamily {
  id: string;
  /** Words that name the family itself, in an allergy ("pénicillines", "AINS", "sulfamides"). */
  names: readonly string[];
  /** Medicines of the family: generic names and common brands. */
  members: readonly string[];
  exact?: readonly string[];
  related?: readonly string[];
}

export const DRUG_FAMILIES: readonly DrugFamily[] = [
  {
    id: "penicillins",
    names: ["penicillin", "lactam"],
    members: ["penicillin", "amoxicillin", "ampicillin", "cloxacillin", "flucloxacillin", "oxacillin", "piperacillin",
      "ticarcillin", "pivmecillinam", "benzathin", "extencillin", "oracillin", "augmentin", "clamoxyl", "amoxiclav"],
    related: ["cephalosporins", "carbapenems"],
  },
  {
    id: "cephalosporins",
    names: ["cephalosporin", "cefalosporin", "lactam"],
    members: ["cef", "ceph", "rocephin", "oroken", "zinnat"],
    related: ["penicillins", "carbapenems"],
  },
  {
    id: "carbapenems",
    names: ["carbapenem", "lactam"],
    members: ["imipenem", "meropenem", "ertapenem", "tienam"],
    related: ["penicillins", "cephalosporins"],
  },
  {
    id: "sulfonamides",
    names: ["sulfamid", "sulfonamid", "sulphonamid"],
    exact: ["sulfa", "sulpha"],
    members: ["sulfamethox", "sulfadox", "sulfadiaz", "sulfasalaz", "sulfaguan", "cotrimoxazol", "trimoxazol", "bactrim",
      "fansidar", "eusaprim"],
  },
  {
    id: "nsaids",
    names: ["antiinflammatoires non", "nonsteroid"],
    exact: ["ains", "nsaid", "nsaids"],
    members: ["ibuprofen", "diclofenac", "ketoprofen", "naproxen", "flurbiprofen", "piroxicam", "meloxicam",
      "indometacin", "indomethacin", "aspirin", "acetylsalicyl", "celecoxib", "etoricoxib", "nimesulid", "mefenam",
      "brufen", "advil", "nurofen", "voltaren", "profenid", "aspegic", "kardegic"],
  },
  {
    id: "quinolones",
    names: ["quinolon", "fluoroquinolon"],
    members: ["ciproflox", "levoflox", "oflox", "norflox", "moxiflox", "peflox", "nalidix", "ciflox", "tavanic"],
  },
  {
    id: "macrolides",
    names: ["macrolid"],
    members: ["erythromycin", "azithromycin", "clarithromycin", "roxithromycin", "spiramycin", "josamycin",
      "zithromax", "rovamycin"],
  },
  {
    id: "tetracyclines",
    names: ["tetracyclin", "cyclines"],
    members: ["tetracyclin", "doxycyclin", "minocyclin", "vibramycin"],
  },
  {
    id: "aminoglycosides",
    names: ["aminosid", "aminoglycosid"],
    members: ["gentamicin", "amikacin", "streptomycin", "tobramycin", "kanamycin", "neomycin"],
  },
  {
    id: "opioids",
    names: ["opioid", "opiac", "morphinique"],
    members: ["morphin", "codein", "tramadol", "pethidin", "fentanyl", "oxycodon", "hydrocodon", "dihydrocodein",
      "topalgic", "codoliprane"],
  },
];

const foldText = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const wordsOf = (s: string) => foldText(s).split(/[^a-z0-9]+/).filter(Boolean);
/** "anti-inflammatoires non stéroïdiens" → "antiinflammatoires non steroidiens": hyphens joined, words kept apart. */
const phraseOf = (s: string) => ` ${foldText(s).replace(/-/g, "").split(/[^a-z0-9]+/).filter(Boolean).join(" ")}`;

function hasStem(words: readonly string[], phrase: string, stems: readonly string[]) {
  // A one-word stem may start a word either side of a hyphen ("co-trimoxazole") or the joined word ("non-steroidal").
  return stems.some((stem) => stem.includes(" ") ? phrase.includes(` ${stem}`)
    : words.some((w) => w.startsWith(stem)) || phrase.includes(` ${stem}`));
}

/** The families a medicine belongs to. */
export function familiesOfMedicine(medicine: string): DrugFamily[] {
  const words = wordsOf(medicine);
  const phrase = phraseOf(medicine);
  return DRUG_FAMILIES.filter((f) => hasStem(words, phrase, f.members));
}

/** The families an allergy points to: by the family's name ("pénicillines", "AINS") or by one of its medicines. */
export function familiesOfAllergy(allergy: string): DrugFamily[] {
  const words = wordsOf(allergy);
  const phrase = phraseOf(allergy);
  return DRUG_FAMILIES.filter((f) => hasStem(words, phrase, f.names) || hasStem(words, phrase, f.members)
    || (f.exact ?? []).some((e) => words.includes(e)));
}

/** True when the medicine is of the allergy's family, or of a family with known cross-reactions. */
export function sameDrugFamily(medicine: string, allergy: string): boolean {
  const ofMedicine = familiesOfMedicine(medicine);
  if (ofMedicine.length === 0) return false;
  const near = new Set(ofMedicine.flatMap((f) => [f.id, ...(f.related ?? [])]));
  return familiesOfAllergy(allergy).some((f) => near.has(f.id));
}
