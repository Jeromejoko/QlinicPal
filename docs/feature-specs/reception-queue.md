# Reception queue — one board, payment is arrival

> **Updated by `queue-arrival-controls.md`:** the Booked card now has Pay, Vital signs and Next; Next is the arrival, payment
> never holds the doctor, and walk-ins get a card on Booked. The rest of this spec (columns, Start, End visit, tags, end of
> day) still applies.

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Replaces the columns and the
"Next" button of `queue-v2.md` and `queue-flow.md`; their payment tag, bill-later and vital-signs parts stay.

| Field | Content |
|---|---|
| Feature ID | 03.02 / 03.03 (queue), 05.01 (appointments), 07.02 (payment at arrival) — reception flow, PR B |
| Actor(s) | Receptionist, cashier, clinic admin, owner, nurse, doctor, lab technician, pharmacist |
| User story | As reception, I want one board where taking the payment is the arrival, so that a patient goes from "Booked" to the doctor in one step, and every desk sees only its own next action |
| Dependencies | 03.01 check-in, 05.01 appointments, 07.02 visit bill, queue flow (`take_visit_payment`, `bill_visit_later`), booking (PR A) |

## Scope
In scope:
- `/visits` is one board of four columns: **Booked**, **Waiting for doctor**, **With doctor**, **After visit**. On a phone
  the columns are tabs.
- "Take payment" on a booked card, and "Check a patient in" (walk-ins, from Today and the board): find or quick-register
  the patient, then Pay (cash / Mobile Money), Bill to insurance, or Invoice. Completing it is the arrival.
- Start and End visit for the doctor. End visit asks Lab, Pharmacy, Follow-up (with a target date).
- After-visit tags that the lab and the pharmacy clear themselves.
- End of day at the site's closing time.
- Today: "Check a patient in" and the "Take payment" next step on booked rows open the same dialog.

Out of scope (PR C): the Appointments page ("Take payment" on the detail card, follow-ups list with Overdue and Book,
tab badge, reminders tab). Realtime push (TD-224).

## Workflow
1. **Booked** — today's `booked` appointments of the site, from the first minute of the day. Card: time, patient,
   doctor tag, "Incomplete" badge, **Take payment** (or **Mark arrived** when nothing is due first).
