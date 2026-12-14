# Backlog 14 Dec 2026, task 20: consent, reminders apart from news

## Goal
Two separate consents on the patient record:
- **Appointment reminders**: the existing 11.03 consent, unchanged.
- **News and campaigns**: new, with three answers: yes, no, or not asked.

Broadcasts (task 22) go only to patients with News consent. Every broadcast ends with "STOP to unsubscribe". A STOP reply turns News consent off.

## Design
- **Patient file → Patient messages:** two parts, "Appointment reminders" (as before) and "News and campaigns".
  - The News part shows a badge (not asked, agrees, no news) and who recorded it and when.
  - If the patient replied STOP, it says "The patient replied STOP on …".
  - One button records the other answer. It needs `patient.update`, like the other details.
- **`set_patient_news_consent`:**
  - versioned (a CONFLICT if someone saved first);
  - safe to repeat (request key);
  - each change goes in the patient's revisions (section "messages", field `news_consent`), the audit trail and the permanent consent history (`patient_message_consents.kind = 'news'`).
- **Unsubscribe line:** `newsText()` adds "{clinic} · Répondez STOP pour vous désabonner." (or the English line) to every news message, once. Task 22 sends them through it.
- **Who may receive news:** `private.news_phone(patient)` gives the WhatsApp number (or else the main phone) of an active patient who said yes; otherwise null. Task 22 uses it.
- **STOP replies:**
  - The new `message-inbound` server function checks Twilio's signature. A reply that is only a STOP word, in French or English, calls `record_stop_reply` (service key only).
  - That turns News off for every patient with that number, in the clinics that send from that number: a clinic's own WhatsApp number, or else every clinic on the platform number.
  - It is recorded as the patient's own choice (source `stop_reply`), in the history and the audit trail. The number is never written there.
  - Other replies are ignored and not stored.

## Difference from the backlog
- **A STOP reply also turns appointment reminders off.** The reminder consent text already read to patients (v1) says "I can stop at any time by … replying STOP". Keeping News-only would break that promise.
  - The reception can turn reminders back on if the patient asks.
  - If you prefer News-only, it is a one-line change in `record_stop_reply`.

## Server (⚠️ migration `20270206000001_news_consent.sql`)
- `patients`: new columns `news_consent`, `news_consent_at`, `news_consent_by`, `news_consent_source`.
- `patient_message_consents`: new columns `kind` (reminders or news) and `source` (staff or stop_reply). Existing rows become `reminders` / `staff`.
- `private.patient_record` gains a `news` part.
- `list_patient_message_consents` returns `kind` and `source`.
- New: `set_patient_news_consent`, `private.news_phone`, `record_stop_reply` (service only).
- New server function `message-inbound`, added to the deploy.

## Tests
- `tests/db/news-consent.test.ts`: separate consents, history, audit, rights, STOP (that number only, own-number clinics), `news_phone`.
- `tests/unit/news-consent.test.ts`: STOP words, signature check, fake sends refused, retry on database failure, unsubscribe line.
- `tests/e2e/patient-messages.spec.ts`: the News part of the patient file.
