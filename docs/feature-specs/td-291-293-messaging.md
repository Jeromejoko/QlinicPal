# TD-291, TD-292, TD-293 — One consent command, "To ask again", reception sends to one patient

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md.

| Field | Content |
|---|---|
| Feature ID | TD-291, TD-292, TD-293 (tech debt from UAT batch 6, `uat-batch6-patient-record.md`) |
| Actor(s) | Reception (sends to one patient), owner and clinic admin (filters, group sends) |
| User story | As reception, I want to send a message to the patient in front of me, and as the owner, I want to see who must be asked again, so that clinic messages reach everyone who agreed |
| Dependencies | UAT-32, UAT-33 |

## Scope
In scope:
- **TD-291:** remove `set_patient_message_consent` and `set_patient_news_consent`. Since UAT-33 the browser saves the
  one answer with `set_patient_messaging`; the demo seed script and the database tests now use it too.
- **TD-292:** a "To ask again" choice in the patient list's More filters (owner and clinic admin): the patients whose
  record says "ask again".
- **TD-293:** a new permission, `patient.message`, for owner, clinic admin and reception: Send message on a patient's
  record. Decision of the product owner (26 December 2026): reception, not nurses or doctors.

Out of scope: who may send to a group, save segments or see past sends (unchanged: the segments rights).

## Business rules
1. "To ask again" is exactly what the record shows as "ask again" (`messaging-status.ts`): agreed to reminders under the
   reminders-only text (v1) without clinic messages, or agreed to clinic messages without an answer on reminders.
   A patient who replied STOP, said no, agreed to both, or was never asked is not in it.
2. The filter is the segment key `messages = 'ask_again'`; any other value is `INVALID_REQUEST`. It can be combined with
   the other filters and saved like them. In the address it is `msg=ask_again`.
3. `preview_news` and `send_news` with a filter that is one patient's id alone, and no saved segment, need
   `patient.message` and `patient.read`. Any other filter, or a saved segment, needs the segments rights as before.
4. The message still reaches only a patient who agreed to clinic messages, within the clinic's monthly budget; the
   count is shown first; the audit keeps counts only (unchanged).

## Permissions
- `patient.message`: owner, clinic admin, receptionist. Nurse, doctor, cashier, lab technician: `PERMISSION_DENIED`.
- Reception with a group filter, a narrowed filter (`patient_id` plus anything), or a saved segment: `PERMISSION_DENIED`.
- Another clinic's patient id matches no one in the caller's clinic; calling for another clinic is refused.

## Data changes
Migration `20270318000001_messaging_permission.sql`: drops the two functions; `private.segment_filter` and
`private.segment_patients` take `messages`; new permission `patient.message` and its role rows; new
`private.require_news_send`; `preview_news` and `send_news` use it. The access matrix is regenerated.

## UI states
- More filters: "Consent to messages" / "Accord pour les messages", with "To ask again" / "À redemander".
- Patient record → Details → Messages: Send message for those with `patient.message` too.

## Acceptance criteria
- Given reception and a patient who agreed, when they send a message from the record, then it is queued and listed on
  that patient (`tests/db/messaging-permission.test.ts`, `tests/e2e/patient-record-uat.spec.ts`).
- Given reception, when they preview or send to a group, a narrowed filter or a saved segment, then `PERMISSION_DENIED`.
- Given six patients in the states of rule 1, when the owner filters To ask again, then two match; once asked again, a
  patient leaves the list (`tests/db/messaging-permission.test.ts`, `tests/e2e/segments.spec.ts`).
- Calling either removed command fails: the function does not exist (`tests/db/news-consent.test.ts`).
