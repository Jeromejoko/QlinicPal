# UX restructure (product owner review of the preview, December 2026)

> **Update (screen standard, phase 5, 28 December 2026):** the menu (PR 5) is replaced: two groups, small numbers, Staff in Settings, no
> Admin group. See `screen-standard-phase-5.md` and ADR 0015.

> **Update (screen standard, phase 2, 28 December 2026):** Queue is no longer in the menu: it is Today (ADR 0012). The menu itself
> changes in phase 5.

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
| 7 | Patient file tabs Overview · Visits · Lab · Prescriptions · Billing, actions Book appointment · Order lab test · Prescribe · Bill (done) | One read-only function listing a patient's prescriptions (clinical roles, logged in the record's access list); human review |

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

## PR 2 — Finance merges Billing, Cashier, Finance and Expenses
- **Menu:** one **Finance / Finances** item in place of "Billing & cashier" and "Finance & expenses". It is shown when
  one of the four tabs below is open to the person; a receptionist (only `invoice.read`) no longer sees it.
- **Tabs** (`FinanceTabs`, rules in `finance/sections.ts`), each shown when one of its pages is allowed, with its pages
  as a second row when it has several:
  | Tab (EN / FR) | Pages | Who (unchanged rules) |
  |---|---|---|
  | Cashier / Caisse | My register · Registers · Discrepancies | `cash_session.open`; reconcile or finance reports |
  | Invoices & balances / Factures et soldes | The billing desk (day, unpaid, to approve), visit bills, receipts, patient history | `invoice.read` with create, pay, void or discount approval |
  | Expenses & bills / Dépenses et factures | Expenses · Suppliers (their bills) | create or approve expenses, or finance reports |
  | Revenue / Recettes | Reports · Transactions (lab revenue joins in PR 3) | finance reports or export; transactions: finance reports |
  `/finance` opens the first allowed tab.
- **Addresses:** `/billing` → `/finance/invoices`, `/billing/visits|receipts|patients/…` →
  `/finance/invoices/visits|receipts|patients/…`; the old addresses redirect, keeping the query (`?view=approvals`).
- **Service prices** move to **Settings → Services and prices** (`/settings/services`, old `/billing/services`
  redirects). Who may see and change them is unchanged: owner and admin change them; billing staff (`invoice.read`)
  read them, so Settings is shown to them with this one tab, and Invoices & balances links to it ("Service price list").
- **Not changed:** no database change; every server check, RLS policy and audit entry as before.
- **Acceptance:** `tests/e2e/finance-tabs.spec.ts` (the four tabs and their pages for the owner, the old addresses, a
  cashier without a register); the billing, cash, expenses, payables, services and navigation tests use the new places.

## PR 3 — Laboratory is the worklist only
- **Laboratory** (`/lab`) is the worklist, its orders and reports. The menu item is shown to people with
  `lab.worklist.read`; doctors read results in the visit and the patient file, as before.
- **The test catalogue** moves to **Settings → Lab tests** (`/settings/lab-tests`, `/new`, `/:id`). Who may read and
  change it is unchanged (`lab.catalog.manage` changes it; the lab and doctors read it). Settings is shown to everyone who
  may read it (for doctors, with only this tab, read-only). Someone in the lab without the worklist is sent there.
- **Lab revenue** moves to **Finance → Revenue → Lab revenue** (`/finance/lab-revenue`, `finance.reports.read`).
- **Addresses:** `/lab/tests…` → `/settings/lab-tests…`, `/lab/revenue` → `/finance/lab-revenue` (redirects).
- **Today:** the owner's lab counts (management) open Reports when they have no worklist.
- **Not changed:** no database change; server checks, RLS and audit as before.
- **Acceptance:** `lab-catalogue.spec.ts` (catalogue in Settings, the old address), `lab-orders.spec.ts` (worklist,
  catalogue from Settings), `lab-validation.spec.ts` (lab revenue in Finance, no Laboratory menu for the owner).

## PR 4 — Stock tabs and the Pharmacy page
*Pharmacy is one board since ADR 0014 (`screen-standard-phase-4.md`); giving out without a prescription is on Stock.*
- **Stock** (menu "Stock", was "Stock & pharmacy"): tabs **On hand · Orders · Counts**, the everyday ones, then **More**
  with Alerts, In and out, Movements, Adjustments, Consumption, Lab reagents, Value and Catalogue. Each tab keeps its
  permission rule; More names the page you are on ("More · Movements"), closes with Escape or a click outside.
- **Pharmacy** (`/pharmacy`, menu item for `stock.read` or `stock.movement.post`): the stock at the locations of the
  kind *Pharmacy* (a choice when there are several), what can be given out (expired batches do not count) and the next
  expiry. **Give out** (`stock.movement.post`) asks for a quantity and an optional note (a ticket number, never medical
  details) and calls the existing `issue_stock` with the reason `care` and no batch, so the server takes the batch that
  expires first. With no pharmacy location, the page says to add one in the catalogue.
- **Not in this PR:** dispensing against a prescription, partial dispensing and returns (11.01, decision 1); TD-188.
- **Not changed:** no database change; `issue_stock` checks the permission and the quantity as before, and records the
  movement in the stock ledger.
