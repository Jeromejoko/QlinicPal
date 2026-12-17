# Paying a future appointment early: Take payment, Move, Cancel with refund or credit

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Builds on `reception-appointments.md`
(the calendar and its appointment card), `queue-arrival-controls.md` (Pay, Vital signs and Next on the Booked card)
and 07.06 (discounts and refunds). This is PR 1 of "Future appointments"; PR 2 (search shows the next appointment,
the patient page's Appointments block) follows.

| Field | Content |
|---|---|
| Feature ID | 04.02–04.04 (appointments), 07.03 (payments at the desk), 07.06 (refunds) |
| Actor(s) | Receptionist, cashier, clinic admin, owner (refund approver) |
| User story | As reception, I want to take or set the payment of an appointment before its day, keep it if the appointment moves, and choose a refund or a credit if it is cancelled, so that on the day the patient only has their vital signs taken and goes to the doctor |
| Dependencies | `arrive_visit`, `reception_board` (20270218000001), `cancel_appointment` (20261220000001), `pay_invoice`, `billing_adjustments`, `decide_adjustment` |

## Scope
In scope:
- **Take payment** on a booked appointment of a later day (calendar card), next to Move and Cancel. Three choices:
  - **Paid**: the fee of the appointment's type is billed and paid now, cash or Mobile Money, with a real receipt
    (`payment.record`, the cashier). The money is **held** for the appointment.
  - **Invoiced**: who pays (patient, insurer, employer, family account) and an optional date are stored; at Next the
    visit is billed for later to them (`invoice.bill_later`).
  - **Free**: stored; at Next the fee is waived (anyone at the desk).
  Invoiced and Free can be changed until the day; Paid cannot be paid twice (`ALREADY_PAID`).
- **Move** keeps the payment: it is the same appointment.
- **Cancel** asks for confirmation. If money is held it also asks **Refund or keep as credit?**:
  - **Refund**: the cancel goes through at once; a refund request for the amount, in the way it was paid, appears in
    Finance → Requests for an approver (`decide_adjustment`). Approved → refunded; refused or withdrawn → the
    patient's credit.
  - **Keep as credit**: the money stays on the patient's account and pays the fee of their next visit automatically.
  A missed (no-show) paid appointment is also the patient's credit.
- **On the day**: the Booked card shows the stored choice already selected (Paid, Invoiced to … or Free), and the
  patient's credit if any. Reception sets the vital signs (optional) and presses **Next**. The money held (or the
  credit) pays the visit's fee: the fee line leaves the visit's bill, and the visit is **Paid**.
- **Open in queue** on the calendar card only on the appointment's day; a small **Paid** tag on paid appointments in
  the calendar.
- EN/FR keys.

Out of scope (PR 2): search results with the next appointment; the patient page's Appointments block.

## Workflow
1. Calendar → appointment (a later day) → **Take payment** → Paid (cash / Mobile Money) / Invoiced / Free → saved.
2. **Move** → booking form prefilled → new time; the payment stays.
3. **Cancel** → confirm → if paid: Refund (request in Finance) or Keep as credit.
4. The day: Queue → Booked card shows the stored choice → (Vital signs) → **Next** → Waiting for doctor, Paid.

## Business rules
1. Take payment needs a desk right (`visit.checkin`, `payment.record` or `invoice.bill_later`); Paid also needs
   `payment.record`, Invoiced `invoice.bill_later`. Only a booked appointment; a paid one is not paid again.
2. Paid needs a priced service for the appointment's type (Settings → Type of visit) in the clinic's currency and
   billing in use; otherwise `NO_VISIT_FEE`. The bill is a patient bill linked to the appointment
   (`invoices.appointment_id`), issued and paid in one step; audited `invoice.create`, `receipt.create`,
   `appointment.payment`.
3. Cancel with money held needs `refund` or `credit` (`MONEY_CHOICE_REQUIRED`). The refund request is raised by the
   cancel itself (reason "Appointment cancelled", method of the first payment), so reception does not need
   `billing.adjustment.request`; the decision still needs an approver, never the person who asked.
4. At Next, the visit's fee line (the visit type's service on the draft opened at arrival) leaves the bill when one
   prepayment covers all of it: this appointment's own first, then the patient's credit (oldest first, merged records
   included). The use is recorded (`prepayment_uses`, audit `prepayment.use`). What is left of the appointment's own
   payment becomes credit. A fee raised since the payment is not covered: the bill stays to pay and the money is credit.
5. A visit paid this way shows **Paid** (`pay_tag`), and with nothing else to pay its pay choice is `paid` whatever
   was pressed. A Pay now or Invoice chosen on the day only applies to what is still due.
6. Emergency care is never held: urgent patients go in unpaid as before.

## Data
Migration `20270219000001_appointment_prepay.sql`:
- `appointments.pay_choice` (`paid`, `invoiced`, `free`), `payer_kind`, `payer_name`, `payer_due_on`, `pay_set_by`,
  `pay_set_at`; appointment event `payment_set`.
- `invoices.appointment_id` (composite foreign key); the one-open-draft-per-patient index skips appointment bills.
- `prepayments` (amount, applied, state `held` / `credit` / `refund_requested` / `refunded` / `used`, the refund
  request) and `prepayment_uses` (visit, service, amount): RLS on, no policies, composite foreign keys; only the
  commands read or write them.
- Commands: `set_appointment_payment` (new); `cancel_appointment` gains `p_money`; `arrive_visit`, `reception_board`,
  `appointment_json` and `visit_payment` replaced. A trigger on `billing_adjustments` moves the prepayment to refunded
  or credit when the request is decided.

## Permissions
See docs/04-Roles-and-Permissions.md ("Paying a future appointment early") and docs/testing/access-matrix.md.

## Tests
- DB: `tests/db/appointment-prepay.test.ts` (paid with receipt, Move keeps it, Invoiced / Free stored, idempotency,
  cancel with credit then used at the next arrival, refund approved / refused, no-show credit, raised fee, isolation).
- Browser: `tests/e2e/appointment-prepay.spec.ts` (Take payment Paid and Invoiced, Paid tag, cancel with credit or
  refund, Booked card preselected Paid or Free, credit chip), plus `appointments.spec.ts` and `reception-queue.spec.ts`.

## Known gaps
TD-227 (stored Invoiced / Free cannot be cleared back to "not set"; a credit smaller than the fee is not used),
TD-228 (Finance's visit bill does not show the advance payment).
