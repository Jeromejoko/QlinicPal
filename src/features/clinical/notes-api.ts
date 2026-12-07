import type { Sex } from "@/features/patients/api";
import { toVisit, type Visit } from "@/features/visits/api";
import type { Outcome } from "@/features/visits/closure";
import { getSupabase } from "@/lib/supabase";

/** The five parts of a note (05.04-05.06). */
export const NOTE_PARTS = ["complaint", "history", "examination", "assessment", "plan"] as const;
export type NotePart = (typeof NOTE_PARTS)[number];
export type Certainty = "provisional" | "confirmed";
/** 05.07: the first diagnosis of the list is the main one. */
export interface Diagnosis { code: string | null; label: string; certainty: Certainty }
export const MEDICINE_FORMS = ["tablet", "capsule", "syrup", "suspension", "injection", "infusion", "cream", "ointment", "drops",
  "inhaler", "suppository", "sachet", "other"] as const;
export const MEDICINE_ROUTES = ["oral", "iv", "im", "sc", "topical", "rectal", "vaginal", "inhaled", "eye", "ear", "nasal", "sublingual",
  "other"] as const;
/** 05.09: one medicine. Keys are as stored, since the content goes to and from the server unchanged. */
export interface PrescriptionItem {
  medicine: string; strength: string | null; form: (typeof MEDICINE_FORMS)[number] | null; dose: string;
  route: (typeof MEDICINE_ROUTES)[number] | null; frequency: string; duration_days: number | null; quantity: string | null;
  instructions: string | null;
}
/** The five parts; a consultation also has diagnoses, medicines, advice and review (05.07-05.09). */
export type NoteContent = Record<NotePart, string | null> & {
  diagnoses?: Diagnosis[]; prescriptions?: PrescriptionItem[]; advice?: string | null; review_in_days?: number | null;
};
export type NoteKind = "consultation" | "nursing";
export type NoteStatus = "draft" | "signed" | "amending";

export interface NoteVersion {
  version: number;
  content: NoteContent;
  signedAt: string;
  signedByName: string;
  amendmentReason: string | null;
}
export interface ClinicalNote {
  id: string;
  kind: NoteKind;
  authorName: string;
  isMine: boolean;
  status: NoteStatus;
  lateEntry: boolean;
  startedAt: string;
  currentVersion: number;
  rowVersion: number;
  /** Only for the author: the text being written. */
  draft: NoteContent | null;
  amendReason: string | null;
  /** Signed versions, newest first. */
  versions: NoteVersion[];
}
interface NoteJson {
  id: string; kind: NoteKind; author_name: string; is_mine: boolean; status: NoteStatus; late_entry: boolean; started_at: string;
  current_version: number; row_version: number; draft: NoteContent | null; amend_reason: string | null;
  versions: { version: number; content: NoteContent; signed_at: string; signed_by_name: string; amendment_reason: string | null }[];
}
const toNote = (n: NoteJson): ClinicalNote => ({
  id: n.id, kind: n.kind, authorName: n.author_name, isMine: n.is_mine, status: n.status, lateEntry: n.late_entry,
  startedAt: n.started_at, currentVersion: n.current_version, rowVersion: n.row_version, draft: n.draft, amendReason: n.amend_reason,
  versions: n.versions.map((v) => ({ version: v.version, content: v.content, signedAt: v.signed_at, signedByName: v.signed_by_name,
    amendmentReason: v.amendment_reason })),
});

export interface VisitNotes {
  visit: Visit & { closedAt: string | null; outcome: Outcome | null; facilityName: string; timezone: string; patientId: string };
  patient: { id: string; patientNumber: string; familyName: string; givenNames: string; sex: Sex; dateOfBirth: string | null;
    dobIsEstimated: boolean };
  notes: ClinicalNote[];
  /** For the prescribing warning (05.09). */
  allergies: { label: string; severity: string }[];
  canPrescribe: boolean;
  canWriteConsultation: boolean;
  canWriteNursing: boolean;
}

async function call<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await getSupabase().rpc(name, args);
  if (error) throw error;
  return data as T;
}

