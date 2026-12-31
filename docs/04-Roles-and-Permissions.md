# QlinicPal
## Roles and permissions (feature 00.06)
Version 0.1 | Draft for approval | December 2026

This expands 02-Software-Architecture.md §7. The database side is in 03-Database-Design.md §3–4.5.

---

### 1. In plain words
- **A role is a job.** Examples: receptionist, doctor, cashier. Each role comes with a fixed set of permissions.
- **One person can hold several roles.** An owner who also consults patients gets *Owner* **and** *Doctor*. A receptionist who also takes payments gets *Receptionist* **and** *Cashier*. One of them can be their *main role*: it orders their Home page and changes nothing they may do.
- **Medical and money access are separate.** Being the owner or the administrator does **not** automatically let you read consultation notes. Taking payments does not let you read diagnoses.
- **Risky money actions need a second person.** Large discounts, refunds, cancelled invoices, cash shortfalls and expenses are approved by someone other than the person who asked.
- **The database enforces all of this.** Hiding a button is not enough; the server refuses the action.
- **Everything sensitive is logged.**

### 2. Roles shipped with the product

| Role | Who | Default access |
|---|---|---|
| **Owner** | Clinic owner / manager | Everything that is not clinical: front desk, billing and cash, pharmacy and stock, reports, approvals, staff, audit log (ADR 0006). No clinical notes, prescriptions or lab work unless also given *Doctor*, *Nurse* or *Lab technician*. |
| **Clinic admin** | Office manager / IT person | Staff accounts, roles, clinic settings, service catalogue. Registers, books and checks in patients; reads bills and stock (task 23). No clinical notes. No money approvals. |
| **Receptionist** | Front desk | Register and find patients, appointments, check-in, queue, appointment reminders. Sees no clinical content. No reports (task 23). |
| **Cashier** | Whoever takes money | Invoices, payments, receipts, own cash session. Sees billed service names, not diagnoses. |
| **Nurse** | Nurses, nursing aides | Triage and vital signs, allergies, medication list, the clinical record (read), nursing notes, recording stock use. Does not give out medicine (task 23). |
| **Doctor** | Physicians, clinical officers | Full clinical record, consultations, diagnoses, prescriptions, lab requests, referrals, certificates, signing. |
| **Lab technician** | Laboratory staff | Lab worklist, walk-ins (finds or adds a patient with name, sex, age and phone only), samples, result entry and validation, delivery, the test catalogue. Sees only the demographics needed to identify and reach the patient; never the clinical file (lab redesign). No reports (task 23). In stock, lab items and consumables only: adds, receives and records use (`stock.items.lab`); never medicines or prices (task 13). |
| **Inventory officer** | Storekeeper | Items, stock movements, counts, suppliers, purchase orders, the stock report. Does not give out or sell medicine and does not set medicine prices: the pharmacist does (task 23). |
| **Pharmacist** | Pharmacy staff (backlog 14 Dec 2026, task 10) | Gives out prescriptions and sells at the counter (`pharmacy.dispense`), adds, prices and receives medicines only (`stock.items.medicine`, `medicine.price.manage`, `stock.movement.post`; task 13). **Does not take money**, even for counter sales: the cashier does (separation of duties, product owner 14 Dec 2026). No consultation notes, lab results, bills, finance, expenses, stock counts or adjustments, or reports. |
| **Discount approver** | Added on top of someone's job, e.g. a senior nurse or the cashier | Approves discounts above the clinic limit (`discount.approve`) and sees billing to judge them (`invoice.read`). Not cancellations or refunds, not the limit itself. Only owners give it. |
| **Refund approver** | Added on top of someone's job, e.g. a manager or senior nurse | Approves cancelled invoices, refunds and receipt reversals (`invoice.void`, `refund.issue`) and sees billing (`invoice.read`). Not discounts, not the limit. Only owners give it. Lets a one-owner clinic get the owner's own requests approved. |
| **Lab payments** (*Encaissement labo*) | Added on top of someone's job, usually a lab technician (lab redesign) | Takes payment for "lab only" visits, so every walk-in (`lab.payment.record`), with their own cash register (`cash_session.open`, `cash_session.close`) and receipts (`receipt.print`). Since the payment gate (03.08d) it also takes payment for any lab request at its gate. Only owners give it. |
| **Lab prices** (*Tarifs du labo*) | Added on top of someone's job (lab redesign) | Sets the price of lab tests only (`lab.price.manage`). Not other prices, not the catalogue. Only owners give it. |
| **Register import** (*Import des registres*) | Added on top of someone's job, e.g. a nurse or records clerk (TD-242) | Imports paper registers in bulk and checks photo rows, opening their page images (`patient.import_bulk`, `patient.import_review`, `patient.create`, `patient.read`). No patient files (`patient.documents.read`), clinical notes, staff or settings. Only owners give it. |

**Platform roles** belong to the QlinicPal company, not to clinics:
- **Platform operator:** creates clinics and manages subscriptions. Has **no** access to clinic data.
- **Support access:** granted per case. The clinic approves it, it expires automatically, and every access is logged (02-Software-Architecture.md §7).

Custom roles made by clinics come later (after the pilot). The table structure already supports them.

### 3. Permission matrix

Legend:
- ✓ allowed
- **own** = only records the person created or is assigned to
- **req** = may request, but someone else must approve
- **lim** = limited view (see notes)
- blank = no access

