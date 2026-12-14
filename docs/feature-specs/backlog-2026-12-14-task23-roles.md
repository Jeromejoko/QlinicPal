# Backlog 14 Dec 2026, task 23: the roles grid, and "Can / Can't" under each role

## Goal
Owners and clinic admins see in plain words what each role can do before they give it to someone, and the built-in
roles follow the grid the product owner approved ("apply the grid as written", 14 Dec 2026).

## Design
- **Staff → "What each role can do"** (`/staff/roles`, only for `staff.manage`; others are sent back to Today).
  - The grid, read-only: one row per area, one column per role. ✓ can do it, 👁 can only look, ✗ cannot, or a short
    text ("Counter sales", "Reminders only", …). Each mark has a spoken label for screen readers.
  - A card per role with its "Can: … / Can't: …" lines, then the two add-on roles (Discount approver, Refund approver),
    which only the owner gives.
- **Invite and Edit roles dialogs:** under each role, its "Can: …" and "Can't: …" lines (linked to the checkbox with
  `aria-describedby`), next to the approver hints that were already there.
- French and English for every text.

## Data changes ⚠️ (permissions)
Migration `20270209000001_roles_grid.sql`, built-in roles only (clinic-made roles are not touched):

| Role | Added | Removed |
|---|---|---|
| Clinic admin | `patient.read`, `patient.create`, `patient.update`, `patient.documents.upload`, `appointment.manage`, `visit.checkin`, `visit.assign`, `queue.manage`, `invoice.read` (read-only), `stock.read` | — |
| Inventory officer | — | `medicine.price.manage`, `pharmacy.dispense` |
| Nurse | — | `pharmacy.dispense` (keeps recording stock use) |
| Receptionist, Lab technician | — | no reports: `private.report_access` no longer offers them the attendance or laboratory report |

Rights are read live, so people who hold these roles get the change at their next action, without signing in again.

## Differences from the backlog grid
1. **Owner and clinical work — not applied, needs a decision.** The grid gives the owner 👁 on consultation notes,
   prescriptions and lab results and ✓ on vital signs. ADR 0006 and docs/04 say the owner does not see clinical content
   unless also given Doctor, Nurse or Lab technician. Following CLAUDE.md ("if a request conflicts with these documents,
   stop and say so"), this was left as it is. The page shows "✗ *" with a footnote. If the product owner confirms, a
   new ADR replaces that part of ADR 0006 and a small migration adds `clinical.read`, `lab.result.read` and
   `triage.record` to the owner.
2. **Nurse 👁 consultation notes:** nurses already read the record and write nursing notes (their own); they do not write
   consultations. Unchanged.
3. **Cashier:** keeps applying a discount within the clinic limit (`discount.apply`); approving above it stays with the
   owner and the Discount approver add-on.
4. **Receptionist "Bills ✗":** keeps the limited `invoice.read` it had, which only shows paid / not paid in the queue.
5. **Pharmacist "Bills: counter sales":** makes counter sales but does not take money (the cashier does, as decided for
   task 10).
6. **Clinic admin "Reports ✓":** the money reports still need `finance.reports.read`, which only the owner holds.
7. **Lab "Stock: lab items" and Pharmacist "Stock: medicines":** as task 13 built them.

## Tests
- `tests/db/*`: the older permission tests now expect the grid (admin registers, books and checks in; only the pharmacist
  and owner give out and sell medicine; the inventory officer no longer prices medicines; reception and lab have no
  reports). The access matrix (`tests/db/access-matrix.json`, `docs/testing/access-matrix.md`) is regenerated.
- `tests/unit/report-period.test.ts`: reception and lab get no reports.
- `tests/e2e/roles.spec.ts`: the grid from Staff, the "Can / Can't" lines in the dialog, non-managers sent away.
- `tests/e2e/reports.spec.ts`: the lab has no Reports page.
