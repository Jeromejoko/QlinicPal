# Lab redesign — the Laboratory works on its own, walk-ins included

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Plan approved by the product owner
on 15 Dec 2026 ("Approve lab plan"), with two additions: the lab keeps editing the catalogue ("the lab should be able
to be independent"), and two add-on roles like Discount approver (Lab payments, Lab prices).

| Field | Content |
|---|---|
| Feature ID | Lab redesign (extends 06.03-06.13) |
| Actor(s) | Lab technician; Lab payments and Lab prices add-ons; doctor (ordered requests); owner |
| User story | As a lab technician, I want to do all lab work from one Laboratory section, walk-ins included, so that the lab can run even when it is separate from the clinic. |
| Dependencies | 06.01-06.14, 04.05 (payments), 07.05 (cash registers), 02.01 (patients) |

Delivered in two pull requests: **A** (this spec, database, server commands, database tests, docs/04) and **B**
(screens, translations, mock, browser tests, screenshots).

> **Changed by UAT batch 2** (`uat-batch2-lab-flow.md`, December 2026): only a doctor confirms results that are not
> normal; printing is logged but "Given to patient" is the handover; no SMS or WhatsApp; History lists given requests.

## Scope
In scope:
- Laboratory tabs: **Worklist** (To sample, In progress, To validate, Done, with counts; "Walk-in" or "Ordered by
  Dr X" on each card; the whole card opens the request), **Test catalog** (editable by the lab), **History** (search
  finished results by patient, test or date; reprint). A **+ New test** button always shown.
- Walk-in screen: patient search as you type (name, number or phone); if none, a minimal patient (name, sex, age or
  date of birth, phone) flagged "Registered at lab"; tests with the total; optional outside doctor; on submit a "lab
  only" visit that waits for the lab, the request and the bill; then the request page.
- Lifecycle of every request: Requested → Paid → Sample taken → Result entered → Validated → Delivered.
- Cancel a whole request from its page, with a confirmation and a reason.
- Delivery: printed (with normal ranges, the existing report) or sent by SMS/WhatsApp (recorded only, TD-217).
- Add-on roles *Lab payments* and *Lab prices*, given only by owners.

Out of scope: actually sending SMS/WhatsApp (TD-217); a lab-only clinic without any clinic sites; instruments.

## Workflow
1. **New test (walk-in).** The lab searches; picks a patient or adds a minimal one. A likely duplicate (same name and
   birth year, or same phone) asks "Use the existing patient?" first (`POSSIBLE_DUPLICATE`, then confirm).
2. The server opens a `lab_only` visit with `waiting_for = 'lab'` (it does not appear in the nurse or doctor queue),
   or, if the patient already has an open visit at this site, joins it. At another site: `ALREADY_CHECKED_IN`.
3. The request is created (`walk_in`, or `external` with the outside doctor's name) and each priced test adds a line
   to the visit's draft bill (no consultation fee for "lab only" visits).
4. **Paid.** When the clinic asks patients to pay first, samples wait for payment, except urgent requests. Walk-ins
   are paid at the lab by someone with *Lab payments* (or at the cashier); doctor-ordered lab lines on a consultation
   bill stay with the cashier.
5. **Sample taken → Result entered → Validated** as before (second-person rule when on).
6. **Delivered**: printed or sent. A walk-in's own visit closes (outcome "home"); cancelled walk-ins close with
   outcome "other".

Stage of a request (from its least advanced test): `to_sample`, `in_progress`, `to_validate`, `done`, `cancelled`.

## Business rules
1. Walk-in: 1–20 distinct active tests; outside doctor 2–120 characters if given; the clinic's date-of-birth setting
   applies; phone in +country format; name rules as registration.
2. A likely duplicate needs `p_confirm_new_patient = true`.
3. Pay first: not urgent, clinic timing "pay before the doctor", billing in use, and a selected test's bill line is
   not paid → `NOT_PAID`.
4. Lab payment: only "lab only" visits (`NOT_LAB_VISIT`); exactly one bill to pay (`NOTHING_TO_PAY`); a pending
   discount request blocks it (`ADJUSTMENT_PENDING`); the usual payment checks (amount, parts, provider, reference).
5. Cancel a whole request: only before any sample (`INVALID_TRANSITION`), with a reason (`REASON_REQUIRED`). Lines
   leave a draft bill; on an issued bill they stay (refund due), as before.
6. Delivery: only when done (`NOT_VALIDATED`); SMS/WhatsApp need the patient's phone (`NO_PHONE`). Again is allowed
   (reprint); the first delivery date counts.
7. "Registered at lab" is cleared when reception completes the record (address, city, occupation or language).
8. Lab prices: a new price version on the test's billing service; a test without one gets a new "laboratory" service
   named after it (or reuses an unused one of that name).

## Permissions
- `lab.walk_in` (new, lab technician): patient search for the lab, walk-in request.
- `lab.payment.record` (new, *Lab payments* add-on): take payment for "lab only" visits; with `cash_session.open`,
  `cash_session.close`, `receipt.print`. The cashier and owner (`payment.record`) may too.
- `lab.price.manage` (new, *Lab prices* add-on, owner): lab test prices. `price.manage` (owner, clinic admin) may too.
- The lab technician keeps `lab.catalog.manage` and loses the unused `clinical.read`.
- Must fail: the lab opening the clinical file, the Patients list, the patient record, full registration; reception
  or doctors using the walk-in or lab search; Lab prices editing the catalogue or reading the worklist; a lab
  technician without *Lab payments* taking payment; anyone but an owner giving the two add-ons; any other clinic.

## Data changes ⚠️
- `patients.registered_at_lab` boolean (default false) and a trigger that clears it.
- `visits.waiting_for` allows `'lab'`.
- `lab_deliveries` (new, append-only, RLS on, no direct access); `lab_orders.delivered_at`, `lab_orders.cancelled_at`.
- Permissions `lab.walk_in`, `lab.payment.record`, `lab.price.manage`; roles `lab_payments`, `lab_prices`;
  lab technician loses `clinical.read`; owner gains `lab.price.manage`.
- `collect_lab_samples` gains the pay-first check; `list_lab_worklist` returns stages and counts and keeps finished
  requests until delivered (or delivered today); `record_payment` body moved to `private.pay_invoice` (same behaviour).
- New commands: `search_lab_patients`, `create_walk_in_lab_request`, `cancel_lab_order`, `record_lab_delivery`,
  `list_lab_history`, `set_lab_test_price`, `take_lab_payment`.
- Audit: `patient.register` / `visit.check_in` (source lab), `patient.lab_order`, `patient.lab_cancel`,
  `patient.lab_deliver`, `invoice.issue`, `payment.record`, `lab.test_price`, `visit.closed` (source lab).

## UI states
Pull request B. Every string in English and French (ops area). Empty worklist tab, loading, error, offline banner,
"Pay first" notice on a request, duplicate prompt on the walk-in screen, cancel confirmation with a reason.

Screens: `/lab` (stage tabs with counts; the whole card opens the request), `/lab/new` (walk-in), `/lab/orders/:id`
(progress strip Requested → Paid → Sample taken → Result entered → Validated → Delivered; payment, cancel and
delivery panels), `/lab/catalog` (with a Price button for *Lab prices*), `/lab/history`. The Laboratory menu shows for
`lab.worklist.read`, `lab.walk_in` or `lab.price.manage`. The patient page shows "Registered at lab" and "at the
laboratory" for a lab-only visit. Printing the report from the lab records a `print` delivery.

## Acceptance criteria
- Given a lab-only user, when they do walk-in → 2 tests → payment (Lab payments) → samples → results → validation by
  a second technician → print, then every step succeeds, the visit closes, and the patient shows in Patients with the
  flag and the result for the doctor. (`tests/db/lab-redesign.test.ts`)
- Given pay-first, when the lab samples an unpaid non-urgent request, then `NOT_PAID`; an urgent one is sampled.
- Given a doctor-ordered request, it follows the same stages; the lab's payment role is refused (`NOT_LAB_VISIT`).
- Given a clinic admin, when they give *Lab payments* or *Lab prices*, then `OWNER_ONLY`.
- Given another clinic, every lab command on these requests is refused.
- Browser: the same walk-in journey on screen, the duplicate prompt, cancel with a reason, a doctor-ordered request
  waiting for the cashier, and *Lab prices* setting a price (`tests/e2e/lab-redesign.spec.ts`).
