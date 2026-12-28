import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { listPatientAppointments, type PatientAppointment } from "@/features/appointments/api";
import type { Clinical } from "@/features/clinical/api";
import { Allergies, AllergyLine, ItemList } from "@/features/clinical/ClinicalCard";
import { SidePart, textLink } from "@/features/clinical/parts";
import { FlowDialog } from "@/features/visits/FlowDialogs";
import { drName } from "@/lib/doctor";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";

/** The links to the other parts of the file: under the side column, or after the visits on a phone. */
export function PatientLinks({ links }: { links: { view: string; label: TranslationKey }[] }) {
  const { t } = useI18n();
  const { state } = useLocation() as { state: unknown };
  return (
    <nav aria-label={t("rec.fileParts")} className="flex flex-col items-start" data-testid="patient-links">
      {links.map((l) => <Link key={l.view} to={`?tab=${l.view}`} state={state} className={`${textLink} text-[15px]`}>{t(l.label)}</Link>)}
    </nav>
  );
}

/**
 * Beside the visits (docs/design/screen-standard/8-patient.png): allergies and current medicines for nurses and doctors, and
 * the next appointment. Texts of the "ops" area, loaded by the page.
 */
export function PatientSide({ organizationId, patientId, medical, appointments }: {
  organizationId: string; patientId: string;
  /** For nurses and doctors only. */
  medical: { clinical: Clinical | null; error: TranslationKey | null; canWrite: boolean; onChange: (c: Clinical) => void } | null;
  appointments: boolean;
}) {
  const { t, locale } = useI18n();
  // The search the patient was found with, for the way back to the list.
  const { state } = useLocation() as { state: unknown };
  const [open, setOpen] = useState<"allergies" | "medicines" | null>(null);
  const [next, setNext] = useState<{ row: PatientAppointment | null; error: TranslationKey | null } | null>(null);
  useEffect(() => {
    if (!appointments) return;
    let live = true;
    listPatientAppointments(organizationId, patientId).then(
      (rows) => { if (live) setNext({ row: rows.find((r) => r.upcoming) ?? null, error: null }); },
      (caught: unknown) => { if (live) setNext({ row: null, error: errorMessageKey(caught) }); });
    return () => { live = false; };
  }, [organizationId, patientId, appointments]);

  const clinical = medical?.clinical ?? null;
  const takes = (clinical?.items ?? []).filter((i) => i.kind === "medication" && i.status !== "stopped").map((i) => i.label);
  const change = (which: "allergies" | "medicines", about: TranslationKey) => medical?.canWrite && clinical ? (
    <button type="button" className={`${textLink} text-sm`} aria-label={`${t("rec.change")} · ${t(about)}`} onClick={() => setOpen(which)}>{t("rec.change")}</button>
  ) : null;
  const fmt = locale === "fr" ? "fr-CM" : "en-GB";
  const when = (a: PatientAppointment) => new Intl.DateTimeFormat(fmt, { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit",
    timeZone: a.timezone }).format(new Date(a.startsAt));

  return (
    <aside className="flex flex-col gap-5" data-testid="patient-side">
      {medical && (
        <>
          <SidePart title={t("clinical.allergies")} testId="side-allergies" action={change("allergies", "clinical.allergies")}>
            {clinical ? <AllergyLine clinical={clinical} />
              // Never silent: nothing here must mean nothing on file, not a failed download.
              : medical.error ? <div data-testid="allergies-unknown"><Alert>{t("rec.allergiesUnknown")}</Alert></div>
                : <p className="text-muted">{t("common.loading")}</p>}
          </SidePart>
          {clinical && (
            <SidePart title={t("rec.medicines")} testId="side-medicines" action={change("medicines", "rec.medicines")}>
              <p className="text-[15px] text-muted">{takes.length > 0 ? takes.join(", ") : t("rec.noMedicines")}</p>
            </SidePart>
          )}
        </>
      )}
      {appointments && (
        <SidePart title={t("rec.nextAppointment")} testId="side-appointment">
          {next?.error ? <p className="text-danger">{t(next.error)}</p> : !next ? <p className="text-muted">{t("common.loading")}</p>
            : next.row ? <p className="text-[15px] text-muted">{when(next.row)}<br />{drName(t, next.row.clinicianName)}</p>
              : <p className="text-[15px] text-muted">{t("rec.noAppointment")}</p>}
          <Link to="?tab=appointments" state={state} className={`${textLink} self-start text-[15px]`}>{t("rec.allAppointments")}</Link>
        </SidePart>
      )}
      {open === "allergies" && medical && clinical && (
        <FlowDialog title={t("clinical.allergies")} onClose={() => setOpen(null)} testId="allergies-dialog" wide>
          <Allergies organizationId={organizationId} patientId={patientId} clinical={clinical} canWrite onChange={medical.onChange} />
        </FlowDialog>
      )}
      {open === "medicines" && medical && clinical && (
        <FlowDialog title={t("rec.medicines")} onClose={() => setOpen(null)} testId="medicines-dialog" wide>
          <ItemList organizationId={organizationId} patientId={patientId} kinds={["medication"]} title="clinical.medications"
            empty="clinical.noMedications" clinical={clinical} canWrite onChange={medical.onChange} />
        </FlowDialog>
      )}
    </aside>
  );
}
