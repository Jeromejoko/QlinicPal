import { ageInYears } from "@/lib/age";
import type { TranslationKey } from "@/lib/i18n";
import type { PatientSummary } from "./api";

type T = (key: TranslationKey, params?: Record<string, string | number>) => string;

/** "NGO TESTA Hélène": family name in capitals first, as on Cameroonian documents. */
export const patientName = (p: Pick<PatientSummary, "familyName" | "givenNames">) =>
  `${p.familyName.toLocaleUpperCase("fr")} ${p.givenNames}`;

/** "34 ans" or "≈ 40 ans" when the age was estimated; "—" when unknown. */
export function patientAge(t: T, p: Pick<PatientSummary, "dateOfBirth" | "dobIsEstimated">): string {
  if (!p.dateOfBirth) return "—";
  const years = ageInYears(p.dateOfBirth);
  return p.dobIsEstimated ? t("patients.ageApprox", { years }) : t("patients.age", { years });
}

/** "Ngo Testa Hélène": each word with one capital, for the queue board's small cards (ADR 0007: Title Case on board
 *  cards only; documents keep the family name in capitals). Hyphens and apostrophes start a new capital. */
export const titleCaseName = (p: Pick<PatientSummary, "familyName" | "givenNames">) =>
  `${p.familyName} ${p.givenNames}`.trim().split(/\s+/)
    .map((word) => word.toLocaleLowerCase("fr").replace(/(^|[-'’])(\p{L})/gu, (_m, sep: string, ch: string) => sep + ch.toLocaleUpperCase("fr")))
    .join(" ");

/** "41 y" or "≈ 41 y"; null when the age is unknown (the board omits it rather than show "—"). */
export function knownAge(t: T, p: Pick<PatientSummary, "dateOfBirth" | "dobIsEstimated">): string | null {
  return p.dateOfBirth ? patientAge(t, p) : null;
}
