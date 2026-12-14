# Backlog 14 Dec 2026, task 18: send patient reminders automatically

## Goal
Booking confirmation and appointment reminders go out by themselves: WhatsApp first, SMS if WhatsApp fails. Only to
patients who agreed to reminders. The manual "Send on WhatsApp" list stays as a backup.

## What already existed (11.03 parts 1–3)
- Consent on the patient record (yes/no, WhatsApp or not, number, language).
- The reminder plan (`notifications`): booking confirmation (at once), day-before reminder (at the clinic's evening
  time, default 18:00), 1-hour reminder, follow-up recall; each type on/off in Settings → Clinic. Cancelled or moved
  with the appointment. Patients without WhatsApp: a "call" reminder for the day before.
- Appointments → Reminders to send: WhatsApp (wa.me) and call list, by hand.

## Design
- **Switch per clinic**: Settings → Messages → "Send reminders automatically" (`messaging_settings.auto_send`), off
  by default because messages cost money. Audited (`clinic.auto_reminders`).
- **`claim_due_reminders`** (service key only) hands out due reminders of clinics with the switch on, still consented,
  patient active, not expired, one attempt at a time (row locks; a second run skips them). Each comes back already in
  the message log (queued, estimated cost) with the number and what the text needs (first name only).
  - WhatsApp reminder never tried → WhatsApp to the patient's WhatsApp number.
  - WhatsApp failed at sending, or reported failed/undelivered later → **once** by SMS to the main phone.
  - "Call" reminder (no WhatsApp) → SMS to the main phone.
  - No number, or the monthly budget would be passed → left alone: it stays on the manual list. Nothing is logged
    again and again.
  - An attempt left queued for 15 minutes (interrupted run) is marked failed (`TIMEOUT`, no cost) and tried again.
- **`send-reminders` server function** sends each one (WhatsApp with an approved template when configured, otherwise
  text) and records the answer (`finish_message`). It refuses to run on fake sends unless `ALLOW_FAKE_REMINDERS=true`
  (development), so reminders are never marked sent when nothing left.
- **Schedule**: GitHub workflow every 10 minutes for development and production (same settings as the error check).
- **Texts**: word for word the ones reception sends by hand (unit test compares them).
- A late delivery report on an earlier attempt (e.g. WhatsApp undelivered after the SMS went) updates the log, not
  the reminder.

## Difference from the backlog
- "Reminder 24 h before": the existing **day-before reminder** is used. It goes the day before at the clinic's evening
  time (Settings → Clinic, default 18:00), not exactly 24 hours before; the 1-hour reminder is also available.

## Server (⚠️ migration `20270204000001_automatic_reminders.sql`)
`messaging_settings.auto_send`; `set_auto_reminders`; `get_messaging` (adds `auto_send`); `claim_due_reminders`;
`finish_message` and `record_message_status` replaced (SMS after a WhatsApp failure; late reports).

## Tests
- DB `tests/db/automatic-reminders.test.ts`: off by default, rights, WhatsApp first, SMS fallback once (failed at
  sending and undelivered later), late report, no-WhatsApp patients by SMS, budget, interrupted attempts.
- Unit `tests/unit/automatic-reminders.test.ts`: texts identical to the manual ones; sending; templates; fake sends
  skipped; callers refused.
- Browser `tests/e2e/messaging-settings.spec.ts`: the switch.
