# Finish visit: Lab and Medication numbers, a follow-up booked at a real time, "Lab & meds"

> **Changed by the screen standard, phase 3** (`screen-standard-phase-3.md`, ADR 0013): Finish asks "What happens
> next?": Finished, Tests today, or Come back another day.

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Part C of the patient-flow request of
18 Dec 2026 (A: queue-board-buttons.md, B: queue-services.md, D: New patient and appointment search).

| Field | Content |
|---|---|
| Feature ID | 03.05 / 04.02 (reception queue), 05.x (end of consultation), 08.x (lab), 11.01 (pharmacy) |
| Actor(s) | Doctor (nurse for procedure and lab-only visits), lab technician, pharmacist, reception |
| User story | As a doctor, I want to finish a visit in one step — lab, medicine and the next appointment — so that the patient knows where to go next and reception does not have to call them back to book |
| Dependencies | queue-board-buttons.md, queue-services.md, reception-queue.md (end_visit, follow-ups), pharmacy dispensing, lab orders |

## Scope
In scope:
- **Finish visit** dialog (the With doctor card's main button):
  - **Lab**: ticked when tests were asked in the consultation. The patient gets an L-number of the day (L-004) from the
    same counter as lab walk-ins.
  - **Medication**: ticked when the signed note has a prescription (the user's choice: "use the signed note"). The
    patient gets a P-number (P-002).
  - **Follow-up**: a day (quick picks or a date), then a free time with the doctor of the visit → a real appointment of
    type follow-up, booked at once. "No time" keeps today's behaviour: a follow-up for reception to book.
  - Outcome (home, referred, transferred, other).
- Column 4 is renamed **Lab & meds**. Each tag shows its number and whether its work is complete: "Lab L-004: in
  progress / results ready", "Meds P-002: to give / given". One **Done** button, enabled only when every tag is
  complete; "Patient left" stays in ⋯ (never a block).
- The lab worklist shows the L-number on each order; the pharmacy queue shows the P-number on each prescription.

Out of scope (TD-231): choosing another doctor for the follow-up in the dialog; adding tests or medicine from the dialog
(done in the consultation); the lab and the pharmacy completing a tag partly (e.g. some medicine out of stock is
"given" once the pharmacy has closed the prescription).

## Workflow
1. Doctor: Finish visit → Lab ✓, Medication ✓ (from the signed note), Follow-up in 2 weeks at 09:30 → Finish.
2. The card moves to Lab & meds: "Lab L-004: in progress", "Meds P-002: to give", Done greyed.
3. The lab validates the results → "results ready"; the pharmacy closes the prescription → "given".
4. Anyone at the board presses Done → the card leaves the board.

## Business rules
1. `finish_visit` calls `end_visit` (same permission: `visit.close_clinical`, or `triage.record` for procedure and
   lab-only visits; same outcome and follow-up date checks), then sets `after_lab_label` / `after_pharmacy_label` with
   `private.after_label` (the service's letter + the next `service_ticket` number of the visit's day and site).
2. `p_follow_up_at`: the date is taken from it (site time; a different `p_follow_up_on` is INVALID_FOLLOW_UP_DATE). The
   appointment goes through `private.check_booking` (schedule, time off, slot taken, patient busy, past, 180 days) and is
   linked to the follow-up. The doctor books it without `appointment.manage` (only the follow-up of the visit they end).
   Audited `appointment.book` and `visit.finish` (numbers and whether a follow-up was booked; no clinical content).
3. Lab complete: tests were asked (not all cancelled) and none is still requested, collected or resulted. Meds
   complete: a signed prescription and nothing left to give out (the pharmacy's "done" state).
4. `complete_after_visit` (anyone who works the board): NOT_COMPLETE until every tag is complete; then the tags clear
   and the card leaves the board. `clear_visit_tag` (lab or pharmacy, one tag) also refuses NOT_COMPLETE.
5. `list_free_slots` is open to `visit.close_clinical` too (read-only, for the follow-up time).

## Permissions
- Finish visit and its follow-up booking: `visit.close_clinical` (nurse: `triage.record` for procedure / lab-only).
- Free times: `appointment.manage` or `visit.close_clinical`.
- Done on Lab & meds: whoever works the board.

## Data changes
Migration 20270223000001_finish_visit.sql: `visits.after_lab_label`, `after_pharmacy_label`; `private.after_label`,
`has_lab_order`, `has_prescription`, `after_incomplete`; `visit_flow` (+ `doctor_membership_id`, the labels, `lab_done`,
`meds_done`), `clear_visit_tag`, `list_lab_worklist` (+ L-number), `list_pharmacy_queue` (+ P-number),
`list_free_slots` replaced; new `finish_visit`, `complete_after_visit`.

## UI states
- Loading: the free times say "Loading…" after a day is chosen; with no free time, "Reception will book it".
- Done is greyed with "Done once the lab and the meds are complete" until then.
- Errors (SLOT_TAKEN, NOT_COMPLETE…) show in the dialog or under the card. Strings in English and French (`fin.*` in
  ops.en.ts / ops.fr.ts; `board.after` renamed "Lab & meds").

## Acceptance criteria
- Given a signed prescription, when the doctor opens Finish visit, then Medication is ticked.
- Given Lab and Medication ticked and a lab walk-in L-001 earlier today, then the patient gets L-002 and P-001.
- Given a follow-up at 09:30 in two weeks, then an appointment of type follow-up is booked with the doctor at 09:30 and
  linked to the follow-up; a taken slot is refused and nothing is ended.
- Given the lab has not finished, then Done stays greyed (server: NOT_COMPLETE); once results are validated and the
  prescription closed, Done takes the card off the board.
