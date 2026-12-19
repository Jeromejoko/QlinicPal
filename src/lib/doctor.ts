import type { TranslationKey } from "@/lib/i18n";

type Translate = (key: TranslationKey, params?: Record<string, string | number>) => string;

/** A leading title typed into a name ("Dr", "Dr.", "Docteur", "Doctor"), possibly repeated. */
const TITLE = /^\s*(?:(?:dr|docteur|doctor)(?:\.\s*|\s+))+/i;

/** The name without a title. The server stores names this way (03.08b-queue-moves.md); this also covers older copies. */
export const withoutTitle = (name: string) => name.replace(TITLE, "").trim() || name.trim();

/** "Dr Tchoua": the one place the screens add the title, so a name never reads "Dr Dr". */
export const drName = (t: Translate, name: string) => t("common.dr", { name: withoutTitle(name) });
