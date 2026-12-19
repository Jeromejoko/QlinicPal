/**
 * 11.13 (ADR 0010): the FHIR export holds the whole medical record in a machine-readable form, so it needs the right to
 * take data out (`data.export`), the right to export a record (`patient.record.export`) and clinical access. The server
 * checks the same (export_patient_fhir).
 */
export const canExportFhir = (p: Set<string> | undefined) =>
  !!p && p.has("data.export") && p.has("patient.record.export") && p.has("clinical.read") && p.has("clinical.write");
