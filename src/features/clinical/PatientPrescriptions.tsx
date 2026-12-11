import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { listPatientPrescriptions, type PatientPrescription } from "./notes-api";
import { MedicineLine } from "./PlanEditors";

/**
 * UX restructure PR 7: the patient's prescriptions, newest first (the latest signed version of each consultation with
 * medicines). Loaded when the tab is opened; that opening is written to the record's access list.
 */
export function PatientPrescriptions({ organizationId, patientId, onOpened }: {
  organizationId: string; patientId: string; onOpened?: () => void;
}) {
  const { t, locale } = useI18n();
  const [rows, setRows] = useState<PatientPrescription[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);

  useEffect(() => {
    let live = true;
    listPatientPrescriptions(organizationId, patientId).then((r) => { if (live) { setRows(r); onOpened?.(); } },
      (caught: unknown) => live && setError(errorMessageKey(caught)));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onOpened only refreshes the access list
  }, [organizationId, patientId]);

  const day = (r: PatientPrescription) =>
    new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { dateStyle: "medium", timeZone: r.timezone }).format(new Date(r.signedAt));

  return (
    <Card className="flex flex-col gap-3 p-5" data-testid="patient-prescriptions">
      <h2 className="text-lg font-bold">{t("file.prescriptions")}</h2>
      {error && <Alert>{t(error)}</Alert>}
      {!rows && !error && <p className="text-muted">{t("common.loading")}</p>}
      {rows && rows.length === 0 && <p className="text-muted">{t("file.noPrescriptions")}</p>}
      {rows && rows.length > 0 && (
        <ul className="flex flex-col divide-y divide-line-soft">
          {rows.map((r) => (
            <li key={r.noteId} className="flex flex-col gap-2 py-3" data-testid="patient-prescription">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <span className="font-semibold">{day(r)}</span>
                  <span className="text-sm text-muted"> · {[r.doctorName, r.facilityName].filter(Boolean).join(" · ")}</span>
                  {r.amended && <> {" "}<Badge tone="neutral">{t("file.amended")}</Badge></>}
                </span>
                <span className="flex gap-4">
                  <Link to={`/visits/${r.visitId}/notes`} className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:underline">
                    {t("file.openVisit")}
                  </Link>
                  <Link to={`/visits/${r.visitId}/notes/${r.noteId}/prescription`}
                    className="inline-flex min-h-11 items-center text-sm font-semibold text-brand hover:underline">
                    {t("rx.print")}
                  </Link>
                </span>
              </div>
              <ol className="flex flex-col gap-2 pl-1">
                {r.medicines.map((m, i) => {
                  const state = r.dispensing[i]?.state ?? "open";
                  return (
                    <li key={i} className="flex flex-col text-[15px]">
                      <MedicineLine t={t} item={m} />
                      {state !== "open" && (
                        <span><Badge tone={state === "done" ? "success" : state === "partial" ? "brand" : "neutral"}>
                          {t(`pharmacy.state.${state}`)}
                        </Badge></span>
                      )}
                    </li>
                  );
                })}
              </ol>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
