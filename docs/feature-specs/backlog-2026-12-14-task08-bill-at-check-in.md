# Backlog 14 Dec 2026, task 8: the bill starts at check-in

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md.

| Field | Content |
|---|---|
| Feature ID | 04.03 Invoice generation (extension) |
| Actor(s) | Owner / clinic admin choose (`service.catalog.manage`); reception checks in; cashier collects |
| User story | As a cashier, I want each visit's bill to be ready when the patient arrives at my desk, so that I only take the money. |
| Dependencies | 04.01 price list, 03.0x check-in, lab orders (tests already billed), 11.01 pharmacy (medicines already billed) |

## Scope
In scope:
- Per clinic, per type of visit (consultation, follow-up, emergency, procedure): the service of the price list billed at
  check-in. Chosen in Settings → Services and prices → "Billed at check-in". The owner's answer (14 Dec): the price
  comes from the **type of visit chosen at check-in**.
- Checking a patient in (walk-in or from an appointment) opens the visit's draft bill with that service, quantity 1, at
  its current price.
- Lab tests and medicines were already added to the visit's draft bill when ordered or given out (20261228000001,
  20270119000001); unchanged. "Lab only" visits have no check-in line: their tests are the bill.
- The cashier keeps using Finance → Invoices & balances → Visits of the day: issue the draft and take the money.

Out of scope: procedures ordered during a visit as their own lines (there is no procedure order yet: the cashier or
task 9's "New bill" adds them); a line per department or per doctor.

## Business rules
1. No service chosen for the type, an archived service, or no price in the clinic's currency: nothing is added and the
   check-in still succeeds (billing never blocks care).
2. One line per visit, added once (the trigger runs on the visit's creation; a retried check-in returns the same visit).
3. Choosing needs `service.catalog.manage`; a service of another clinic is `NOT_FOUND`; an archived one is
   `SERVICE_ARCHIVED`; "lab only" or an unknown type is `INVALID_VISIT_TYPE`. A null service clears the choice.
4. D12 is unchanged: with "pay before the doctor", a non-urgent patient waits until the bill is paid; urgent patients are
   never held.

## Permissions
- `set_visit_type_service`: `service.catalog.manage` (owner, clinic admin).
- `list_visit_type_services`: any member of the clinic (like the price list).
- The table `visit_type_services` is closed to the browser (RLS on, no policy, privileges revoked).

## Data changes
- New table `visit_type_services (organization_id, visit_type, service_id, updated_at, updated_by)`, primary key
  (organization_id, visit_type), composite foreign key to the clinic's service.
- Trigger `visits_bill_at_check_in` (after insert on `visits`) → `private.bill_visit_at_check_in()`.
- Audit: `billing.check_in_service_set` (visit type, service id); the bill's `invoice.create` and `invoice.item_add`
  carry `source: check_in` and the amount, not the service name.

## UI states
- Settings → Services and prices: a "Billed at check-in" card with one choice per type ("Nothing (the cashier adds it)"
  by default). Saved at once, "Saved." shown. Read-only for people who see prices but cannot manage them.
- Strings in the `billing` language area (TD-201), English and French.

## Acceptance criteria
- Given Consultation bills "Consultation générale" (5 000 FCFA), when reception checks a patient in for a consultation,
  then the visit has a draft bill of 5 000 FCFA with that one line, and the cashier sees it in Visits of the day.
- Given nothing chosen for emergencies, when an emergency is checked in, then no bill is opened.
- Given a receptionist or cashier, when they try to choose, then it is refused.
- The demo clinic bills "Consultation générale" for consultations and follow-ups from the end of its seed on.
