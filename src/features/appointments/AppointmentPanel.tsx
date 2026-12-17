import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { SelectField, TextField } from "@/components/ui/Field";
import { formatPhone } from "@/lib/phone";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import { useClinic } from "@/lib/clinic-context";
import { incompletePatients } from "@/features/patients/api";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import {
  APPOINTMENT_CANCEL_REASONS, APPOINTMENT_TYPES, bookAppointment, cancelAppointment, markNoShow,
  rescheduleAppointment, siteTime, siteToday, type AppointmentCancelReason, type AppointmentType, type CalendarAppointment,
  type ClinicianSchedule,
} from "./api";
import { STATUS_TONE } from "./format";
import { buttonClass } from "@/components/ui/styles";
import { PatientPicker, SlotPicker, type ChosenPatient, type ChosenSlot } from "./Pickers";

type Mode = null | "move" | "cancel";

/**
 * One appointment: details and what can be done with it (03.03, 03.04). Reception flow (reception-queue.md): taking the
 * payment is the arrival, so "Take payment" opens the queue's arrival dialog for this appointment.
 */
export function AppointmentPanel({ organizationId, timezone, appointment, clinicians, canManage, canArrive, canOpenRecord,
  onChanged, onClose }: {
  organizationId: string; timezone: string; appointment: CalendarAppointment; clinicians: ClinicianSchedule[];
  canManage: boolean; canArrive: boolean; canOpenRecord: boolean;
  onChanged: (notice: TranslationKey) => void; onClose: () => void;
}) {
  const { t } = useI18n();
  const a = appointment;
  const [mode, setMode] = useState<Mode>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestKey, setRequestKey] = useState(newIdempotencyKey);
  const [slot, setSlot] = useState<ChosenSlot | null>(null);
  const [reason, setReason] = useState<AppointmentCancelReason>("patient_request");
  const booked = a.status === "booked";
  const isToday = siteToday(timezone) === siteToday(timezone, new Date(a.startsAt));
  const [loadedAt] = useState(() => Date.now());
  const started = new Date(a.startsAt).getTime() <= loadedAt;

  function open(next: Mode) {
    setMode(next);
    setError(null);
    setRequestKey(newIdempotencyKey());
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
    setBusy(false);
  }

  const submitMove = (event: FormEvent) => {
    event.preventDefault();
    if (!slot) return;
    void run(async () => {
      await rescheduleAppointment(organizationId, a, slot.membershipId, slot.startsAt, requestKey);
      onChanged("appt.moved");
    });
  };
  const submitCancel = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      await cancelAppointment(organizationId, a, reason, requestKey);
      onChanged("appt.cancelled");
    });
  };

  return (
    <Card className="flex flex-col gap-4 p-5" data-testid="appointment-panel">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-muted">
            {siteTime(a.startsAt, timezone)}–{siteTime(a.endsAt, timezone)} · {a.clinicianName}
          </p>
          <h2 className="text-xl font-bold">
            {canOpenRecord
              ? <Link to={`/patients/${a.patientId}`} className="hover:underline">{a.patient.familyName.toUpperCase()} {a.patient.givenNames}</Link>
              : <>{a.patient.familyName.toUpperCase()} {a.patient.givenNames}</>}
          </h2>
          <p className="flex flex-wrap gap-x-3 text-[15px] text-muted">
            <span className="font-mono text-ink">{a.patient.patientNumber}</span>
            {a.patient.phone && <span>{formatPhone(a.patient.phone)}</span>}
            <span>{t(`visitType.${a.type}`)}</span>
            {a.rescheduleCount > 0 && <span>{t("appt.movedTimes", { count: a.rescheduleCount })}</span>}
          </p>
          {a.note && <p className="mt-1 text-[15px]">{t("appt.noteShown", { note: a.note })}</p>}
        </div>
        <div className="flex items-center gap-2">
          <Badge tone={STATUS_TONE[a.status]}>{t(`apptStatus.${a.status}`)}</Badge>
          <Button variant="secondary" size="sm" onClick={onClose}>{t("appt.close")}</Button>
        </div>
      </div>
      {booked && !a.fits && <Alert>{t("appt.outsideHours")}</Alert>}
      {error && <Alert>{t(error)}</Alert>}

      {booked && mode === null && (
        <div className="flex flex-wrap gap-3">
          {canArrive && isToday && (
            <Link to={`/visits?focus=${encodeURIComponent(a.id)}`} className={buttonClass()} data-testid="appt-open-in-queue">
              {t("today.next.openInQueue")}
            </Link>
          )}
          {canManage && <Button variant="secondary" onClick={() => open("move")}>{t("appt.move")}</Button>}
          {canManage && started && (
            <Button variant="secondary" disabled={busy}
              onClick={() => void run(async () => { await markNoShow(organizationId, a, newIdempotencyKey()); onChanged("appt.noShowDone"); })}>
              {t("appt.noShow")}
            </Button>
          )}
          {canManage && <Button variant="danger" onClick={() => open("cancel")}>{t("appt.cancel")}</Button>}
        </div>
      )}

      {mode === "move" && (
        <form onSubmit={submitMove} aria-label={t("appt.moveTitle")} className="flex flex-col gap-4 border-t border-line-soft pt-4">
          <h3 className="font-bold">{t("appt.moveTitle")}</h3>
          <SlotPicker organizationId={organizationId} facilityId={a.facilityId} timezone={timezone} clinicians={clinicians}
            initial={{ membershipId: a.membershipId, date: siteToday(timezone, new Date(a.startsAt)) }} onChoose={setSlot} />
          <div className="flex flex-wrap justify-end gap-3">
            <Button variant="secondary" onClick={() => setMode(null)}>{t("common.cancel")}</Button>
            <Button type="submit" disabled={busy || !slot}>
              {slot ? t("appt.moveTo", { time: siteTime(slot.startsAt, timezone), name: slot.clinicianName }) : t("appt.move")}
            </Button>
          </div>
        </form>
      )}

      {mode === "cancel" && (
        <form onSubmit={submitCancel} aria-label={t("appt.cancelTitle")} className="flex flex-wrap items-end gap-3 border-t border-line-soft pt-4">
          <div className="min-w-56 flex-1">
            <SelectField label={t("appt.cancelReason")} value={reason} onChange={(e) => setReason(e.target.value as AppointmentCancelReason)}>
              {APPOINTMENT_CANCEL_REASONS.map((r) => <option key={r} value={r}>{t(`apptCancel.${r}`)}</option>)}
            </SelectField>
          </div>
          <Button variant="secondary" onClick={() => setMode(null)}>{t("appt.keep")}</Button>
          <Button type="submit" variant="danger" disabled={busy}>{t("appt.cancelConfirm")}</Button>
        </form>
      )}
    </Card>
  );
}

