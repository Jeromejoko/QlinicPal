# Queue v2: simpler waiting room, one visit status, "after the doctor"

> **Superseded in part** by [reception-queue.md](reception-queue.md): the board now has four columns (Booked, Waiting for
> doctor, With doctor, After visit), payment is arrival, and the doctor uses Start and End visit.

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Changes 03.08–03.12 (queue, closure),
D12 (payment timing) and Today v2 (docs/feature-specs/today-v2.md).

| Field | Content |
|---|---|
| Feature ID | 03.08–03.12 (update) |
| Actor(s) | Reception, nurse, doctor, cashier, pharmacist, owner |
| User story | As clinic staff, I want one clear card per patient with one main button, and the same status on Today and in the queue, so that I know at a glance who is where and what to do next. |
| Dependencies | 03.08–03.12, 04.03 (billing), D12, 11.01 (pharmacy), lab redesign, Today v2 |

## Scope
In scope:
1. A simpler queue card: one main button per column, the rest in a "⋯" menu.
2. Visits from earlier days: a job closes them every night, in the site's time zone. Until it runs, or if a visit is
   reopened, they appear in a collapsed "From earlier days" list.
3. Payment timing (D12): the existing clinic setting is named "Payment: before the doctor / after the visit" in
   Settings. The queue shows why Call is disabled.
4. One visit status, computed in one SQL function and used by both Today and the queue:
   expected → waiting for the nurse → waiting for the doctor → being seen → after the doctor → done.
   Payment is a separate badge, never a status.
5. A fourth column, "After the doctor", for patients sent to the lab, the pharmacy or the cashier.
6. On phones (< 1024 px), the columns become tabs with counts.

Out of scope:
- Changing who may call, close or cancel. The server rules are unchanged.
- Bills. The nightly job never touches invoices: unpaid bills stay open in Finance.

## Workflow
The journey status of a visit is `private.visit_journey(visit)`:

| Visit | Status |
|---|---|
| Booked appointment, not arrived | `expected` (Today only) |
| `checked_in`, waiting for triage | `waiting_nurse` |
| `checked_in`, waiting for the doctor | `waiting_doctor` |
| `in_care` (nurse or doctor) | `being_seen` |
| Lab-only visit at the lab (`waiting_for = lab`, open) | `after_doctor` |
| `clinically_closed`, still in the queue, with an open lab request, medicine to give out, or a bill to pay | `after_doctor` |
| Otherwise closed | `done` |

"Still in the queue" means `left_queue_at` is empty. It is set when:
- staff choose "Patient left" or "Close visit, bill unpaid" on an after-the-doctor card (`leave_queue`);
- a visit is closed as "left open";
- the nightly job runs.

It is cleared when a visit is reopened.

The card's main button for each column:

| Column | Main button |
|---|---|
| Waiting for the nurse | Vital signs: calls the patient and opens the vital signs form |
| Waiting for the doctor | Call. Disabled with the reason shown when payment comes first and the bill isn't paid |
| Being seen | With the doctor: Consultation + End the visit. With the nurse: Send to the doctor (+ End the visit for procedure or lab-only visits) |
| After the doctor | The next step, in this order: View lab, Dispense, Take payment |

