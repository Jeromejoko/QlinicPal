# TD-171 — Printout of a patient's whole record

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Closes TD-171
(`docs/compliance/cameroon-review.md`: right of access under Law 2024/017).

| Field | Content |
|---|---|
| Feature ID | TD-171 (cross-cutting: 02 patients, 05 clinical, 06 laboratory) |
| Actor(s) | Doctor |
| User story | As a doctor, when a patient (or another doctor taking over their care) asks for the patient's record, I want to print it in one go, so that the clinic can answer the request quickly and completely, with a trace of who handed it over and why |
| Dependencies | 02.07 (record), 05.01-05.15 (clinical card and notes), 06.13 (lab results), 02.09 (documents) |

## Scope
In scope:
- A **Print the whole record** button on the patient's page, for people with the new permission
  `patient.record.export`. It asks why (the patient's request, transfer of care, a legal request, other) and then opens
  a printable page.
- The printout holds: the clinic and site; the patient's identity, contacts, identifiers, emergency contacts and
  insurance; allergies and background; chronic follow-ups; every vital-signs reading; diagnoses; every visit with its
  signed consultation and nursing notes (the latest version, with the amendment reasons of earlier ones); validated lab
  results; the list of uploaded files (titles and dates only).
- At the end: who printed it, when, why, and a box for the person receiving it to sign.

Out of scope:
- Billing (invoices and receipts): the cashier prints them already, one by one (TD-179).
- The uploaded files themselves: they are listed, and opened and printed one by one from the record.
- A file to download (PDF or other). The browser's "Save as PDF" works on the printable page.
- Drafts and notes being amended: only signed text is printed.

## Workflow
1. The doctor opens the patient's page and presses **Print the whole record**.
2. They choose the reason and press **Prepare the printout**. The server checks the permission, writes the audit event
   and returns the whole record. Nothing is printed without that event.
3. The page shows the record as an A4 document; the doctor presses **Print** (or saves it as PDF).
4. The person receiving it signs the box at the end; the clinic keeps that page, or a copy, in the patient's paper file.

## Business rules
1. Needs `patient.record.export` **and** clinical access (`clinical.read` and `clinical.write`): the permission alone
   never shows medical content to someone who cannot read it on screen.
2. Only the sites the person may access are included (as everywhere else), and the printout says which sites.
3. A merged record is refused (`PATIENT_MERGED`): print the record it was merged into.
4. Every printout is an audit event `patient.record_export` with the reason and the counts (visits, notes, lab orders),
   never medical content. It shows in the patient's "Who opened this record" list.
5. Struck-out vital signs are printed struck out, with the reason, so the printout matches the screen.

## Permissions
- `patient.record.export` (new, category `patients`): **doctor** by default. Not sensitive (no second factor): doctors
  already read all of it on screen.
- Refused for every other role, for a suspended member, for someone from another clinic and for anonymous callers.

## Data changes
- New permission row and role link (doctor).
- New command `public.export_patient_record(p_organization_id, p_patient_id, p_reason)`; nothing is stored apart from
  the audit event.

## UI states
- Button hidden without the permission. Reason dialog: radio list, **Prepare the printout**, **Cancel**.
- Loading; error (the usual messages); the printable page with **Back** and **Print**.
- Strings (EN / FR):
  - Print the whole record / Imprimer le dossier complet
  - Why is the record being printed? / Pourquoi imprimer le dossier ?
  - The patient's own request / Demande du patient lui-même
  - Transfer of care to another doctor or facility / Transfert vers un autre médecin ou établissement
  - A legal request (court, police, insurer with consent) / Demande légale (justice, police, assureur avec accord)
  - Other / Autre
  - Prepare the printout / Préparer l'impression
  - Complete medical record / Dossier médical complet
  - Confidential: medical secrecy / Confidentiel : secret médical
  - Received by (name, signature, date) / Reçu par (nom, signature, date)

## Acceptance criteria
- Given a doctor, when they print the record of a patient with visits, notes, vital signs, lab results and files, then
  every signed note (latest version), every vital sign, every validated result and every file title is on the page,
  and no draft is.
- Given an owner, receptionist, cashier, nurse, lab technician or another clinic's doctor, then the command is refused.
- Given a printout, then one audit event `patient.record_export` holds the reason and counts and no medical content.