/** 03.03: book a patient. With a slot (from the calendar) or a patient (from the record) already chosen. */
export function BookForm({ organizationId, facilityId, timezone, clinicians, slot: initialSlot, patient: initialPatient, onDone, onCancel }: {
  organizationId: string; facilityId: string; timezone: string; clinicians: ClinicianSchedule[];
  slot?: ChosenSlot; patient?: ChosenPatient; onDone: (startsAt: string) => void; onCancel: () => void;
}) {
  const { t, locale } = useI18n();
  const { clinic } = useClinic();
  const [patient, setPatient] = useState<ChosenPatient | null>(initialPatient ?? null);
  const [slot, setSlot] = useState<ChosenSlot | null>(initialSlot ?? null);
  const [type, setType] = useState<AppointmentType>("consultation");
  const [note, setNote] = useState("");
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestKey, setRequestKey] = useState(newIdempotencyKey);
  const when = new Intl.DateTimeFormat(locale === "fr" ? "fr-CM" : "en-GB", { weekday: "long", day: "numeric", month: "long",
    hour: "2-digit", minute: "2-digit", timeZone: timezone });

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!patient || !slot) return;
    setBusy(true);
    setError(null);
    try {
      await bookAppointment(organizationId, { facilityId, patientId: patient.id, membershipId: slot.membershipId,
        startsAt: slot.startsAt, type, note }, requestKey);
      onDone(slot.startsAt);
    } catch (caught) {
      setError(errorMessageKey(caught));
      // A new attempt (e.g. another time after "just taken") needs a new request key.
      setRequestKey(newIdempotencyKey());
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} aria-label={t("book.title")} className="flex flex-col gap-4">
      {error && <Alert>{t(error)}</Alert>}
      {initialSlot ? (
        <p className="text-[15px]">{t("book.slotChosen", { when: when.format(new Date(initialSlot.startsAt)), name: initialSlot.clinicianName })}</p>
      ) : (
        <SlotPicker organizationId={organizationId} facilityId={facilityId} timezone={timezone} clinicians={clinicians} onChoose={setSlot} />
      )}
      {patient ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line px-3 py-2">
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">{patient.name}</span> <span className="font-mono text-sm text-muted">{patient.patientNumber}</span>
            <IncompleteBadge organizationId={organizationId} patient={patient} />
          </span>
          {!initialPatient && <Button variant="secondary" size="sm" onClick={() => setPatient(null)}>{t("book.changePatient")}</Button>}
        </div>
      ) : (
        <PatientPicker organizationId={organizationId} onChoose={setPatient}
          registerAt={clinic?.permissions.has("patient.create") ? facilityId : null} />
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField label={t("checkin.type")} value={type} onChange={(e) => setType(e.target.value as AppointmentType)}>
          {APPOINTMENT_TYPES.map((v) => <option key={v} value={v}>{t(`visitType.${v}`)}</option>)}
        </SelectField>
        <TextField label={t("book.note")} hint={t("book.noteHint")} value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
      </div>
      <div className="flex flex-wrap justify-end gap-3">
        <Button variant="secondary" onClick={onCancel}>{t("common.cancel")}</Button>
        <Button type="submit" disabled={busy || !patient || !slot}>{busy ? t("common.loading") : t("book.submit")}</Button>
      </div>
    </form>
  );
}

/**
 * Reception flow A: "Incomplete" (no address) next to the chosen patient, with a link to complete the record. Checked on
 * the server unless the caller already knows (a patient just registered here has no address).
 */
export function IncompleteBadge({ organizationId, patient }: { organizationId: string; patient: ChosenPatient }) {
  const { t } = useI18n();
  const opsText = useI18nArea("ops");
  const [checked, setChecked] = useState<{ id: string; incomplete: boolean } | null>(null);
  useEffect(() => {
    if (patient.incomplete !== undefined) return;
    let live = true;
    incompletePatients(organizationId, [patient.id])
      .then((s) => { if (live) setChecked({ id: patient.id, incomplete: s.has(patient.id) }); }, () => undefined);
    return () => { live = false; };
  }, [organizationId, patient.id, patient.incomplete]);
  const incomplete = patient.incomplete ?? (checked?.id === patient.id && checked.incomplete);
  if (!incomplete || !opsText) return null;
  return (
    <span className="flex flex-wrap items-center gap-2" data-testid="patient-incomplete">
      <Badge tone="warning">{t("incomplete.badge")}</Badge>
      <span className="text-sm text-muted">{t("incomplete.why")}</span>
      <Link to={`/patients/${patient.id}?edit=details`} className="text-sm font-semibold text-brand underline hover:text-brand-hover">
        {t("incomplete.complete")}
      </Link>
    </span>
  );
}