- **Acceptance:** `tests/e2e/pharmacy.spec.ts` (give out with first-to-expire, too much refused before sending, no
  pharmacy location, a reader cannot give out, staff without stock see no Pharmacy, the Stock tabs and More).

## PR 5 — The menu: eight items and Admin
- **Items, in this order, each shown by its existing rule:** Today (`/dashboard`; the page itself becomes Today in PR 6)
  · Appointments · Queue (was "Visits & queue") · Patients · Laboratory · Pharmacy · Stock · Finance. No group headings.
- **Admin** (FR "Administration"): a button at the bottom with Staff, Reports and Settings. Closed by default; open
  while you are on one of its pages; a click opens or closes it until you move to another page. Hidden when none of
  its items is allowed.
- **Chronic follow-up** becomes a tab of Patients: **All patients · Chronic follow-up** (`/patients/chronic`, clinicians
  with `clinical.read` and `clinical.write`, as the page already required). `/chronic` redirects. The doctors' number on
  Today comes with PR 6 (decision 2).
  *Since UAT batch 5 (`uat-batch5-patients-list.md`): no tabs; Follow-up due is a filter of the patient list
  (`/patients?followup=14`), and both old addresses lead there.*
- **Not changed:** no database change; every page keeps its own check.
- **Acceptance:** `navigation.spec.ts` (the eight items and their order, Admin closed then open and kept open on its
  pages, the Patients tabs, `/chronic`, a receptionist's menu), `chronic.spec.ts` (the list from the Patients tab).

## PR 6 — Today replaces the dashboard
- **Address:** `/today` (menu "Today / Aujourd'hui"); `/dashboard` and every old landing redirect there.
- **Role** (`dashboard/role.ts`, first that fits): manager (`clinic.settings.manage`) · doctor (`clinical.write`) · lab
  (`lab.worklist.read`) · cashier (`invoice.read` with payment or a register) · reception (queue, check-in or
  registration) · stock (movements or purchasing) · member.
- **Three actions** (the first is the main button; those the person may not use are left out):
  | Role | Actions |
  |---|---|
  | Reception | Check a patient in · Register a patient · Book appointment |
  | Doctor | Open the queue · Find a patient · Chronic follow-up |
  | Lab | Open the worklist · Lab tests · Lab reagents |
  | Cashier | My cash register · Invoices & balances · Record an expense |
  | Stock | In and out · Pharmacy · Orders |
  | Manager | Revenue · Reports · Staff |
- **At most four numbers**, from `dashboard_summary` (counts only), each a link: reception — waiting for triage, for a
  doctor, urgent, appointments to come; doctor — waiting for a doctor, my unsigned notes, lab results ready, **chronic
  patients due** (decision 2: `list_chronic_due` for today, audited with the count only, as the Chronic tab); lab —
  waiting for a sample, a result, validation, urgent; manager — visits today, new patients today, received today (with
  finance reports; else lab tests today), items below minimum (with stock; else no-shows this month); stock — below
  minimum, expiring.
- **The role's live list** (eight rows, "See all"): reception — the waiting room; doctor — waiting for a doctor or being
  seen; lab — open requests (order number, patient, number of tests; never the clinical information); cashier — today's
  visits not yet paid. The list uses the chosen site, else the first.
- **Needs your decision:** only the kinds with something waiting, with the total; closed (`<details>`) until opened.
- **Kept:** the setup checklist for owners (01.02), the site choice. The detailed tiles (month figures, money) live in
  Finance → Revenue and Reports.
- **Not changed:** no database change; the same server functions and checks.
- **Acceptance:** `dashboard.spec.ts` (reception, doctor with the chronic number, lab, owner with the closed decisions,
  `/dashboard` redirect, setup checklist).


## Today layout — greeting, numbers with yesterday, today's patients, activity, bell
Approved by the product owner (layout reference: a tablet clinic dashboard; only its layout was taken, with our colours,
components, FCFA and both languages). Replaces the PR 6 layout; PR 6's addresses, site choice and setup checklist stay.
- **Greeting banner:** "Today", "Good morning/afternoon/evening, {first name}" (hour at the site), the date and the site;
  the bell and **one** main action on the right.
- **Role** (`dashboard/role.ts`): manager (`clinic.settings.manage`) · doctor (`visit.close_clinical`: only doctors end a
  consultation) · **nurse** (`triage.record`; nurses also write nursing notes, so `clinical.write` no longer decides) · lab
  · cashier · reception · stock · member. No permission or database change.

  | Role | Main action | Numbers, in order (zeros left out, first four kept) | List | Bell |
  |---|---|---|---|---|
  | Owner/admin | Check a patient in (backlog 14 Dec; was View reports) | Visits today ▲▼ · Received today (FCFA, finance readers) ▲▼ · New patients ▲▼ · Lab tests ▲▼ · Items below minimum | Today's patients | Approvals |
  | Reception | Check a patient in | Appointments today ▲▼ (whole day) · Checked in today ▲▼ · Waiting now · No-shows ▲▼ | Today's patients | Urgent patients waiting |
  | Doctor | Call next patient | Waiting for a doctor · With me now · Lab results ready · Notes to sign | Waiting for a doctor or in consultation | Notes to sign, chronic patients due |
  | Nurse | Record vitals | Waiting for vitals · Waiting for a doctor · Urgent waiting · Vitals done today ▲▼ | Today's patients | Urgent patients waiting |
  | Lab | Open the worklist | Samples to collect · Results to enter · Results to validate · Validated today ▲▼ | Lab requests (To collect, In progress, To validate, Done) | Urgent lab requests |
  | Cashier | Open cashier | Visits to pay · Received by me today ▲▼ · Payments today ▲▼ · Done and paid | Today's visits, to pay first | Cash sessions to reconcile (if allowed) |
- **▲▼ vs yesterday:** new read-only function `today_trends(org, facility)` (migration `20270117000001`, needs human
  review). For each figure: today so far, and yesterday **up to the same local time** (appointments: whole days). Each
  figure only for the roles that already see it on `dashboard_summary` or record it (vitals: `triage.record`). Money
  (receipts, before any later reversal): the whole site's only with `finance.reports.read`; otherwise only receipts the
  person took (`payment.record`), shown as "Received by me today". Counts and sums only, no names. "Right now" figures
  (waiting, with me, to validate) have no comparison.
- **Today's patients** (eight rows, urgent first then by time, done last; "View full schedule" → Appointments when the
  person may see it, else the role's list): one row per visit with one chip — **Expected** (booked appointment, its time),
  **Waiting**, **In consultation**, **At lab** (an open lab request; only for people who see the lab worklist), **To pay**
  (unpaid before the doctor, or a balance due), **Done** (closed and paid; only for people who see billing). Built from
  `list_queue`, `get_day_calendar`, `list_lab_worklist` and `list_billing_visits`, each only with its own permission.
- **Recent activity** (ten, newest first): arrivals, calls into consultation and lab requests of today, made from the
  lists already loaded; nothing new is read (TD-189: payments and validated results have no time in those lists).
- **Book appointment** (UX plan PR 1): a secondary button beside "View full schedule" for people who may book.
- **Bell:** the total of what waits (decisions, and the role's urgent items above); hidden at 0; the list opens on click.
- **Acceptance:** `dashboard.spec.ts` (reception, doctor, nurse, lab, cashier, owner, setup checklist), unit tests
  `today-model.test.ts` and `today-role.test.ts`, database test `today-trends.test.ts` (same-time comparison, money
  scope, isolation), access sweep row `today_trends`.

## PR 7 — Patient file tabs and actions
*Replaced by the patient's page of visits, ADR 0014 (`screen-standard-phase-4.md`); the `?tab=` addresses still work.*
- **Tabs** (`?tab=` in the address, so a tab can be linked and kept on reload; a tab the person may not see falls back to
  Overview): **Overview** (clinical summary, appointments, identity, contact, documents, emergency contacts, insurance,
  attachments, merge, access list) · **Visits** (visit history) · **Lab** (validated results, on demand as before; needs
  `lab.result.read` with clinical read/write) · **Prescriptions** (nurses and doctors) · **Billing** (invoices, receipts
  and what is owed; `invoice.read`). The old "Visits, prescriptions and results will appear here" placeholder and the
  "Billing history" link in the header are gone (the tabs replace them).
- **Actions** (only on an active record; each only with its permission; the first is the main button):
  Book appointment (`appointment.manage`) · Order lab test (`lab.request`) · Prescribe (`prescription.create`) · Bill
  (`invoice.create`). Order lab test and Prescribe open the current visit's notes; Bill opens the current visit's bill
  (decision 4). With no open visit, Order lab test and Prescribe say "This patient has no open visit. Check the patient
  in first." and open the check-in form for people who may check in. **Bill** without an open visit opened the Billing
  tab; since backlog task 9 it is **New bill** and starts a bill for the patient alone
  (`backlog-2026-12-14-task09-new-bill.md`).
- **Prescriptions tab:** new read-only function `list_patient_prescriptions(org, patient)` (migration
  `20270118000001`, needs human review): the latest signed version of each consultation with medicines, newest first,
  at the sites the person may access; drafts and amendments in progress are never shown. Nurses and doctors only
  (`clinical.read` + `clinical.write`, as a visit's notes). Loaded when the tab is opened; each opening is written to
  the record's access list as "Opened the prescriptions" with the count only (no medicine names). Each prescription
  links to its visit and to the printable prescription (05.09).
- **Billing tab:** the same view as Finance → patient billing history (`PatientBillingSummary`), loaded when the tab is
  opened and recorded like that page (`patient.billing_open`).
- **Acceptance:** `patient-file.spec.ts` (doctor tabs, actions and prescriptions; no open visit; cashier Billing tab and
  Bill; reception, and a hidden tab in the address), `followups.spec.ts` and `lab-validation.spec.ts` (through the
  tabs), database test `patient-prescriptions.test.ts` (latest version only, no drafts, nurses and doctors only, access
  list without medicine names, isolation), access sweep row `list_patient_prescriptions`.
