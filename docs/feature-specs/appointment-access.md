# Future appointments: find the next appointment, and the patient's Appointments block

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Part 2 of "Future appointments";
builds on `appointment-prepay.md` (Take payment, Cancel with refund or credit) and `reception-appointments.md`.

| Field | Content |
|---|---|
| Feature ID | 02.04 (patient search), 04.02–04.04 (appointments) |
| Actor(s) | Receptionist, clinic admin, owner, nurse, doctor (anyone who sees appointments) |
| User story | As reception, when a patient calls or walks in, I want to see their next appointment in the search results and all their appointments on their page, and move, cancel or take payment from there, so I do not have to look through the calendar |
| Dependencies | `search_patients`, `list_patient_appointments`, `AppointmentPanel` (calendar card), `set_appointment_payment` |

## Scope
In scope:
- **Search results** (top-bar search opens the patient list): under each patient's name, a second line
  "Next appointment: Tue 22 Dec, 10:00 · Dr Daniel" when one is booked from today on. Only for people who see
  appointments (`appointment.manage` or `visit.assign`); others see the list as before.
- **Patient page → Appointments**:
  - **Upcoming** (booked, from today on), soonest first: date, time, doctor, reason (type of visit and note) and payment
    status (Paid, Invoiced to …, Free, Not set). Actions: **Move** (booking form prefilled with the doctor and day; the
    payment stays), **Cancel** (confirmation; Refund or Keep as credit when paid), **Take payment** (a later day, not
    paid yet). On the day itself: **Open in queue**. Each action opens the calendar's appointment card under the row.
  - **Past** (the 20 most recent): date, doctor, status **Done** (arrived), **Did not come** or **Cancelled**; a booked
    appointment on a day already gone shows Booked until the day-end job marks it.
- EN/FR keys.

Out of scope: a drop-down of results under the top-bar search box (it still opens the patient list).

## Business rules
1. The next appointment: the soonest `booked` appointment whose day (site time) is today or later, at a site the person
   may see. Cancelled, missed and arrived appointments are never "next".
2. `next_appointments` takes at most 100 patients (one page of results); without the right to see appointments it
   returns nothing (no error), so the list never breaks.
3. `list_patient_appointments` now returns every upcoming appointment (at most 50) and the 20 most recent others,
   each with `upcoming`. Before, it returned only appointments from 30 days ago on.

## Data
Migration `20270220000001_appointment_access.sql`: `next_appointments` (new, read-only, no audit) and
`list_patient_appointments` (replaced). No table changes.

## Permissions
`next_appointments`: `patient.read` (search), and appointment view (`appointment.manage` or `visit.assign`) to get rows.
`list_patient_appointments`: unchanged (appointment view). See docs/testing/access-matrix.md.

## Tests
- DB: `tests/db/appointment-access.test.ts` (soonest booked only, rights and isolation, upcoming and 20 past).
- Browser: `tests/e2e/appointment-access.spec.ts` (second line in search, none without rights, upcoming and past,
  Move keeps payment, Cancel with refund, Take payment Free).
