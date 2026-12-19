# 0010 — The FHIR export needs the export right and clinical access (deviation)

- **Status:** accepted for development, 19 December 2026; to confirm with the product owner
- **Context:** the request for 11.13 said the patient FHIR export is "admin only, logged". In this product the
  administrator (and the owner) do all non-clinical work but **do not see medical content** unless they also take the
  Doctor role (ADR 0006; docs/04 §5v: printing the whole record is a doctor's task, and needs clinical access, because
  medical secrecy applies). The FHIR file holds the whole medical record (diagnoses, medicines, lab results, vital
  signs) in a machine-readable form that is easy to copy and send on. Letting an administrator without clinical access
  export it would show them, in a file, what they may not see on screen.
- **Decision:** the export needs **all three**: `data.export` (taking data out of the system, owner by default),
  `patient.record.export` (answering a request for the record, doctor by default) and clinical access
  (`clinical.read` + `clinical.write`). The server checks all three (`export_patient_fhir`); the browser only hides the
  link. By default **no role has all three**: an owner (or an administrator given `data.export`) who also has the Doctor
  role can export. The reason is required and the export is in the record's access list (`patient.fhir_export`, with
  the reason and counts only). `data.export` asks for the second factor when the clinic requires it.
- **The read-only API** is switched by the **owner** only (`clinic.settings.manage` and the owner role). Reading
  through it needs `patient.read` and returns demographics and visits without medical content, so it follows the
  existing rule for who may see a patient's identity.
- **Consequences:** a clinic whose owner does not consult must give one doctor `data.export` (or the owner the Doctor
  role) to export. If the product owner wants "admin only" literally, the change is one line in
  `export_patient_fhir` and `src/features/interop/access.ts`, plus this ADR updated; we advise against it.
