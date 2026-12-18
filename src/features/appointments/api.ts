import { getSupabase } from "@/lib/supabase";

/** Where "Book appointment" goes: the booking page, with the patient already chosen when given (03.03). */
/** The booking page with the quick-register form open, filled from a search (new-patient-search.md). */
export function newPatientBookUrl(query: string) {
  return `/appointments/book?${new URLSearchParams({ new: query })}`;
}

export function bookUrl(patient?: { id: string; name: string; patientNumber: string }) {
  return patient
    ? `/appointments/book?${new URLSearchParams({ patient: patient.id, name: patient.name, number: patient.patientNumber })}`
    : "/appointments/book";
}

export const APPOINTMENT_TYPES = ["consultation", "follow_up", "procedure"] as const;
export type AppointmentType = (typeof APPOINTMENT_TYPES)[number];
export type AppointmentStatus = "booked" | "checked_in" | "cancelled" | "no_show";
export const APPOINTMENT_CANCEL_REASONS = ["patient_request", "clinic_request", "other"] as const;
export type AppointmentCancelReason = (typeof APPOINTMENT_CANCEL_REASONS)[number];
export const TIME_OFF_REASONS = ["leave", "training", "sick", "other"] as const;
export type TimeOffReason = (typeof TIME_OFF_REASONS)[number];
/** Monday = 1 … Sunday = 7. */
export const WEEK_DAYS = [1, 2, 3, 4, 5, 6, 7] as const;

/** Reading the calendar: reception, nurses, doctors, and the owner (read only). */
export const canSeeAppointments = (p: Set<string> | undefined) => !!p && (p.has("appointment.manage") || p.has("visit.assign"));

export interface Appointment {
  id: string;
  facilityId: string;
  patientId: string;
  membershipId: string;
  startsAt: string;
  endsAt: string;
  type: AppointmentType;
  note: string | null;
  status: AppointmentStatus;
  cancelReason: AppointmentCancelReason | null;
  visitId: string | null;
  rescheduleCount: number;
  rowVersion: number;
  /** False when working hours changed or a day off was added after booking. */
  fits: boolean;
  /** Set before the day (appointment-prepay.md): paid now, invoiced to a payer, or free. */
  payChoice: AppointmentPayChoice | null;
  payerKind: string | null;
  payerName: string | null;
  payerDueOn: string | null;
  /** Paid in advance and still held for this appointment. */
  prepaidMinor: number;
  /** Where the money paid in advance is: held, credit, refund_requested, refunded, used. */
  money: PrepaymentState | null;
  /** The fee of the appointment's type (0 when none is set). */
  feeMinor: number;
  /** The patient confirmed this time by phone (new-patient-search.md); null once moved. */
  confirmedAt: string | null;
}
export type AppointmentPayChoice = "paid" | "invoiced" | "free";
export type PrepaymentState = "held" | "credit" | "refund_requested" | "refunded" | "used";
export type CancelMoney = "refund" | "credit";
interface AppointmentJson {
  id: string; facility_id: string; patient_id: string; membership_id: string; starts_at: string; ends_at: string;
  appointment_type: AppointmentType; note: string | null; status: AppointmentStatus; cancel_reason: AppointmentCancelReason | null;
  visit_id: string | null; reschedule_count: number; row_version: number; fits: boolean;
  pay_choice?: AppointmentPayChoice | null; payer_kind?: string | null; payer_name?: string | null; payer_due_on?: string | null;
  prepaid_minor?: number; money?: PrepaymentState | null; fee_minor?: number; confirmed_at?: string | null;
}
const toAppointment = (a: AppointmentJson): Appointment => ({
  id: a.id, facilityId: a.facility_id, patientId: a.patient_id, membershipId: a.membership_id, startsAt: a.starts_at,
  endsAt: a.ends_at, type: a.appointment_type, note: a.note, status: a.status, cancelReason: a.cancel_reason,
  visitId: a.visit_id, rescheduleCount: a.reschedule_count, rowVersion: a.row_version, fits: a.fits,
  payChoice: a.pay_choice ?? null, payerKind: a.payer_kind ?? null, payerName: a.payer_name ?? null,
  payerDueOn: a.payer_due_on ?? null, prepaidMinor: a.prepaid_minor ?? 0, money: a.money ?? null, feeMinor: a.fee_minor ?? 0,
  confirmedAt: a.confirmed_at ?? null,
});

