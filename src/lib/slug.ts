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

/**
 * The clinic's web name, made from its name without asking (onboarding asks only for the name). Always valid; when the
 * name is taken, `attempt` 1, 2… adds a short number ("clinique-espoir-4821"). Shown, never changed, in Settings.
 */
export function clinicSlug(name: string, attempt = 0): string {
  let base = slugify(name);
  if (base.length < 3) base = base ? `${base}-clinique` : "clinique";
  if (attempt === 0) return base;
  const suffix = String(1000 + Math.floor(Math.random() * 9000));
  return `${base.slice(0, 40 - suffix.length - 1).replace(/-+$/, "")}-${suffix}`;
}

/** The first site's code, made from the clinic's name; always valid. It can be changed in Settings. */
export function siteCode(name: string): string {
  const code = suggestFacilityCode(name);
  return FACILITY_CODE_PATTERN.test(code) ? code : code.length === 1 ? `${code}01` : "SITE";
}
