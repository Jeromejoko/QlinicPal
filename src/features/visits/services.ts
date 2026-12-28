import { getSupabase } from "@/lib/supabase";

/**
 * Queue services (docs/feature-specs/queue-services.md): Consultation, Lab, Pharmacy and Imaging, each with its letter
 * and its own number of the day (C-001, L-001…). Consultation walk-ins keep their Booked card; the others go straight
 * to their list.
 */
export const QUEUE_SERVICES = ["consultation", "lab", "pharmacy", "imaging"] as const;
export type QueueService = (typeof QUEUE_SERVICES)[number];
export type OtherService = Exclude<QueueService, "consultation">;
export interface ServiceSetting { service: QueueService; prefix: string; enabled: boolean }

export const DEFAULT_SERVICES: ServiceSetting[] = QUEUE_SERVICES.map((service, n) => ({ service, prefix: "CLPI"[n]!,
  enabled: service === "consultation" || service === "lab" }));

export function toServices(raw: unknown): ServiceSetting[] {
  if (!Array.isArray(raw)) return DEFAULT_SERVICES;
  return QUEUE_SERVICES.map((service, n) => {
    const r = (raw as Record<string, unknown>[]).find((x) => x?.service === service);
    return { service, prefix: typeof r?.prefix === "string" ? r.prefix : "CLPI"[n]!, enabled: r ? r.enabled !== false : false };
  });
}

/** 1 to 3 capital letters, all different (the server checks again). */
export function servicesValid(list: ServiceSetting[]): boolean {
  const prefixes = list.map((s) => s.prefix.trim().toUpperCase());
  return prefixes.every((p) => /^[A-Z]{1,3}$/.test(p)) && new Set(prefixes).size === prefixes.length;
}

/** Who may check a patient in for a service, and press Done on its list (the server checks again). */
export const desk = (has: (p: string) => boolean) => has("visit.checkin") || has("payment.record") || has("invoice.bill_later");
/** Pharmacy is never a check-in (ADR 0012): medicine without a consultation is a counter sale. */
export function mayCheckIn(service: QueueService, has: (p: string) => boolean): boolean {
  return service !== "pharmacy" && (desk(has) || (service === "lab" && has("lab.walk_in")));
}
export function mayFinish(service: QueueService, has: (p: string) => boolean): boolean {
  if (service === "pharmacy") return desk(has) || has("pharmacy.dispense");
  if (service === "imaging") return desk(has) || has("triage.record") || has("visit.close_clinical");
  return false;
}

async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await getSupabase().rpc(name, args);
  if (error) throw error;
  return data as T;
}

export async function checkInService(organizationId: string, facilityId: string, patientId: string, service: OtherService,
  urgent: boolean, idempotencyKey: string) {
  const r = await rpc<{ id: string; service_label: string }>("check_in_service", {
    p_organization_id: organizationId, p_facility_id: facilityId, p_patient_id: patientId, p_service: service,
    p_urgent: urgent, p_idempotency_key: idempotencyKey,
  });
  return { visitId: r.id, label: r.service_label };
}

export interface ServiceVisit {
  visitId: string; rowVersion: number; service: OtherService; label: string; ticketNumber: number; urgent: boolean;
  checkedInAt: string; hasTests: boolean;
  patient: { id: string; patientNumber: string; familyName: string; givenNames: string; sex: string; dateOfBirth: string | null;
    dobIsEstimated: boolean };
}
export async function loadServiceQueue(organizationId: string, facilityId: string): Promise<ServiceVisit[]> {
  const rows = await rpc<Record<string, unknown>[]>("service_queue", { p_organization_id: organizationId, p_facility_id: facilityId });
  return rows.map((r) => ({
    visitId: String(r.visit_id), rowVersion: Number(r.row_version), service: r.service as OtherService,
    label: String(r.service_label ?? r.ticket_number), ticketNumber: Number(r.ticket_number), urgent: r.priority === "urgent",
    checkedInAt: String(r.checked_in_at), hasTests: r.has_tests === true,
    patient: { id: String(r.patient_id), patientNumber: String(r.patient_number), familyName: String(r.family_name),
      givenNames: String(r.given_names), sex: String(r.sex), dateOfBirth: (r.date_of_birth as string | null) ?? null,
      dobIsEstimated: r.dob_is_estimated === true },
  }));
}

export async function finishServiceVisit(organizationId: string, v: ServiceVisit, idempotencyKey: string) {
  await rpc("finish_service_visit", { p_organization_id: organizationId, p_visit_id: v.visitId, p_row_version: v.rowVersion,
    p_idempotency_key: idempotencyKey });
}

export async function setQueueServices(organizationId: string, rowVersion: number, list: ServiceSetting[], idempotencyKey: string) {
  await rpc("set_queue_services", { p_organization_id: organizationId, p_row_version: rowVersion,
    p_services: list.map((s) => ({ ...s, prefix: s.prefix.trim().toUpperCase() })), p_idempotency_key: idempotencyKey });
}

/** Settings → Queue: hours with the doctor before a card is flagged (1 to 24, 03.08b-queue-moves.md). */
export async function setQueueStaleHours(organizationId: string, rowVersion: number, hours: number, idempotencyKey: string) {
  await rpc("set_queue_stale_hours", { p_organization_id: organizationId, p_row_version: rowVersion, p_hours: hours,
    p_idempotency_key: idempotencyKey });
}