export interface CalendarAppointment extends Appointment {
  patient: { patientNumber: string; familyName: string; givenNames: string; phone: string | null };
  clinicianName: string;
}
export interface CalendarColumn {
  membershipId: string;
  name: string;
  roles: string[];
  slotMinutes: number | null;
  blocks: { start: string; end: string }[];
  off: TimeOffReason | null;
  free: string[];
}
export interface DayCalendar {
  date: string;
  timezone: string;
  hasSchedules: boolean;
  columns: CalendarColumn[];
  appointments: CalendarAppointment[];
}

async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await getSupabase().rpc(name, args);
  if (error) throw error;
  return data as T;
}

/** 03.02: one day at one site. */
export async function getDayCalendar(organizationId: string, facilityId: string, date: string): Promise<DayCalendar> {
  const r = await rpc<{
    date: string; timezone: string; has_schedules: boolean;
    clinicians: { membership_id: string; full_name: string; roles: string[]; slot_minutes: number | null;
      blocks: { start: string; end: string }[]; off: TimeOffReason | null; free: string[] }[];
    appointments: (AppointmentJson & { patient_number: string; family_name: string; given_names: string; phone: string | null;
      clinician_name: string })[];
  }>("get_day_calendar", { p_organization_id: organizationId, p_facility_id: facilityId, p_date: date });
  return {
    date: r.date, timezone: r.timezone, hasSchedules: r.has_schedules,
    columns: r.clinicians.map((c) => ({ membershipId: c.membership_id, name: c.full_name, roles: c.roles,
      slotMinutes: c.slot_minutes, blocks: c.blocks, off: c.off, free: c.free })),
    appointments: r.appointments.map((a) => ({
      ...toAppointment(a), clinicianName: a.clinician_name,
      patient: { patientNumber: a.patient_number, familyName: a.family_name, givenNames: a.given_names, phone: a.phone },
    })),
  };
}

export async function listFreeSlots(organizationId: string, facilityId: string, membershipId: string, date: string) {
  return rpc<string[]>("list_free_slots",
    { p_organization_id: organizationId, p_facility_id: facilityId, p_membership_id: membershipId, p_date: date });
}

export interface NewAppointment { facilityId: string; patientId: string; membershipId: string; startsAt: string; type: AppointmentType; note: string }
export async function bookAppointment(organizationId: string, a: NewAppointment, idempotencyKey: string) {
  return toAppointment(await rpc<AppointmentJson>("book_appointment", {
    p_organization_id: organizationId, p_facility_id: a.facilityId, p_patient_id: a.patientId, p_membership_id: a.membershipId,
    p_starts_at: a.startsAt, p_appointment_type: a.type, p_note: a.note.trim() || null, p_idempotency_key: idempotencyKey,
  }));
}

export async function rescheduleAppointment(organizationId: string, a: Appointment, membershipId: string, startsAt: string,
  idempotencyKey: string) {
  return toAppointment(await rpc<AppointmentJson>("reschedule_appointment", {
    p_organization_id: organizationId, p_appointment_id: a.id, p_row_version: a.rowVersion, p_membership_id: membershipId,
    p_starts_at: startsAt, p_idempotency_key: idempotencyKey,
  }));
}

/** A paid appointment needs `money`: a refund request in Finance, or the patient's credit (appointment-prepay.md). */
export async function cancelAppointment(organizationId: string, a: Appointment, reason: AppointmentCancelReason, idempotencyKey: string,
  money: CancelMoney | null = null, note: string | null = null) {
  return toAppointment(await rpc<AppointmentJson>("cancel_appointment", {
    p_organization_id: organizationId, p_appointment_id: a.id, p_row_version: a.rowVersion, p_reason: reason,
    p_idempotency_key: idempotencyKey, p_money: money, p_note: note,
  }));
}

