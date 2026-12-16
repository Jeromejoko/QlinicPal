import { getSupabase } from "@/lib/supabase";
import type { Sex } from "@/features/patients/api";
import { toJourney, toPayTag, type Journey, type PayTag } from "./journey";

export const VISIT_TYPES = ["consultation", "follow_up", "emergency", "lab_only", "procedure"] as const;
export type VisitType = (typeof VISIT_TYPES)[number];
export type WaitingFor = "triage" | "doctor";
export type VisitStatus = "checked_in" | "in_care" | "clinically_closed" | "cancelled";
export const CANCEL_REASONS = ["left_without_being_seen", "checked_in_by_mistake", "other"] as const;
export type CancelReason = (typeof CANCEL_REASONS)[number];
export type VisitAction = "call" | "send_to_doctor" | "return" | "cancel";

export interface Visit {
  id: string;
  facilityId: string;
  ticketNumber: number;
  visitType: VisitType;
  priority: "normal" | "urgent";
  status: VisitStatus;
  /** "lab": a "lab only" visit opened at the laboratory (lab redesign). */
  waitingFor: WaitingFor | "lab";
  checkedInAt: string;
  calledAt: string | null;
  rowVersion: number;
}

interface VisitJson {
  id: string; facility_id: string; ticket_number: number; visit_type: VisitType; priority: Visit["priority"];
  status: VisitStatus; waiting_for: WaitingFor | "lab"; checked_in_at: string; called_at: string | null; row_version: number;
}
export const toVisit = (v: VisitJson): Visit => ({
  id: v.id, facilityId: v.facility_id, ticketNumber: v.ticket_number, visitType: v.visit_type, priority: v.priority,
  status: v.status, waitingFor: v.waiting_for, checkedInAt: v.checked_in_at, calledAt: v.called_at, rowVersion: v.row_version,
});

export interface QueueEntry extends Visit {
  patient: { id: string; patientNumber: string; familyName: string; givenNames: string; sex: Sex;
    dateOfBirth: string | null; dobIsEstimated: boolean };
  department: { id: string; name: string } | null;
  assigned: { membershipId: string; name: string } | null;
  withName: string | null;
  /** Queue flow: the payment tag (null while the clinic does not bill through QlinicPal) and what is due now. */
  payTag: PayTag | null;
  dueMinor: number;
  currency: string;
  /** The visit has a bill with nothing on it: the consultation fee is not in the price list. */
  feeMissing: boolean;
  hasVitals: boolean;
  /** The clinic takes payment before the doctor and this visit is not settled (urgent visits are exempt). */
  paymentRequired: boolean;
  closedBy: string | null;
  /** Queue v2: the one visit status, as on Today. */
  journey: Journey;
  /** Checked in on an earlier site day: shown apart until the nightly close. */
  earlier: boolean;
  closedAt: string | null;
  /** What waits after the doctor. */
  labOrderId: string | null;
  rxNoteId: string | null;
}

export interface Site { id: string; name: string; timezone: string }

export async function loadSites(organizationId: string): Promise<Site[]> {
  const { data, error } = await getSupabase().from("facilities").select("id, name, timezone")
    .eq("organization_id", organizationId).is("archived_at", null).order("created_at");
  if (error) throw error;
  return data ?? [];
}

interface QueueRow extends Omit<VisitJson, "id" | "facility_id"> {
  visit_id: string; patient_id: string; patient_number: string; family_name: string; given_names: string; sex: Sex;
  date_of_birth: string | null; dob_is_estimated: boolean; department_id: string | null; department_name: string | null;
  assigned_membership_id: string | null; assigned_name: string | null; with_membership_id: string | null; with_name: string | null;
  payment_required?: boolean; journey?: string; earlier?: boolean; closed_at?: string | null; closed_by?: string | null;
  lab_order_id?: string | null; rx_note_id?: string | null; pay_tag?: string | null; due_minor?: number | string | null;
  currency?: string | null; fee_missing?: boolean | null; has_vitals?: boolean | null;
}

