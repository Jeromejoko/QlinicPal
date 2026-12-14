# Backlog 14 Dec 2026, task 10: a Pharmacist role

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md.

| Field | Content |
|---|---|
| Feature ID | 01.0x Roles (extension), 11.01 Pharmacy |
| Actor(s) | Owner / clinic admin give the role; the pharmacist uses it |
| User story | As a clinic owner, I want to give my pharmacy staff a Pharmacist role, so that they can run the pharmacy without seeing medical notes or money. |
| Dependencies | 11.01 dispensing and counter sales, stock (EPIC 08) |

## Decisions (product owner, 14 Dec 2026)
- Add a Pharmacist role; the Store role (inventory officer) keeps every right it has.
- The pharmacist **does not take payments**, even for counter sales: the cashier does (separation of duties, 11.01 S1).

## Scope
- New standard role `pharmacist` ("Pharmacist" / "Pharmacien"), offered in Staff → Invite and Edit roles.
- Rights: `pharmacy.dispense` (prescriptions to give out, give out, counter sales, hand over, take back), `stock.read`,
  `stock.movement.post` (receive, move, issue), `procurement.manage` (add medicines, suppliers, orders, receiving).
- Not given: patient records, clinical notes, lab results, bills and payments, prices of the price list, expenses, stock
  counts and adjustments, reports.
- The demo clinic gets a pharmacist account (`pharmacist.<tag>@demo.qlinicpal.com`).

Out of scope here: medicine prices set by the pharmacist (tasks 11–12) and stock limited to medicines (task 13: until
then the pharmacist, like the Store role, sees and manages every stock item).

## Data changes
Migration `20270129000001_pharmacist_role.sql` (needs review): one row in `roles`, four in `role_permissions`.

## Acceptance criteria
- A pharmacist adds a medicine, receives it, gives out and sells it; the cashier takes the money.
- The pharmacist cannot read a bill, take a payment, read notes or lab results, or open reports.

## Tests
`tests/db/pharmacist-role.test.ts` (3), the access sweep (new Pharm. column), demo clinic test.