| Permission | Owner | Admin | Recep. | Cashier | Nurse | Doctor | Lab | Inventory |
|---|---|---|---|---|---|---|---|---|
| **Clinic & staff** | | | | | | | | |
| `clinic.settings.manage` | ✓ | ✓ | | | | | | |
| `staff.manage` (invite, suspend, assign roles) | ✓ | ✓ | | | | | | |
| `audit.read` | ✓ | ✓ | | | | | | |
| `data.export` | ✓ | | | | | | | |
| **Patients** | | | | | | | | |
| `patient.read` (demographics) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | lim | |
| `patient.create`, `patient.update` | ✓ | ✓ | ✓ | | ✓ | ✓ | | |
| `patient.merge` | ✓ | | | | | ✓ | | |
| `patient.message` (a message to one patient, from the record; TD-293) | ✓ | ✓ | ✓ | | | | | |
| `patient.documents.read` / `.upload` | upload | upload | upload | | ✓ | ✓ | | |
| `patient.import_bulk` (02.12 phase 2; also the *Register import* add-on) | ✓ | ✓ | | | | | | |
| `patient.import_review` (check photo rows of an import, TD-242; also the *Register import* add-on) | | | | | ✓ | ✓ | | |
| `patient.record.export` (print the whole record, TD-171) | | | | | | ✓ | | |
| **Visits** | | | | | | | | |
| `appointment.manage` | ✓ | ✓ | ✓ | | ✓ | ✓ | | |
| `visit.checkin`, `queue.manage` | ✓ | ✓ | ✓ | | ✓ | ✓ | | |
| `visit.assign` | ✓ | ✓ | ✓ | | ✓ | ✓ | | |
| `visit.close_clinical` | | | | | | ✓ | | |
| **Clinical** | | | | | | | | |
| `triage.record` (vital signs) | | | | | ✓ | ✓ | | |
| `clinical.read` | | | | | ✓ | ✓ | | |
| `clinical.write` (draft notes) | | | | | own | ✓ | | |
| `clinical.sign` | | | | | own | ✓ | | |
| `clinical.amend` | | | | | own | own | | |
| `prescription.create` | | | | | | ✓ | | |
| `lab.request`, `referral.create`, `certificate.issue` | | | | | | ✓ | | |
| **Laboratory** | | | | | | | | |
| `lab.worklist.read`, `lab.specimen.manage`, `lab.result.enter` | | | | | | | ✓ | |
| `lab.result.validate` (confirm normal results) | | | | | | | ✓ | |
| `lab.result.confirm_abnormal` (confirm any result, open a request, "Lab results to confirm"; UAT-46) | | | | | | ✓ | | |
| `lab.result.read` | | | | | ✓ | ✓ | ✓ | |
| `lab.catalog.manage` | ✓ | ✓ | | | | | ✓ | |
| `lab.walk_in` (find or add a patient at the lab, walk-in request) | | | | | | | ✓ | |
| `lab.payment.record` (pay "lab only" visits; also the *Lab payments* add-on) | | | | | | | | |
| `lab.price.manage` (lab test prices; also the *Lab prices* add-on) | ✓ | | | | | | | |
| **Billing** | | | | | | | | |
| `invoice.read` | ✓ | ✓ | lim | ✓ | | | | |
| `invoice.create`, `payment.record`, `receipt.print` | ✓ | | | ✓ | | | | |
| `invoice.bill_later` (queue: "Invoice", the visit is paid later by the patient, an insurer, an employer or a family account; reception and cashier since 20270218000001) | ✓ | ✓ | ✓ | ✓ | | | | |
| `discount.apply` (up to threshold) | ✓ | | | ✓ | | | | |
| `discount.approve` (above threshold; also the *Discount approver* role) | ✓ | | | req | | | | |
| `invoice.void`, `refund.issue` (also the *Refund approver* role) | ✓ | | | req | | | | |
| `service.catalog.manage`, `price.manage` | ✓ | ✓ | | | | | | |
| **Finance** | | | | | | | | |
| `cash_session.open` / `.close` | own | | | own | | | | |
| `cash_session.reconcile` (accept shortfall/surplus) | ✓ | | | | | | | |
| `expense.create` | ✓ | ✓ | | ✓ | | | | ✓ |
| `expense.approve` | ✓ | | | | | | | |
| `finance.reports.read` | ✓ | | | | | | | |
| **Inventory** | | | | | | | | |
| `stock.read` | ✓ | ✓ | | | ✓ | ✓ | ✓ | ✓ |
| `stock.movement.post` (in, out, consumption) | ✓ | | | | ✓ | | ✓ | ✓ |
| `stock.adjust` (wastage, count corrections) | req | | | | | | | req |
| `stock.adjust.approve` | ✓ | | | | | | | |
| `pharmacy.dispense` (give out against a prescription, sell at the counter, hand over, take back) | ✓ | | | | | | | |
| `procurement.manage` (suppliers, POs, receiving) | ✓ | | | | | | | ✓ |
| **Reports** | | | | | | | | |
| `reports.operational.read` | ✓ | ✓ | | | | lim | | lim |
| `report.government.manage` (11.12: the Ministry's monthly reports; approving also needs the Owner role) | ✓ | ✓ | | | | | | |

Notes:
- **Receptionist `invoice.read` lim:** can see whether a visit is paid, not the line amounts.
- **Lab `patient.read` lim:** name, patient number, sex and age only. Implemented as a separate key,
  `patient.read_basic`, so lab technicians cannot read the full `patients` table; their limited view is
  added with Epic 06 (migration `20261210000001_patient_registration.sql`).
- **Lab:** no `clinical.read` (removed by the lab redesign: it never opened the clinical file on its own). The lab sees the clinical information written on the lab request through the lab's own functions.
- **Role-scoped reports (lim):** each role sees only reports about its own work: a doctor their own consultations, the
  inventory officer the stock report. Since task 23 reception and the lab have no reports (they may still hold the key
  for their Today page; `private.report_access` no longer offers them a report).
- **Admin `invoice.read`:** read-only; the bill actions need their own keys, which the admin does not hold. Money
  reports still need `finance.reports.read` (owner only).

The *Pharmacist* (migration `20270129000001_pharmacist_role.sql`) is not a column above: it holds `pharmacy.dispense`,
`stock.movement.post`, `medicine.price.manage` and `stock.items.medicine`, nothing else (`procurement.manage` and
`stock.read` were removed by task 13).

**Stock by role (backlog task 13, migration `20270131000001_stock_by_role.sql`):** each stock category has a kind
(medicine, consumable, lab, equipment, other). `stock.items.medicine` lets a person add, receive and move medicines;
`stock.items.lab` lab items and consumables. Without `stock.read` or a set-up right, a person sees only the kinds their
keys cover, in every stock list (catalogue, on hand, alerts, movements, consumption). Receiving and moving stock between
stores needs `procurement.manage` or the key for that kind; `stock.movement.post` alone only records use (the nurse).
Adding or editing an item needs `procurement.manage`/`clinic.settings.manage`, or the key for its kind. Store locations,
categories, suppliers and purchase orders stay with `procurement.manage`/`clinic.settings.manage`. Holders: Pharmacist
(medicine), Lab technician (lab), Inventory officer and Owner (both). Clinic-made roles that had `stock.movement.post`
were given both keys so they keep receiving.

**Medicine prices (backlog tasks 11-12, migration `20270130000001_medicine_prices.sql`):** `medicine.price.manage` sets a
medicine's selling price (`set_medicine_price`) and, with the stock set-up keys, adds a medicine with its required price
(`add_medicine`; its first delivery also needs `stock.movement.post`), and marks a medicine "prescription only"
(`set_prescription_only`, TD-194: the counter then asks who prescribed it and where the prescription is from; it never
refuses the sale once they are recorded). Held by Owner, Clinic admin and Pharmacist (the
inventory officer lost it in task 23, migration `20270209000001_roles_grid.sql`). It changes only the price of that medicine's own
service, never the rest of the price list (`price.manage`). Audit: `stock.item_price` (amounts, not names of patients).

The exact permission keys are listed in `supabase/migrations/20261206000001_tenant_foundation.sql`. Rows that combine several keys above are split there (e.g. `patient.documents.read` and `patient.documents.upload`). Cells marked **req** are a separate request permission: `billing.adjustment.request` for the cashier, and `stock.adjust.request` for the inventory officer.

**The owner does all non-clinical work (ADR 0006, 12 December 2026).** In a small clinic the owner often stands in at the
front desk, the cash register or the pharmacy, so the owner also holds the front-desk, billing, cash, pharmacy, stock and
purchasing keys above (and `billing.adjustment.request` and `stock.adjust.request`). Clinical work stays with clinical roles:
notes, vital signs, prescriptions, lab requests and results, certificates, referrals, reading patient documents, closing a
visit clinically and the whole-record printout. An owner who also consults adds *Doctor* (or *Nurse*) to themselves.
Separation of duties is unchanged: an owner can still not approve their own request (discount, refund, stock adjustment,
count, expense, supplier bill, cash shortfall): another owner or an approver role must (`SELF_APPROVAL`).

**The roles grid (backlog 14 Dec 2026, task 23, migration `20270209000001_roles_grid.sql`).** Staff → *What each role
can do* (`/staff/roles`, `staff.manage` only) shows the grid read-only, and the role pickers show a "Can: … / Can't: …"
line under each role. The changes above are the ones that grid required. One cell is **not** applied: the grid shows the
owner reading consultation notes, prescriptions and lab results and recording vital signs, but ADR 0006 keeps clinical
work with clinical roles, and the product owner confirmed it stays that way (14 Dec 2026): the page marks those cells
"✗ *" with a footnote.

**Register import (02.12, migration `20270226000001_register_import.sql`).** No new permission keys. *Add from register*
needs `patient.create` and `patient.read` (owner, admin, receptionist, nurse, doctor); editing the old register number,
book and page needs `patient.update`; adding a register page photo needs `patient.documents.upload`. The imported history
and the photos are clinical: only a person with `clinical.read` and `clinical.write` (nurse, doctor) reads the history,
and only `patient.documents.read` (nurse, doctor) opens a photo, each reading logged. Reception can type them in but not
read them back (they see a count). The key diagnoses stay "From register: to confirm" until a nurse or doctor starts the
chronic follow-up.

**Bulk register import (02.12 phase 2, migration `20270227000001_register_import_bulk.sql`).** New key
`patient.import_bulk` (owner, clinic admin), always together with `patient.create` and `patient.read` at a site the
person works at: create a spreadsheet or photos batch, check and decide lines, import, undo within 24 hours, see the
batch list and counts. **Reviewing photo rows and opening page photos also needs `patient.import_review`** (migration `20270304000001_register_import_role.sql`, TD-242), which nurses and doctors have. The *Register import* add-on holds both keys, so one person can import and check register photos without the admin role or a clinical role; only owners give it. A clinic admin + nurse or doctor can do it too. It opens no patient document: those still need `patient.documents.read`. An owner or admin without it sees counts only. Turning AI reading of photos on or off (ADR 0009) needs the owner role and `clinic.settings.manage`. Every page opening is logged (`import.page_open`). **Discarding a batch** nothing was imported from (TD-244, migration `20270305000001_register_import_finish.sql`) needs the importer keys, and `patient.import_review` too for a photo batch; its lines and pages are deleted and the page photos can be deleted, for 10 minutes, only by the person who discarded it (`import.batch_discard`). **Stopping a stuck reading** (TD-245) needs `patient.import_review` (`import.page_stop`). Other conditions on an import (TD-241) are shown and edited, like the history, only with `clinical.read` and `clinical.write`.

### 4. Rules that cut across roles
1. **No self-approval.** The person who requests a discount above the threshold, a void, a refund, an expense or a stock adjustment cannot approve it. This holds even if they hold the approving role, for example an owner who is also the cashier.
2. **Cash sessions:** a cashier can only see and close their own session. Only an owner can accept a shortfall or surplus, and that owner must not be the cashier of the session.
3. **Signing:** only the author can sign a clinical note. Once signed, it can only be amended, and every amendment keeps the previous version.
4. **The last owner cannot be removed or demoted.**
5. **Giving someone a clinical role** (Doctor, Nurse, Lab) requires their professional registration number, if one applies. The owner is notified of every role change. *(Not yet enforced: the registration number is stored, but the requirement and the notification come with staff invitations, 01.07.)*
6. **Who can change roles:**
   - Clinic admins can give and take away any role **except** *Owner*, *Clinic admin*, *Discount approver* and *Refund approver*. Only owners can grant or remove those four.
   - Only owners can change an owner's roles or status.
   - Nobody can change their own status. Nobody except an owner can change their own roles, so an admin cannot give themselves *Doctor*. An owner can give themselves *Doctor*.

   This replaces the draft rule "nobody can grant a permission they do not have themselves". That rule would have stopped clinic admins from adding doctors or receptionists, which is their main job.
7. **Suspension takes effect immediately.** A suspended staff member is refused on their next request, not at their next login.
8. **Logged in the audit trail:**
   - opening a patient's clinical record
   - every export
   - every role or permission change
   - every approval or rejection
   - every amendment, void, refund and stock adjustment
9. **Emergencies:** no "break-glass" override in the MVP. Doctors and nurses have facility-wide clinical access (see D7), so they are never locked out of a patient in an emergency.

### 5. How this is tested
For every permission:
- a test proves that a role **with** it succeeds
- a test proves that a role **without** it is refused by the database, not just hidden in the UI
- a test proves that a user from **another clinic** is refused, even with the same role

The no-self-approval and last-owner rules get their own tests. Since Epic 10 a sweep also covers every command and
every table at once (§5t).

### 5b. Who moves a visit along (03.10)
Every visit step is checked on the server. Calling a patient from the nurse's queue needs `triage.record`
(nurse, doctor); from the doctor's queue, `visit.close_clinical` (doctor). Sending to the doctor after vital
signs needs `triage.record`; ending the visit, `visit.close_clinical` (03.12: with an outcome, and optionally a
follow-up). A nurse ends a visit that only needs a nurse (procedure, lab only) with `triage.record`. A visit
still open from an earlier day can be closed as "left open" with `queue.manage` or `visit.assign`. The person
who ended a visit can reopen it the same day. Booking a follow-up needs `appointment.manage`; closing one,
`appointment.manage` or `visit.close_clinical`. Putting a patient back in the queue
and removing a patient who left need `queue.manage` (receptionist, nurse, doctor). Changing priority,
department or assigned nurse/doctor needs `visit.assign` (owner too). Staff limited to some sites can only
work on the queues of those sites.

### 5c. Clinical information (05.01-05.03)
Reading a patient's allergies, medicines, history and vital signs needs `clinical.read` and `clinical.write`
(nurse, doctor); the lab's limited view comes with Epic 06. Opening it is written to the audit log. Recording
vital signs needs `triage.record`; only the person who recorded them can mark them "entered in error".
Allergies, medicines and history are changed with `clinical.write`. Audit entries never contain the values.

### 5d. Consultation and nursing notes (05.04-05.06, 05.14)
Opening a visit's notes needs `clinical.read` and `clinical.write` (nurse, doctor) and is audited. A consultation
note needs `visit.close_clinical` (doctor); a nursing note needs `triage.record` (nurse, doctor); signing needs
`clinical.sign`. Drafts are seen only by their author; a colleague who opens the visit is told that an unsigned consultation note
exists, by whom and since when, never its text (ADR 0016). Only the author can amend their signed note, with
`clinical.amend` and a reason; every signed version is kept and can never be changed. The audit log records who
opened, started, signed or amended, never the text.

### 5e. Diagnoses and prescriptions (05.07-05.09)
Diagnoses, the treatment plan, advice and review are part of the consultation note: whoever may write and sign
a consultation (doctor) records them. Adding medicines also needs `prescription.create` (doctor), checked by the
server on every save and signature. Nursing notes have no diagnoses or medicines. A signed prescription can be
opened for printing by a nurse or doctor of the site; this is audited (`patient.prescription_print`), without the
medicines.
The patient file's All prescriptions page (UX restructure PR 7; a link since ADR 0014, `list_patient_prescriptions`) lists the latest signed
version of each of the patient's consultations with medicines, at the sites the person may access, for nurses and
doctors (`clinical.read` + `clinical.write`); never drafts. Each opening is audited (`patient.prescriptions_open`, with
the count only). The patient page's links are shown by permission: All results with `lab.result.read`, Bills with
`invoice.read`, New bill with `invoice.create`, All prescriptions and Medical history for nurses and doctors. The line under
each visit (ADR 0014, `visits` in `get_patient_clinical`) is for nurses and doctors only, from signed notes and, with
`lab.result.read`, checked results; the others see the date, the type and the doctor.

### 5f. Exam requests, referrals, certificates and documents (05.10-05.13)
These are part of the consultation note. Exam requests need `lab.request`, a referral `referral.create`,
certificates `certificate.issue` (all doctor), checked by the server on every save and signature. Printing a
document of a signed consultation (summary, lab or imaging request, referral letter, certificate) needs
`clinical.read` and `clinical.write` (nurse, doctor) at the site and is audited (`patient.document_print`), never
with the text. A certificate never shows the diagnosis.

### 5g. Chronic disease monitoring (05.15)
Nurses and doctors (`clinical.read` + `clinical.write`) see a patient's follow-up programmes, trend charts and past
diagnoses on the clinical card, and the site's "Chronic follow-up" list with phone numbers (audited as
`clinical.chronic_list`, with the count only). Enrolling, changing targets and ending a follow-up also need
`visit.close_clinical` (doctor) and are audited (`patient.chronic_enrol`, `patient.chronic_update`,
`patient.chronic_end`) with the programme, never the targets. Reception and cashiers do not see this list.

