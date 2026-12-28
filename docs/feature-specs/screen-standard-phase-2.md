# Screen standard, phase 2 — Today and Laboratory

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Brief:
`docs/design/screen-standard/README.md`. Decisions: ADR 0012. Plan approved by the product owner on 28 December 2026.
Replaces, where they disagree: 03.08c, 03.08d (three tabs, seven lab steps), queue-services.md (check-in services),
today-v2.md, ux-restructure.md (Queue in the menu), uat-batch2-lab-flow.md (UAT-43).

| Field | Content |
|---|---|
| Feature ID | 03.08 (patient queue), 06.03-06.10 (lab worklist), 09.01-09.05 (Today) |
| Actor(s) | Receptionist, cashier, nurse, doctor, lab technician, pharmacist, owner, clinic admin |
| User story | As anyone in the clinic, I want one board with every patient of the day and one clear button on each ticket, so that I know what to do next without looking in two places |
| Dependencies | 03.08d, ADR 0011, queue-services.md, lab-redesign.md, 01.02 |

## Scope
In: Today as the board, the ticket and its page, Backlog, the Laboratory steps, check-in services, what each unpaid bill
is for, the new look on these two pages.
Out: a patient back in Waiting while tests are done (phase 3), Pharmacy and Patient (phase 4), the menu (phase 5).

## Workflow
1. **Today** (`/today`): Expected → To pay → Waiting → With doctor → Done. Buttons: Check in, Take payment, Start, Finish,
   Open. On a phone, one step at a time.
2. **A ticket's page** (`/today/tickets/<visit, booking or follow-up>`): the step, time, age, vital signs and lab step, the
   same main button (solid), then what the "…" menu had: emergency check-in, vital signs, reschedule, cancel, did not come,
   other payment choices, back one step, send to a service, notes, lab request, medicines, bill, history, left, cancel.
   After an action it returns to Today; vital signs and assignment stay on the page.
3. **Backlog** (`/today?view=backlog`): visits left open on earlier days, follow-ups to schedule, future bookings, older lab
   requests still to pay (for the lab).
4. **Laboratory** (`/lab`): To pay → Take sample → Enter result → Check result → Ready. Lab-only patients with no test yet are
   listed above the board. Test catalogue and History are small links.
5. **Older addresses**: `/visits` → `/today`; `?tab=lab` → `/lab`; `?view=backlog` and `?earlier=…` → Backlog.

## Business rules
1. A patient is on Today once. A lab-only visit is on Laboratory only.
2. The steps and the moves are checked by the database, as in 03.08d; the payment gate is unchanged (ADR 0011).
3. A new lab request is at To pay in the same transaction that creates it (`private.lab_request_gate`): settled → passes as
   Already covered; its consultation Billed to invoice or Pay later → the same decision and payer; otherwise it waits.
4. Urgent sorts first and always shows; it does not pass the gate by itself.
5. A request leaves Ready when the lab gives the result, or, for a result a doctor asked for, when that doctor opens it
   (`lab_deliveries.method = 'opened'`). Another person opening it changes nothing.
6. A visit from an earlier day never comes back to today's board: it is closed from Backlog.
7. Check-in never offers Pharmacy, whatever the setting says; the server refuses it (`SERVICE_OFF`).

## Permissions
No new keys (docs/04, 5r and 5z-quinquies). Take payment: `payment.record`, or `lab.payment.record` for a lab request. Everyone else at
To pay reads "Waiting for payment". Check in for a service: the desk, or `lab.walk_in` for Laboratory; `pharmacy.dispense`
alone no longer checks anyone in. Tests: other roles, another site and another clinic are refused as before.

## Data changes
Migration `20270323000001_today_and_laboratory.sql` (needs human review): `private.lab_board_stage` (no Requested),
`private.lab_request_gate` and its trigger, `step_back` (none from To pay), `list_backlog`, `lab_order_json`
(`for_doctor`, `facility_id`), `list_lab_worklist`, `get_lab_report` and `get_lab_order` (opened by the doctor),
`check_in_service`, `set_queue_services`, `list_unpaid_invoices` (`bill_for`), the defaults of `queue_services` (Pharmacy and
Imaging off, also for existing clinics) and of `lab_orders.board_stage`. Requests at Requested are moved; nothing is deleted.
The app works before and after it.

## UI states
Loading and errors as before. No one in a step: a dashed line of text. A ticket no longer on the board: its page says so,
with a link back. Someone without the board: Today says to use the menu. The database not yet updated: a request at
Requested shows at To pay. All texts in English and French (`queue`, `ops`, `billing`).

## Acceptance criteria
- Given a booked patient, when reception presses Check in, then the ticket is at To pay with its number, which never changes.
- Given a ticket at To pay, when a doctor looks at it, then there is no payment button, and its page offers only Emergency,
  pay later.
- Given a doctor finishes a consultation with a test, then the request is at To pay on Laboratory with the patient's number.
- Given a checked result the doctor asked for, when that doctor opens it, then it leaves Ready and is in History.
- Given a clinic that never turned Imaging on, then check-in offers Consultation and Laboratory only.
- Given an unpaid bill, then Finance → Unpaid says what it is for.
- Given an older link to the Queue, then it opens the same thing on Today or Laboratory.

**Tests:** `tests/db/payment-gate.test.ts`, `queue-services.test.ts`, `gate-upgrade.test.ts`, `close-consultation.test.ts`;
`tests/unit/today.test.ts`, `board-stages.test.ts`; `tests/e2e/queue-boards.spec.ts`, `queue-simplify.spec.ts`,
`reception-queue.spec.ts`, `dashboard.spec.ts`, `lab-*.spec.ts`.
