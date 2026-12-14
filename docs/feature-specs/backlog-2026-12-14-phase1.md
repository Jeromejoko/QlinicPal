# Backlog 14 Dec 2026, Phase 1: quick wins

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Comes from the product test of
14 Dec 2026 (tasks 1 to 7). No database change.

| Field | Content |
|---|---|
| Feature ID | 01.02 (setup checklist), 09.06–09.13 (reports), 08.07 (stock on hand), Today layout |
| Actor(s) | Owner, clinic admin, front desk, store keeper |
| User story | As an owner, I want the screens I use every day to show the right thing first, so that a clinic day starts quickly. |
| Dependencies | ADR 0006 (owner does all non-clinical work) |

## Scope
In scope:
1. **Reports in the main menu**, after Finance, for the owner and the clinic admin (`clinic.settings.manage` or
   `finance.reports.read`). Admin keeps Staff and Settings. Other roles with a limited report (reception, doctor, lab,
   store) no longer see it in the menu; the page still opens by its address until reports are rebuilt (task 22).
2. **No "View reports" button on Today.**
3. **"Check a patient in" is Today's main (filled) button** for the owner; "Register a patient" stays secondary. A
   clinic admin without check-in has no main button.
4. **Today's four numbers open their report** (visits → Patient volume, received → Revenue, new patients → Patient
   volume, lab tests → Laboratory), with the period set to today. A number is a link only when the person may read that
   report; otherwise it is plain text.
5. **"Set up your clinic" is folded** into one small button "Finish setting up · 6/7"; a click opens the checklist, a
   second click closes it. Hidden when every step is done or someone hid it (as before).
6. **[Bug] Batch count in Stock.** Cause: two different things were both called "batch". The catalogue column says
   whether an item *tracks batch numbers and expiry dates*; On hand counted the *stock records per place*, which exist
   for every item. Neither number was wrong, the words were. Fix: the catalogue says "Batch and expiry" / "Not tracked";
   On hand says "N batch(es)" for items that track batches and "N location(s)" for the others. The demo clinic's
   medicines now track batches with a batch number and an expiry date, as real medicines do.
7. **Patient volume labels**: "Patients" becomes "Patients seen", "New patients" becomes "New registrations" (screen
   and Excel export).

Out of scope: the rebuilt reports (tasks 21–22), new permissions.

## Permissions
No permission changes. Menu items and links are hidden for clarity; the server still checks every report.

## UI states
Unchanged, except the folded checklist. All strings in English and French.

## Acceptance criteria
- Given an owner, the menu shows Reports after Finance, and Admin shows Staff and Settings only.
- Given a lab technician, the menu has no Reports, and /reports still shows the laboratory report.
- Given an owner on Today, "Check a patient in" is filled, "Register a patient" is outlined, and there is no "View
  reports".
- Given an owner with visits today, the Visits number opens Reports → Patient volume for today.
- Given a clinic with 6 of 7 setup steps done, Today shows "Finish setting up · 6/7" and no list until it is clicked.
- Given an item without batch tracking with stock in one place, the catalogue says "Not tracked" and On hand says
  "1 location(s)".
- Patient volume shows "Patients seen" and "New registrations".