### 5h. Laboratory test catalogue (06.01, 06.02, 06.09)
Every member of the clinic reads the catalogue with prices (`list_lab_tests`). Adding, changing, archiving a test and
linking it to a billing service need `lab.catalog.manage` (owner, clinic admin, lab technician). The price itself
stays with `price.manage` on the billing service. Changes are audited (`lab.test_create`, `lab.test_update`); the
catalogue holds no patient data. The catalogue is in Settings for `lab.catalog.manage`, `lab.worklist.read` or
`lab.request`, and in the Laboratory section (menu shown for `lab.worklist.read`, `lab.walk_in` or `lab.price.manage`).
UAT-50 (`uat-batch3-lab-tests.md`): a test needs a price (0 = free) before the lab can order it; only `lab.price.manage`
or `price.manage` set it, so a technician without the Lab prices add-on prepares the test and someone with it prices it.
An urgent request is never refused for a missing price. No doctor approval of tests. Every member also reads
`list_lab_services_without_test` (priced lab services with no test, flagged on the test list).

### 5i. Lab requests and worklist (06.03-06.05)
A doctor's catalogue tests in a signed consultation become a lab order (needs `lab.request` to put them in the
note). The lab (`lab.specimen.manage`) enters walk-in and outside-prescription requests for a "lab only" visit; a
doctor (`lab.request`) may too. The worklist (`list_lab_worklist`) needs `lab.worklist.read` and access to the site,
and shows only the patient's name, number, sex and age, never the notes. A visit's orders show to nurses and doctors
(`clinical.read` + `clinical.write`) and to the lab. A test still "requested" may be cancelled, with a reason, by the
lab or the doctor who asked. Audit: `patient.lab_order`, `patient.lab_cancel` (counts and source, no test names),
`lab.worklist_open` (counts only), and invoice lines as `invoice.item_add`.

