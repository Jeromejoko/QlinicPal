# UX restructure (product owner review of the preview, December 2026)

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Visual style: ADR 0005 (the Lovable
prototype `Jeromejoko/qlinicpal-health-os`, look only). Every PR keeps permissions, RLS, audit logging, MFA and the
tests; old addresses redirect; every string is in English and French; each PR has a preview link and a test checklist.

## Plan (one pull request each, in this order)
| # | Pull request | Database change |
|---|---|---|
| 1 | "Book appointment" on the dashboard (Today), in Appointments and in the patient file | None |
| 2 | Finance merges Billing, Cashier, Finance and Expenses: tabs Cashier · Invoices & balances · Expenses & bills · Revenue; the service price list moves to Settings | None |
| 3 | Laboratory = worklist only; the test catalogue moves to Settings; lab revenue is in Finance → Revenue | None |
| 4 | Stock: On hand · Orders · Counts + More. New Pharmacy page: stock at pharmacy locations and "Give out to a patient" (existing stock-out) | None |
| 5 | Menu: Today · Appointments · Queue · Patients · Laboratory · Pharmacy · Stock · Finance, role-filtered, plus a collapsed Admin group (Staff, Reports, Settings). Chronic follow-up becomes a tab in Patients | None |
| 6 | Today replaces Dashboard: 3 role actions, at most 4 numbers, the role's live list, "Needs your decision" (only when items wait, collapsed by default) | None |
| 7 | Patient file tabs Overview · Visits · Lab · Prescriptions · Billing, actions Book appointment · Order lab test · Prescribe · Bill | One read-only function listing a patient's prescriptions (clinical roles, logged in the record's access list); human review |

## Decisions (product owner, all approved)
1. Pharmacy now = pharmacy stock + give out to a patient. Dispensing against a prescription (partial, returns) is 11.01, later, with its own spec and migration.
2. Chronic follow-up = a tab in Patients, and a number on doctors' Today.
3. The service price list moves to Settings, next to the lab test catalogue.
4. From the patient file, Order lab test, Prescribe and Bill open the patient's current visit (lab orders, notes and bills belong to a visit); with no open visit the button offers "Check the patient in first".
5. PR 7's read-only prescriptions function is approved, subject to review of the pull request.

## PR 1 — Book appointment everywhere
- **Where:** a primary "Book appointment / Prendre rendez-vous" button at the top of the dashboard and of Appointments
  (opens `/appointments/book`, where the patient is searched), and in the patient file's actions row (opens the same
  page with the patient already chosen).
- **Who:** only people with `appointment.manage`; not shown on a deceased or merged record. The server still checks
  `book_appointment` as before.
- **Acceptance:** a receptionist books from each of the three places; a doctor without `appointment.manage` sees none of
  the buttons (`tests/e2e/appointments.spec.ts`).
