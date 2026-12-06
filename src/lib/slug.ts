/** "Clinique Espoir de Douala" -> "clinique-espoir-de-douala" (accents removed, max 40 characters). */
export function slugify(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
}

export const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{2,39}$/;
export const FACILITY_CODE_PATTERN = /^[A-Z0-9]{2,6}$/;

const SKIP_WORDS = new Set(["clinique", "clinic", "centre", "center", "cabinet", "de", "du", "des", "la", "le", "les", "the", "of", "medical", "medicale", "sante"]);

/**
 * Suggest a short site code from a name: "Clinique Espoir" -> "ESP", "Centre Médical Saint Luc" -> "SL".
 * The clinic can always change it.
 */
export function suggestFacilityCode(name: string): string {
  const words = slugify(name).split("-").filter(Boolean);
  const meaningful = words.filter((w) => !SKIP_WORDS.has(w));
  const source = meaningful.length > 0 ? meaningful : words;
  if (source.length === 0) return "";
  const code =
    source.length === 1 ? source[0]!.slice(0, 3) : source.slice(0, 3).map((w) => w[0]).join("");
  return code.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
}