### 5j. Samples, results and flags (06.06-06.08, 06.10)
Opening an order's page (`get_lab_order`) needs `lab.worklist.read` and the site. Taking and rejecting samples need
`lab.specimen.manage`; entering or correcting a result (until validated) needs `lab.result.enter`. The lab sees the
patient's name, number, sex and age (the age and sex choose the normal values). Nurses and doctors see each test's
status and flag (abnormal, critical) on the consultation page, not the values: those come with validation (06.11,
06.13). Audit: `patient.lab_open`, `patient.lab_collect`, `patient.lab_reject`, `patient.lab_result` with the order
number and counts, never test names or values. Saved results are never changed; a correction is a new version.

### 5k. Validation, report, results and revenue (06.11-06.14)
Confirming ("validating") a normal result needs `lab.result.validate` (the lab) or `lab.result.confirm_abnormal`
(doctors). A result that is not normal (abnormal, critical, or not compared: a text result or no normal range) needs
`lab.result.confirm_abnormal`: the lab gets `DOCTOR_CONFIRMS` (UAT-46, `uat-batch2-lab-flow.md`). Doctors open a request
(`get_lab_order`) and list what waits for a doctor (`list_lab_to_confirm`, the site; audit `lab.to_confirm_open`, counts
only), but take no sample and enter no result. With setting D9 on (Settings → Laboratory, `clinic.settings.manage`), the
person who entered a result cannot validate it. Correcting a validated result needs `lab.result.enter` and a reason;
it must then be validated again, and readers keep the last validated version meanwhile. Validated values, the report
(`get_lab_report`) and a visit's results are for the lab and for nurses and doctors (`lab.result.read`,
`clinical.read`, `clinical.write`); the patient's list of results (`list_patient_lab_results`) for nurses and doctors
only. Lab revenue needs `finance.reports.read` (owner) and holds no patient data. Audit: `patient.lab_validate`,
`patient.lab_report`, `patient.lab_results_open`, `clinic.lab_settings`.

### 5k-bis. The lab on its own: walk-ins, payment, delivery (lab redesign, Dec 2026)
The Laboratory section works without the Patients list, so a clinic can run its lab separately.
- **Walk-in** (`create_walk_in_lab_request`, `lab.walk_in`, the site): picks a patient found with `search_lab_patients`
  (name, number or phone; returns name, number, sex, age, phone and the "registered at lab" flag only) or adds a minimal
  one (name, sex, age or date of birth, phone; the clinic's date-of-birth setting applies; a likely duplicate needs a
  confirmation). It opens a "lab only" visit that waits for the lab (`waiting_for = 'lab'`, never the nurse or the
  doctor), or joins the patient's open visit at the site, then the request and its bill. Audit: `patient.register`
  (source lab), `visit.check_in` (source lab), `patient.lab_order`.
- **Pay first:** when the clinic asks patients to pay first, a test with an unpaid bill line cannot be sampled
  (`NOT_PAID`), walk-in or doctor-ordered alike. **Never for an urgent request.**
- **Lab payment** (`take_lab_payment`): `lab.payment.record` (the *Lab payments* add-on) or `payment.record`, for
  "lab only" visits only (`NOT_LAB_VISIT` otherwise). Issues the draft bill and takes the payment (same checks, receipt
  and audit as `record_payment`: `invoice.issue`, `payment.record`). The receipt joins the person's own open register.
- **Cancel a whole request** (`cancel_lab_order`): before any sample, with a reason; the lab or the doctor who asked.
  Audit `patient.lab_cancel`.
- **Delivery** (`record_lab_delivery`): once every test is confirmed or cancelled. `print` is logged for anyone who reads
  results (`lab.worklist.read`, or a nurse or doctor with `lab.result.read`); it is not a handover. `given` ("Given to
  patient", `lab.specimen.manage`) hands it over: the request leaves the worklist. SMS and WhatsApp are refused
  (`NOT_AVAILABLE`) until sending works (TD-217). Audit `patient.lab_deliver` (method only). A walk-in's own visit
  closes when its requests are confirmed and paid, or cancelled (`visit.closed`, source lab).
- **History** (`list_lab_history`, `lab.worklist.read`, the site): requests given to the patient, by patient, test,
  number or date.
- **Doctor's bell** (`list_my_notices`): requests the doctor asked for with results confirmed today (number, time,
  abnormal or critical, patient name with `patient.read`; never test names or values), and how many wait for a doctor.
- **Lab prices** (`set_lab_test_price`): `lab.price.manage` (*Lab prices* add-on, owner) or `price.manage`. A test
  without a billing service gets one named after it. Audit `lab.test_price`.
- The lab still cannot open the clinical file, the Patients list or the patient record (`patient.read`), or register
  a full patient (`patient.create`). Reception completing the record (address, city, occupation or language) clears
  the "registered at lab" flag.
- Only owners give or take away *Lab payments* and *Lab prices* (`OWNER_ONLY`), like the two approver roles.

### 5l. Cash registers (07.05-07.08)
A cashier (`cash_session.open`, `cash_session.close`) opens one register per site with the starting cash, and closes
only their own, counting the drawer without seeing the expected amount first; a difference needs a note. Every receipt
they take at that site while it is open joins it; a cash refund joins the register of the cashier who asked for it.
The owner (`cash_session.reconcile`) checks each closed register, with a note when there is a shortfall or surplus, and
never their own register (docs/04 §4 rule 2). Lists of all registers and the discrepancy report need
`cash_session.reconcile` or `finance.reports.read`; a cashier lists only their own. Registers show receipt numbers and
amounts, never patients. Audit: `cash_session.open`, `cash_session.close`, `cash_session.reconcile`, with amounts only.

### 5m. Expenses and the transaction register (07.01-07.04)
Anyone with `expense.create` (owner, admin, cashier, inventory officer) records an expense; someone with `expense.approve`
(owner) who did not ask for it approves or rejects it, a rejection with a note (docs/04 §4 rule 1). The person who asked
can withdraw it while it waits. An approved expense is paid by someone with `expense.create`; paid in cash, it leaves
the payer's open register. Approvers and `finance.reports.read` see every expense; others see their own and the
approved ones waiting to be paid at their sites. Categories need `clinic.settings.manage`. The transaction register
(the journal of every payment, refund, cancelled receipt and expense) needs `finance.reports.read` and holds no patient
names. Audit: `expense.create`, `.approve`, `.reject`, `.cancel`, `.pay` (number, amount, category, never the
description), `clinic.expense_category`.

