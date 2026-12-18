# Queue board buttons: one main button per card, the vitals tag, Booked card menu

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Part A of the patient-flow request of
18 Dec 2026 (B: services and numbers, C: Finish visit, D: New patient and appointment search follow).

| Field | Content |
|---|---|
| Feature ID | 03.05 / 04.02 (reception queue), follow-on of reception-queue.md and queue-arrival-controls.md |
| Actor(s) | Receptionist, cashier, nurse, doctor |
| User story | As a receptionist or nurse, I want one clear button on every card, so that I move patients along without asking the doctor or dragging cards |
| Dependencies | reception-queue.md, queue-arrival-controls.md, appointment-prepay.md |

## Scope
In scope:
- Every card has ONE main button and a "⋯" menu. Booked → **Check in** → Waiting for doctor → **Send to doctor** →
  With doctor → **Finish visit** → After visit (lab and pharmacy tags, unchanged here).
- Vital signs are a tag, not a column: on Waiting and With doctor cards a red **Vitals not done** or a green
  **Vitals ✓ 09:42** (the time of the latest vital signs not struck out, site time). A secondary **Do vitals** button
  on Waiting cards for those who record vital signs.
- **Send to doctor** for the desk, the nurse or the doctor. Without vital signs it asks once: "Vitals not done. Send
  anyway?" with Back, Do vitals first (nurse/doctor) and Send anyway. Never a block.
- With doctor cards: **Finish visit** (the existing end-visit dialog) and the **Consultation** link for the doctor.
- Booked card "⋯" (appointments only, `appointment.manage`): **Reschedule** (day and time; the same appointment moves,
  its history keeps the move), **Cancel appointment** (reason required: Patient / Clinic / Other; Other needs a note),
  **Did not come** (only once the appointment time is past, after a confirmation).
- "Assign" is renamed **Send to service** (same form for now; services come in part B).

Out of scope: per-service numbers (B), the new Finish visit dialog with a real follow-up appointment, lab request and
pharmacy request, the "Lab & meds" column (C), quick register and appointment search (D).

## Workflow
1. Booked: Check in (was "Next →") opens the payment choice as before; the patient goes to Waiting for doctor.
2. Waiting: Send to doctor. With vital signs → at once. Without → the question; Send anyway → With doctor.
3. With doctor: Finish visit → the end-visit dialog (outcome, Lab, Pharmacy, follow-up) → After visit or Done.

## Business rules
1. `start_visit` accepts `visit.close_clinical`, `triage.record` or the desk rights (`visit.checkin`, `payment.record`,
   `invoice.bill_later`). Others get PERMISSION_DENIED.
2. A doctor who presses it takes the patient (`with_membership_id` = the doctor). Anyone else sends the patient to the
   booked or assigned doctor; with none, the sender is named until a doctor takes over (TD-229).
3. The `called` queue event records `vitals` (were there vital signs) and `sent` (pressed by someone else than a
   doctor); the audit records `sent`.
4. Missing vital signs never block (emergency care is never held by software).
5. `cancel_appointment(…, p_money, p_note)`: reason `other` needs a non-empty note (REASON_REQUIRED), at most 300
   characters. The note is stored in the `cancelled` appointment event; the audit only says `has_note`.
6. Did not come uses the existing `mark_no_show` (TOO_EARLY before the appointment time).

## Permissions
- Send to doctor: desk, nurse, doctor. Not the lab or the pharmacy.
- Reschedule, Cancel, Did not come: `appointment.manage` (unchanged).
- Do vitals: `triage.record` (unchanged).

## Data changes
Migration 20270221000001_queue_board_buttons.sql:
- `private.visit_flow` gains `vitals_at` (the board, Today and the queue list receive it).
- `public.start_visit` replaced (wider permission, `with_membership_id`, event details).
- `public.cancel_appointment` dropped and recreated with `p_note text default null` (the old five- and six-argument
  calls still work). No table changes.

## UI states
- Loading: the reschedule/cancel popup says "Loading…" while it reads the appointment.
- Error: server errors show in the popup or under the card. A colleague's change refreshes the board.
- Strings in English and French (`qb.*` in ops.en.ts / ops.fr.ts; `flow.start`, `flow.endVisit`, `queue.assign`,
  `queue.close`, `board.next` renamed).

## Acceptance criteria
- Given a waiting patient without vital signs, when reception presses Send to doctor, then it asks "Send anyway?" and
  Send anyway moves the card to With doctor.
- Given the nurse records vital signs, then the tag shows "Vitals ✓ HH:MM" and Send to doctor asks nothing.
- Given a booked appointment, when reception chooses Reschedule and another day, then the card leaves Booked and the
  appointment is moved (same row, reschedule count +1).
- Given Cancel with reason Other and no note, then Cancel stays disabled; with a note, the appointment is cancelled
  and the note is in its history.
- Given an appointment whose time has not come, then the menu has no Did not come; once past, it does, after a
  confirmation.
- Lab and pharmacy staff cannot send a patient to the doctor (server test).
