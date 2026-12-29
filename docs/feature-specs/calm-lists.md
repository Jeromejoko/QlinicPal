# Calm lists: follow-ups and laboratory with many patients

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Requested by the product owner on 29 December 2026.
Decisions: ADR 0017. Replaces, where they disagree: 03.08d-payment-gate-and-boards.md (backlogs) and screen-standard-phase-2.md.

| Field | Content |
|---|---|
| Feature ID | 03.08 (Today, Backlog), 06.05 (Laboratory) |
| Actor(s) | Reception, nurse, doctor, lab technician, cashier |
| User story | As staff with many patients, I want short lists that show first what is late or serious, so that I miss nothing |
| Dependencies | ADR 0011, 0012, 0016 |

## Business rules
1. **Follow-ups to come:** name, reason, date and time, action. Groups with counts: Overdue, This week (today through Sunday), Later,
   No date yet; empty ones are hidden. The first two start open. Every overdue one is shown; the others show 5, then "Show more"
   adds 20. Order: by day, then time, a day without a time last.
2. An overdue row says "2 days late" in red. With a day and a time there is no Schedule; without a time or a day there is.
3. The year is written when it is not the current year at the site.
4. Two patients with the same name in the list show their patient number. The Schedule window shows the number, reason and doctor.
5. **Laboratory → Backlog:** ticket number, name, tests, date, Open. Groups: Over a week old (more than 7 days; open), Last 7 days
   (closed, unless it is the only group). Urgent first, always shown; the group's title says how many are urgent. Payment is on
   the request's page, behind Open.
6. **Laboratory → Requests:** ADR 0017. An unpaid request of an earlier day is not on the board.
7. **Today** has the text tabs Queue and Backlog, as Laboratory has its own. Backlog keeps the number of consultations to close.
8. **Today:** Urgent as a red word on the first line; "Nothing to pay" as grey text.

## Permissions
Unchanged. Schedule: `appointment.manage` or `visit.close_clinical`. Laboratory → Backlog: `lab.worklist.read`.

## Data changes
None.

## UI states
Loading, error and "Nothing here" as before. On a phone a row takes two lines: name and date, then the rest and the action. Group titles
are buttons in headings (`aria-expanded`); "Show more" moves the focus to the first new row. English and French.

## Acceptance criteria
- Given 45 follow-ups, when Backlog opens, then every overdue one is shown and Later and No date yet are closed with their counts.
- Given a follow-up on 29 December 2027, when it is 2026, then its row says 2027.
- Given an unpaid request of yesterday, then it is in Backlog and not at To pay; once paid it is at Take sample.
- Given a critical and an urgent request in a column, then Critical is first, and both words are never cut off.

**Tests:** `tests/unit/calm-list.test.ts`, `tests/e2e/calm-lists.spec.ts` (0, 1 and 40+ patients, desktop and phone).
