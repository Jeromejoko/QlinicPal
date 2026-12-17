# Reception flow C — Appointments page

> **Updated by `queue-arrival-controls.md`:** the appointment card's "Take payment" is now **Open in queue**
> (`/visits?focus=<id>`), which shows the card on the board.

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Part C of the reception flow; builds on
`reception-queue.md` (part B: payment is arrival) and 03.11 follow-ups.

| Field | Content |
|---|---|
| Feature ID | 05.01–05.04 (appointments), 03.11 (follow-ups), 11.03 part 3 (reminders to send) |
| Actor(s) | Receptionist, cashier, clinic admin, owner, doctor |
| User story | As reception, I want the Appointments page to keep only the calendar, booking and follow-ups to book, and an appointment's "Take payment" to be the arrival, so that there is one way to bring a booked patient in |
| Dependencies | reception-queue.md (`arrive_visit`, the arrival dialog), 03.11 `book_follow_up`, 11.03 automatic reminders |

## Scope
In scope:
- The appointment card: **Take payment** replaces "Patient arrived". It opens the queue's arrival dialog for this
  appointment (`/visits?arrive=<id>`). Move, Did not come and Cancel stay.
- The tabs: **Calendar**, **Follow-ups to book** (with the open count). **Reminders to send** shows only while the clinic
  sends reminders by hand; it is hidden once sending is automatic.
- The calendar legend: Booked, Arrived, Done, Did not come, Cancelled.

Already in place, unchanged: the follow-ups list is sorted by target date with an "Overdue" badge. **Book** is
prefilled with the patient, the doctor and the target date (today if it is overdue); the appointment type is
Follow-up and the reason is the doctor's note. Booking links the entry to the appointment and removes it from the list.
End visit with Follow-up creates the entry (part B).

Out of scope: one-click booking without picking a time (TD-225).

## Workflow
1. Reception opens a booked appointment of today → **Take payment** → the queue opens with the arrival dialog → pay,
   bill or (nothing due / urgent) mark arrived → the appointment shows Arrived and the patient waits for the doctor.
2. Not today, or not booked: no Take payment.

## Business rules
1. Take payment shows only for a booked appointment of the site's today, to people who may bring a patient in
   (visit.checkin, payment.record or invoice.bill_later); all the rules of `arrive_visit` apply (reception-queue.md).
2. The reminders tab needs `appointment.manage` and manual sending (`messaging_settings.auto_send` false).

## Permissions
Unchanged. `list_messages_to_send` (appointment.manage, site member) now also says whether sending is automatic; it
holds no other setting.

## Data changes
Migration `20270217000001_reminders_tab_auto.sql`: `list_messages_to_send` returns `auto_send`. No table change.
The old `checkInAppointment` client call is removed (the server command `check_in_appointment` stays for now).

## UI states
- Take payment: "Take payment" / "Encaisser".
- Reminders tab hidden while the reminders list is loading and when sending is automatic.

## Acceptance criteria
- Given a booked appointment today and a receptionist, when they click Take payment and mark the patient arrived,
  then the patient is in Waiting for doctor and the appointment is Arrived.
- Given an appointment on another day, or a person without arrival rights, then there is no Take payment.
- Given automatic sending, then there is no Reminders to send tab, even from `?view=reminders`.
- Tests: `tests/e2e/appointments.spec.ts`, `tests/e2e/reminders-to-send.spec.ts`, `tests/db/message-sending.test.ts`,
  `tests/db/automatic-reminders.test.ts`.
