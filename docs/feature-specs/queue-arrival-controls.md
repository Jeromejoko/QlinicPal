# Queue arrival controls: Pay, Vital signs and Next on the Booked card

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Builds on `reception-queue.md`
(the four-column board) and `reception-appointments.md` (the appointment card). Replaces "payment is the arrival":
the arrival is now **Next**, and payment never holds the doctor.

| Field | Content |
|---|---|
| Feature ID | 03.05–03.10 (queue), 07.03 (payments at the desk), 05.01 (vital signs) |
| Actor(s) | Receptionist, cashier, clinic admin, owner, nurse, doctor |
| User story | As reception, I want each patient's card on "Booked" to show how the visit is paid and whether vital signs were taken, and one Next button that sends the patient to wait for their doctor with a line number, so that the desk never blocks anyone and unpaid visits stay visible until settled |
| Dependencies | reception-queue.md (`arrive_visit`, `reception_board`), queue-flow.md (`take_visit_payment`, `bill_visit_later`), 07.06 discounts and voids |

## Scope
In scope:
- **Booked card** (appointments of today and walk-ins): **Pay**, **Vital signs** (only for `triage.record`) and
  **Next →**. The text "Already in the queue today" is gone.
- **Pay** popup, four choices, no default:
  - **Pay now**: cash or Mobile Money with a real receipt (`payment.record`, the cashier). Greyed for others with
    "Ask the cashier".
  - **Invoice**: billed for later to the patient, an insurer, an employer or a family account (`invoice.bill_later`,
    now also receptionist and cashier).
  - **Free**: the fee is waived; anyone at the desk; audited with the person's name.
  - **Unpaid**: the patient sees the doctor first; the bill is issued at once and is a debt in Finance → Unpaid.
  The choice (and Pay now / Invoice details) is held on the card; nothing is sent until Next.
- **Vital signs** (optional): typed on the card, held there, saved to the visit at Next. "Vitals: not done" by default.
- **Next →**: with a choice, the arrival happens at once; without one, the Pay popup opens first (with an optional
  "Vital signs" step) and Next goes on as soon as a choice is made. The appointment becomes Arrived; the patient goes
  to **Waiting for doctor** with a **line number** (#1, #2…) by arrival order, per doctor and per day.
- **Waiting / With doctor / After visit cards**: large `#line`, name, doctor tag, and small tags **Unpaid** (red),
  **Invoiced**, **Free**, **Vitals done**. Sorted urgent first, then by line number.
- **Unpaid stays**: the red tag shows in every column. An ended visit stays on "After visit" until the payment is
  set (Pay now, Invoice or Free with the card's **Pay** button). At the site's day end it leaves the board; the debt
  stays in Finance → Unpaid.
- **Check a patient in** (walk-ins): find or register → a walk-in card on "Booked" with the same controls; **Remove**
  if the patient leaves before Next.
- **Open in queue** replaces "Take payment" on the calendar's appointment card and on Today: `/visits?focus=<id>`
  opens the board on that card (highlighted).
- EN/FR keys.

Out of scope: vital signs typed on one computer are not seen on another before Next (TD-226); partial payments at the
desk (Finance).

## Workflow
1. Reception: Booked card → **Pay** → Pay now / Invoice / Free / Unpaid → (optional) **Vital signs** → **Next →**.
2. Or straight **Next →** → popup: choose payment (vital signs optional) → the card moves to Waiting for doctor.
3. Doctor: **Start** (never held by payment) → **End visit**. An unpaid card stays red until settled.
4. Desk: **Pay** on the unpaid card → Pay now, Invoice or Free → the card leaves the board once nothing is left.

## Business rules
1. Next needs one of the four choices. Pay now needs `payment.record`; Invoice needs `invoice.bill_later`; Free and
   Unpaid need any desk right (`visit.checkin`, `payment.record` or `invoice.bill_later`). Unpaid is always possible:
   emergency care is never blocked by billing.
2. Line number: max + 1 among today's visits at the site with the same assigned doctor (walk-ins with no doctor share
   one line). Arrivals at a site are serialized (the site row is locked), so numbers are not repeated.
3. Free on a draft bill: 100 % discount with the reason "Free visit" (audited `invoice.discount` with `free_visit`),
   issued at 0 (paid). Free on an issued bill with nothing paid: voided with the same reason (`invoice.void`). A bill
   already partly paid cannot be made free here (`NOT_WAIVABLE`): use Finance.
4. Unpaid: the visit's drafts with lines are issued at once (`invoice.issue`, source `unpaid_at_arrival`).
5. The Unpaid tag is live: it shows while money is due on the visit (`pay_tag = to_pay`), whatever was chosen, so a
   lab test added after a Free visit shows as Unpaid again.
6. One open walk-in card per patient and site; a patient already in the queue cannot get one (`ALREADY_CHECKED_IN`).
7. `start_visit` no longer checks payment. (The old D12 check stays in the older `advance_visit`, used by no screen.)

## Data
Migration `20270218000001_queue_arrival_controls.sql`:
- `visits.line_number`, `visits.pay_choice` (`paid`, `invoiced`, `free`, `unpaid`).
- `walk_in_cards` (organization, site, patient, day, visit once arrived, removed): RLS on, no policies, composite
  foreign keys; only the commands below read or write it.
- Commands: `add_walk_in_card`, `remove_walk_in_card`, `settle_visit` (Invoice / Free later); `arrive_visit` replaced
  (`p_walk_in_id` instead of `p_patient_id`, settle `pay`/`bill`/`free`/`none`); `start_visit` and `reception_board`
  replaced. All with idempotency keys and audit events (`walk_in.add`, `walk_in.remove`, `visit.arrived`,
  `visit.settled`).
- `invoice.bill_later` granted to the receptionist and cashier roles.

## Permissions
See docs/04-Roles-and-Permissions.md ("Queue arrival controls") and docs/testing/access-matrix.md.

## Tests
- DB: `tests/db/reception-queue.test.ts` (line numbers per doctor, Free on draft and issued bills, Unpaid as a debt,
  settle later, walk-in cards and isolation, unpaid stays on the board).
- Unit: `tests/unit/queue-flow.test.ts` (choices by right, tags).
- Browser: `tests/e2e/reception-queue.spec.ts`, plus billing, appointments and dashboard specs.
