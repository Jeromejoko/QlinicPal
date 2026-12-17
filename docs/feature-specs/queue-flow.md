# Queue flow — one card, one "Next" button, a gate before the doctor, one payment tag

> **Superseded in part** by [reception-queue.md](reception-queue.md): the board now has four columns (Booked, Waiting for
> doctor, With doctor, After visit), payment is arrival, and the doctor uses Start and End visit.

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Builds on Queue v2 (queue-v2.md).

| Field | Content |
|---|---|
| Feature ID | Queue flow (backlog, Dec 2026) |
| Actor(s) | Receptionist, nurse, doctor, cashier, owner, clinic admin |
| User story | As clinic staff, I want every patient to move through the same columns with the same buttons, and to see before the doctor what is missing (payment, vital signs), so that nobody is sent through unpaid or unmeasured by mistake. |
| Dependencies | 03.05-03.12 (queue, closure), 04.03-04.06 (bills, payments), 07.05 (cash registers), D12 (pay before the doctor), Queue v2, task 8 (bill at check-in) |

## Scope
In scope:
- Flow: Arrived → Waiting for the nurse → Waiting for the doctor → Being seen → After the doctor → Closed.
- One card in every column: ticket, name, payment tag; sex, age, wait time; "←", the primary button, "⋯".
- The gate popup before the doctor, with Take payment, Bill to invoice, Record vitals, Send anyway, Cancel.
- The visit bill opened at arrival; one payment tag on the queue, Today, the "To pay" tile and Finance.
- Today's "Next step" column uses the same button and popup.

Out of scope: drag and drop; an "Insurance" tag on screen (the data is ready: a bill billed to an insurer keeps its
payer kind); split or partial payments from the queue (Finance keeps them); payer accounts as their own records (a
payer is a kind and a name on the bill).

## Workflow
| Column | Primary button | Moves to | Who (permission) |
|---|---|---|---|
| Waiting for the nurse | Next: Doctor | Waiting for the doctor (gate) | `queue.manage` |
| Waiting for the doctor | Call in | Being seen (gate again) | `visit.close_clinical` |
| Being seen | Finish | After the doctor (end-of-visit form with the outcome) | as `close_visit` |
| After the doctor | Close visit | Closed (leaves the queue) | `queue.manage` or `visit.assign` |

"←" moves one column back (hidden in the first column): Waiting for the doctor → nurse, Being seen → waiting,
After the doctor → Being seen (reopens the visit: same day, by whoever ended it, as `reopen_visit`).
"⋯" is the same on every card: Take payment · Vital signs · Assign · Patient left.

## Business rules
1. A booked appointment enters the queue only with "Patient arrived"; a walk-in at check-in. Appointments have no
   payment features.
2. Arrival opens the visit bill with the fee of the visit type from the price list (Settings). With no fee chosen, the
   bill is opened empty and the card says "Set consultation fee". Clinics without a price list open no bill; "lab only"
   visits are billed by their tests.
3. Lab, pharmacy and other charges go on the visit bill. A bill is closed once issued: later charges open a new draft of
   the same visit, and the tag adds up all the visit's bills.
4. Payment tag: "To pay · FCFA X" (money due on a bill not billed for later, drafts with lines included), "Paid"
   (something was billed and nothing is due), "Invoiced" (everything due is billed for later), or no tag (nothing billed).
   The same function gives the tag on the queue, Today and the "To pay" tile; Finance → Unpaid lists the same bills.
   "Not paid" / "Not billed" are no longer shown for arrived patients.
5. Gate before the doctor ("Next: Doctor" and "Call in"), checked on the server:
   - payment: with the clinic setting "before the doctor", a tag "To pay" refuses (PAYMENT_REQUIRED). Urgent patients are
     never held (non-negotiable: emergency care is never blocked). No tag (nothing to pay) does not hold anyone.
   - vital signs: none recorded for the visit refuses (VITALS_MISSING), unless "Send anyway". The audit log records
     `vitals_skipped`.
   "Send anyway" skips only the vital signs; it is unavailable while payment is due.
