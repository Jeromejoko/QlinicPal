import { useEffect, useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { FlowDialog } from "@/features/visits/FlowDialogs";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { listPatientAppointments, listSchedules, type CalendarAppointment, type ClinicianSchedule, type PatientAppointment } from "./api";
import { AppointmentPanel } from "./AppointmentPanel";

/**
 * Queue board buttons (queue-board-buttons.md): Reschedule or Cancel from a booked card's "⋯" menu. The calendar's own
 * appointment card opens on that action, in a popup: the same rules, the same history.
 */
export function BookedAppointmentDialog({ organizationId, appointmentId, patient, mode, title, onClose, onChanged }: {
  organizationId: string; appointmentId: string;
  patient: { id: string; patientNumber: string; familyName: string; givenNames: string };
  mode: "move" | "cancel"; title: string; onClose: () => void; onChanged: () => void;
}) {
  const { t } = useI18n();
  const [found, setFound] = useState<{ row: PatientAppointment; clinicians: ClinicianSchedule[] } | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      const rows = await listPatientAppointments(organizationId, patient.id);
      const row = rows.find((r) => r.id === appointmentId);
      if (!row) throw new Error("NOT_FOUND");
      const clinicians = mode === "move" ? await listSchedules(organizationId, row.facilityId) : [];
      return { row, clinicians };
    })().then((r) => { if (live) setFound(r); }, (caught: unknown) => { if (live) setError(errorMessageKey(caught)); });
    return () => { live = false; };
  }, [organizationId, appointmentId, patient.id, mode]);
  // The board reads itself again every few seconds: the patient's name comes from the card, not from this read.
  const appointment: CalendarAppointment | null = found && { ...found.row, patient: { ...patient, phone: null } };

  return (
    <FlowDialog title={title} onClose={onClose} testId="booked-appointment-dialog">
      {error ? <Alert>{t(error)}</Alert>
        : !found || !appointment ? <p className="text-muted">{t("common.loading")}</p>
        : (
          <AppointmentPanel organizationId={organizationId} timezone={found.row.timezone} appointment={appointment}
            clinicians={found.clinicians} canManage canArrive={false} canOpenRecord={false} initialMode={mode}
            onChanged={onChanged} onClose={onClose} />
        )}
    </FlowDialog>
  );
}
