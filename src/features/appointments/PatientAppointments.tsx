import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { listPatientAppointments, siteToday, type PatientAppointment } from "./api";
import { STATUS_TONE } from "./format";

/** The patient's appointments, from a month ago on, with a link to book another (03.03). */
export function PatientAppointments({ organizationId, patient, canBook }: {
  organizationId: string; patient: { id: string; name: string; patientNumber: string }; canBook: boolean;
}) {
  const { t, locale } = useI18n();
  const [rows, setRows] = useState<PatientAppointment[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);

  useEffect(() => {
    listPatientAppointments(organizationId, patient.id).then(setRows, (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, patient.id]);

  const fmt = locale === "fr" ? "fr-CM" : "en-GB";
  const book = `/appointments/book?${new URLSearchParams({ patient: patient.id, name: patient.name, number: patient.patientNumber })}`;
  return (
    <Card className="flex flex-col gap-3 p-5" data-testid="patient-appointments">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-bold">{t("appt.patientTitle")}</h2>
        {canBook && <Link to={book} className="inline-flex min-h-11 items-center text-sm font-semibold text-brand-hover underline">{t("appt.bookFor")}</Link>}
      </div>
      {error && <p className="text-danger">{t(error)}</p>}
      {!rows && !error && <p className="text-muted">{t("common.loading")}</p>}
      {rows && rows.length === 0 && <p className="text-muted">{t("appt.patientNone")}</p>}
      {rows && rows.length > 0 && (
        <ul className="flex flex-col">
          {rows.map((a) => {
            const when = new Intl.DateTimeFormat(fmt, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
              timeZone: a.timezone }).format(new Date(a.startsAt));
            return (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft py-2 first:border-t-0">
                <span>
                  <Link to={`/appointments?date=${siteToday(a.timezone, new Date(a.startsAt))}`} className="font-semibold hover:underline">{when}</Link>
                  <span className="text-muted"> · {a.clinicianName} · {t(`visitType.${a.type}`)} · {a.facilityName}</span>
                </span>
                <Badge tone={STATUS_TONE[a.status]}>{t(`apptStatus.${a.status}`)}</Badge>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
