# Clinic Management System
## Product features, epics & roadmap
Version 0.1 | Draft for approval | December 2026

### Product direction
An affordable, bilingual clinic operating system combining patient care, laboratory workflows, billing, financial control and inventory. Initial market: Cameroon; pilot: Kintsugi Clinics. Target: private outpatient facilities with 3–30 employees. English/French, XAF initially, low-bandwidth operation, printable records and cash/mobile-money recording. Multi-tenant SaaS from inception; multi-branch management later.

### Users
Owner/manager: operational and financial oversight. Receptionist/cashier: registration, queue, billing. Nurse: triage. Doctor: clinical care. Lab technician: samples and results. Inventory officer: stock. Clinic administrator: configuration and access. Platform operator: tenant provisioning without routine access to clinical data.

### Roadmap and feature backlog
Each numbered item is a backlog feature, not a fully specified user story. Implement in order subject to dependencies; security, audit, testing and localization apply throughout. P0 = core pilot; P1 = expansion; P2 = intelligence. All items initially planned.

#### Epic 00 — Product & technical foundation
Priority: P0 | Depends on: None

- **00.01** — Product requirements and scope
- **00.02** — Functional specifications and business rules
- **00.03** — User journeys and workflows
- **00.04** — Technical architecture
- **00.05** — Database schema
- **00.06** — Roles and permissions matrix
- **00.07** — UI/UX design system
- **00.08** — Development environment and GitHub repository
- **00.09** — Testing and deployment strategy

Exit criterion: Approved scope and architecture; offline and isolation prototypes pass.

#### Epic 01 — Platform foundation
Priority: P0 | Depends on: 00

- **01.01** — Application layout and navigation
- **01.02** — Clinic registration and onboarding
- **01.03** — Clinic profile and branding
- **01.04** — Multi-tenant data isolation
- **01.05** — User authentication
- **01.06** — Password recovery
- **01.07** — Employee account management
- **01.08** — Roles and permissions
- **01.09** — Departments and specialties
- **01.10** — Language and currency configuration
- **01.11** — Audit logging
- **01.12** — Backup and recovery infrastructure

Exit criterion: A clinic can onboard staff securely; cross-tenant access tests fail closed.

#### Epic 02 — Patient management
Priority: P0 | Depends on: 01

- **02.01** — Patient registration
- **02.02** — Automatic patient ID generation
- **02.03** — Patient directory
- **02.04** — Patient search and filtering
- **02.05** — Patient profile
- **02.06** — Patient information editing
- **02.07** — Emergency contacts
- **02.08** — Insurance information
- **02.09** — Document attachments
- **02.10** — Duplicate patient detection and controlled merge
- **02.11** — Patient activity and visit history
- **02.12** — Register import, phase 1: add a returning patient from the paper register book (old register number, book, page, page photos, imported history); phase 2: bulk import from a spreadsheet (template, preview, duplicates, error report, undo within 24 h) and from register page photos (optional AI reading, every row checked by a person, page attached to each patient)

Exit criterion: Staff can register and retrieve patients without duplicate IDs or unauthorized access.

#### Epic 03 — Appointments & visits
Priority: P0 | Depends on: 02

- **03.01** — Doctor availability and schedules
- **03.02** — Appointment calendar
- **03.03** — Appointment booking
- **03.04** — Rescheduling and cancellation
- **03.05** — Walk-in patient registration
- **03.06** — Patient check-in
- **03.07** — Patient visit creation
- **03.08** — Patient queue
- **03.09** — Doctor and department assignment
- **03.10** — Visit status management
- **03.11** — Follow-up scheduling
- **03.12** — Visit closure

Exit criterion: A walk-in or booked patient can be checked in, assigned and tracked to closure.

#### Epic 04 — Billing & payments
Priority: P0 | Depends on: 03

- **04.01** — Service catalogue
- **04.02** — Service pricing
- **04.03** — Invoice generation
- **04.04** — Invoice line items
- **04.05** — Cash payments
- **04.06** — Mobile money payment recording
- **04.07** — Card and bank transfer recording
- **04.08** — Partial and split payments
- **04.09** — Outstanding balances
- **04.10** — Discount management and approval
- **04.11** — Refunds and reversals
- **04.12** — Receipt generation and printing
- **04.13** — Patient billing history