### 5n. Suppliers, receivables, payables, statements and export (07.09-07.14)
Anyone with `expense.create` keeps the supplier list, records a supplier bill and pays an approved one (in one or more
parts; cash leaves the payer's open register). Someone with `expense.approve` who did not record the bill approves or
rejects it, a rejection with a note. Receivables (patient invoice and patient numbers, never names), payables, the
revenue and expense statement and the cash flow need `finance.reports.read`. The CSV export for the accountant needs
`data.export` (owner); each export is audited (`finance.export`, with the kind, period and number of lines). Audit:
`supplier.save`, `supplier_bill.create`, `.approve`, `.reject`, `.cancel`, `.pay` (number and amount).

### 5o. Stock catalogue, locations, stock in and out (08.01-08.05, 08.07)
The item catalogue, stock categories and locations are kept by people with `procurement.manage` (inventory officer) or
`clinic.settings.manage` (owner, admin). Stock out needs `stock.movement.post` (inventory officer, nurse,
lab, pharmacist) at the site of the location; stock in also needs `procurement.manage` or the item key for its kind (task 13). Stock on hand and the movements are read with `stock.read` (owner, nurse, doctor,
lab, inventory officer) or by anyone who may move or set up stock, for the sites they can access. Movements are never
changed or deleted. Audit: `stock.category`, `stock.item`, `stock.location`, `stock.in`, `stock.out` (item, quantity,
location, batch or reason). No patient data.

### 5p. Transfers, consumption, lab reagents, adjustments and counts (08.06, 08.08, 08.09, 08.12, 08.13)
Transfers between two locations of the same site need `stock.movement.post` at that site, plus `procurement.manage` or
the item key for the item's kind (task 13: not the nurse). Reagents used per lab test
are set with `lab.catalog.manage` or `procurement.manage`; they leave the site's laboratory location when a test's first
result is saved, and what is missing is listed as a shortfall, never blocking the lab. A rerun or failed test uses
them again when someone with `lab.result.enter` records it (`record_lab_extra_use`, backlog task 15; movements with
source `lab_rerun`; audit `lab.extra_use`). Adjustments (expired, damaged,
lost, correction) and physical counts are asked and entered with `stock.adjust.request` (inventory officer) and decided
with `stock.adjust.approve` (owner) by someone other than the person who asked or submitted (`SELF_APPROVAL`). The
consumption report needs `stock.read`. Audit: `stock.transfer`, `stock.reagents`, `stock_adjustment.request`,
`.approve`, `.reject`, `.cancel`, `stock_count.start`, `.submit`, `.approve`, `.reject`, `.cancel`. Lab consumption
points to the lab test, never to the patient.

### 5q. Alerts, suppliers, purchase orders, goods received, valuation (08.10, 08.11, 08.14-08.17)
Low-stock and expiry alerts are read by anyone who may see stock (`stock.read`, `stock.movement.post`,
`procurement.manage`), for the sites they can access. Suppliers are kept by `procurement.manage` as well as
`expense.create` (one list for Stock and Finance). Purchase orders are drafted, placed, cancelled and closed with
`procurement.manage` at the site; goods are received against a placed order with `procurement.manage` and
`stock.movement.post`. Orders and the value of stock are read with `procurement.manage`, `clinic.settings.manage` or
`finance.reports.read`. Audit: `supplier.save`, `purchase_order.save`, `.place`, `.cancel`, `.close`,
`goods_receipt.create` (numbers, amounts, line counts). No patient data.

### 5r. Dashboards (09.01-09.05)
Everyone lands on **Tableau de bord** after signing in. The server (`dashboard_summary`) returns only the sections the
person may see, as counts with no names or medical content, for today at each site they can access (each site's own
day): reception with `visit.checkin`, `queue.manage` or `appointment.manage` (so doctors and nurses see it too); "my
patients" with `clinical.write` (visits with me, my unsigned notes, my open lab requests); the laboratory with
`lab.worklist.read`; clinic activity with `reports.operational.read` and `clinic.settings.manage` (stock alerts also need
`stock.read`); money with `finance.reports.read`, from the same commands as Finance → Rapports. "Waiting for your
decision" counts each kind only with the permission that decides it, and never the person's own requests. Read only;
nothing is audited.

The landing page is now **Aujourd'hui / Today** (Today v2, `docs/feature-specs/today-v2.md`). It reads one site through
`today_board`, which checks each section on the server: the day's patients, waiting and the patient list with
`visit.checkin`, `queue.manage`, `appointment.manage`, `visit.assign` or `clinical.write`; what is to pay with
`invoice.read`; revenue (cash / mobile money) only with `finance.reports.read`; lab results pending with
`lab.worklist.read` or `clinic.settings.manage`; prescriptions to give out with `pharmacy.dispense`; stock below minimum
with `stock.read` or `stock.movement.post`. The activity feed shows each kind of event only with the matching permission
(queue events with the list's, payments with `invoice.read`, lab results with `lab.worklist.read` or `lab.result.read`,
dispensing with `pharmacy.dispense`): names, numbers and the kind of event, never amounts, tests or medicines. A person
with several roles sees the union. "Needs action" reuses the approval counts of `dashboard_summary`. Read only; nothing
is audited.

**Since ADR 0012 (`screen-standard-phase-2.md`) Today is the board of the day** (the Queue before): seen by whoever works the
board (`queue.manage`, `visit.assign`, `visit.checkin`, `payment.record`, `invoice.bill_later`, `visit.close_clinical`), with only the buttons their permissions allow. Someone who may not take money
reads "Waiting for payment". The page shows no revenue and no activity feed. No permission key changed.

**Since ADR 0015 (`screen-standard-phase-5.md`)** a person starts on the first page of their menu: the laboratory and the pharmacy
no longer see Today. The "Needs action" line is replaced by numbers in the menu (`menu_counts`), each counted on the server with
the permission that handles it, without the person's own requests. **Settings** (with Staff) is in the menu for whoever can change
something there; the others open the price list, the lab tests and the staff list, read-only, from under their name.

**Since ADR 0020 (`09.15-home.md`)** everyone lands on **Home**, one page for all their roles. The **main role**, set in Staff with
`staff.manage` and logged, only decides what comes first there; it gives and takes no permission. Home reads the functions of the pages it links to, each with its own checks. No permission key changed. Home offers Record
expense to the cashier and the owner; `expense.create` is unchanged. The photo of a receipt is added only by the person who recorded the
expense, and opened by whoever may see that expense, each opening logged. `my_clinical_day` gives a doctor or nurse their own unsigned
notes and finished visits, never what a note says. A cashier's Home counts payments and never says how much (07.05).

### 5s. Reports and date-range filters (09.06-09.13)
**Rapports** shows figures for a period (at most one year, each site's own days) and one site or all the sites the
person can access. Owners and clinic admins (`reports.operational.read` with `clinic.settings.manage`) read every
operational report. The other "lim" roles read only the report about their own work: reception (`visit.checkin` without
`clinical.write`) patient volume; doctors (`clinical.write`) their own consultations and diagnoses; the lab
(`lab.worklist.read`) the laboratory report; the storekeeper (`procurement.manage`) stock. Revenue, expenses and balances
owed need `finance.reports.read`. Counts and amounts only: no patient names or numbers; diagnoses are counted, never
linked to a patient. Reading is not audited.
**Exports (09.14):** the Excel file and the print/PDF of a report need `data.export` (owner) and the right to read that
report; each is audited before the file is made (`report.export`, with the report, format, period, site and number of
lines, never the figures). ADR 0001: files are made in the browser.

### 5t. Sweeps and withdrawing your own request (Epic 10: 10.02, 10.03)
**Withdrawing a request** (an expense, a supplier bill, a stock write-off) is for the person who asked, and only while
they still hold the right to ask (`expense.create`; `stock.adjust.request`). A suspended or removed colleague, or one
whose role was taken away, can no longer withdraw what they left; a manager decides it instead. A stock count can be
cancelled only by the person who started it, while they are an active member of that site.
**Sweeps:** `tests/db/access-sweep.test.ts` calls every server command with a real clinic's real records, as each role,
as a suspended colleague, as a person with no clinic and as another clinic's owner holding every role. The result for
each role is the reviewed access matrix, `docs/testing/access-matrix.md`; any change to it fails the tests until it is
reviewed against this document.

### 5u. Second sign-in factor and sign-out after inactivity (01.05)
The authenticator app is **optional** (ADR 0004). Anyone can turn it on in **My account**. A clinic can require it for
the sensitive roles (**Settings → Sign-in security**, `organizations.require_second_factor`, off by default, changed with
`clinic.settings.manage` and audited). These permissions are **sensitive**: when the clinic requires the app, or when
the person turned it on, they count only when the sign-in was confirmed with a 6-digit code from the app: `staff.manage`, `clinic.settings.manage`, `price.manage`, `audit.read`, `data.export`,
`cash_session.reconcile`, `discount.approve`, `refund.issue`, `invoice.void`, `expense.approve`, `stock.adjust.approve`.
The roles that hold them (Owner, Clinic administrator, Discount approver, Refund approver) also count as those roles only
after the code. Before the code, such a person keeps every ordinary permission of their roles. The list lives in the
database (`permissions.requires_second_factor`) and the screens read it, so the two cannot disagree.
Everyone is signed out after 15 minutes without activity, with a one-minute warning.
**Tests:** `tests/db/second-factor.test.ts`, `tests/e2e/second-factor.spec.ts`.

### 5v. Printing the whole record (TD-171)
A patient's request for their record, or a transfer of care, is answered by a **doctor** (`patient.record.export`),
because the printout holds medical content and medical secrecy applies. The permission also needs clinical access, so
giving it to another role never shows medical content to someone who cannot read it on screen. The reason is asked
first and the printout is in the record's access list (audit `patient.record_export`, reason and counts only).
Billing is not in it (TD-179). **Tests:** `tests/db/patient-record-export.test.ts`, `tests/e2e/record-print.spec.ts`.

### 5v-bis. FHIR export and read-only FHIR API (11.13)
Spec: `docs/feature-specs/11.13-fhir-alignment.md`; mapping: `docs/fhir-mapping.md`. The FHIR export of one patient's
record (file and referral summary) needs **`data.export` + `patient.record.export` + clinical access** (ADR 0010): no
role has all three by default; an owner or admin who also has Doctor does. Reason required, audit `patient.fhir_export`
(reason and counts only). The read-only API is **off by default**; only the **owner** turns it on or off
(`set_fhir_api`, audit `clinic.fhir_api`); admins see the setting (`get_fhir_api`, `clinic.settings.manage`). Reading
through it (`fhir_read`, `fhir_search`) needs `patient.read`, the clinic's API on (`FHIR_API_OFF` otherwise), and for
encounters access to the site; encounters carry no medical content. Every answer is audited (`fhir.read`).
**Tests:** `tests/db/fhir.test.ts`, `tests/unit/fhir-api.test.ts`, `tests/e2e/fhir-export.spec.ts`.

### 5v-ter. Government health reporting, DHIS2 (11.12)
Spec: `docs/feature-specs/11.12-dhis2-reporting.md`. Forms, the sites' DHIS2 org unit ids and the monthly reports need
**`report.government.manage`** (owner and clinic admin), and a report only for a site the person can access. Preparing,
counting again and correcting a figure (with a reason, 3-300 characters) are open to both; **approving needs the Owner
role** as well (`PERMISSION_DENIED` otherwise), so the person who prepares is checked by the owner. An approved version
is locked by the database (`REPORT_LOCKED`); a later correction is a new version with a reason. The DHIS2 file (JSON,
CSV) is made only from an approved version and a site with an org unit id; every file and print is audited
(`health_report.export`, with the period, version and format). Reports hold counts only, never names or numbers of
patients. Audit: `facility.org_unit`, `health_report_form.saved` / `.archived`, `health_report.prepared` / `.recounted` /
`.corrected` (line name and reason, not the figure) / `.approved` / `.revised` / `.export`.
**Tests:** `tests/db/health-reports.test.ts`, `tests/unit/dhis2-files.test.ts`, `tests/unit/dhis2-rules.test.ts`,
`tests/e2e/dhis2-reporting.spec.ts`.

### 5w. Setup checklist (01.02)
The "Set up your clinic" list on the dashboard is for people with `clinic.settings.manage` (Owner, Clinic
administrator). `setup_progress` answers yes/no per task only (no names, counts or medical content), from the clinic's
own data. `dismiss_setup_checklist` hides it for the whole clinic and is audited (`clinic.setup_checklist_dismissed`).
Other roles and other clinics get `PERMISSION_DENIED`. **Tests:** `tests/db/setup-checklist.test.ts`,
`tests/e2e/dashboard.spec.ts`.

### 5x. Pharmacy: dispensing, returns, batch recall (11.01)
Giving out the medicines of a signed prescription, and taking medicine back, need `pharmacy.dispense` (pharmacist and owner;
until task 23 also the inventory officer and nurse, decision A, December 2026): `list_pharmacy_queue`, `get_prescription_dispensing`, `list_dispensations`,
`dispense_prescription`, `return_dispensed`, and the board `list_pharmacy_board` (ADR 0014). The person must belong to the site of the consultation, and give out from a
location of kind pharmacy at that site. The pharmacy sees the patient's name, number, sex and age (as the lab), never the phone number
(a whole number typed in the search is compared by the server and not returned), and the
medicines of the latest signed version; never the diagnosis or the rest of the note. Batch recall
(`list_batch_recipients`) needs `pharmacy.dispense` or `clinic.settings.manage` and is audited
(`pharmacy.batch_recall`). A medicine's selling price (`link_item_service`) is set by the pharmacist or the owner
(`medicine.price.manage`). Doctors, cashiers, reception and the lab get `PERMISSION_DENIED`;
another clinic's prescription, item or batch reads as `NOT_FOUND`. Audit: `pharmacy.dispense`, `pharmacy.return` (on the
patient, counts and amounts only), `stock.item_price`. Nurses and doctors see in the patient file whether each medicine
was given. **Tests:** `tests/db/pharmacy-dispensing.test.ts`, `tests/e2e/pharmacy.spec.ts`.

### 5y. Pharmacy counter sales (11.01 part 2)
Selling medicine without a prescription, to a buyer who is not a registered patient, needs `pharmacy.dispense`
(pharmacist and owner since task 23): `create_counter_sale`, `list_counter_sales`, `get_counter_sale`, `hand_over_counter_sale`, `cancel_counter_sale`,
`return_counter_sale`, at a pharmacy location of a site the person belongs to. The money is taken by the cashier, never by
the pharmacy (decision S1, separation of duties): `record_payment` needs `payment.record` as for any bill, and the
cashier's list and bill (`list_counter_bills`, `get_counter_bill`) need the billing view. The pharmacy hands over only a
fully paid sale (S2), and may cancel an unpaid sale only on the day it was made, with a reason (S3); otherwise the usual
cancel and refund requests with a second person apply. Another clinic's sale or bill reads as `NOT_FOUND`. Audit:
`counter_sale.create`, `counter_sale.hand_over`, `counter_sale.cancel`, `counter_sale.return` (on the bill; counts and
amounts only, no medicine or buyer names). **Tests:** `tests/db/counter-sales.test.ts`, `tests/e2e/pharmacy.spec.ts`.

### 5y-bis. A bill for a patient without a visit (backlog 14 Dec 2026, task 9)
"New bill" in the patient file goes on the patient's open visit when there is one. Otherwise `start_patient_bill` opens a
bill for the patient alone at one site (a certificate, a copy of the record, another service of the price list): it needs
`invoice.create` (owner, cashier) and membership of that site; a retry or second click reopens the same draft; a merged
record is refused (`PATIENT_MERGED`). `get_patient_bill` needs the billing view and the site. Lines, discounts, issuing,
payments, cancel and refund requests are the usual commands and permissions. Another clinic's patient or bill reads as
`NOT_FOUND`. Audit: `invoice.create` with `source: patient`. **Tests:** `tests/db/patient-bills.test.ts`,
`tests/e2e/patient-bills.spec.ts`.

### 5z. Patient messages: consent, settings, sender (11.03 part 1)
Recording whether a patient agrees to receive appointment reminders (WhatsApp, no WhatsApp so the clinic calls, or no),
the WhatsApp number (Cameroon mobile only) and the language needs `patient.update`, like the other patient details
(`set_patient_messaging`: since UAT-33 one answer covers reminders and clinic messages; the older
`set_patient_message_consent` and `set_patient_news_consent` were removed, TD-291); the consent history needs `patient.read` (`list_patient_message_consents`). Which
reminders the clinic sends and the evening reminder time need `clinic.settings.manage` (`update_message_settings`).
Every member may see whose name the messages carry (`get_message_sender`: kind and display name, never ids or keys).
Only QlinicPal staff, with the service key, set a clinic's own WhatsApp sender (`set_message_sender`); nobody signed in
can, whatever their role, and the sender table is out of the browser's reach. Audit: `patient.update` (section
`messages`, changed field names only, never the number), `clinic.message_settings`, `clinic.message_sender`. Every
consent decision is also kept in the permanent `patient_message_consents` table (decision D10).
**Tests:** `tests/db/message-consent.test.ts`, `tests/e2e/patient-messages.spec.ts`.