6. Saving vital signs never moves the patient. Only the primary button moves patients.
7. A visit ended today stays in "After the doctor" until someone closes it; an earlier one only while something is left
   (lab, medicine, money due), until the nightly job.
8. Take payment (queue, Today, popup): the whole amount due on the visit in one method (cash or Mobile Money, with its
   operator and reference). Drafts with lines are issued first. Cash joins the person's open register; with no open
   register the popup offers to open one first.
9. Bill to invoice: who pays (patient, insurer, employer, family) with a name (not for the patient) and an optional due
   date (today to a year ahead). Drafts are issued; the bills keep the payer and show in Finance → Invoices & balances →
   Unpaid. Paid later at the desk, the tag becomes "Paid".
10. After the missing item is resolved in the popup, the patient moves on at once.

Errors: CONFLICT (someone else moved the patient: the list reloads), INVALID_TRANSITION, OUTCOME_REQUIRED,
PAYMENT_REQUIRED, VITALS_MISSING, NOTHING_TO_PAY, REFERENCE_REQUIRED, INVALID_PAYER, PAYER_NAME_REQUIRED,
INVALID_DUE_DATE, ADJUSTMENT_PENDING (a discount waits for approval).

## Permissions
- New permission `invoice.bill_later` (Bill to invoice): Owner and Clinic admin by default (decision of 16 Dec 2026; the
  clinic admin has no other billing action). The owner can give it through a custom role.
- `take_visit_payment`: `payment.record` (owner, cashier).
- `advance_visit`, `step_back_visit`: see the table above. Other clinics and sites are refused.
- Reception, nurses and doctors see the tag and the total due on the queue (not the lines).

## Data changes
Migration `20270214000001_queue_flow.sql`:
- `invoices`: `payer_kind`, `payer_name`, `due_on`, `billed_later_at`, `billed_later_by` (checks: all set together;
  never on a draft). `queue_events.event` gains `sent_back`.
- Permission `invoice.bill_later` for the owner and clinic admin roles.
- `private.bill_visit_at_check_in` opens an empty bill when no fee is set; `private.visit_payment` (the tag);
  `private.payment_required` (D12 on the tag); `private.has_vitals`; `private.visit_flow` (tag, vital signs, today's
  finished visits); `public.list_queue` (new columns); `public.today_board` (tag per row; "To pay" counts arrived visits
  tagged "To pay"); `public.list_unpaid_invoices` (payer); `public.get_patient_billing` (empty bills not listed).
- New commands `advance_visit`, `step_back_visit`, `take_visit_payment`, `bill_visit_later`: idempotent, audited
  (`visit.sent_to_doctor`, `visit.called`, `visit.left_queue`, `visit.sent_back`, `invoice.issue`, `payment.record`,
  `invoice.bill_later`).
- Data: visits already finished with nothing left after the doctor leave the queue (`left_queue_at`).

## UI states
- Card: loading (the page's), error (alert above the columns), pending (buttons disabled while a command runs).
- Gate popup lists only what is missing, e.g. "Before ACHU Kevin sees the doctor: ⚠ Not paid yet — FCFA 5,000 ·
  ⚠ No vital signs recorded". Take payment without `payment.record` is shown disabled with "Ask the cashier".
- Phones (375 px): columns are tabs with counts (Queue v2). Buttons only.
- All strings in English and French (`queue.*`, `gate.*`, `pay.*` in `src/lib/i18n`).

## Acceptance criteria
- Given a walk-in, when the nurse records vital signs, the patient stays; when they click "Next: Doctor" with the bill
  unpaid and "before the doctor", the popup shows "Not paid yet"; paying cash in the popup moves the patient to
  "Waiting for the doctor".
- Given nothing missing, "Next: Doctor" moves the patient without a popup.
- Given an unpaid bill and a user without `invoice.bill_later`, the popup offers Take payment only and "Send anyway" is
  disabled.
- Given an admin, "Bill to invoice" tags the visit "Invoiced", moves the patient, and the balance is in Finance → Unpaid.
- The same visit has the same tag and amount on the queue card, Today and Finance.
- Every card in every column has the same "←" / primary / "⋯" layout.
