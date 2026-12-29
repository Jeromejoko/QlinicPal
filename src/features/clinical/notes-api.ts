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
/** 05.10: one exam asked for. */
export interface ExamRequest {
  category: "lab" | "imaging"; test: string; urgent: boolean; note: string | null;
  /** A test of the clinic's own lab (06.03): it is sent to the lab when the note is signed. */
  test_id?: string;
}
/** 05.11: at most one referral per consultation. */
export interface Referral { to: string; specialty: string | null; reason: string; urgent: boolean }
export type CertificateKind = "sick_leave" | "fitness" | "attendance";
/** 05.12: sick leave has a first day and days; fitness a purpose; attendance neither. */
export interface Certificate { kind: CertificateKind; start_on: string | null; days: number | null; purpose: string | null; remarks: string | null }
/** The five parts; a consultation also has diagnoses, medicines, advice, review, exams, referral, certificates (05.07-05.12). */
export type NoteContent = Record<NotePart, string | null> & {
  diagnoses?: Diagnosis[]; prescriptions?: PrescriptionItem[]; advice?: string | null; review_in_days?: number | null;
  requests?: ExamRequest[]; referral?: Referral | null; certificates?: Certificate[];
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
export interface NoteJson {
  id: string; kind: NoteKind; author_name: string; is_mine: boolean; status: NoteStatus; late_entry: boolean; started_at: string;
  current_version: number; row_version: number; draft: NoteContent | null; amend_reason: string | null;
  versions: { version: number; content: NoteContent; signed_at: string; signed_by_name: string; amendment_reason: string | null }[];
}
export const toNote = (n: NoteJson): ClinicalNote => ({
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
  /** Consultation notes colleagues started and have not signed: who and since when, never the text (ADR 0016). */
  unsignedNotes: { authorName: string; startedAt: string }[];
  /** For the prescribing warning (05.09). */
  allergies: { label: string; severity: string }[];
  canPrescribe: boolean;
  canWriteConsultation: boolean;
  canWriteNursing: boolean;
  /** What Finish needs. Null on a database older than the app (TD-317): then "Tests today" is not offered. */
  finish: { stage: string; service: string; serviceLabel: string; doctorMembershipId: string | null; currency: string } | null;
  /** The visit before this one: what was signed, never a draft. */
  lastVisit: { visitId: string; date: string; visitType: string; complaint: string | null; diagnoses: string[];
    medicines: string[] | null } | null;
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
    notes: NoteJson[]; unsigned_notes?: { author_name: string | null; started_at: string }[]; can_write_consultation: boolean; can_write_nursing: boolean; can_prescribe: boolean;
    allergies: { label: string; severity: string }[];
    finish?: { stage: string; service: string; service_label: string; doctor_membership_id: string | null; currency: string } | null;
    last_visit?: { visit_id: string; date: string; visit_type: string; complaint: string | null; diagnoses: string[];
      medicines: string[] | null } | null;
  }>("open_visit_notes", { p_organization_id: organizationId, p_visit_id: visitId });
  return {
    visit: { ...toVisit(r.visit), patientId: r.visit.patient_id, closedAt: r.visit.closed_at, outcome: r.visit.outcome,
      facilityName: r.visit.facility_name, timezone: r.visit.timezone },
    patient: { id: r.patient.id, patientNumber: r.patient.patient_number, familyName: r.patient.family_name,
      givenNames: r.patient.given_names, sex: r.patient.sex, dateOfBirth: r.patient.date_of_birth, dobIsEstimated: r.patient.dob_is_estimated },
    notes: r.notes.map(toNote),
    unsignedNotes: (r.unsigned_notes ?? []).map((n) => ({ authorName: n.author_name ?? "", startedAt: n.started_at })),
    allergies: r.allergies, canPrescribe: r.can_prescribe, canWriteConsultation: r.can_write_consultation, canWriteNursing: r.can_write_nursing,
    finish: r.finish ? { stage: r.finish.stage, service: r.finish.service, serviceLabel: r.finish.service_label,
      doctorMembershipId: r.finish.doctor_membership_id, currency: r.finish.currency } : null,
    lastVisit: r.last_visit ? { visitId: r.last_visit.visit_id, date: r.last_visit.date, visitType: r.last_visit.visit_type,
      complaint: r.last_visit.complaint, diagnoses: r.last_visit.diagnoses, medicines: r.last_visit.medicines } : null,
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

export type DocumentKind = "summary" | "lab" | "imaging" | "referral" | "certificate";
export type VitalsSet = Partial<Record<"temperature" | "pulse" | "respiratory_rate" | "systolic" | "diastolic" | "spo2" | "weight" | "height"
  | "glucose" | "pain", number | null>> & { recorded_at: string };
/** 05.10-05.13: a printable document of a signed consultation. Only the parts the document needs are present. */
export interface NoteDocument {
  document: DocumentKind; noteId: string; visitId: string; version: number; signedAt: string;
  clinic: { name: string }; site: Prescription["site"]; doctor: Prescription["doctor"]; patient: VisitNotes["patient"];
  visit: { ticketNumber: number; visitType: string; checkedInAt: string };
  content?: NoteContent; requests?: ExamRequest[]; complaint?: string | null; examination?: string | null; assessment?: string | null;
  diagnoses?: Diagnosis[]; prescriptions?: PrescriptionItem[]; referral?: Referral; certificate?: Certificate;
  allergies?: { label: string; severity: string; detail: string | null }[]; vitals?: VitalsSet[];
}

/** Opening a document is written to the audit log. */
export async function getNoteDocument(organizationId: string, noteId: string, document: DocumentKind, index: number | null = null):
  Promise<NoteDocument> {
  const r = await call<Record<string, unknown> & {
    document: DocumentKind; note_id: string; visit_id: string; version: number; signed_at: string; clinic: { name: string };
    site: Prescription["site"]; doctor: { name: string; job_title: string | null; reg_no: string | null };
    patient: { id: string; patient_number: string; family_name: string; given_names: string; sex: Sex; date_of_birth: string | null;
      dob_is_estimated: boolean };
    visit: { ticket_number: number; visit_type: string; checked_in_at: string };
  }>("get_note_document", { p_organization_id: organizationId, p_note_id: noteId, p_document: document, p_index: index });
  const { note_id, visit_id, signed_at, doctor, patient, visit, ...rest } = r;
  return {
    ...(rest as Omit<NoteDocument, "noteId" | "visitId" | "signedAt" | "doctor" | "patient" | "visit">),
    noteId: note_id, visitId: visit_id, signedAt: signed_at,
    doctor: { name: doctor.name, jobTitle: doctor.job_title, regNo: doctor.reg_no },
    patient: { id: patient.id, patientNumber: patient.patient_number, familyName: patient.family_name, givenNames: patient.given_names,
      sex: patient.sex, dateOfBirth: patient.date_of_birth, dobIsEstimated: patient.dob_is_estimated },
    visit: { ticketNumber: visit.ticket_number, visitType: visit.visit_type, checkedInAt: visit.checked_in_at },
  };
}

/** UX restructure PR 7: one signed consultation's medicines, for the patient file (latest signed version). */
export interface PatientPrescription {
  noteId: string; visitId: string; version: number; amended: boolean; signedAt: string; doctorName: string | null;
  facilityName: string; timezone: string; ticketNumber: number; ticketDate: string; medicines: PrescriptionItem[];
  reviewInDays: number | null;
  /** 11.01: where each medicine stands at the pharmacy, in the same order as the medicines. */
  dispensing: { state: "open" | "partial" | "done" | "closed"; given: number }[];
}

/** Nurses and doctors; opening the list is written to the record's access list (count only). */
export async function listPatientPrescriptions(organizationId: string, patientId: string): Promise<PatientPrescription[]> {
  const { data, error } = await getSupabase().rpc("list_patient_prescriptions", { p_organization_id: organizationId, p_patient_id: patientId });
  if (error) throw error;
  return ((data ?? []) as {
    note_id: string; visit_id: string; version: number; amended: boolean; signed_at: string; doctor_name: string | null;
    facility_name: string; timezone: string; ticket_number: number; ticket_date: string; medicines: PrescriptionItem[] | null;
    review_in_days: number | null; dispensing?: { state: "open" | "partial" | "done" | "closed"; given: number | string }[] | null;
  }[]).map((r) => ({ noteId: r.note_id, visitId: r.visit_id, version: r.version, amended: r.amended, signedAt: r.signed_at,
    doctorName: r.doctor_name, facilityName: r.facility_name, timezone: r.timezone, ticketNumber: r.ticket_number,
    ticketDate: r.ticket_date, medicines: r.medicines ?? [], reviewInDays: r.review_in_days,
    dispensing: (r.dispensing ?? []).map((d) => ({ state: d.state, given: Number(d.given) })) }));
}
