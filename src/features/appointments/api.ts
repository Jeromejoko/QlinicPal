import { getSupabase } from "@/lib/supabase";
import { toVisit, type Visit, type WaitingFor } from "@/features/visits/api";

/** Where "Book appointment" goes: the booking page, with the patient already chosen when given (03.03). */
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
}
interface AppointmentJson {
  id: string; facility_id: string; patient_id: string; membership_id: string; starts_at: string; ends_at: string;
  appointment_type: AppointmentType; note: string | null; status: AppointmentStatus; cancel_reason: AppointmentCancelReason | null;
  visit_id: string | null; reschedule_count: number; row_version: number; fits: boolean;
}
const toAppointment = (a: AppointmentJson): Appointment => ({
  id: a.id, facilityId: a.facility_id, patientId: a.patient_id, membershipId: a.membership_id, startsAt: a.starts_at,
  endsAt: a.ends_at, type: a.appointment_type, note: a.note, status: a.status, cancelReason: a.cancel_reason,
  visitId: a.visit_id, rescheduleCount: a.reschedule_count, rowVersion: a.row_version, fits: a.fits,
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

export async function cancelAppointment(organizationId: string, a: Appointment, reason: AppointmentCancelReason, idempotencyKey: string) {
  return toAppointment(await rpc<AppointmentJson>("cancel_appointment", {
    p_organization_id: organizationId, p_appointment_id: a.id, p_row_version: a.rowVersion, p_reason: reason,
    p_idempotency_key: idempotencyKey,
  }));
}

export async function markNoShow(organizationId: string, a: Appointment, idempotencyKey: string) {
  return toAppointment(await rpc<AppointmentJson>("mark_no_show", {
    p_organization_id: organizationId, p_appointment_id: a.id, p_row_version: a.rowVersion, p_idempotency_key: idempotencyKey,
  }));
}

export async function checkInAppointment(organizationId: string, a: Appointment,
  o: { urgent: boolean; waitingFor: WaitingFor; departmentId: string | null }, idempotencyKey: string): Promise<Visit> {
  const r = await rpc<AppointmentJson & { visit: Parameters<typeof toVisit>[0] }>("check_in_appointment", {
    p_organization_id: organizationId, p_appointment_id: a.id, p_row_version: a.rowVersion,
    p_priority: o.urgent ? "urgent" : "normal", p_waiting_for: o.waitingFor, p_department_id: o.departmentId,
    p_idempotency_key: idempotencyKey,
  });
  return toVisit(r.visit);
}

export interface PatientAppointment extends Appointment { facilityName: string; timezone: string; clinicianName: string }
export async function listPatientAppointments(organizationId: string, patientId: string): Promise<PatientAppointment[]> {
  const rows = await rpc<(AppointmentJson & { facility_name: string; timezone: string; clinician_name: string })[]>(
    "list_patient_appointments", { p_organization_id: organizationId, p_patient_id: patientId });
  return rows.map((r) => ({ ...toAppointment(r), facilityName: r.facility_name, timezone: r.timezone, clinicianName: r.clinician_name }));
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