2. **Take payment** → `arrive_visit`: opens the visit (waiting for the doctor, assigned to the appointment's doctor),
   links it to the appointment (`checked_in`, shown "Arrived") and settles it in the same transaction:
   `pay` (`take_visit_payment`), `bill` (`bill_visit_later`), or `none`. The card moves to column 2.
3. **Waiting for doctor** — doctor tag, wait time, optional **Vitals** button (never blocks). The doctor clicks **Start**
   (`start_visit`): the only check is the payment, as before. → **With doctor** ("In progress").
4. **End visit** (`end_visit`): outcome, and any of Lab / Pharmacy / Follow-up. Follow-up needs a target date (1 week,
   2 weeks, 1 month, 3 months or a date) and an optional reason; the follow-up entry is created at once, so it has no
   tag. With no Lab and no Pharmacy, the card leaves the board.
5. **After visit** — only the chosen tags. The lab clears "Lab", the pharmacy clears "Pharmacy" (`clear_visit_tag`).
   The card leaves when no tag is left.
6. **End of day** (`close_stale_visits`, twice an hour): at the site's closing time for that weekday, booked
   appointments of the day become `no_show` ("Did not come"). Since 03.08b-queue-moves.md visits are never closed by the job:
   the board flags them "To close".
   Past days are always cleared. The board shows only today, so it starts empty each morning.

## Business rules
1. Payment is arrival: there is no separate check-in step on the board. `settle = none` is accepted only when nothing
   must be paid first: no fee, the clinic takes payment after the visit, or the patient is **urgent**
   (`PAYMENT_REQUIRED` otherwise).
2. **Emergency care is never blocked:** "Urgent" lets anyone at the desk mark the patient arrived unpaid; an urgent
   visit is never closed at closing time, nor a visit with the doctor — those close only after the site's midnight.
   This is a deliberate deviation from "unfinished visits auto-close at the end of opening hours".
3. An appointment can be taken in only on its own day at its site (`NOT_TODAY`), only while `booked`
   (`APPOINTMENT_CLOSED`), with its current row version (`CONFLICT`). A patient already in the queue is refused
   (`ALREADY_CHECKED_IN`) and the dialog says so.
4. Mobile Money needs a reference; a bill to an insurer or employer needs a payer name (as `bill_visit_later`).
5. Start only from Waiting for doctor (`INVALID_TRANSITION`); End visit only With doctor. The vital-signs check of
   `advance_visit` does not apply to Start: vitals are optional.
6. Clearing a tag that is not set fails with `INVALID_TRANSITION`.
7. Every command takes an idempotency key (nested keys `:pay`, `:bill`, `:close` for the inner commands) and writes an
   audit event; tag clears also write a `tag_cleared` queue event.
8. Lab-only walk-ins (waiting for the lab) are not on the board: they are on the lab's worklist.
9. The board reads again every 5 seconds and when the window gets focus again (TD-224).

## Permissions
| Action | Who |
|---|---|
| See the board | any of queue.manage, visit.assign, visit.checkin, payment.record, invoice.bill_later, visit.close_clinical, lab.worklist.read, pharmacy.dispense |
| Pay at arrival | `payment.record` (owner, cashier); others see Pay greyed with "Ask the cashier" |
| Bill to insurance / Invoice | `invoice.bill_later` (owner, clinic admin); others see them greyed with "Ask an admin" |
| Mark arrived (nothing due first, or urgent) | visit.checkin, payment.record or invoice.bill_later |
| Start / End visit | `visit.close_clinical` (doctor); End visit also `triage.record` for procedure and lab-only visits |
| Vitals | `triage.record` |
| Clear Lab / Pharmacy | `lab.worklist.read` / `pharmacy.dispense` |

Buttons a role cannot use are hidden (Start, End visit, Check a patient in, Vitals, tag clears), except Pay / Bill /
Invoice in the arrival dialog, which are greyed with who to ask. Another clinic's appointment or visit is
`PERMISSION_DENIED` / `NOT_FOUND`. `close_stale_visits` is for the service role only.

## Data changes
Migration `20270216000001_reception_queue.sql`:
- `visits.after_lab`, `visits.after_pharmacy` (boolean, default false); `queue_events` event `tag_cleared`.
- New: `arrival_quote`, `arrive_visit`, `start_visit`, `end_visit`, `clear_visit_tag`, `reception_board`
  (security definer, granted to `authenticated`), private helpers.
- `close_stale_visits` replaced (same name and grant): closing-time rules above; returns `{closed, left_queue, no_show}`.
- Audit: `visit.check_in`, `appointment.check_in`, `visit.called` (Start), `visit.after_tags`, `visit.tag_cleared`,
  `appointment.no_show`, `visit.closed`, plus those of the inner commands.
- The workflow `close-old-visits.yml` runs at :07 and :37.

## UI states
- Loading: "Loading…". Error: the server message in an alert, the board kept.
- Empty column: a short sentence per column.
- Success: "{name} is waiting for the doctor." / "{name} attend le médecin."
- Conflict: the board reads again and says a colleague changed the patient.
- Strings (EN / FR): Booked / Rendez-vous, Waiting for doctor / En attente du médecin, With doctor / Avec le médecin,
  After visit / Après la visite, Take payment / Encaisser, Mark arrived / Marquer arrivé, Start / Commencer,
  End visit / Terminer la visite, Done / Terminé. All new keys are in `ops.en.ts` / `ops.fr.ts`.

## Acceptance criteria
- Given a booked appointment today, when the cashier takes cash, then the appointment is Arrived and the card is in
  Waiting for doctor, paid.
- Given reception without payment rights, then Pay is greyed with "Ask the cashier", and Urgent + Mark arrived lets
  the patient in unpaid.
- Given an admin, when they bill a walk-in to an insurer, then the patient waits for the doctor, invoiced.
- Given a doctor, when they Start and End with Lab and Pharmacy, then the card shows both tags; the lab clears only
  Lab, the pharmacy only Pharmacy, and the card leaves after the last one.
- Given End visit with Follow-up and no date, then it cannot be confirmed; with a date, one follow-up entry exists.
- Given a lab technician, then they see no check-in, Start or End visit, only their own clear button.
- Given the site's closing time has passed, then today's booked appointments are no-shows and waiting non-urgent
  visits are closed; urgent visits and visits with the doctor stay until midnight.
- Tests: `tests/db/reception-queue.test.ts`, `tests/unit/queue-flow.test.ts`, `tests/e2e/reception-queue.spec.ts`.