/** Opening is written to the audit log. */
export async function openVisitNotes(organizationId: string, visitId: string): Promise<VisitNotes> {
  const r = await call<{
    visit: Parameters<typeof toVisit>[0] & { patient_id: string; closed_at: string | null; outcome: Outcome | null; facility_name: string;
      timezone: string };
    patient: { id: string; patient_number: string; family_name: string; given_names: string; sex: Sex; date_of_birth: string | null;
      dob_is_estimated: boolean };
    notes: NoteJson[]; can_write_consultation: boolean; can_write_nursing: boolean; can_prescribe: boolean;
    allergies: { label: string; severity: string }[];
  }>("open_visit_notes", { p_organization_id: organizationId, p_visit_id: visitId });
  return {
    visit: { ...toVisit(r.visit), patientId: r.visit.patient_id, closedAt: r.visit.closed_at, outcome: r.visit.outcome,
      facilityName: r.visit.facility_name, timezone: r.visit.timezone },
    patient: { id: r.patient.id, patientNumber: r.patient.patient_number, familyName: r.patient.family_name,
      givenNames: r.patient.given_names, sex: r.patient.sex, dateOfBirth: r.patient.date_of_birth, dobIsEstimated: r.patient.dob_is_estimated },
    notes: r.notes.map(toNote), allergies: r.allergies, canPrescribe: r.can_prescribe, canWriteConsultation: r.can_write_consultation, canWriteNursing: r.can_write_nursing,
  };
}

export const startNote = async (organizationId: string, visitId: string, kind: NoteKind, idempotencyKey: string) =>
  toNote(await call<NoteJson>("start_note", { p_organization_id: organizationId, p_visit_id: visitId, p_kind: kind,
    p_idempotency_key: idempotencyKey }));

export const saveNoteDraft = async (organizationId: string, note: ClinicalNote, content: NoteContent, idempotencyKey: string) =>
  toNote(await call<NoteJson>("save_note_draft", { p_organization_id: organizationId, p_note_id: note.id, p_row_version: note.rowVersion,
    p_content: content, p_idempotency_key: idempotencyKey }));

export const signNote = async (organizationId: string, note: ClinicalNote, content: NoteContent, idempotencyKey: string) =>
  toNote(await call<NoteJson>("sign_note", { p_organization_id: organizationId, p_note_id: note.id, p_row_version: note.rowVersion,
    p_content: content, p_idempotency_key: idempotencyKey }));

export const startAmendment = async (organizationId: string, note: ClinicalNote, reason: string, idempotencyKey: string) =>
  toNote(await call<NoteJson>("start_amendment", { p_organization_id: organizationId, p_note_id: note.id, p_row_version: note.rowVersion,
    p_reason: reason, p_idempotency_key: idempotencyKey }));

export const cancelAmendment = async (organizationId: string, note: ClinicalNote, idempotencyKey: string) =>
  toNote(await call<NoteJson>("cancel_amendment", { p_organization_id: organizationId, p_note_id: note.id, p_row_version: note.rowVersion,
    p_idempotency_key: idempotencyKey }));

/** 05.09: a signed prescription, ready to print. Opening it is written to the audit log. */
export interface Prescription {
  noteId: string; visitId: string; version: number; latestVersion: number; signedAt: string;
  clinic: { name: string }; site: { name: string; address: string | null; phone: string | null; timezone: string };
  doctor: { name: string; jobTitle: string | null; regNo: string | null };
  patient: VisitNotes["patient"];
  items: PrescriptionItem[]; advice: string | null; reviewInDays: number | null;
}

export async function getPrescription(organizationId: string, noteId: string): Promise<Prescription> {
  const r = await call<{
    note_id: string; visit_id: string; version: number; latest_version: number; signed_at: string; clinic: { name: string };
    site: Prescription["site"]; doctor: { name: string; job_title: string | null; reg_no: string | null };
    patient: { id: string; patient_number: string; family_name: string; given_names: string; sex: Sex; date_of_birth: string | null;
      dob_is_estimated: boolean };
    prescriptions: PrescriptionItem[]; advice: string | null; review_in_days: number | null;
  }>("get_prescription", { p_organization_id: organizationId, p_note_id: noteId, p_version: null });
  return {
    noteId: r.note_id, visitId: r.visit_id, version: r.version, latestVersion: r.latest_version, signedAt: r.signed_at,
    clinic: r.clinic, site: r.site, doctor: { name: r.doctor.name, jobTitle: r.doctor.job_title, regNo: r.doctor.reg_no },
    patient: { id: r.patient.id, patientNumber: r.patient.patient_number, familyName: r.patient.family_name,
      givenNames: r.patient.given_names, sex: r.patient.sex, dateOfBirth: r.patient.date_of_birth, dobIsEstimated: r.patient.dob_is_estimated },
    items: r.prescriptions, advice: r.advice, reviewInDays: r.review_in_days,
  };
}