export interface AppointmentPayment {
  choice: AppointmentPayChoice;
  method?: string | null; provider?: string | null; reference?: string | null;
  payerKind?: string | null; payerName?: string | null; dueOn?: string | null;
}
/** Take payment before the day: Paid (a bill paid now, with a receipt), Invoiced (to a payer) or Free, stored on the appointment. */
export async function setAppointmentPayment(organizationId: string, a: Appointment, p: AppointmentPayment, idempotencyKey: string) {
  return toAppointment(await rpc<AppointmentJson>("set_appointment_payment", {
    p_organization_id: organizationId, p_appointment_id: a.id, p_row_version: a.rowVersion, p_choice: p.choice,
    p_method: p.method ?? null, p_provider: p.provider ?? null, p_reference: p.reference ?? null,
    p_payer_kind: p.payerKind ?? null, p_payer_name: p.payerName ?? null, p_due_on: p.dueOn ?? null,
    p_idempotency_key: idempotencyKey,
  }));
}

export async function markNoShow(organizationId: string, a: Appointment, idempotencyKey: string) {
  return toAppointment(await rpc<AppointmentJson>("mark_no_show", {
    p_organization_id: organizationId, p_appointment_id: a.id, p_row_version: a.rowVersion, p_idempotency_key: idempotencyKey,
  }));
}

/** The patient confirmed the appointment by phone (new-patient-search.md). */
export async function confirmAppointment(organizationId: string, a: Appointment, idempotencyKey: string) {
  return toAppointment(await rpc<AppointmentJson>("confirm_appointment", {
    p_organization_id: organizationId, p_appointment_id: a.id, p_row_version: a.rowVersion, p_idempotency_key: idempotencyKey,
  }));
}

export interface FoundPatient {
  id: string; patientNumber: string; familyName: string; givenNames: string; phone: string | null;
  /** Booked, from today on, soonest first (at most 5). */
  appointments: PatientAppointment[];
}
/** The appointment search (new-patient-search.md): patients found by phone, name or number, with what is to come. */
export async function searchUpcomingAppointments(organizationId: string, query: string): Promise<FoundPatient[]> {
  const rows = await rpc<{ patient_id: string; patient_number: string; family_name: string; given_names: string; phone: string | null;
    appointments: (AppointmentJson & { facility_name: string; timezone: string; clinician_name: string })[] }[]>(
    "search_upcoming_appointments", { p_organization_id: organizationId, p_query: query });
  return rows.map((r) => ({ id: r.patient_id, patientNumber: r.patient_number, familyName: r.family_name, givenNames: r.given_names,
    phone: r.phone, appointments: r.appointments.map((a) => ({ ...toAppointment(a), facilityName: a.facility_name,
      timezone: a.timezone, clinicianName: a.clinician_name, upcoming: true })) }));
}

export interface PatientAppointment extends Appointment {
  facilityName: string; timezone: string; clinicianName: string;
  /** Booked, from today on (appointment-access.md); the others are past ones. */
  upcoming: boolean;
}
export async function listPatientAppointments(organizationId: string, patientId: string): Promise<PatientAppointment[]> {
  const rows = await rpc<(AppointmentJson & { facility_name: string; timezone: string; clinician_name: string; upcoming?: boolean })[]>(
    "list_patient_appointments", { p_organization_id: organizationId, p_patient_id: patientId });
  return rows.map((r) => ({ ...toAppointment(r), facilityName: r.facility_name, timezone: r.timezone, clinicianName: r.clinician_name,
    upcoming: r.upcoming ?? r.status === "booked" }));
}

export interface NextAppointment { patientId: string; appointmentId: string; startsAt: string; timezone: string; clinicianName: string }
/** The next booked appointment of each patient on a page of search results (appointment-access.md). */
export async function nextAppointments(organizationId: string, patientIds: string[]): Promise<Map<string, NextAppointment>> {
  if (patientIds.length === 0) return new Map();
  const rows = await rpc<{ patient_id: string; appointment_id: string; starts_at: string; timezone: string; clinician_name: string }[]>(
    "next_appointments", { p_organization_id: organizationId, p_patient_ids: patientIds });
  return new Map(rows.map((r) => [r.patient_id, { patientId: r.patient_id, appointmentId: r.appointment_id, startsAt: r.starts_at,
    timezone: r.timezone, clinicianName: r.clinician_name }]));
}

