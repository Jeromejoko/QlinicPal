# TD-103 — A test cancelled after its bill was issued is credited

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md.

| Field | Content |
|---|---|
| Feature ID | TD-103 (06.03 lab requests, 04.11 refunds) |
| Actor(s) | Lab technician or requesting doctor (cancels), cashier (asks for the refund), owner or refund approver, never the person who asked (approves) |
| User story | As a patient, I don't pay for a test that was cancelled, even when the bill was already issued; as a cashier, I see what to give back |
| Dependencies | 06.03 (lab requests), 04.03 (invoices), 04.10-04.11 (discounts, refunds, two-person rule) |

Decision (product owner, 20 December 2026): an unpaid amount is credited at once; money already paid comes back
through a refund that a second person approves, as every refund does today.

## Scope
In scope: lab tests cancelled while their invoice is issued, partly paid or paid (every way a test is cancelled:
`cancel_lab_item`, `cancel_lab_order`, the amended note).
Out of scope:
- medicines returned to the pharmacy and counter sale returns: they keep their "refund due" note (a later change can
  use the same credit);
- the revenue report by service (TD-151) still shows the cancelled line as billed;
- tests cancelled before this change are not credited after the fact: they keep the "still on the bill" badge and
  the cashier corrects them by hand, as before;
- a visit whose bill becomes settled by a credit does not move to Done on its own: it moves at the next action on
  the board, as today.

## Workflow
1. A test on an issued bill is cancelled.
2. In the same transaction QlinicPal records a **credit** for that line:
   - its value is the line's price less its share of any discount on the bill;
   - the part not yet paid is taken off what the patient owes at once;
   - the rest, already paid, is **refund due**.
3. The bill shows the credit under its lines, and the amount owed goes down. A bill with nothing left to pay is
   marked paid, as a fully waived bill is today.
4. If a refund is due, the cashier presses **Request the refund** on that credit, chooses how the money goes back
   (cash, mobile money, card, transfer), and asks. The amount and the reason are filled from the credit.
5. A second person approves or rejects it in the usual list of requests. Once approved, the credit shows
   "refunded".

## Business rules
1. A credit is made only for a test with an invoice line on a bill that is not a draft and not void. A draft line
   is still removed, as today; a void bill needs nothing.
2. Credit value = `floor(line total × (bill subtotal − discount) ÷ bill subtotal)`, where the subtotal is the sum of
   the bill's lines. Never more than the line total.
3. Credited at once = `min(credit value, amount owed)`; refund due = credit value − credited at once.
4. A line is credited once (`TEST_ALREADY_CREDITED` cannot happen in normal use: a test is cancelled once).
5. The bill's lines never change. The credit is a new record that references the line, the bill and the cancelled
   test, and it is never changed or deleted.
6. The bill's total goes down by the amount credited at once. `subtotal = total + discount + credited`. The status
   becomes `paid` when what was paid equals the new total, else stays `issued` or `partially_paid`.
7. A refund request for a credit asks for exactly its refund due, with the reason "Cancelled test: <test>". It follows
   every refund rule: one pending request per bill (`ADJUSTMENT_PENDING`), never approved by the person who asked
   (`SELF_APPROVAL`), at most what was paid less what was refunded (`REFUND_TOO_HIGH`).
8. A credit whose refund was rejected can be asked again. A credit with an approved refund cannot
   (`ALREADY_REFUNDED`).
9. Every credit and every request is audited (`invoice.credit`, `adjustment.request`), without patient details.

## Permissions
- Making the credit: whoever may cancel the test (the lab, or the requesting doctor); it is part of the cancel
  command and is never called on its own.
- Asking for the refund: `billing.adjustment.request` (owner, cashier), at a site the person works at (as
  `request_adjustment`).
- Approving: the refund permission, as today.
- Other clinics and other sites: `NOT_FOUND` / `PERMISSION_DENIED`.

## Data changes
Migration `20270306000001_cancelled_test_credit.sql`:
- `invoices.credited_minor bigint not null default 0`.
- New table `invoice_credits` (append-only, RLS on, no direct access): organization, site, invoice, invoice line, lab
  test, source `lab_cancel`, `value_minor`, `credited_minor`, `refund_due_minor`, reason, created by and at.
- `billing_adjustments.credit_id` (a refund made for a credit), kept unchangeable like the rest of a request.
- Replaced: `private.cancel_lab_item_row` (makes the credit), `private.protect_issued_invoice` (lets the total go down
  only together with a credit recorded in the same transaction), `private.protect_adjustment` (`credit_id`),
  `private.invoice_json` (`credited_minor`, `credits`), `private.lab_order_json` (billing states `credited`,
  `refund_due`, `refunded`).
- New command `public.request_credit_refund(org, credit, method, provider, reference, idempotency key)`.

## UI states
- Bill (visit billing page): under the lines, **Cancelled tests** with each credit: "credited 2 000", or "refund due
  2 000" with **Request the refund**, "refund asked", or "refunded". The totals show *Credit for cancelled tests*.
- Lab order card: a cancelled test shows *Credited*, *Refund due* or *Refunded* instead of "Still on the bill".
- Errors: the usual billing messages; `ALREADY_REFUNDED` has its own.
- English and French strings.

## Acceptance criteria
- Given an issued, unpaid bill with a test of 2 000, when the lab cancels the test, then the bill owes 2 000 less,
  its lines are unchanged and a credit of 2 000 is recorded.
- Given a bill with a 10 % discount, the credit is the line less 10 %.
- Given a paid bill, when the test is cancelled, then nothing is owed back automatically: a refund of the line is due,
  the cashier asks for it, and only another person can approve it; then the credit shows refunded.
- Given a partly paid bill, the unpaid part is credited and only the rest is refund due.
- Given a draft bill, the line is removed as before and no credit is made.
- Another clinic or site cannot see or use the credit.
