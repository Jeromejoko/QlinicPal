import { lazy, Suspense, useEffect, useState, type FormEvent } from "react";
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
import { useMoney } from "@/features/billing/format";
import type { CancelMoney } from "./api";

const AppointmentPayDialog = lazy(() => import("@/features/visits/ArrivalDialog").then((m) => ({ default: m.AppointmentPayDialog })));

export type PanelMode = null | "move" | "cancel" | "pay";
type Mode = PanelMode;

/**
 * One appointment: details and what can be done with it (03.03, 03.04). Reception flow (reception-queue.md): taking the
 * payment is the arrival, so "Take payment" opens the queue's arrival dialog for this appointment.
 */
export function AppointmentPanel({ organizationId, timezone, appointment, clinicians, canManage, canArrive, canOpenRecord,
  initialMode = null, onChanged, onClose }: {
  organizationId: string; timezone: string; appointment: CalendarAppointment; clinicians: ClinicianSchedule[];
  canManage: boolean; canArrive: boolean; canOpenRecord: boolean;
  /** Opened from the patient page on one action (Move, Cancel or Take payment). */
  initialMode?: PanelMode;
  onChanged: (notice: TranslationKey) => void; onClose: () => void;
}) {
  const { t } = useI18n();
  const ops = useI18nArea("ops");
  const { clinic } = useClinic();
  const money = useMoney();
  const currency = clinic?.defaultCurrency ?? "XAF";
  const has = (p: string) => clinic?.permissions.has(p) ?? false;
  const a = appointment;
  const [cancelMoney, setCancelMoney] = useState<CancelMoney | null>(null);
  const [mode, setMode] = useState<Mode>(initialMode);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestKey, setRequestKey] = useState(newIdempotencyKey);
  const [slot, setSlot] = useState<ChosenSlot | null>(null);
  const [reason, setReason] = useState<AppointmentCancelReason>("patient_request");
  const [cancelNote, setCancelNote] = useState("");
  const noteNeeded = reason === "other" && cancelNote.trim() === "";
  const booked = a.status === "booked";
  const isToday = siteToday(timezone) === siteToday(timezone, new Date(a.startsAt));
  const [loadedAt] = useState(() => Date.now());
  const started = new Date(a.startsAt).getTime() <= loadedAt;

  function open(next: Mode) {
    setMode(next);
    setCancelMoney(null);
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
  const held = a.money === "held" && a.prepaidMinor > 0;
  const submitCancel = (event: FormEvent) => {
    event.preventDefault();
    if (held && !cancelMoney) return setError("error.MONEY_CHOICE_REQUIRED");
    if (noteNeeded) return setError("qb.cancelNoteNeeded");
    void run(async () => {
      await cancelAppointment(organizationId, a, reason, requestKey, held ? cancelMoney : null, cancelNote.trim() || null);
      onChanged(!held ? "appt.cancelled" : cancelMoney === "refund" ? "prepay.cancelledRefund" : "prepay.cancelledCredit");
    });
  };
  // How it is paid: set before the day (appointment-prepay.md), or what became of the money after a cancel.
  const payment = !ops ? null
    : a.payChoice === "paid" && a.money === "held" ? t("prepay.paidAmount", { amount: money(a.prepaidMinor, currency) })
    : a.money && a.money !== "held" ? t(`prepay.money.${a.money}`)
    : a.payChoice === "invoiced" ? (a.payerName ? t("prepay.invoicedTo", { name: a.payerName }) : t("prepay.choice.invoiced"))
    : a.payChoice === "free" ? t("prepay.choice.free")
    : booked ? t("prepay.notSet") : null;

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
          {payment && (
            <p className="mt-1 flex flex-wrap items-center gap-2 text-[15px]" data-testid="appt-payment">
              <span className="text-muted">{t("prepay.status")}:</span>
              {a.payChoice === "paid" && a.money === "held" ? <Badge tone="success">{payment}</Badge> : <span className="font-semibold">{payment}</span>}
            </p>
          )}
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
          {canArrive && !isToday && !started && ops && a.payChoice !== "paid" && (
            <Button onClick={() => open("pay")} data-testid="appt-take-payment">
              {a.payChoice ? t("prepay.change") : t("prepay.take")}
            </Button>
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
        <form onSubmit={submitCancel} aria-label={t("appt.cancelTitle")} className="flex flex-col gap-3 border-t border-line-soft pt-4">
          {ops && <h3 className="font-bold">{t("prepay.cancelConfirm")}</h3>}
          {held && ops && (
            <fieldset className="flex flex-col gap-2" data-testid="cancel-money">
              <legend className="mb-1 font-semibold">{t("prepay.moneyQuestion", { amount: money(a.prepaidMinor, currency) })}</legend>
              {(["refund", "credit"] as const).map((m) => (
                <label key={m} className={`flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border-2 px-3 py-2 ${
                  cancelMoney === m ? "border-brand" : "border-line"}`}>
                  <input type="radio" name="cancel-money" value={m} checked={cancelMoney === m}
                    onChange={() => setCancelMoney(m)} className="mt-1 size-4 accent-brand" data-testid={`cancel-money-${m}`} />
                  <span className="flex flex-col">
                    <span className="font-semibold">{t(`prepay.${m}`)}</span>
                    <span className="text-sm text-muted">{t(m === "refund" ? "prepay.refundHelp" : "prepay.creditHelp")}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-56 flex-1">
              <SelectField label={t("appt.cancelReason")} value={reason} onChange={(e) => setReason(e.target.value as AppointmentCancelReason)}>
                {APPOINTMENT_CANCEL_REASONS.map((r) => <option key={r} value={r}>{t(`apptCancel.${r}`)}</option>)}
              </SelectField>
            </div>
            <Button variant="secondary" onClick={() => setMode(null)}>{t("appt.keep")}</Button>
            <Button type="submit" variant="danger" disabled={busy || (held && !cancelMoney) || noteNeeded}>{t("appt.cancelConfirm")}</Button>
          </div>
          {ops && (
            <TextField label={t("qb.cancelNote")} value={cancelNote} maxLength={300} required={reason === "other"}
              onChange={(e) => setCancelNote(e.target.value)} data-testid="cancel-note"
              hint={reason === "other" && noteNeeded ? t("qb.cancelNoteNeeded") : undefined} />
          )}
        </form>
      )}

      {mode === "pay" && (
        <Suspense fallback={null}>
          <AppointmentPayDialog name={`${a.patient.familyName.toUpperCase()} ${a.patient.givenNames}`} organizationId={organizationId}
            siteId={a.facilityId} timeZone={timezone} has={has} appointment={a} currency={currency}
            onClose={() => setMode(null)} onSaved={() => onChanged("prepay.saved")} />
        </Suspense>
      )}
    </Card>
  );
}

/** 03.03: book a patient. With a slot (from the calendar) or a patient (from the record) already chosen. */
export function BookForm({ organizationId, facilityId, timezone, clinicians, slot: initialSlot, patient: initialPatient, registerQuery,
  onDone, onCancel }: {
  organizationId: string; facilityId: string; timezone: string; clinicians: ClinicianSchedule[];
  slot?: ChosenSlot; patient?: ChosenPatient;
  /** Open the quick-register form at once (the appointment search's "+ New patient"). */
  registerQuery?: string | null;
  onDone: (startsAt: string) => void; onCancel: () => void;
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
        <PatientPicker organizationId={organizationId} onChoose={setPatient} startRegistering={registerQuery ?? null}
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