// ---------------------------------------------------------------------------
// 03.01: working hours and days off
// ---------------------------------------------------------------------------
export interface Block { day: number; start: string; end: string }
export interface TimeOff { id: string; startsOn: string; endsOn: string; reason: TimeOffReason }
export interface ClinicianSchedule {
  membershipId: string;
  name: string;
  roles: string[];
  schedule: { slotMinutes: number; blocks: Block[]; rowVersion: number } | null;
  timeOff: TimeOff[];
}

export async function listSchedules(organizationId: string, facilityId: string): Promise<ClinicianSchedule[]> {
  const rows = await rpc<{ membership_id: string; full_name: string; roles: string[];
    schedule: { slot_minutes: number; blocks: Block[]; row_version: number } | null;
    time_off: { id: string; starts_on: string; ends_on: string; reason: TimeOffReason }[] }[]>(
    "list_schedules", { p_organization_id: organizationId, p_facility_id: facilityId });
  return rows.map((r) => ({
    membershipId: r.membership_id, name: r.full_name, roles: r.roles,
    schedule: r.schedule && { slotMinutes: r.schedule.slot_minutes, blocks: r.schedule.blocks, rowVersion: r.schedule.row_version },
    timeOff: r.time_off.map((o) => ({ id: o.id, startsOn: o.starts_on, endsOn: o.ends_on, reason: o.reason })),
  }));
}

export async function setClinicianSchedule(organizationId: string, facilityId: string, c: ClinicianSchedule, slotMinutes: number,
  blocks: Block[], idempotencyKey: string) {
  return rpc<{ row_version: number; outside_count: number }>("set_clinician_schedule", {
    p_organization_id: organizationId, p_facility_id: facilityId, p_membership_id: c.membershipId,
    p_row_version: c.schedule?.rowVersion ?? null, p_slot_minutes: slotMinutes, p_blocks: blocks, p_idempotency_key: idempotencyKey,
  });
}

export async function addTimeOff(organizationId: string, facilityId: string, membershipId: string, startsOn: string, endsOn: string,
  reason: TimeOffReason, idempotencyKey: string) {
  return rpc<{ id: string; affected_count: number }>("add_time_off", {
    p_organization_id: organizationId, p_facility_id: facilityId, p_membership_id: membershipId, p_starts_on: startsOn,
    p_ends_on: endsOn, p_reason: reason, p_idempotency_key: idempotencyKey,
  });
}

export async function removeTimeOff(organizationId: string, facilityId: string, timeOffId: string, idempotencyKey: string) {
  await rpc("remove_time_off", { p_organization_id: organizationId, p_facility_id: facilityId, p_time_off_id: timeOffId,
    p_idempotency_key: idempotencyKey });
}

