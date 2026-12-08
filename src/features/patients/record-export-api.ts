import { toClinical, type ClinicalJson } from "@/features/clinical/api";
import { toNote, type ClinicalNote, type NoteJson } from "@/features/clinical/notes-api";
import type { Clinical } from "@/features/clinical/api";
import { toOrder, type LabOrder, type OrderJson } from "@/features/lab/orders-api";
import type { Outcome } from "@/features/visits/closure";
import type { VisitStatus, VisitType } from "@/features/visits/api";
import { getSupabase } from "@/lib/supabase";
import { toRecord, type PatientRecord, type RecordJson } from "./api";

/** TD-171: why the whole record is printed (written to the audit log). */
export const EXPORT_REASONS = ["patient_request", "transfer_of_care", "legal_request", "other"] as const;
export type ExportReason = (typeof EXPORT_REASONS)[number];

export interface ExportedVisit {
  id: string; ticketNumber: number; ticketDate: string; visitType: VisitType; status: VisitStatus; outcome: Outcome | null;
  checkedInAt: string; closedAt: string | null; facilityName: string; timezone: string; assignedName: string | null;
  /** Signed notes only, oldest first. */
  notes: ClinicalNote[];
}

export interface PatientRecordExport {
  clinic: { name: string };
  site: { name: string; address: string | null; phone: string | null; timezone: string };
  sites: string[];
  printedAt: string;
  printedBy: string;
  reason: ExportReason;
  patient: PatientRecord;
  clinical: Clinical;
  visits: ExportedVisit[];
  lab: (LabOrder & { timezone: string; facilityName: string })[];
  documents: { id: string; category: string; title: string; uploadedAt: string; uploadedBy: string | null }[];
}

interface ExportJson {
  clinic: { name: string };
  site: PatientRecordExport["site"];
  sites: string[];
  printed_at: string;
  printed_by: string;
  reason: ExportReason;
  patient: RecordJson;
  clinical: ClinicalJson;
  visits: { id: string; ticket_number: number; ticket_date: string; visit_type: VisitType; status: VisitStatus; outcome: Outcome | null;
    checked_in_at: string; closed_at: string | null; facility_name: string; timezone: string; assigned_name: string | null;
    notes: Omit<NoteJson, "draft" | "amend_reason">[] }[];
  lab: (OrderJson & { timezone: string; facility_name: string })[];
  documents: { id: string; category: string; title: string; uploaded_at: string; uploaded_by: string | null }[];
}

/** Prepares the printout; the server writes the audit event first. */
export async function exportPatientRecord(organizationId: string, patientId: string, reason: ExportReason): Promise<PatientRecordExport> {
  const { data, error } = await getSupabase().rpc("export_patient_record", {
    p_organization_id: organizationId, p_patient_id: patientId, p_reason: reason,
  });
  if (error) throw error;
  const r = data as ExportJson;
  return {
    clinic: r.clinic, site: r.site, sites: r.sites, printedAt: r.printed_at, printedBy: r.printed_by, reason: r.reason,
    patient: toRecord(r.patient),
    clinical: toClinical(r.clinical),
    visits: r.visits.map((v) => ({
      id: v.id, ticketNumber: v.ticket_number, ticketDate: v.ticket_date, visitType: v.visit_type, status: v.status, outcome: v.outcome,
      checkedInAt: v.checked_in_at, closedAt: v.closed_at, facilityName: v.facility_name, timezone: v.timezone,
      assignedName: v.assigned_name, notes: v.notes.map((n) => toNote({ ...n, draft: null, amend_reason: null })),
    })),
    lab: r.lab.map((o) => ({ ...toOrder(o), timezone: o.timezone, facilityName: o.facility_name })),
    documents: r.documents.map((d) => ({ id: d.id, category: d.category, title: d.title, uploadedAt: d.uploaded_at, uploadedBy: d.uploaded_by })),
  };
}

export const canExportRecord = (p: Set<string> | undefined) =>
  !!p && p.has("patient.record.export") && p.has("clinical.read") && p.has("clinical.write");
