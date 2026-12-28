# Screen standard, phase 4 — Pharmacy and Patient

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Brief:
`docs/design/screen-standard/README.md`. Decisions: ADR 0014. Plan approved by the product owner on 28 December 2026.
Replaces, where they disagree: 11.01-pharmacy-dispensing.md and 11.01-counter-sales.md (the page's tabs), ux-restructure.md
(PR 4 and PR 7), uat-batch6-patient-record.md (UAT-35 and UAT-37: where things are).

| Field | Content |
|---|---|
| Feature ID | 11.01 (pharmacy), 02.05 (patient profile), 02.11 (visit history) |
| Actor(s) | Pharmacist, cashier, owner; everyone who opens a patient's record |
| User story | As a pharmacist, I want one list that says who must pay and who can be served. As a nurse or doctor, I want to open a patient and read at once what happened at each visit |
| Dependencies | ADR 0011, ADR 0012, ADR 0013, 11.01, 02.05, 02.11, 05.01 |

## Scope
In: the Pharmacy board, a ticket's page, New sale, History, Backlog; the medicine tools moved to Stock; the patient's page.
Out: the menu (phase 5).

## Workflow
1. **Pharmacy** (`/pharmacy`): To pay → To give → Done today. Buttons: Prepare, Take payment, Give medicine, Open.
2. **A prescription** (`/pharmacy/rx/<note>`): for each medicine, what to do, the item, quantity and batch; bill first; give;
   what was given; take back. What was billed is already filled in.
3. **A walk-in sale** (`/pharmacy/sales/<sale>`): waiting for payment, give, cancel the same day while unpaid, take back.
   **New sale** (`/pharmacy/new`) is the page's main button.
4. **History** (`/pharmacy/history`): medicines given and sales of any day. **Backlog** (`?view=backlog`): unfinished, from earlier days.
5. **Stock** (`/stock`): also the selling price, prescription only, Add a medicine, Who received it, Give out.
6. **Patient** (`/patients/<id>`): the visits; press one for its outcome, site, follow-ups, notes, results, prescription and
   Reopen. Beside: allergies, medicines, next appointment, then the links All results, All prescriptions, Medical history,
   Personal details, Bills. Main button: Check in, or Open visit. The ⋯ menu is unchanged.

## Business rules
1. A prescription is at To pay when it must be paid first and an open medicine has an unpaid bill, or nothing is billed yet; at
   To give when it needs no payment first, or what was billed is paid; Done when every medicine is given, not available or refused.
2. Today's board has what was asked for or finished today. Waiting work is urgent first, then oldest first.
3. The search looks through 30 days. A phone number must be complete and is never shown nor returned.
4. The line of a visit uses the current signed version of the consultation note and validated results, never a draft or a
   result still to check. Without the right to read results, there are none in the line.
5. "Not asked yet" and "Allergies could not be loaded" always show, beside the visits and above every other part of the file.

## Permissions
No new keys (docs/04, 5e, 5x, 5y). Board, sales and tickets: `pharmacy.dispense`, at a site of the person. Take payment:
`payment.record`; the others read "Waiting for payment". The visits' lines: `clinical.read` and `clinical.write`, as the rest of
`get_patient_clinical`; results need `lab.result.read`. Tests: other roles, another site and another clinic are refused.

## Data changes
Migration `20270325000001_pharmacy_and_patient.sql` (needs human review), functions only, no table or row changed:
`list_pharmacy_board`, `get_counter_sale`, `private.rx_board_stage`, `private.rx_last_event`, `private.pharmacy_match`,
`private.patient_visit_lines`, `visits` in `get_patient_clinical`, and `private.pharmacy_patient_json`: the pharmacy's commands
no longer return the patient's phone number. The app works before and after it (TD-319).

## UI states
Loading and errors as on the other boards. No one in a step: a dashed line of text. No pharmacy location: where to add one.
Several pharmacies: a choice at the top, remembered on the device. All texts in English and French (`stock`, `ops`).

## Acceptance criteria
- Given a new prescription in a clinic that asks for payment first, when it is prepared, then it waits for payment, and once
  paid it is at To give with the medicines and quantities already filled in.
- Given a pharmacist without `payment.record`, then an unpaid ticket reads "Waiting for payment" and has no button.
- Given an emergency, then its prescription is at To give, first, marked Urgent.
- Given a prescription not finished yesterday, then it is in Backlog and not on the board.
- Given a cashier or receptionist, when they open a patient, then nothing medical is shown or requested.
- Given a patient already checked in, then the main button is Open visit.
- Given an older address of Pharmacy or of the patient's page, then it opens the same thing at its new place.

**Tests:** `tests/db/pharmacy-board.test.ts`, `access-sweep.test.ts`; `tests/unit/pharmacy-board.test.ts`;
`tests/e2e/pharmacy.spec.ts`, `patient-file.spec.ts`, `patient-record-uat.spec.ts`, `followups.spec.ts`.
