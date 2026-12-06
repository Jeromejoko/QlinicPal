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