// ---------------------------------------------------------------------------
// Dates and times in the site's timezone
// ---------------------------------------------------------------------------
/** Today's date at the site, as YYYY-MM-DD. */
export function siteToday(timezone: string, now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
/** A YYYY-MM-DD date moved by n days. */
export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** "08:20" for an instant, at the site. */
export function siteTime(iso: string, timezone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .format(new Date(iso));
}

// ---------------------------------------------------------------------------
// Backlog task 16: the calendar grid (day, week, month)
// ---------------------------------------------------------------------------
export interface RangeAppointment extends CalendarAppointment {
  /** The status of the visit the appointment turned into: "clinically_closed" means done. */
  visitStatus: string | null;
}
/** Colour of an appointment on the grid: its own status, or "done" once its visit is closed. */
export type GridStatus = AppointmentStatus | "done";
export const gridStatus = (a: RangeAppointment): GridStatus =>
  a.status === "checked_in" && a.visitStatus === "clinically_closed" ? "done" : a.status;

/** Appointments v2: a visit that did not come from an appointment, placed on the calendar at its check-in time. */
export interface WalkIn {
  visitId: string;
  ticketNumber: number;
  checkedInAt: string;
  status: "checked_in" | "in_care" | "clinically_closed";
  patient: { patientNumber: string; familyName: string; givenNames: string };
  /** The person it is assigned to, else the person seeing the patient; null when nobody yet. */
  membershipId: string | null;
  clinicianName: string | null;
}
/** A site's opening hours: one block per open weekday (Monday = 1); null when not set. */
export type OpeningHours = Block[] | null;
export interface CalendarRange { appointments: RangeAppointment[]; walkIns: WalkIn[]; openingHours: OpeningHours }

/** The appointments (cancelled ones included) and walk-ins of a site between two dates (at most 6 weeks). */
export async function listCalendarRange(organizationId: string, facilityId: string, from: string, to: string,
  membershipId: string | null): Promise<CalendarRange> {
  const r = await rpc<{ timezone: string; opening_hours: Block[] | null; appointments: (AppointmentJson & { patient_number: string;
    family_name: string; given_names: string; phone: string | null; clinician_name: string; visit_status: string | null })[];
    walk_ins?: { visit_id: string; ticket_number: number; checked_in_at: string; status: WalkIn["status"]; patient_number: string;
      family_name: string; given_names: string; membership_id: string | null; clinician_name: string | null }[] }>("list_calendar_range", {
    p_organization_id: organizationId, p_facility_id: facilityId, p_from: from, p_to: to, p_membership_id: membershipId });
  return {
    openingHours: r.opening_hours ?? null,
    appointments: r.appointments.map((a) => ({ ...toAppointment(a), clinicianName: a.clinician_name, visitStatus: a.visit_status,
      patient: { patientNumber: a.patient_number, familyName: a.family_name, givenNames: a.given_names, phone: a.phone } })),
    walkIns: (r.walk_ins ?? []).map((w) => ({ visitId: w.visit_id, ticketNumber: w.ticket_number, checkedInAt: w.checked_in_at,
      status: w.status, membershipId: w.membership_id, clinicianName: w.clinician_name,
      patient: { patientNumber: w.patient_number, familyName: w.family_name, givenNames: w.given_names } })),
  };
}

/** Settings: a site's opening hours (clinic.settings.manage). Staff hours must stay inside them. */
/** Reception flow A: the appointment length is one value for the whole clinic (15, 20, 30, 45 or 60 minutes). */
export const CLINIC_SLOT_LENGTHS = [15, 20, 30, 45, 60] as const;

export async function getClinicSlotMinutes(organizationId: string): Promise<number> {
  const { data, error } = await getSupabase().from("organizations").select("appointment_slot_minutes").eq("id", organizationId).single();
  if (error) throw error;
  return (data as { appointment_slot_minutes: number }).appointment_slot_minutes;
}

export async function setClinicSlotMinutes(organizationId: string, minutes: number, idempotencyKey: string) {
  return rpc<{ slot_minutes: number; outside_count: number }>("set_appointment_slot_minutes", {
    p_organization_id: organizationId, p_minutes: minutes, p_idempotency_key: idempotencyKey });
}

export async function setOpeningHours(organizationId: string, facilityId: string, rowVersion: number, hours: Block[],
  idempotencyKey: string) {
  return rpc<{ opening_hours: Block[]; row_version: number }>("set_opening_hours", { p_organization_id: organizationId,
    p_facility_id: facilityId, p_row_version: rowVersion, p_hours: hours, p_idempotency_key: idempotencyKey });
}

/** Minutes after midnight, at the site, of an instant. */
export function siteMinutes(iso: string, timezone: string): number {
  const [h, m] = siteTime(iso, timezone).split(":").map(Number);
  return h! * 60 + m!;
}
/** The site date (YYYY-MM-DD) of an instant. */
export const siteDate = (iso: string, timezone: string) => siteToday(timezone, new Date(iso));
/** The instant of a local date and minutes after midnight at the site. */
export function siteInstant(date: string, minutes: number, timezone: string): string {
  const guess = Date.parse(`${date}T00:00:00Z`) + minutes * 60000;
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(guess));
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  const shown = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
  return new Date(guess - (shown - guess)).toISOString();
}
/** Monday of the week of a date. */
export function weekStart(date: string): string {
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay() || 7;
  return addDays(date, 1 - dow);
}
/** ISO day of week, Monday = 1 … Sunday = 7. */
export const isoDay = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay() || 7;
/** "08:20" as minutes after midnight. */
export const hhmm = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
export const toHhmm = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