**A message to one patient (TD-293).** Send message on a patient's record (`preview_news`, `send_news` with that
patient's id as the only filter, no saved segment) needs `patient.message` and `patient.read`: owner, clinic admin and
reception. Any other filter, a saved segment, and the list of past sends keep needing the segments rights (owner, clinic
admin). The message reaches the patient only if they agreed to clinic messages, within the monthly budget; the audit
keeps counts only. The segment filters take "To ask again" (`messages = 'ask_again'`, TD-292). **Tests:**
`tests/db/messaging-permission.test.ts`, `tests/e2e/patient-record-uat.spec.ts`, `tests/e2e/segments.spec.ts`.

**Planned reminders (11.03 part 2).** Reminders are planned, moved and cancelled by the database itself, in the same
transaction as the booking, consent or settings change that causes them: no role can write the `notifications` table
and nobody can delete a row (a reminder is cancelled with a reason). Reading a patient's reminders needs `patient.read`
(`list_patient_notifications`; type, times, channel and status only, never message text). Lab technicians, who only have
the limited patient view, do not see them. **Tests:** `tests/db/message-scheduling.test.ts`.

**Sending by hand and the sending log (11.03 part 3).** The reminders due at a site, with the patient's name, number
and WhatsApp number, and marking them sent, called or not answered (`list_messages_to_send`, `mark_message_sent`), and
undoing a mark the same day (`undo_message_sent`) need `appointment.manage` (reception, nurses, doctors) and access to
that site. The sending log (`get_message_log`: counts and failure reasons, no patient names) needs
`clinic.settings.manage` (owner, admin). The monthly count per clinic (`message_usage_summary`) is for QlinicPal staff
with the service key only. Audit: `notification.sent`, `notification.undo` (type, channel, outcome; never a number or
a message). **Tests:** `tests/db/message-sending.test.ts`, `tests/e2e/reminders-to-send.spec.ts`.

