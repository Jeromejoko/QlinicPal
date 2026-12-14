# Backlog 14 Dec 2026, task 19: tell doctors about their appointments

## Goal
Doctors know their day without a message per booking:
- a morning summary of the day (WhatsApp, optional, or in the app);
- an in-app bell for same-day bookings, moves and cancellations.

## Who
Members with the doctor or nurse role at the site: the people appointments are booked with (`is_site_clinician`).
Other roles have no bell and make no extra calls.

## Design
- **Bell** (top bar, next to the language): `list_my_notices(org, site)` returns:
  - "Your day": today's booked and arrived appointments with this person at this site, with patient names when the
    person may read patients.
  - "Changes today": made today by **someone else**, for today: a booking for today, a cancellation of today's
    appointment, a move to or from today (or to or from this doctor). A move off the doctor's day shows as "Taken off
    your day". A booking for another day is not a same-day change and does not show.
  - The number of changes not yet seen (red count). Opening the bell marks them seen (`mark_notices_seen`, only
    forward). It reads the existing `appointment_events` (every booking, move, cancellation is already kept).
  - Checked every minute while the app is open.
- **Morning WhatsApp summary** (My account → "Your day by WhatsApp"): the person ticks it and gives their own WhatsApp
  number (`save_my_day_summary`, audited with the number masked).
  - Sent by the task 18 job from 07:00 at the site, once a day per site, only on days with appointments, only when the
    clinic has automatic sending on, within the monthly budget (`claim_day_summaries`, service key only).
  - Text: number of appointments, first and last time, clinic name. **Never a patient name or anything medical.**
  - WhatsApp only; no SMS fallback (the same information is in the bell).
  - Logged in the message log as "Doctor's morning summary" (no patient, the doctor as recipient).

## Server (⚠️ migration `20270205000001_doctor_notices.sql`)
- New table `staff_notice_settings` (per membership: morning summary on/off, WhatsApp number, seen marker). RLS on,
  no direct access.
- `message_log`: new column `recipient_membership_id`, new template value `doctor_day_summary`.
- New commands: `list_my_notices`, `mark_notices_seen`, `get_my_day_summary`, `save_my_day_summary`,
  `claim_day_summaries` (service only). New indexes on events by site and time, and on the log by recipient.

## Tests
- `tests/db/doctor-notices.test.ts`: day and changes, by others only, seen marker, moves, isolation, summary rules.
- `tests/unit/automatic-reminders.test.ts`: summary texts FR/EN, sending.
- `tests/e2e/doctor-notices.spec.ts`: bell, no bell for the owner, My account choice.

## Known limits
TD-214: polling every minute; one site at a time.
