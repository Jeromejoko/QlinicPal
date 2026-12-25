import { Button } from "@/components/ui/Button";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import { formatPhone } from "@/lib/phone";
import type { SimilarPatient } from "./api";
import { patientAge, patientName } from "./format";

/**
 * UAT-27: before saving a new patient, the records that may be the same person, each with "Use this patient", and one
 * "Register anyway" (families share phones). The same box at Patients → Register a patient, at check-in and at the lab.
 */
export function SamePatientWarning({ matches, onUse, onRegisterAnyway, busy = false }: {
  matches: SimilarPatient[]; onUse: (p: SimilarPatient) => void; onRegisterAnyway: () => void; busy?: boolean;
}) {
  const { t } = useI18n();
  const ops = useI18nArea("ops");
  if (!ops) return null;
  return (
    <div role="alertdialog" aria-labelledby="same-patient-title" data-testid="same-patient"
      className="flex flex-col gap-3 rounded-card border-2 border-warning bg-warning-soft p-4">
      <div>
        <h2 id="same-patient-title" className="text-lg font-bold">{t("register.similarTitle")}</h2>
        <p className="text-sm">{t("register.similarIntro")}</p>
      </div>
      <ul className="flex flex-col gap-2">
        {matches.map((p) => (
          <li key={p.id} data-testid="same-patient-row"
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface px-4 py-3">
            <span className="min-w-0">
              <span className="block font-semibold">{patientName(p)}</span>
              <span className="block text-sm text-muted">
                {t(`patients.sex.${p.sex}`)} · {patientAge(t, p)}{p.phone ? ` · ${formatPhone(p.phone)}` : ""}
                {" · "}<span className="font-mono">{p.patientNumber}</span>
              </span>
              <span className="block text-[13px] text-muted">{t(`register.reason.${p.reason}`)}</span>
            </span>
            <Button size="sm" onClick={() => onUse(p)}>{t("quick.useMatch")}</Button>
          </li>
        ))}
      </ul>
      <div>
        <Button variant="secondary" disabled={busy} onClick={onRegisterAnyway} data-testid="register-anyway">
          {t("quick.registerAnyway")}
        </Button>
      </div>
    </div>
  );
}