/** 03.08 + queue v2: who is waiting, in care or after the doctor at a site, urgent first, then by arrival. */
export async function listQueue(organizationId: string, facilityId: string): Promise<QueueEntry[]> {
  const { data, error } = await getSupabase().rpc("list_queue", { p_organization_id: organizationId, p_facility_id: facilityId });
  if (error) throw error;
  return ((data ?? []) as QueueRow[]).map((r) => ({
    ...toVisit({ ...r, id: r.visit_id, facility_id: facilityId }),
    patient: {
      id: r.patient_id, patientNumber: r.patient_number, familyName: r.family_name, givenNames: r.given_names,
      sex: r.sex, dateOfBirth: r.date_of_birth, dobIsEstimated: r.dob_is_estimated,
    },
    department: r.department_id ? { id: r.department_id, name: r.department_name ?? "" } : null,
    assigned: r.assigned_membership_id ? { membershipId: r.assigned_membership_id, name: r.assigned_name ?? "" } : null,
    withName: r.with_name,
    payTag: toPayTag(r.pay_tag),
    dueMinor: Number(r.due_minor ?? 0),
    currency: r.currency ?? "XAF",
    feeMissing: r.fee_missing === true,
    hasVitals: r.has_vitals === true,
    paymentRequired: r.payment_required ?? false,
    closedBy: r.closed_by ?? null,
    journey: toJourney(r.journey),
    earlier: r.earlier ?? false,
    closedAt: r.closed_at ?? null,
    labOrderId: r.lab_order_id ?? null,
    rxNoteId: r.rx_note_id ?? null,
  }));
}

export interface Clinician { membershipId: string; name: string; roles: string[] }

/** Nurses and doctors who work at the site (for assignment). */
export async function listSiteClinicians(organizationId: string, facilityId: string): Promise<Clinician[]> {
  const { data, error } = await getSupabase().rpc("list_site_clinicians", { p_organization_id: organizationId, p_facility_id: facilityId });
  if (error) throw error;
  return ((data ?? []) as { membership_id: string; full_name: string; roles: string[] }[])
    .map((c) => ({ membershipId: c.membership_id, name: c.full_name, roles: c.roles }));
}

export async function listSiteDepartments(organizationId: string, facilityId: string) {
  const { data, error } = await getSupabase().from("departments").select("id, name")
    .eq("organization_id", organizationId).eq("facility_id", facilityId).is("archived_at", null).order("name");
  if (error) throw error;
  return (data ?? []) as { id: string; name: string }[];
}

export interface CheckIn {
  facilityId: string;
  patientId: string;
  visitType: VisitType;
  urgent: boolean;
  waitingFor: WaitingFor;
  departmentId: string | null;
  assignedMembershipId: string | null;
}

/** 03.05-03.07: check a patient in; the server opens the visit and gives the day's ticket number. */
export async function checkInPatient(organizationId: string, c: CheckIn, idempotencyKey: string): Promise<Visit> {
  const { data, error } = await getSupabase().rpc("check_in_patient", {
    p_organization_id: organizationId,
    p_facility_id: c.facilityId,
    p_patient_id: c.patientId,
    p_visit_type: c.visitType,
    p_priority: c.urgent ? "urgent" : "normal",
    p_waiting_for: c.waitingFor,
    p_department_id: c.departmentId,
    p_assigned_membership_id: c.assignedMembershipId,
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
  return toVisit(data as VisitJson);
}

/** 03.10: move a visit to its next step. The server checks the step and the person's role. */
export async function moveVisit(organizationId: string, visit: Visit, action: VisitAction, cancelReason: CancelReason | null,
  idempotencyKey: string): Promise<Visit> {
  const { data, error } = await getSupabase().rpc("move_visit", {
    p_organization_id: organizationId,
    p_visit_id: visit.id,
    p_row_version: visit.rowVersion,
    p_action: action,
    p_cancel_reason: cancelReason,
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
  return toVisit(data as VisitJson);
}

/** 03.09: change priority, department or assigned nurse/doctor. */
export async function updateAssignment(organizationId: string, visit: Visit, a: { urgent: boolean; departmentId: string | null;
  assignedMembershipId: string | null }, idempotencyKey: string): Promise<Visit> {
  const { data, error } = await getSupabase().rpc("update_visit_assignment", {
    p_organization_id: organizationId,
    p_visit_id: visit.id,
    p_row_version: visit.rowVersion,
    p_priority: a.urgent ? "urgent" : "normal",
    p_department_id: a.departmentId,
    p_assigned_membership_id: a.assignedMembershipId,
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
  return toVisit(data as VisitJson);
}

/** Queue v2: take an after-the-doctor patient off the queue (they left, or the bill stays unpaid). The bill is not touched. */
export async function leaveQueue(organizationId: string, visit: Visit, reason: "left" | "unpaid", idempotencyKey: string) {
  const { data, error } = await getSupabase().rpc("leave_queue", {
    p_organization_id: organizationId, p_visit_id: visit.id, p_row_version: visit.rowVersion, p_reason: reason,
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
  return toVisit(data as VisitJson);
}
