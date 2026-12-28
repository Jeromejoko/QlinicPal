# UAT batch 1, part 2: the queue board (UAT-16 to UAT-21, UAT-23)

> **Update (screen standard, phase 2, 28 December 2026):** the board is on Today, and visits of earlier days are in Backlog.
> See `screen-standard-phase-2.md`.

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Source: the UAT tab of the backlog
sheet, written on 22 December 2026 from the live app. Decisions taken with the product owner on 22 December 2026 (the
"recommendations"); they change 03.08b, 03.08c and today-v2 where noted below.

| Field | Content |
|---|---|
| Feature ID | 03.08d (UAT-16, 17, 18, 19, 20, 21, 23) |
| Actor(s) | Receptionist, nurse, doctor, cashier, owner |
| User story | As reception, I want one board that reads left to right, with one button for the next step, and visits left open closed overnight, so that the board shows only today's work. As a doctor, I want my own visits left open in one list, so that I close them. |
| Dependencies | 03.08b (queue moves), 03.08c (queue simplify), 03.07 (appointments), today-v2 |

## Scope
In scope:
- **UAT-20, columns.** Expected → Checked in → With doctor → After consultation. Expected is always shown, as the
  first column, with today's appointments by time and walk-in cards. Checked in holds every patient who arrived and is
  not yet with the doctor (the server's `checked_in` and `waiting`: waiting for triage and waiting for the doctor).
  Done is no longer a column: "Done today (n)" is a list under the board, closed by default; a card can still be
  dropped on it (Patient left, Finish).
- **UAT-21, one main button per card.** Checked in: **Call in**. With doctor: **End visit** (the Send on dialog).
  After consultation: **Take payment** while money is due, else **Finish**. Expected keeps **Check in**. Drag and drop
  and the "…" menu stay for everything else.
- **UAT-17 and UAT-19, the overnight close.** The end-of-day job closes visits of earlier days:
  - still waiting (Checked in) → cancelled "Left without being seen" (`cancel_reason = left_without_being_seen`,
    never Done); its bill stays as it was (issued bills stay in Finance → Unpaid);
  - After consultation → closed, "bill due" (`left_reason = finished`; outcome `left_open` when the doctor never
    ended it): drafts with lines are issued and stay due in Finance; lab requests stay on the lab worklist;
  - With doctor → never closed by the job: the doctor or the desk closes it ("Visits to close").
- **UAT-18, the doctor's "Visits to close".** A doctor sees "My visits to close (n)" on the board and on Today ("needs
  action") with their own consultations of earlier days still with them, and closes each one.
- **UAT-16.** "Did not come" on an Expected appointment offers "Did not come, book again", which marks it and opens
  booking for the same patient.
- **UAT-23.** Today's "Waiting now" counts the board's Checked in column (consultations and service visits not yet with
  the doctor, today only) and the tile opens the queue on that column.

Out of scope: Realtime (the board reads every 5 seconds and on focus, as before); a "close all" action for the owner.

## Workflow
Expected → (Check in) → Checked in → (Call in) → With doctor → (End visit) → After consultation → (Take payment,
Finish) → Done today. Moves back stay in "…" (Move back, Move to…). Overnight: see Scope.

## Business rules
1. The server columns do not change (`private.board_column`): the board shows `checked_in` and `waiting` together. A
   card dropped on Checked in from With doctor or After consultation goes to `waiting` (the doctor's line); a drop
   within Checked in does nothing.
2. The position in line counts per service across the whole Checked in column: urgent first, then arrival time, then
   ticket.
3. The main button uses the same permissions as the server: Call in needs `visit.close_clinical`, `triage.record` or
   the desk (`visit.checkin`, `payment.record`, `invoice.bill_later`); End visit needs `visit.close_clinical` or
   `triage.record`; Take payment needs `payment.record`; Finish needs the desk, `queue.manage` or `visit.assign`.
   No button is shown when the person cannot do the step. It saves through the same RPC as "…" (`via = 'menu'` in
   the move history, TD-275).
4. The nightly job (`close_stale_visits`, service key only, `.github/workflows/close-old-visits.yml`) uses the same
   close as "Close" in "Open from earlier days" (`private.close_visit_left_open`). A visit that cannot be closed (for
   example a bill adjustment waiting for approval) is skipped, counted as `skipped`, and stays in "Visits to close"
   (TD-276). Running it twice changes nothing.
5. ADR 0008 is respected: a visit with money due is never Done; the job's closed visits leave the board with the bill
   still due in Finance. Emergency care is never blocked: urgent check-ins still go straight to the doctor's line.
6. Signed notes and posted payments are never changed; issuing a draft bill writes `invoice.issue` as before.

## Permissions
- `close_earlier_visit` keeps `queue.manage` or `visit.assign` (doctors hold both), site membership and the earlier
  day check. Nothing new is granted.
- `reception_board.earlier` adds `mine` (the caller's own consultation still with them) and `with_name`.
- `today_board` adds `my_to_close` only for people with `visit.close_clinical`.
- Other clinics and sites: refused as before (`PERMISSION_DENIED`, `NOT_FOUND`).

## Data changes
Migration `20270309000001_queue_board_uat.sql` (no table changes):
- `private.close_visit_left_open(visit, user, by)`: the close, shared by the desk and the job.
- `private.my_membership(org)`.
- `public.close_earlier_visit`: replaced, same rules, through the shared close.
- `public.close_stale_visits`: replaced; adds the overnight close; returns `closed`, `left_queue`, `no_show`,
  `skipped`, `to_close`.
- `public.reception_board`: wraps the previous version (now `private.reception_board_base`), adds `mine` and
  `with_name` to `earlier`.
- `public.today_board`: wraps the previous version (now `private.today_board_money`), `waiting` = the Checked in
  column, adds `my_to_close`.
- Audit: `visit.close_earlier` with `by` = `desk`, `doctor` or `end_of_day`; `queue_events.left_queue` as before.

## UI states
- Expected empty: "No one else expected today." / "Personne d'autre n'est attendu aujourd'hui."
- Main buttons: "Call in" / "Faire entrer", "End visit" / "Terminer la visite", "Take payment" / "Encaisser",
  "Finish" / "Clôturer".
- "Done today ({n})" / "Terminés aujourd'hui ({n})".
- "My visits to close ({n})" / "Mes visites à clôturer ({n})", with its own dialog title and help.
- "Did not come, book again" / "Pas venu, reprogrammer".
- Loading, error and toasts as in 03.08c.

## Acceptance criteria
- Given a checked-in patient, when reception opens Queue, then the card is in Checked in with a "Call in" button.
- Given a patient with the doctor, then the card shows "End visit", which opens the Send on dialog.
- Given After consultation with money due, then the card shows "Take payment"; once paid, "Finish".
- Given no appointments left today, then Expected shows "No one else expected today."
- Given visits of yesterday in Checked in, With doctor and After consultation, when the nightly job runs, then the
  first is cancelled "Left without being seen", the third is closed with its bill issued and due, and the second
  stays open under "Visits to close".
- Given a doctor with a consultation of yesterday still open, then Today shows "My visits to close 1" and the board
  shows "My visits to close (1)"; the doctor closes it and the audit says `by = doctor`.
- Given an appointment past its time, when reception chooses "Did not come, book again", then the appointment is Did
  not come and booking opens for that patient.
- Given two patients in Checked in and one with the doctor, then Today's "Waiting now" is 2 and opens Queue on
  Checked in.

Tests: `tests/db/queue-board-uat.test.ts`, `tests/db/queue-v2.test.ts`, `tests/db/queue-moves.test.ts`,
`tests/unit/queue-moves.test.ts`, `tests/unit/queue-fixes.test.ts`, `tests/e2e/queue-board-uat.spec.ts`.
