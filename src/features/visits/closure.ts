import { getSupabase } from "@/lib/supabase";
import type { VisitStatus, VisitType } from "./api";

/** 03.12: how a visit ended. "left_open" is set by reception for a visit still open from an earlier day. */
export const OUTCOMES = ["home", "referred", "transferred", "other"] as const;
export type Outcome = (typeof OUTCOMES)[number] | "left_open";
export type FollowUpStatus = "to_book" | "booked" | "done" | "closed";
export const FOLLOW_UP_CLOSE_REASONS = ["not_needed", "patient_declined", "unreachable", "other"] as const;
export type FollowUpCloseReason = (typeof FOLLOW_UP_CLOSE_REASONS)[number] | "visit_reopened";

export interface FollowUp {
  id: string;
  facilityId: string;
  patientId: string;
  visitId: string;
  membershipId: string | null;
  clinicianName: string | null;
  dueOn: string;
  note: string | null;
  appointmentId: string | null;
  appointmentStartsAt: string | null;
  status: FollowUpStatus;
  closeReason: FollowUpCloseReason | null;
  rowVersion: number;
}
export interface FollowUpJson {
  id: string; facility_id: string; patient_id: string; visit_id: string; membership_id: string | null; clinician_name: string | null;
  due_on: string; note: string | null; appointment_id: string | null; appointment_starts_at: string | null; status: FollowUpStatus;
  close_reason: FollowUpCloseReason | null; row_version: number;
}
export const toFollowUp = (f: FollowUpJson): FollowUp => ({
  id: f.id, facilityId: f.facility_id, patientId: f.patient_id, visitId: f.visit_id, membershipId: f.membership_id,
  clinicianName: f.clinician_name, dueOn: f.due_on, note: f.note, appointmentId: f.appointment_id,
  appointmentStartsAt: f.appointment_starts_at, status: f.status, closeReason: f.close_reason, rowVersion: f.row_version,
});

async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await getSupabase().rpc(name, args);
  if (error) throw error;
  return data as T;
}

export interface FollowUpRequest { dueOn: string; membershipId: string | null; note: string }

/** End a visit with its outcome, and maybe ask for a follow-up. Never depends on payment. */
export async function closeVisit(organizationId: string, visit: { id: string; rowVersion: number }, outcome: Outcome,
  followUp: FollowUpRequest | null, idempotencyKey: string) {
  return rpc<{ id: string; status: VisitStatus; outcome: Outcome }>("close_visit", {
    p_organization_id: organizationId, p_visit_id: visit.id, p_row_version: visit.rowVersion, p_outcome: outcome,
    p_follow_up_on: followUp?.dueOn ?? null, p_follow_up_membership_id: followUp?.membershipId ?? null,
    p_follow_up_note: followUp?.note.trim() || null, p_idempotency_key: idempotencyKey,
  });
}

export async function reopenVisit(organizationId: string, visit: { id: string; rowVersion: number }, idempotencyKey: string) {
  return rpc<{ id: string; status: VisitStatus }>("reopen_visit", {
    p_organization_id: organizationId, p_visit_id: visit.id, p_row_version: visit.rowVersion, p_idempotency_key: idempotencyKey,
  });
}

/** 02.11: one past or current visit of a patient. No clinical content. */
export interface PastVisit {
  id: string;
  facilityName: string;
  timezone: string;
  ticketNumber: number;
  ticketDate: string;
  visitType: VisitType;
  status: VisitStatus;
  outcome: Outcome | null;
  checkedInAt: string;
  closedAt: string | null;
  assignedName: string | null;
  closedByName: string | null;
  cancelReason: string | null;
  fromAppointment: boolean;
  canReopen: boolean;
  followUps: FollowUp[];
  rowVersion: number;
}

export async function listPatientVisits(organizationId: string, patientId: string): Promise<PastVisit[]> {
  const rows = await rpc<{
    id: string; facility_name: string; timezone: string; ticket_number: number; ticket_date: string; visit_type: VisitType;
    status: VisitStatus; outcome: Outcome | null; checked_in_at: string; closed_at: string | null; assigned_name: string | null;
    closed_by_name: string | null; cancel_reason: string | null; from_appointment: boolean; can_reopen: boolean;
    follow_ups: FollowUpJson[]; row_version: number;
  }[]>("list_patient_visits", { p_organization_id: organizationId, p_patient_id: patientId });
  return rows.map((r) => ({
    id: r.id, facilityName: r.facility_name, timezone: r.timezone, ticketNumber: r.ticket_number, ticketDate: r.ticket_date,
    visitType: r.visit_type, status: r.status, outcome: r.outcome, checkedInAt: r.checked_in_at, closedAt: r.closed_at,
    assignedName: r.assigned_name, closedByName: r.closed_by_name, cancelReason: r.cancel_reason,
    fromAppointment: r.from_appointment, canReopen: r.can_reopen, followUps: r.follow_ups.map(toFollowUp), rowVersion: r.row_version,
  }));
}

/** 03.11: follow-ups still to book at a site, the earliest due first. */
export interface FollowUpToBook extends FollowUp {
  patient: { patientNumber: string; familyName: string; givenNames: string; phone: string | null };
  visitDate: string;
  askedBy: string | null;
}
export async function listFollowUps(organizationId: string, facilityId: string): Promise<FollowUpToBook[]> {
  const rows = await rpc<(FollowUpJson & { patient_number: string; family_name: string; given_names: string; phone: string | null;
    visit_date: string; asked_by: string | null })[]>("list_follow_ups", { p_organization_id: organizationId, p_facility_id: facilityId });
  return rows.map((r) => ({
    ...toFollowUp(r), visitDate: r.visit_date, askedBy: r.asked_by,
    patient: { patientNumber: r.patient_number, familyName: r.family_name, givenNames: r.given_names, phone: r.phone },
  }));
}

export async function bookFollowUp(organizationId: string, f: FollowUp, membershipId: string, startsAt: string, idempotencyKey: string) {
  return toFollowUp(await rpc<FollowUpJson>("book_follow_up", {
    p_organization_id: organizationId, p_follow_up_id: f.id, p_row_version: f.rowVersion, p_membership_id: membershipId,
    p_starts_at: startsAt, p_idempotency_key: idempotencyKey,
  }));
}

export async function closeFollowUp(organizationId: string, f: FollowUp, reason: FollowUpCloseReason, idempotencyKey: string) {
  return toFollowUp(await rpc<FollowUpJson>("close_follow_up", {
    p_organization_id: organizationId, p_follow_up_id: f.id, p_row_version: f.rowVersion, p_reason: reason,
    p_idempotency_key: idempotencyKey,
  }));
}

/** Visit types a nurse can end alone (03.12). */
export const NURSE_ONLY_TYPES: VisitType[] = ["procedure", "lab_only"];
