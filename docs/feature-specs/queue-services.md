# Queue services: a number of the day per service, walk-ins straight to Lab, Pharmacy or Imaging

> **Update (screen standard, phase 2, 28 December 2026):** check-in offers Consultation and Laboratory. Imaging is off until the
> clinic turns it on in Settings; Pharmacy is never offered and the pharmacist no longer checks anyone in (a purchase is a
> counter sale). P and I tickets already open are finished as before. See `screen-standard-phase-2.md` and ADR 0012.

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Part B of the patient-flow request of
18 Dec 2026 (A: queue-board-buttons.md; C: Finish visit; D: New patient and appointment search).

| Field | Content |
|---|---|
| Feature ID | 03.05 / 04.02 (reception queue), 08.02 (lab walk-in), 11.01 (pharmacy) |
| Actor(s) | Receptionist, cashier, lab technician, pharmacist, nurse, doctor, clinic admin |
| User story | As a receptionist, I want to send a walk-in straight to the lab or the pharmacy with their own number, so that patients who do not see a doctor do not wait on the doctor's board |
| Dependencies | queue-board-buttons.md, reception-queue.md, lab walk-in (create_walk_in_lab_request), pharmacy dispensing |

## Scope
In scope:
- Four services, each with a letter: **Consultation C**, **Laboratory L**, **Pharmacy P**, **Imaging I**. A clinic
  admin turns Lab, Pharmacy and Imaging on or off and changes the letters (1 to 3 capitals, all different) in
  Settings → Clinic → Queue services. Consultation is always on.
- Every new visit gets its service's number of the day, per site: C-001, C-002…, L-001…, P-001…, I-001. Numbers start
  again at 1 every day (site time). Older visits keep their ticket number.
- "Check a patient in" asks **Which service?** (only the services that are on and that this person may check in).
  Consultation works as before (the card goes on Booked, payment at Check in). Lab, Pharmacy or Imaging: the patient
  goes straight to that service's list, with its number, no consultation fee and no Booked card.
- The lab's walk-in (`create_walk_in_lab_request`) gets an L-number too; the lab worklist's "waiting for tests" rows
  show it.
- Under the board, the **service lists** (only those with someone waiting): number, name, age, minutes waiting,
  Urgent. Lab rows say "Tests asked", or "Add tests" (link to the lab) for lab staff, or "Waiting for tests". Pharmacy
  and Imaging rows have **Done**. The Pharmacy page's queue tab shows the Pharmacy list.
- Board cards show the service number (C-007) big, the place in line for the doctor (#3) small.

Out of scope (TD-230): custom services, the service number on Today, the queue list and the lab order list,
"patient left" on the service lists, an Imaging page.

## Workflow
1. Reception: Check a patient in → Laboratory → find the patient → "L-001: KOUAM Fictif goes to Laboratory".
2. The lab adds the tests from its worklist (row "waiting for tests", L-001), then works the order as before.
3. Pharmacy: Check in → Pharmacy → P-001 on the Pharmacy list; the pharmacist serves and presses Done.

## Business rules
1. `organizations.queue_services` (jsonb, four entries in a fixed order). `set_queue_services` normalises it,
   forces Consultation on, rejects bad letters or repeats (INVALID_SERVICES), checks `row_version` (CONFLICT).
2. A BEFORE INSERT trigger on `visits` sets `service` from the visit type (lab_only → lab, pharmacy_only → pharmacy,
   imaging_only → imaging, else consultation), the letter, and `next_number(…, 'service_ticket', day:service)`. One
   number per site, day and service (unique index).
3. `check_in_service` (Lab, Pharmacy, Imaging only): permission first, then the service; SERVICE_OFF when turned off;
   the patient must exist, not be merged and not already be checked in. The visit is `<service>_only`, waiting for that
   service, normal or urgent. No bill is created at check-in for these visit types.
4. The board (`reception_board`) leaves out visits waiting for lab, pharmacy or imaging and returns `services` (the
   ones on).
5. `finish_service_visit`: only a Pharmacy or Imaging visit that is checked in and waiting for that service
   (INVALID_TRANSITION otherwise); closes it (outcome home) and audits `visit.service_done`.
6. Urgent patients first; emergency care is never held: a turned-off service blocks only the shortcut, never the
   Consultation path.

## Permissions
- Check in for a service: desk (`visit.checkin`, `payment.record`, `invoice.bill_later`) any service; `lab.walk_in`
  Lab; `pharmacy.dispense` Pharmacy.
- See the lists: whoever works the board.
- Done: Pharmacy — desk or `pharmacy.dispense`; Imaging — desk, `triage.record` or `visit.close_clinical`.
- Settings: `clinic.settings.manage`.

## Data changes
Migration 20270222000001_queue_services.sql: `organizations.queue_services`; `visits.service`, `service_prefix`,
`service_number` (+ unique index and trigger); visit types `pharmacy_only`, `imaging_only`; waiting for `pharmacy`,
`imaging`; number kind `service_ticket`; `visit_flow`, `bill_visit_at_check_in`, `reception_board`,
`list_lab_worklist` replaced; new `check_in_service`, `service_queue`, `finish_service_visit`, `set_queue_services`.
Audit events: `clinic.queue_services`, `visit.check_in` (with service and number), `visit.service_done`.

## UI states
- Loading: the lists appear once read; they refresh every 5 seconds and right after a check-in.
- Empty: on the board, a list shows only when someone waits; on the Pharmacy page, "Nobody waiting."
- Error: SERVICE_OFF and INVALID_SERVICES have their own messages. Strings in English and French (`svc.*` in ops.en.ts
  / ops.fr.ts; `visitType.pharmacy_only`, `visitType.imaging_only`, `error.SERVICE_OFF`, `error.INVALID_SERVICES`).

## Acceptance criteria
- Given two Consultation walk-ins and one Lab walk-in today, then they are C-001, C-002 and L-001; tomorrow starts at 1.
- Given reception checks a patient in for Pharmacy, then P-001 appears on the Pharmacy list, not on the board, with no
  bill; Done closes the visit.
- Given Imaging is turned off, then it is not offered and the server answers SERVICE_OFF.
- Given letters "L" for Lab and Pharmacy, then Settings refuses to save.
- A pharmacist cannot check in for Lab; a receptionist cannot change the services (server tests).
