# UAT batch 6: the patient record and messages (UAT-32 to UAT-37)

*Since ADR 0014 (`screen-standard-phase-4.md`): there are no tabs. Allergies stand beside the visits; appointments, medical history and personal details have a link each.*

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Source: the UAT tab of the backlog
sheet (rows 33 to 38). Changes 02.05 (patient record), 05.01 (allergies), 11.03 (message consent), backlog tasks 20
(news consent) and 22 (segments and News).

| Field | Content |
|---|---|
| Feature ID | 02.05c |
| Actor(s) | Receptionist, nurse, doctor, owner, clinic admin |
| User story | As clinic staff, I want a tidy patient record, with the allergies first, the person's details apart from the medical information, and one simple question about messages, so that I find things fast and the patient is only messaged when they agreed. |
| Dependencies | open_patient_record, get_patient_clinical, preview_news / send_news, set_patient_message_consent, set_patient_news_consent |

## Scope
In scope:
- **UAT-32: "Send message"**, on the patient record (Details → Messages) and on the patient list (More filters). The
  word "News" is gone from the screens, though the address of the page stays `/patients/news`.
  - The recipient count and the cost show before the Send button appears.
  - Every message to a patient is listed on their record, newest first, each with its state: clinic messages with
    their text, then reminders and test messages.
  - Sending needs the same rights as before (owner and clinic admin).
- **UAT-33: one question, "Can the clinic message you?"**
  - A single answer sets both consents: appointment reminders and clinic messages.
  - It comes with a new text read to the patient (version v2). It covers WhatsApp or SMS, reminders and clinic news,
    and says that messages never contain results or diagnoses.
  - Only patients who agreed receive a message. STOP still ends both consents (unchanged).
  - The send window warns not to include results, diagnoses or other medical details.
  - A patient who agreed under the earlier, reminders-only text shows "Agreed to reminders only · ask again". Clinic
    messages do not reach them until they are asked again.
  - Registration asks the same question and records the answer the same way.
- **UAT-34:** every section of the record has one top row: title on the left, status in the middle, actions on the
  right. An empty section is that row alone ("None recorded", "No appointments").
  - This covers identity, contact, documents, emergency contacts, insurance, messages, files, appointments, and the
    medical parts (allergies, medicines, history, follow-up, diagnoses, vital signs).
  - On a phone the actions wrap, still on the right.
- **UAT-35: allergies come first.**
  - When the patient was never asked, "Not asked yet" shows in red, with "No known allergies" and "Add an allergy" on
    the right of the same row.
  - Once an allergy is recorded, a red line "Allergies: …" shows at the top of every tab for nurses and doctors (those
    who may read medical information).
  - The medical information is loaded once per opening of the record, which is recorded as before.
- **UAT-36: ⋯ menu.** Access history and "Merge with another record" move into the ⋯ menu beside the name, with
  Print the record and FHIR export.
  - Access history shows only to staff with the activity log right (`audit.read`). It opens at the top of the record,
    not at the bottom.
  - Every opening is still recorded (`open_patient_record`, unchanged).
- **UAT-37: a Details tab.** It holds identity, contact, documents, registration, emergency contacts, insurance,
  paper register, files and messages. Overview keeps the medical information and the appointments only.
  "Complete the record" (`?edit=details`) opens the form in Details.

Out of scope:
- Changing the consent text read at registration through the paper register import (it records no message consent).
- A Send message right of its own for reception (TD-293).

## Business rules
1. One answer, both consents, in one transaction. Both are kept in the consent history (`kind` reminders and news,
   text v2), with a revision and an audit event that lists field names only.
2. A clinic message goes only to patients whose clinic-messages consent is "yes". It is checked again just before
   sending (claim_news, unchanged).
3. A message to one patient is the same command as a message to a list (`send_news`), with the filter
   `{ patient_id }`. Another clinic's patient never matches, because every filter is scoped to the clinic.
4. The list of a patient's messages needs `patient.read`. It shows the text of clinic messages, which are never
   medical, and no phone numbers.

## Data changes
Migration `20270317000001_patient_record_messages_uat.sql`:
- `private.segment_filter` and `private.segment_patients` accept `patient_id`.
- New `public.set_patient_messaging(org, patient, row_version, consent, channel, whatsapp_phone, language, key)`:
  - one answer for both consents, text v2;
  - needs `patient.update`, with idempotency, a revision and an audit event.
- New `public.list_patient_messages(org, patient)`:
  - clinic messages, including those waiting to be sent, plus reminders and test messages from the message log;
  - newest first, at most 100;
  - needs `patient.read`.

`set_patient_message_consent` and `set_patient_news_consent` stay for now, but the browser no longer calls them
(TD-291).

## Tests
- DB `patient-record-messages-uat.test.ts`:
  - one answer sets both consents and both history rows (v2);
  - "no" clears the number, and the change is audited;
  - a v1 answer is asked again;
  - refusals: a bad answer, a bad number, a stale version, another clinic;
  - only the patient who agreed is counted and sent to, with one patient or a list, and the message is listed on them;
  - isolation and permissions for the message list and the one-patient filter.
- The access matrix gains `set_patient_messaging` and `list_patient_messages`.
- e2e `patient-record-uat.spec.ts`:
  - UAT-32 Send message from the record, with the count first and the message listed on it;
  - UAT-33 the one question and the warning;
  - UAT-34 rows at a laptop width and at 375 px;
  - UAT-35 allergies first, then the banner on every tab, and none for reception;
  - UAT-36 ⋯ for the owner, the receptionist without history;
  - UAT-37 the Details and Overview contents.
- Updated e2e:
  - `patient-messages`, `segments` (wording);
  - `patient-file`, `patients`, `documents-merge`, `record-print`, `fhir-export`, `clinical` (new places).