### 5z-bis. Opening hours, working hours on the Staff page, walk-ins on the calendar (Appointments v2)
Spec: `docs/feature-specs/appointments-v2.md`. A site's opening hours (`set_opening_hours`) need `clinic.settings.manage`
(owner, admin). Working hours, appointment length and days off are unchanged (`set_clinician_schedule`, `add_time_off`,
`remove_time_off`: `appointment.manage`), now shown on each person's Staff page (`/staff/:id`, read-only without
`appointment.manage`). Staff hours must fall inside the site's opening hours, whoever writes them (database trigger,
`HOURS_OUTSIDE_OPENING`); opening hours cannot shrink under someone's hours (`STAFF_OUTSIDE_OPENING`). Walk-ins and opening
hours come with the calendar (`list_calendar_range`) under the calendar's rights (`appointment.manage` or
`visit.assign`, member of the site): patient name and number, ticket, check-in time, status; no clinical content.
Audit: `facility.opening_hours` (number of open days). **Tests:** `tests/db/appointments-v2.test.ts`,
`tests/e2e/appointments.spec.ts` ("appointments v2").

### 5z-quater. Queue moves: Move back, Move to…, drag, history, stale hours (03.08b)
Spec: `docs/feature-specs/03.08b-queue-moves.md`. No new permission keys. `move_visit_to` (Move back, Move to…, a drop)
needs someone who works the board (`private.can_work_board`) and is a member of the site; Waiting ↔ With doctor needs the
same rights as Call in (`visit.close_clinical`, `triage.record` or the desk); taking a consultation up again from After
consultation needs a clinician (`visit.close_clinical`, `triage.record`) or `queue.manage` / `visit.assign`. Cancel visit
stays `move_visit('cancel')` with `queue.manage`. `list_visit_moves` (History) needs board access at the site; it shows
who moved the card, when, from and to, never clinical content. `set_queue_stale_hours` needs `clinic.settings.manage`.
One patient per doctor holds on every path (the `visits_queue_rules` trigger, `DOCTOR_BUSY` with the doctor's name and the
ticket; the patient's name only for the same site). `close_stale_visits` (service key only) marks appointments
"Did not come" and, since 22 December 2026 (uat-batch1-queue-board.md), closes visits of earlier days still waiting
(Left without being seen) or After consultation (bill due); a visit still With doctor stays for the doctor or the desk
to close (`close_earlier_visit`, `queue.manage` or `visit.assign`, audit `by` = desk, doctor or end_of_day). Audit: `visit.moved` (ticket, from, to, via), `clinic.queue_stale_hours`.
**Tests:** `tests/db/queue-moves.test.ts`, `tests/e2e/queue-moves.spec.ts`.

### 5z-quinquies. One payment gate before the doctor and the sample (03.08d, ADR 0011)
Spec: `docs/feature-specs/03.08d-payment-gate-and-boards.md`. No new permission keys. Every consultation, follow-up and
lab request passes a gate; database triggers refuse a consultation reaching the doctor (`PAYMENT_REQUIRED`) and a sample
being taken without a decision, whatever the command, and the decision columns change only through a decision.
`record_payment_decision` needs membership of the site and, by outcome: **Paid** `payment.record` (owner, cashier), or
`lab.payment.record` for a lab request (Lab payments add-on); **Billed to invoice** `invoice.bill_later` (owner, admin,
reception, cashier); **Emergency, pay later** whoever checks patients in (`visit.checkin`, `payment.record`,
`invoice.bill_later`), `triage.record` or `visit.close_clinical`, or for a lab request `lab.specimen.manage`,
`lab.walk_in` or `lab.payment.record`, with a reason; **Free** at once with `discount.approve` (owner, Discount approver:
a change from ADR 0008, where a second person always approved), otherwise asked of a named approver by whoever checks
patients in (or the lab, for a lab request) and decided with `decide_visit_waiver` by someone else. Already covered
(nothing due, or settled elsewhere) is recorded by the database. Since ADR 0012 a lab request is at To pay as soon as it is
made: no one sends it there, and nothing goes back from To pay; `step_back` needs a reason and the rights
of the move it makes (`move_visit_to`, `reject_lab_sample`). `payment_decisions` and `stage_moves` are not readable by
staff directly. Audit: `payment.gate` (outcome, source, amount), `lab.send_to_payment`, `lab.step_back`.
**Emergency, pay later** is kept as chosen when no price is known (ADR 0016); such visits are in Finance → Unpaid → No bill yet
(`list_unbilled_visits`, same rights and sites as `list_unpaid_invoices`).
**Tests:** `tests/db/payment-gate.test.ts`, `demo-visit-fixes.test.ts`.

#### Check-in at the laboratory (ADR 0018)
No permission changes. The laboratory has no To pay step: whoever may put a lab request on Pay later (reception, the cashier, the lab,
`triage.record`, `visit.close_clinical`) checks it in. An unpaid request needs the payment (`payment.record` or `lab.payment.record`) or
a reason, checked by the server. Undo needs the same rights, and `lab.specimen.manage` for a sample. Finance → Unpaid, for whoever sees
bills, says why and who let it.

#### Check-in on Today (ADR 0019)
No permission changes. Today has no To pay step and the database no longer refuses an unpaid consultation reaching the doctor
(`PAYMENT_REQUIRED`). Whoever checks patients in today does it with `check_in_visit`: with money owed the server wants the payment
(`payment.record`), a reason, Free (asked of an approver, or at once with `discount.approve`) or an invoice (`invoice.bill_later`).
Payment afterwards: `pay_visit` (`payment.record`). Undo, two minutes: whoever may check in. `visit_check_ins` is not readable by staff
directly. Audit: `visit.arrived`, `visit.undo_check_in`.
**Tests:** `tests/db/today-check-in.test.ts`.

#### Results on the Laboratory board (ADR 0012)
A result a doctor asked for leaves **Ready** when that doctor opens it (`get_lab_order`, `get_lab_report`, with the rights they
already need); anyone else opening it changes nothing. "Given to patient" stays with the lab. Finance → Unpaid says what a
bill is for as a kind (consultation, tests, medicines, other), never the test or the medicine: `list_unpaid_invoices`, same rights.

#### Close consultation, follow-ups and backlogs (03.08d pull request 2)
- **Close consultation** (`close_consultation`): `visit.close_clinical` (the doctor), on a consultation or follow-up that is
  With doctor. It may open a lab request (as `create_lab_order`, `lab.request`) and a follow-up.
- **What happens next?** (`finish_consultation`, ADR 0013): `visit.close_clinical`, on a consultation or follow-up that is With
  doctor. Signing also needs what `sign_note` needs, for the caller's own note only; tests need `lab.request`. With "Tests
  today" the note stays a draft: another doctor who takes the patient sees the results and that an unsigned note exists, not its text.
- **Schedule a follow-up** (`schedule_follow_up`): `appointment.manage` (reception, owner, admin) or `visit.close_clinical`.
- **A follow-up's card** (`add_follow_up_card`): whoever checks patients in (`visit.checkin`, `payment.record`,
  `invoice.bill_later`).
