import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { useMoney } from "@/features/billing/format";
import { mayArrive } from "@/features/visits/board";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import {
  bookUrl, listPatientAppointments, listSchedules, siteToday, type CalendarAppointment, type ClinicianSchedule, type PatientAppointment,
} from "./api";
import { AppointmentPanel, type PanelMode } from "./AppointmentPanel";
import { STATUS_TONE } from "./format";

export interface AppointmentsPatient {
  id: string; name: string; patientNumber: string; familyName: string; givenNames: string; phone: string | null;
}

/**
 * The patient's appointments (appointment-access.md). Upcoming, soonest first: date, time, doctor, reason and how it is
 * paid, with Move, Cancel and Take payment (the calendar's appointment card opens under the row). Past: date, doctor
 * and what happened (Done, Did not come, Cancelled).
 */
export function PatientAppointments({ organizationId, patient, canBook }: {
  organizationId: string; patient: AppointmentsPatient; canBook: boolean;
}) {
  const { t, locale } = useI18n();
  const ops = useI18nArea("ops");
  const { clinic } = useClinic();
  const money = useMoney();
  const has = (p: string) => clinic?.permissions.has(p) ?? false;
  const canArrive = mayArrive(has);
  const [rows, setRows] = useState<PatientAppointment[] | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [notice, setNotice] = useState<TranslationKey | null>(null);
  const [open, setOpen] = useState<{ id: string; mode: PanelMode } | null>(null);
  const [clinicians, setClinicians] = useState<{ facilityId: string; list: ClinicianSchedule[] } | null>(null);

  const load = useCallback(() => {
    listPatientAppointments(organizationId, patient.id).then(setRows, (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, patient.id]);
  useEffect(load, [load]);

  // Move needs the site's doctors and nurses (their hours); read once the card of an appointment opens.
  const openRow = rows?.find((r) => r.id === open?.id) ?? null;
  const openFacility = openRow?.facilityId ?? null;
  useEffect(() => {
    if (!openFacility || clinicians?.facilityId === openFacility) return;
    let live = true;
    listSchedules(organizationId, openFacility)
      .then((list) => { if (live) setClinicians({ facilityId: openFacility, list }); }, () => undefined);
    return () => { live = false; };
  }, [organizationId, openFacility, clinicians?.facilityId]);

  const fmt = locale === "fr" ? "fr-CM" : "en-GB";
  const book = bookUrl(patient);
  const upcoming = (rows ?? []).filter((r) => r.upcoming);
  const past = (rows ?? []).filter((r) => !r.upcoming).reverse();
  const when = (a: PatientAppointment) => new Intl.DateTimeFormat(fmt, { weekday: "short", day: "numeric", month: "short",
    year: "numeric", timeZone: a.timezone }).format(new Date(a.startsAt));
  const time = (a: PatientAppointment) => new Intl.DateTimeFormat(fmt, { hour: "2-digit", minute: "2-digit", timeZone: a.timezone })
    .format(new Date(a.startsAt));
  const dayLink = (a: PatientAppointment) => `/appointments?date=${siteToday(a.timezone, new Date(a.startsAt))}`;
  const currency = clinic?.defaultCurrency ?? "XAF";
  const payment = (a: PatientAppointment) =>
    a.payChoice === "paid" && a.money === "held" ? <Badge tone="success">{t("prepay.paidAmount", { amount: money(a.prepaidMinor, currency) })}</Badge>
      : a.payChoice === "invoiced" ? <Badge tone="neutral">{a.payerName ? t("prepay.invoicedTo", { name: a.payerName }) : t("prepay.choice.invoiced")}</Badge>
      : a.payChoice === "free" ? <Badge tone="neutral">{t("prepay.choice.free")}</Badge>
      : <span className="text-sm text-muted">{t("prepay.notSet")}</span>;
  const asCalendar = (a: PatientAppointment): CalendarAppointment => ({
    ...a, patient: { patientNumber: patient.patientNumber, familyName: patient.familyName, givenNames: patient.givenNames, phone: patient.phone },
  });

  return (
    <Card className="flex flex-col gap-3 p-4 sm:p-5" data-testid="patient-appointments">
      {/* UAT-34: title, status, action on one row; none is that row alone. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <h2 className="text-base font-bold">{t("appt.patientTitle")}</h2>
        <span className="min-w-0 flex-1 text-[15px] text-muted">{rows && ops && rows.length === 0 ? t("appt.patientNone") : null}</span>
        {canBook && <Link to={book} className="inline-flex min-h-11 items-center text-sm font-semibold text-brand-hover underline">{t("appt.bookFor")}</Link>}
      </div>
      {error && <p className="text-danger">{t(error)}</p>}
      {notice && <p role="status" className="font-semibold text-success">{t(notice)}</p>}
      {(!rows || !ops) && !error && <p className="text-muted">{t("common.loading")}</p>}
      {rows && ops && rows.length > 0 && (
        <>
          <section className="flex flex-col gap-2" data-testid="appointments-upcoming" aria-label={t("access.upcoming")}>
            <h3 className="font-bold">{t("access.upcoming")}</h3>
            {upcoming.length === 0 && <p className="text-sm text-muted">{t("access.noUpcoming")}</p>}
            <ul className="flex flex-col">
              {upcoming.map((a) => {
                const isToday = siteToday(a.timezone) === siteToday(a.timezone, new Date(a.startsAt));
                return (
                  <li key={a.id} className="flex flex-col gap-2 border-t border-line-soft py-3 first:border-t-0" data-testid="upcoming-appointment">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <Link to={dayLink(a)} className="font-semibold hover:underline">
                          {when(a)} · <span className="tabular-nums">{time(a)}</span>
                        </Link>
                        <span className="text-[15px] text-muted">
                          {a.clinicianName} · {t(`visitType.${a.type}`)}{a.note ? ` · ${t("access.note", { note: a.note })}` : ""}
                        </span>
                      </div>
                      <span className="flex items-center gap-2" data-testid="upcoming-payment">
                        <span className="text-sm text-muted">{t("prepay.status")}:</span>{payment(a)}
                      </span>
                    </div>
                    {open?.id !== a.id && (canBook || canArrive) && (
                      <div className="flex flex-wrap gap-2">
                        {canBook && <Button variant="secondary" size="sm" onClick={() => { setNotice(null); setOpen({ id: a.id, mode: "move" }); }}
                          aria-label={`${t("appt.move")} · ${when(a)}`}>{t("appt.move")}</Button>}
                        {canBook && <Button variant="secondary" size="sm" onClick={() => { setNotice(null); setOpen({ id: a.id, mode: "cancel" }); }}
                          aria-label={`${t("appt.cancel")} · ${when(a)}`}>{t("appt.cancel")}</Button>}
                        {canArrive && !isToday && a.payChoice !== "paid" && (
                          <Button size="sm" onClick={() => { setNotice(null); setOpen({ id: a.id, mode: "pay" }); }} data-testid="upcoming-take-payment"
                            aria-label={`${t(a.payChoice ? "prepay.change" : "prepay.take")} · ${when(a)}`}>
                            {t(a.payChoice ? "prepay.change" : "prepay.take")}
                          </Button>
                        )}
                        {canArrive && isToday && (
                          <Link to={`/visits?focus=${encodeURIComponent(a.id)}`} className="inline-flex min-h-9 items-center text-sm font-semibold text-brand-hover underline">
                            {t("today.next.openInQueue")}
                          </Link>
                        )}
                      </div>
                    )}
                    {open?.id === a.id && (open.mode !== "move" || clinicians?.facilityId === a.facilityId) && (
                      <AppointmentPanel key={`${a.id}:${open.mode}`} organizationId={organizationId} timezone={a.timezone}
                        appointment={asCalendar(a)} clinicians={clinicians?.facilityId === a.facilityId ? clinicians.list : []}
                        canManage={canBook} canArrive={canArrive} canOpenRecord={false} initialMode={open.mode}
                        onClose={() => setOpen(null)}
                        onChanged={(n) => { setOpen(null); setNotice(n); load(); }} />
                    )}
                  </li>
                );
              })}
            </ul>
          </section>

          <section className="flex flex-col gap-2" data-testid="appointments-past" aria-label={t("access.past")}>
            <h3 className="font-bold">{t("access.past")}</h3>
            {past.length === 0 && <p className="text-sm text-muted">{t("access.noPast")}</p>}
            <ul className="flex flex-col">
              {past.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft py-2 first:border-t-0"
                  data-testid="past-appointment">
                  <span>
                    <Link to={dayLink(a)} className="font-semibold hover:underline">{when(a)}</Link>
                    <span className="text-muted"> · {a.clinicianName}</span>
                  </span>
                  <Badge tone={STATUS_TONE[a.status]}>{a.status === "checked_in" ? t("access.done") : t(`apptStatus.${a.status}`)}</Badge>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </Card>
  );
}
