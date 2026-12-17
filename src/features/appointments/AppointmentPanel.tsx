import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { SelectField, TextField } from "@/components/ui/Field";
import { formatPhone } from "@/lib/phone";
import { listSiteDepartments, type Visit, type WaitingFor } from "@/features/visits/api";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import { useClinic } from "@/lib/clinic-context";
import { incompletePatients } from "@/features/patients/api";
import type { TranslationKey } from "@/lib/i18n";
import { newIdempotencyKey } from "@/lib/supabase";
import {
  APPOINTMENT_CANCEL_REASONS, APPOINTMENT_TYPES, bookAppointment, cancelAppointment, checkInAppointment, markNoShow,
  rescheduleAppointment, siteTime, siteToday, type AppointmentCancelReason, type AppointmentType, type CalendarAppointment,
  type ClinicianSchedule,
} from "./api";
import { STATUS_TONE } from "./format";
import { PatientPicker, SlotPicker, type ChosenPatient, type ChosenSlot } from "./Pickers";

type Mode = null | "arrive" | "move" | "cancel";

/** One appointment: details and what can be done with it (03.03, 03.04, arrival). */
export function AppointmentPanel({ organizationId, timezone, appointment, clinicians, canManage, canCheckIn, canOpenRecord,
  onChanged, onArrived, onClose }: {
  organizationId: string; timezone: string; appointment: CalendarAppointment; clinicians: ClinicianSchedule[];
  canManage: boolean; canCheckIn: boolean; canOpenRecord: boolean;
  onChanged: (notice: TranslationKey) => void; onArrived: (v: Visit) => void; onClose: () => void;
}) {
  const { t } = useI18n();
  const a = appointment;
  const [mode, setMode] = useState<Mode>(null);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestKey, setRequestKey] = useState(newIdempotencyKey);
  const [slot, setSlot] = useState<ChosenSlot | null>(null);
  const [reason, setReason] = useState<AppointmentCancelReason>("patient_request");
  const [urgent, setUrgent] = useState(false);
  const [waitingFor, setWaitingFor] = useState<WaitingFor>("triage");
  const [departments, setDepartments] = useState<{ id: string; name: string }[]>([]);
  const [departmentId, setDepartmentId] = useState("");
  const booked = a.status === "booked";
  const isToday = siteToday(timezone) === siteToday(timezone, new Date(a.startsAt));
  const [loadedAt] = useState(() => Date.now());
  const started = new Date(a.startsAt).getTime() <= loadedAt;

  useEffect(() => {
    if (mode !== "arrive") return;
    listSiteDepartments(organizationId, a.facilityId).then(setDepartments, () => setDepartments([]));
  }, [mode, organizationId, a.facilityId]);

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
  const submitArrive = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      onArrived(await checkInAppointment(organizationId, a, { urgent, waitingFor, departmentId: departmentId || null }, requestKey));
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
          {canCheckIn && isToday && <Button onClick={() => open("arrive")}>{t("appt.arrived")}</Button>}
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

      {mode === "arrive" && (
        <form onSubmit={submitArrive} aria-label={t("appt.arriveTitle")} className="flex flex-col gap-4 border-t border-line-soft pt-4">
          <h3 className="font-bold">{t("appt.arriveTitle")}</h3>
          <p className="text-[15px] text-muted">{t("appt.arriveHint", { name: a.clinicianName })}</p>
          <label className="flex min-h-11 items-center gap-2 text-[15px]">
            <input type="checkbox" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} className="size-4 accent-brand" />
            <span><span className="font-semibold">{t("checkin.urgent")}</span> · {t("checkin.urgentHint")}</span>
          </label>
          <fieldset className="flex flex-col gap-1.5">
            <legend className="text-sm font-semibold">{t("checkin.sendTo")}</legend>
            <div className="flex flex-wrap gap-4 text-[15px]">
              {(["triage", "doctor"] as const).map((w) => (
                <label key={w} className="flex min-h-11 items-center gap-2">
                  <input type="radio" name="arriveWaitingFor" checked={waitingFor === w} onChange={() => setWaitingFor(w)} className="accent-brand" />
                  {t(`checkin.sendTo.${w}`)}
                </label>
              ))}
            </div>
          </fieldset>
          {departments.length > 0 && (
            <SelectField label={t("checkin.department")} value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
              <option value="">{t("checkin.none")}</option>
              {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </SelectField>
          )}
          <div className="flex flex-wrap justify-end gap-3">
            <Button variant="secondary" onClick={() => setMode(null)}>{t("common.cancel")}</Button>
            <Button type="submit" disabled={busy}>{busy ? t("common.loading") : t("checkin.submit")}</Button>
          </div>
        </form>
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
