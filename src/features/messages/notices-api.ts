import { getSupabase } from "@/lib/supabase";

/** Backlog task 19: the bell of doctors and nurses (their day, same-day changes) and the morning WhatsApp summary. */
export interface DayAppointment { id: string; startsAt: string; status: "booked" | "checked_in"; patientName: string | null }
export interface Notice {
  id: number; event: "booked" | "rescheduled" | "cancelled"; occurredAt: string; startsAt: string; from: string | null;
  /** Moved off this doctor's day (to another doctor or day). */
  removed: boolean; patientName: string | null; by: string | null; isNew: boolean;
}
/** UAT-56: a request I asked for with results confirmed today. Never values or test names. */
export interface LabNotice {
  orderId: string; orderNumber: string; at: string; flag: "abnormal" | "critical" | null; allDone: boolean;
  patientName: string | null; isNew: boolean;
}
export interface MyNotices {
  timezone: string; appointments: DayAppointment[]; notices: Notice[]; unseen: number; latestId: number | null;
  morningSummary: boolean; lab: LabNotice[];
  /** UAT-46: how many requests wait for a doctor to confirm; null for those who do not confirm. */
  labToConfirm: number | null;
}

interface NoticesJson {
  clinician: boolean; timezone: string; unseen: number; latest_id: number | null; morning_summary: boolean;
  appointments: { id: string; starts_at: string; status: DayAppointment["status"]; patient_name: string | null }[];
  notices: { id: number; event: Notice["event"]; occurred_at: string; starts_at: string; from: string | null; removed: boolean;
    patient_name: string | null; by: string | null; new: boolean }[];
  lab?: { order_id: string; order_number: string; at: string; flag: LabNotice["flag"]; all_done: boolean;
    patient_name: string | null; new: boolean }[];
  lab_to_confirm?: number | null;
}

/** Null when the person takes no appointments at this site (no bell). */
export async function listMyNotices(organizationId: string, facilityId: string): Promise<MyNotices | null> {
  const { data, error } = await getSupabase().rpc("list_my_notices", { p_organization_id: organizationId, p_facility_id: facilityId });
  if (error) throw error;
  const r = data as NoticesJson;
  if (!r.clinician) return null;
  return {
    timezone: r.timezone, unseen: r.unseen, latestId: r.latest_id, morningSummary: r.morning_summary,
    appointments: r.appointments.map((a) => ({ id: a.id, startsAt: a.starts_at, status: a.status, patientName: a.patient_name })),
    notices: r.notices.map((n) => ({ id: n.id, event: n.event, occurredAt: n.occurred_at, startsAt: n.starts_at, from: n.from,
      removed: n.removed, patientName: n.patient_name, by: n.by, isNew: n.new })),
    lab: (r.lab ?? []).map((n) => ({ orderId: n.order_id, orderNumber: n.order_number, at: n.at, flag: n.flag, allDone: n.all_done,
      patientName: n.patient_name, isNew: n.new })),
    labToConfirm: r.lab_to_confirm ?? null,
  };
}

export async function markNoticesSeen(organizationId: string, facilityId: string, upTo: number): Promise<void> {
  const { error } = await getSupabase().rpc("mark_notices_seen",
    { p_organization_id: organizationId, p_facility_id: facilityId, p_up_to: upTo });
  if (error) throw error;
}

export interface DaySummary { morningSummary: boolean; whatsappPhone: string | null; autoSend: boolean }

/** Null when the person is not a doctor or nurse of this clinic. */
export async function getMyDaySummary(organizationId: string): Promise<DaySummary | null> {
  const { data, error } = await getSupabase().rpc("get_my_day_summary", { p_organization_id: organizationId });
  if (error) throw error;
  if (!data) return null;
  const r = data as { morning_summary: boolean; whatsapp_phone: string | null; auto_send: boolean };
  return { morningSummary: r.morning_summary, whatsappPhone: r.whatsapp_phone, autoSend: r.auto_send };
}

export async function saveMyDaySummary(organizationId: string, on: boolean, phone: string | null, key: string): Promise<void> {
  const { error } = await getSupabase().rpc("save_my_day_summary",
    { p_organization_id: organizationId, p_on: on, p_whatsapp_phone: phone, p_idempotency_key: key });
  if (error) throw error;
}