The "⋯" menu holds the other actions the person is allowed:
- Vital signs (where it isn't the main button);
- Assign;
- Back to waiting;
- Patient left: cancels a waiting visit with a reason, or takes an after-the-doctor patient off the queue;
- Close visit, bill unpaid: closes a visit from an earlier day, or takes an unpaid after-the-doctor patient off the
  queue. The bill stays open.

## Business rules
1. The wait time is the minutes since check-in. It shows amber above 30 minutes and red above 60, using the same rule
   as Today (`waitTone`).
2. The doctor chip shows only when the site has 2 or more bookable doctors, meaning doctors with working hours there.
   If the person can't read schedules, every doctor at the site counts.
3. The visit type shows only when it isn't "Consultation".
4. Visits from an earlier site day are never mixed with today's. They appear in a collapsed "From earlier days" list.
5. **Nightly job** `close_stale_visits()`: service key only, run every hour by a GitHub workflow, so it runs soon after
   midnight in every site's time zone. It does two things:
   - closes every visit still waiting or in care from an earlier site day, with the outcome `left_open` and no person
     named;
   - takes every closed visit from an earlier day off the queue.

   It is idempotent, and it never changes bills, lab requests or prescriptions.
6. **Payment timing (D12, unchanged on the server):** with "before the doctor", the doctor's Call is refused while the
   visit isn't paid, for every patient alike. The one exception is urgent patients, who are never held: emergency care
   must not be blocked by software (CLAUDE.md). The card shows the reason with a "Take payment" link for people who
   can take payment. With "after the visit", nothing is held.
7. Today and the queue read the status from the same function, so they always agree. Today's status pill never says
   "To pay": a bill still due shows as a separate "Not paid" badge.

## Permissions
- **`leave_queue`:** needs `queue.manage` or `visit.assign`, and the person must be a member of the site. It only works
  on a closed visit still in the queue. Refused for other tenants (NOT_FOUND) and for other roles (PERMISSION_DENIED).
- **`close_stale_visits`:** `service_role` only. It is not granted to `anon` or `authenticated`.
- **`list_queue` and `today_board`:** same access checks as before.

## Data changes
Migration `20270213000001_queue_v2.sql`:
- **`visits.left_queue_at timestamptz`:** a trigger sets it when a visit is closed as `left_open` and clears it on
  reopen.
- **`queue_events.event`:** gains `left_queue`.
- **New helpers:** `private.visit_flow(visit)` (open lab request, prescription to give out, amount due, paid) and
  `private.visit_journey(visit)`.
- **`public.list_queue`:**
  - replaced, adding the columns `journey`, `ticket_date`, `lab_order_id`, `rx_note_id`, `to_pay` and `closed_at`;
  - also returns after-the-doctor visits;
  - speed: closed visits are first narrowed with cheap checks (an open lab test, a signed consultation note, a bill
    with money due), and `visit_flow` runs only on those, in a separate step the planner cannot merge. Without this,
    a year of closed visits not yet marked off the queue made the waiting room take 0.6 s on CI (volume test, 500 ms
    budget). It now takes about 30 ms.
- **`public.today_board`:** list rows gain `journey`, `rx_note_id`, `to_pay` and `paid`. This is done by renaming the
  old function to `private.today_board_base` and adding the fields to its list.
- **New command `public.leave_queue`:** audited as `visit.left_queue`.
- **New function `public.close_stale_visits`**, run by the workflow `.github/workflows/close-old-visits.yml`. It writes
  an audit entry per closed visit, with no person named.

**Data migration:** visits already closed on an earlier site day get `left_queue_at` set to their closing time, so
old visits never show as "after the doctor". The row version is not changed. Visits, bills and notes are otherwise
untouched.

## UI states
- **Loading:** "Loading…".
- **Error:** an alert.
- **Empty column:** a dashed box.
- **Conflict:** a notice that the queue changed.
- **Call disabled:** the reason in red under the card.

All strings are in English and French (`queue.*`, `today.chip.*`).

## Acceptance criteria
- Given a patient who checked in 45 minutes ago, the card shows "45 min" in amber. At 61 minutes it is red, and at
  20 minutes it is plain.
- Given a visit from yesterday still waiting, the queue shows it under "From earlier days", not in today's columns.
  After `close_stale_visits()`, it is closed as left open, its bill is unchanged, and it is gone from the queue.
- Given "before the doctor" and an unpaid, non-urgent patient waiting for the doctor, Call is disabled with the reason,
  and the server refuses it. With "after the visit", Call works.
- Given any visit today, its status on Today equals its column in the queue.
- Given a doctor who ends a visit with a lab request open, the patient appears under "After the doctor" with
  "View lab". When the lab request is done and the bill is paid, the patient leaves the queue.
