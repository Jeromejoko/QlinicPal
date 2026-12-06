# QlinicPal
## Roles and permissions (feature 00.06)
Version 0.1 | Draft for approval | December 2026

This expands 02-Software-Architecture.md §7. The database side is in 03-Database-Design.md §3–4.5.

---

### 1. In plain words
- **A role is a job.** Examples: receptionist, doctor, cashier. Each role comes with a fixed set of permissions.
- **One person can hold several roles.** An owner who also consults patients gets *Owner* **and** *Doctor*. A receptionist who also takes payments gets *Receptionist* **and** *Cashier*.
- **Medical and money access are separate.** Being the owner or the administrator does **not** automatically let you read consultation notes. Taking payments does not let you read diagnoses.
- **Risky money actions need a second person.** Large discounts, refunds, cancelled invoices, cash shortfalls and expenses are approved by someone other than the person who asked.
- **The database enforces all of this.** Hiding a button is not enough; the server refuses the action.
- **Everything sensitive is logged.**

### 2. Roles shipped with the product

| Role | Who | Default access |
|---|---|---|
| **Owner** | Clinic owner / manager | Everything financial and operational, reports, approvals, audit log. No clinical notes unless also given *Doctor* or *Nurse*. |
| **Clinic admin** | Office manager / IT person | Staff accounts, roles, clinic settings, service catalogue. No clinical notes. No money approvals. |
| **Receptionist** | Front desk | Register and find patients, appointments, check-in, queue. Sees no clinical content. |
| **Cashier** | Whoever takes money | Invoices, payments, receipts, own cash session. Sees billed service names, not diagnoses. |
| **Nurse** | Nurses, nursing aides | Triage and vital signs, allergies, medication list, the clinical record (read), nursing notes. |
| **Doctor** | Physicians, clinical officers | Full clinical record, consultations, diagnoses, prescriptions, lab requests, referrals, certificates, signing. |
| **Lab technician** | Laboratory staff | Lab worklist, samples, result entry and validation. Sees only the demographics needed to identify the patient. |
| **Inventory officer** | Store / pharmacy keeper | Items, stock movements, counts, suppliers, purchase orders. |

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
| `patient.read` (demographics) | ✓ | | ✓ | ✓ | ✓ | ✓ | lim | |
| `patient.create`, `patient.update` | | | ✓ | | ✓ | ✓ | | |
| `patient.merge` | ✓ | | | | | ✓ | | |
| `patient.documents.read` / `.upload` | | | upload | | ✓ | ✓ | | |
| **Visits** | | | | | | | | |
| `appointment.manage` | | | ✓ | | ✓ | ✓ | | |
| `visit.checkin`, `queue.manage` | | | ✓ | | ✓ | ✓ | | |
| `visit.assign` | ✓ | | ✓ | | ✓ | ✓ | | |
| `visit.close_clinical` | | | | | | ✓ | | |
| **Clinical** | | | | | | | | |
| `triage.record` (vital signs) | | | | | ✓ | ✓ | | |
| `clinical.read` | | | | | ✓ | ✓ | lim | |
| `clinical.write` (draft notes) | | | | | own | ✓ | | |
| `clinical.sign` | | | | | own | ✓ | | |
| `clinical.amend` | | | | | own | own | | |
| `prescription.create` | | | | | | ✓ | | |
| `lab.request`, `referral.create`, `certificate.issue` | | | | | | ✓ | | |
| **Laboratory** | | | | | | | | |
| `lab.worklist`, `lab.specimen.manage`, `lab.result.enter` | | | | | | | ✓ | |
| `lab.result.validate` | | | | | | | ✓ | |
| `lab.result.read` | | | | | ✓ | ✓ | ✓ | |
| `lab.catalog.manage` | ✓ | ✓ | | | | | ✓ | |
| **Billing** | | | | | | | | |
| `invoice.read` | ✓ | | lim | ✓ | | | | |
| `invoice.create`, `payment.record`, `receipt.print` | | | | ✓ | | | | |
| `discount.apply` (up to threshold) | ✓ | | | ✓ | | | | |
| `discount.approve` (above threshold) | ✓ | | | req | | | | |
| `invoice.void`, `refund.issue` | ✓ | | | req | | | | |
| `service.catalog.manage`, `price.manage` | ✓ | ✓ | | | | | | |
| **Finance** | | | | | | | | |
| `cash_session.open` / `.close` | | | | own | | | | |
| `cash_session.reconcile` (accept shortfall/surplus) | ✓ | | | | | | | |
| `expense.create` | ✓ | ✓ | | ✓ | | | | ✓ |
| `expense.approve` | ✓ | | | | | | | |
| `finance.reports.read` | ✓ | | | | | | | |
| **Inventory** | | | | | | | | |
| `stock.read` | ✓ | | | | ✓ | ✓ | ✓ | ✓ |
| `stock.movement.post` (in, out, consumption) | | | | | ✓ | | ✓ | ✓ |
| `stock.adjust` (wastage, count corrections) | | | | | | | | req |
| `stock.adjust.approve` | ✓ | | | | | | | |
| `procurement.manage` (suppliers, POs, receiving) | | | | | | | | ✓ |
| **Reports** | | | | | | | | |
| `reports.operational.read` | ✓ | ✓ | lim | | | lim | lim | lim |

Notes:
- **Receptionist `invoice.read` lim:** can see whether a visit is paid, not the line amounts.
- **Lab `patient.read` lim:** name, patient number, sex and age only.
- **Lab `clinical.read` lim:** only the clinical information written on the lab request.
- **Role-scoped reports (lim):** each role sees only reports about its own work. A doctor sees their own consultations, the lab sees lab turnaround, and so on.

### 4. Rules that cut across roles
1. **No self-approval.** The person who requests a discount above the threshold, a void, a refund, an expense or a stock adjustment cannot approve it. This holds even if they hold the approving role, for example an owner who is also the cashier.
2. **Cash sessions:** a cashier can only see and close their own session. Only an owner can accept a shortfall or surplus, and that owner must not be the cashier of the session.
3. **Signing:** only the author can sign a clinical note. Once signed, it can only be amended, and every amendment keeps the previous version.
4. **The last owner cannot be removed or demoted.**
5. **Giving someone a clinical role** (Doctor, Nurse, Lab) requires their professional registration number, if one applies. The owner is notified of every role change.
6. **Nobody can grant a permission they do not have themselves,** except the owner.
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

The no-self-approval and last-owner rules get their own tests.

### 6. Decisions needed from you
| # | Question | Proposed default |
|---|---|---|
| D7 | Can doctors and nurses open **any** patient in their facility, or only patients assigned to them? | **Any patient in their facility**, with every opening logged. Assignment-only access is too rigid for small clinics and risky in emergencies. |
| D8 | Discount threshold above which owner approval is required | **10%** of the invoice, or a fixed XAF amount set per clinic |
| D9 | Must lab results be validated by a **second** technician? | **Off by default**, switchable per clinic. Small labs often have one technician on shift. |
| D10 | Should nurses be able to issue prescriptions (e.g. for standing orders)? | **No** in the MVP |
| D11 | Is an *Accountant* role needed (read-only finance, exports, no patient data)? | **Yes**: add it if Kintsugi uses an outside accountant |