Exit criterion: Invoices, receipts and balances reconcile for full, partial and reversed payments.

#### Epic 05 — Clinical management (EMR)
Priority: P0 | Depends on: 03,04

- **05.01** — Triage and vital signs
- **05.02** — Medical history
- **05.03** — Allergies and existing medications
- **05.04** — Clinical consultation workspace
- **05.05** — Symptoms and chief complaints
- **05.06** — Physical examination notes
- **05.07** — Diagnosis and ICD-10 coding
- **05.08** — Treatment plans
- **05.09** — Electronic prescriptions
- **05.10** — Laboratory and imaging requests
- **05.11** — Medical referrals
- **05.12** — Medical certificates
- **05.13** — Consultation summary
- **05.14** — Clinical record signing and amendment history
- **05.15** — Chronic disease monitoring

Exit criterion: Clinician completes and signs a consultation; amendments preserve history.

#### Epic 06 — Laboratory management
Priority: P0 | Depends on: 04,05

- **06.01** — Laboratory test catalogue
- **06.02** — Test pricing and billing integration
- **06.03** — Laboratory request management
- **06.04** — External and walk-in test requests
- **06.05** — Laboratory worklist
- **06.06** — Sample collection and identification
- **06.07** — Sample status tracking
- **06.08** — Test result entry
- **06.09** — Reference ranges and measurement units
- **06.10** — Abnormal and critical result flagging
- **06.11** — Result validation
- **06.12** — Laboratory report generation
- **06.13** — Result availability in patient records
- **06.14** — Laboratory revenue tracking

Exit criterion: Internal or external test request progresses to validated result and linked billing.

#### Epic 07 — Financial management
Priority: P0 | Depends on: 04

- **07.01** — Financial transaction register
- **07.02** — Expense categories
- **07.03** — Expense registration
- **07.04** — Expense approvals
- **07.05** — Cash register opening
- **07.06** — Cash register closing
- **07.07** — Cash reconciliation
- **07.08** — Cash discrepancy tracking
- **07.09** — Accounts receivable
- **07.10** — Accounts payable
- **07.11** — Supplier payment recording
- **07.12** — Revenue and expense statements
- **07.13** — Cash flow reports
- **07.14** — Financial data export

Exit criterion: Cash sessions and expenses reconcile with posted transactions and exceptions.

#### Epic 08 — Inventory & procurement
Priority: P0 | Depends on: 06,07

- **08.01** — Inventory item catalogue
- **08.02** — Inventory categories
- **08.03** — Stock locations
- **08.04** — Stock-in management
- **08.05** — Stock-out management
- **08.06** — Department stock allocation
- **08.07** — Batch and expiry tracking
- **08.08** — Stock consumption tracking
- **08.09** — Laboratory reagent consumption
- **08.10** — Low-stock alerts
- **08.11** — Expiry alerts
- **08.12** — Stock adjustments and wastage
- **08.13** — Physical stock counts
- **08.14** — Supplier management
- **08.15** — Purchase orders
- **08.16** — Goods received tracking
- **08.17** — Inventory valuation

Exit criterion: Stock balances trace to movements, batches and approved adjustments.

#### Epic 09 — Dashboard & reporting
Priority: P0 | Depends on: 02–08

- **09.01** — Management dashboard
- **09.02** — Receptionist dashboard
- **09.03** — Doctor dashboard
- **09.04** — Laboratory dashboard
- **09.05** — Financial dashboard
- **09.06** — Patient volume reports
- **09.07** — Consultation reports
- **09.08** — Laboratory reports
- **09.09** — Revenue by service and department
- **09.10** — Expense reports
- **09.11** — Outstanding balance reports
- **09.12** — Inventory reports
- **09.13** — Date-range filters
- **09.14** — PDF and Excel exports
- **09.15** — Home: the day in short and quick actions for each role

Exit criterion: Authorized dashboards reconcile with underlying records and date filters.

#### Epic 10 — MVP validation & launch
Priority: P0 | Depends on: 01–09