- **Backlogs** (`list_backlog`): consultations and follow-ups for whoever sees appointments (`appointment.manage`,
  `visit.assign`); the lab's for `lab.worklist.read`.

### 5z-ter. Queue v2: one visit status, "after the doctor", leaving the queue, the nightly close
Spec: `docs/feature-specs/queue-v2.md`. The queue (`list_queue`) and Today (`today_board`) keep their rights and now
carry the same visit status (`private.visit_journey`). The queue also shows patients after the doctor: the ids of the open
lab request and of the prescription to give out, and whether money is due; no tests, medicines or amounts. Taking an
after-the-doctor patient off the queue (`leave_queue`, "Patient left" / "Close visit, bill unpaid") needs `queue.manage`
or `visit.assign` and membership of the site; the bill is not touched. The nightly close (`close_stale_visits`) runs
with the service key only (not `anon`, not `authenticated`), by the Supabase Cron job `close-old-visits` (database owner;
`jobs-in-database.md`), or by hand with `.github/workflows/close-old-visits.yml`. D12 is
unchanged: with "before the doctor", the doctor's Call waits for payment for every patient, except urgent ones (emergency
care is never blocked). Audit: `visit.left_queue` (reason), `visit.closed` with `by: nightly`. **Tests:**
`tests/db/queue-v2.test.ts`, `tests/e2e/queue-v2.spec.ts`.

### 6. Decisions (defaults approved, December 2026)
| # | Decision | Approved | Changeable later? |
|---|---|---|---|
| D7 | Doctors and nurses can open **any** patient in their facility, with every opening logged | **Yes** | An "assigned patients only" option can be added later as a feature |
| D8 | Discount threshold above which owner approval is required | **10%** of the invoice, or a fixed XAF amount | Clinic setting |
| D9 | Lab results validated by a **second** technician | **Off by default** | Clinic setting (Settings → Laboratory, built in 06.11) |
| D10 | Nurses can issue prescriptions | **No** in the MVP | Possible once clinics can edit roles (after the pilot) |
| D11 | *Accountant* role (read-only finance, exports, no patient data) | **Yes**: add it if Kintsugi uses an outside accountant | Can be added at any time |
| D12 | When patients pay for a consultation (**replaced by ADR 0011, 27 December 2026**: every consultation passes the payment gate; a clinic paid after the visit records Billed to invoice, patient) | **Before seeing the doctor** by default; each clinic chooses (before, or at the end of the visit) | Clinic setting, built with billing (Epic 04). Urgent patients are never held up by payment |

Every settings change is audited.

## Queue flow: the main button, the check before the doctor, bill to invoice

Queue flow (docs/feature-specs/queue-flow.md). One main button per queue column, checked on the server:

- **Next: Doctor** (`advance_visit` from *waiting for the nurse*): `queue.manage`. **Call in** (*waiting for the doctor*):
  `visit.close_clinical`. Both run the same check: when the clinic takes payment before the doctor, the visit must be
  paid or invoiced (`PAYMENT_REQUIRED`; urgent visits are never held), and vital signs must be recorded
  (`VITALS_MISSING`). "Send anyway" (`p_skip_vitals`) skips the vital signs only, never the payment.
- **Close visit** (*after the doctor*): `queue.manage` or `visit.assign`; the bill stays open in Finance.
- **←** (`step_back_visit`): `queue.manage` between the first three columns; from *after the doctor* it reopens the
  visit with the rules of `reopen_visit` (same day, the person who closed it).
- **Take payment** (`take_visit_payment`): `payment.record`; the whole amount due, in cash or Mobile Money, into the
  cashier's open register.
- **Bill to invoice** (`bill_visit_later`): `invoice.bill_later` (owner, clinic admin, receptionist, cashier). Issues
  the bill with who pays (patient, insurer, employer, family account) and an optional date; audited as `invoice.bill_later`.
- **Queue arrival controls** (docs/feature-specs/queue-arrival-controls.md, 20270218000001): anyone at the desk
  (`visit.checkin`, `payment.record` or `invoice.bill_later`) adds a walk-in card (`add_walk_in_card`), removes it
  (`remove_walk_in_card`), and presses **Next** (`arrive_visit`) with **Invoice**, **Free** (the visit's fee is waived:
  a 100 % discount on the draft, or an issued bill with nothing paid is voided; audited with `free_visit`) or
  **Unpaid** (the bill is issued at once and is a debt in Finance → Unpaid). **Pay now** needs `payment.record`.
  `settle_visit` settles an unpaid card later as Invoice or Free. Payment never holds the doctor (`start_visit`).
- **Paying a future appointment early** (docs/feature-specs/appointment-prepay.md, 20270219000001): anyone at the desk
  (`visit.checkin`, `payment.record` or `invoice.bill_later`) stores **Free** on a booked appointment
  (`set_appointment_payment`); **Invoiced** needs `invoice.bill_later`; **Paid** (fee billed and paid now, with a
  receipt) needs `payment.record`. **Cancel** (`appointment.manage`) of a paid appointment asks Refund or Keep as
  credit; Refund raises a refund request itself (no `billing.adjustment.request` needed), decided by an approver as any
  other request (never the person who asked).
- **Finding future appointments** (docs/feature-specs/appointment-access.md, 20270220000001): search results show each
  patient's next appointment (`next_appointments`) only to people who see appointments (`appointment.manage` or
  `visit.assign`); others get nothing, without an error. The patient page's Appointments block uses the same rights.
- **Queue board buttons** (docs/feature-specs/queue-board-buttons.md, 20270221000001): **Send to doctor**
  (`start_visit`) is for the desk (`visit.checkin`, `payment.record` or `invoice.bill_later`), the nurse
  (`triage.record`) or the doctor (`visit.close_clinical`); before, the doctor alone. A doctor who presses it takes the
  patient; anyone else sends the patient to the doctor of the booking or assignment. The lab and the pharmacy cannot.
  Missing vital signs never block it (the screen asks "Send anyway?"). Cancelling an appointment for **Other** needs a
  short note (`cancel_appointment`, `appointment.manage`); the note stays on the appointment's history, not in the audit.

- **Queue services** (docs/feature-specs/queue-services.md, 20270222000001): a walk-in for **Lab, Pharmacy or
  Imaging** (`check_in_service`) gets that service's own number of the day (L-001, P-001, I-001; Consultation C-001).
  The desk (`visit.checkin`, `payment.record` or `invoice.bill_later`) checks in for any service; the lab
  (`lab.walk_in`) for Lab only. Since ADR 0012 nobody checks in for Pharmacy, and Imaging only where the clinic turned it on. The service lists
  (`service_queue`) are for everyone who works the board. **Done** (`finish_service_visit`): Pharmacy for the desk or
  `pharmacy.dispense`; Imaging for the desk, `triage.record` or `visit.close_clinical`; the lab finishes on its
  worklist. Turning services on or off and their letters (`set_queue_services`) needs `clinic.settings.manage`.
- **Finish visit** (docs/feature-specs/finish-visit.md, 20270223000001): `finish_visit` keeps End visit's rights
  (`visit.close_clinical`; `triage.record` for procedure and lab-only visits) and may book the follow-up at a free time
  with the doctor **without** `appointment.manage` (only the follow-up of the visit being finished; the booking checks
  are the same). The doctor reads free times (`list_free_slots`) for that. **Done** on Lab & meds
  (`complete_after_visit`) is for whoever works the board, and only once the lab's tests are finished and the signed
  prescription given out; the lab and the pharmacy can no longer clear their tag before their work is complete.
- **New patient and appointment search** (docs/feature-specs/new-patient-search.md, 20270224000001): "+ New patient"
  in booking and check-in needs `patient.create` (as the quick register). The appointment search
  (`search_upcoming_appointments`) is for those who see appointments (`appointment.manage` or `visit.assign`) and read
  patients (`patient.read`). **Confirm** (`confirm_appointment`) needs `appointment.manage`, like Move and Cancel.
