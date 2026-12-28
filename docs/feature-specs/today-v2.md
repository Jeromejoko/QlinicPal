# Today v2 — one header, number tiles, today's patients, needs action, live activity

> **Update (screen standard, phase 2, 28 December 2026):** this page is replaced. Today is the board of the day; the number cards,
> greeting, clock, patient list and activity feed are gone, "Needs action" is now the numbers in the menu (phase 5, ADR 0015). See
> `screen-standard-phase-2.md` and ADR 0012.

> **Update (greeting actions, 17 Dec 2026):** the header has three buttons, right-aligned: *Register a patient*
> (outline, `patient.create`), *Book appointment* (outline, `appointment.manage`, the same booking page as before) and
> *Check a patient in* (primary, `visit.checkin`); each is hidden without its permission. Below the md breakpoint they
> stack full width with *Check a patient in* on top. *Today's patients* keeps only *View full schedule*; when it is
> empty it reads "No patient yet today. Book an appointment or check a walk-in in." with the two actions as links
> (only those the person may take).
>
> **Update (queue v2):** the status pill is now the shared visit status (expected, waiting for the nurse/doctor, being seen, after the doctor, done); payment is a separate badge. See `docs/feature-specs/queue-v2.md`.

Status: in review (backlog, 15 Dec 2026). Replaces the Today layout of `today-layout.md` (UX restructure PR 6).

## Goal
Open the app and see the clinic's day at a glance: who is here, who waits and for how long, what is unpaid, what needs a
decision, and what just happened. One screen for everyone, showing the union of what the person's roles may see.

## Scope
- **Header:** clinic logo and full name, the site (branch) name, the greeting with the person's name ("Bonsoir, Dr Owona"
  for doctors, else the first name), the date and a live clock (site time), *Register a patient* (outline) and
  *Check a patient in* (primary). The hero's bell goes; the header bell stays.
- **Sidebar:** the clinic name wraps on two lines and shows in full on hover (no more "Clinique Démo …").
- **Number tiles** (one row, two columns on a phone), each a link: Patients (seen / booked), Waiting now (count and the
  longest wait), To pay (count and total), Revenue today (total, cash / mobile money), Lab (results pending), Pharmacy
  (prescriptions to give out; hidden without a pharmacy location), Stock (items below minimum, red when > 0).
- **Today's patients:** every visit of the day at the site (finished ones included, cancelled ones left out) and the
  appointments still expected, **sorted by time** (appointment time, else arrival). Columns: appointment time, arrival
  time, queue number, name, wait (minutes since arrival; amber > 30, red > 60), status, and one next-step button.
  A doctor's own patients come first. The lab sees its pending tests instead.
- **Needs action:** one list with counts and links: decisions to take (expenses, bills, supplier bills, stock
  adjustments and counts, cash sessions), lab results to review (doctor), prescriptions to give out, stock below minimum,
  and *Finish setting up (x/9)*, folded, hidden once complete. "All clear" when empty.
- **Recent activity:** today's events at the site, newest first: arrivals, calls, sent to the doctor, visits closed or
  cancelled, payments, lab results validated, medicines given out. Refreshed every 30 seconds, in the site's time.

## Root causes of the three bugs
1. **"The list starts at 2."** Tickets do start at 1 each day (`private.next_number(…, 'visit_ticket', <site day>)`).
   The list only showed visits still open (the queue), plus, for billing readers, finished ones sorted to the end and
   cut after 8 rows. Visit 1, finished first, disappeared. Now every visit of the day is listed, in time order.
2. **"09:00 shows after 09:58."** The list was grouped by status first (urgent first, finished last) and only then by
   time. Now it is ordered by time only.
3. **"Nothing yet today" in Recent activity.** The feed was rebuilt in the browser from the open queue rows and the
   lab worklist, filtered to today. Patients still open from an earlier day showed in the list but not in the feed, and
   nothing that had left the queue (calls, closures, payments, results) was ever shown. The events are written
   (`queue_events`, `receipts`, `lab_order_items.validated_at`, `dispensations`); they were never read. The new server
   command reads them.

## Workflow
`today_board(org, site)` returns, in one call, only what the person may see; the page polls it every 30 s.
`dashboard_summary` still gives the decisions to take and the doctor's lab results to review.

## Business rules
- "Today" is the site's local day (`facilities.timezone`, Africa/Douala).
- Patients tile: *seen* = visits of the day that reached a clinician or ended (in care or closed); *booked* =
  appointments of the day not cancelled.
- Waiting now: visits of the day with status checked in; longest wait in whole minutes since arrival.
- To pay: visits of the day whose bill has a balance; total in the clinic's currency. **Changed on 22 December 2026
  (UAT-14, `uat-batch1-money-agrees.md`):** every bill still owed at the site, today and older, as Finance → Unpaid
  lists them; the tile opens Finance → Unpaid.
- Revenue today: receipts of the day, not reversed, split by payment method (cash, mobile money, other).
- Row status: Expected (appointment not arrived) → Waiting → In consultation → Lab ordered (open tests) → To pay
  (balance due) → Done. Next step: Check in, Call in, Open, View lab, Take payment.
- Wait colours: amber above 30 minutes, red above 60; only while the visit is open.

## Permissions
No new permission. `today_board` checks each section on the server:
- Patients, Waiting and the list: `visit.checkin`, `queue.manage`, `appointment.manage`, `visit.assign` or
  `clinical.write`.
- To pay and the "To pay" status: `invoice.read`.
- Revenue: `finance.reports.read` (owner). Receptionists and cashiers see no revenue.
- Lab pending: `lab.worklist.read`, or `clinic.settings.manage` (a count only, like the owner's lab figures). Prescriptions to give out: `pharmacy.dispense`. Stock below minimum: `stock.read`
  or `stock.movement.post`.
- Activity: queue events with the list's permissions; payments with `invoice.read`; lab results with
  `lab.worklist.read` or `lab.result.read`; dispensing with `pharmacy.dispense`. No amounts, tests or medicines: names,
  numbers and the kind of event only.
A person with several roles sees the union. The site must be one the person may open (`app.can_access_facility`).

## Data changes
New read-only command `public.today_board` (migration `20270211000001_today_board.sql`). No table changes.

## UI states
Loading, error, empty list, "All clear", tiles hidden when not allowed, pharmacy tile hidden without a pharmacy, phone
layout at 375 px (two tile columns, the table becomes cards).

## Acceptance criteria
- The first visit of the day has ticket 1 and stays in the list once finished (`tests/db/today-board.test.ts`).
- Rows come in time order; wait minutes and colours follow the rules (`tests/unit/today-model.test.ts`).
- The activity feed lists arrivals, calls, payments, lab results and dispensing of the day, newest first; a visit from
  yesterday is not in it (`tests/db/today-board.test.ts`; dispensing is read the same way but not set up in that test,
  TD-218).
- A cashier gets no revenue; a lab technician gets no finance or patient list; another clinic is refused.
- Browser: header, tiles, list, needs action and activity per role (`tests/e2e/dashboard.spec.ts`).