- **10.01** — End-to-end workflow testing
- **10.02** — Role and permission testing
- **10.03** — Cross-clinic data isolation testing
- **10.04** — Financial calculation validation
- **10.05** — Clinical workflow validation
- **10.06** — Offline and synchronization testing
- **10.07** — Performance and low-bandwidth testing
- **10.08** — Mobile and tablet testing
- **10.09** — Security and privacy review
- **10.10** — Backup restoration testing
- **10.11** — Country-specific compliance review
- **10.12** — Staff training
- **10.13** — Pilot deployment
- **10.14** — Feedback and bug resolution

Exit criterion: Clinical, security and compliance sign-off before real patient data.

#### Epic 11 — Platform expansion
Priority: P1 | Depends on: 10

- **11.01** — Pharmacy management (dispensing, sales, returns, batches)
- **11.02** — Radiology and imaging management (orders, scheduling, reports)
- **11.03** — WhatsApp integration
- **11.04** — SMS integration
- **11.05** — Online appointment booking
- **11.06** — Patient portal
- **11.07** — Mobile money provider integration
- **11.08** — Insurance claims management
- **11.09** — Advanced staff management (attendance, leave, payroll)
- **11.10** — Multi-facility management (branch access, stock transfers)
- **11.11** — Consolidated financial reporting
- **11.12** — Government health reporting (DHIS2): configurable monthly forms counted from QlinicPal, corrections with a reason, owner approval, DHIS2 JSON/CSV file and printed form (phase 1, `docs/feature-specs/11.12-dhis2-reporting.md`)
- **11.13** — FHIR R4 alignment: mapping, patient export (file and referral summary), read-only API (Patient, Encounter)

Exit criterion: Each optional module passes its own acceptance and security review.

#### Epic 12 — AI & automation
Priority: P2 | Depends on: 10, relevant 11 modules

- **12.01** — AI medical scribe
- **12.02** — Patient history summarization
- **12.03** — Clinical documentation assistant
- **12.04** — Automated operational reporting
- **12.05** — Financial anomaly detection
- **12.06** — Inventory demand forecasting
- **12.07** — Patient follow-up automation
- **12.08** — AI management assistant

Exit criterion: AI output is permission-scoped, evaluated and human-reviewed.

### Release milestones
| Release | Epics | Outcome |
|---|---|---|
| V0.1 | 00–01 | Secure foundation |
| V0.2 | 02–03 | Digital reception |
| V0.3 | 04 | Billing |
| V0.4 | 05 | EMR |
| V0.5 | 06 | Laboratory |
| V0.6 | 07 | Financial controls |
| V0.7 | 08 | Inventory |
| V0.8 | 09 | Reporting |
| V1.0 | 10 | Approved pilot |
| V2.0 | 11 | Expansion |
| V3.0 | 12 | AI capabilities |

### Feature delivery contract
Before implementation, define feature ID, actor, user story, scope, workflow, business rules, permissions, data changes, UI states, acceptance criteria and dependencies. Implement one vertical slice at a time; review migrations and code; run unit, integration, end-to-end and authorization tests; update documentation; commit to GitHub. Never treat a working screen as proof of backend correctness.

### Cross-module rules
A visit connects clinical encounters, orders and billable services. Payment may occur before or after care according to clinic policy; emergency care must not be blocked by software. Clinical closure and financial settlement are separate states. Signed clinical notes and posted financial transactions cannot be silently overwritten. Reversals and amendments preserve original records. Patient communications require appropriate authorization and consent. No real patient data in AI development prompts or test environments.

### Pilot success measures
Measure baseline and pilot performance: registration time, visit completion rate, receipt coverage, cash reconciliation variance, laboratory turnaround time, stock discrepancy rate, staff adoption and synchronization failures. Agree numeric targets with pilot staff before launch.

### Scope decisions pending
Confirm clinic workflows, consultation pricing, discount authority, clinical sign-off roles, offline device policy, retention requirements, hosting jurisdiction and pilot acceptance targets. Inpatient wards, surgery, emergency department and autonomous diagnosis are excluded. Roadmap is dependency-based, not a calendar estimate; detailed stories and acceptance criteria remain to be written.
