# Clinic Management System
## Software architecture & technical design
Version 0.1 | Proposed architecture | December 2026

### 1. Purpose and design principles
Support small outpatient clinics in Cameroon first, then other African markets. Prioritize patient safety, tenant isolation, financial integrity, maintainability, low bandwidth, bilingual UX and reliable recovery. This is a proposed design, not an implemented or certified system. See 01-Product-Features-and-Epics.md for feature IDs.

### 2. Architecture decisions
| Area | Proposed choice | Rationale |
|---|---|---|
| Architecture | Modular monolith | Avoid premature microservices; enforce domain boundaries |
| Frontend | React, TypeScript, Vite, Tailwind, shadcn/ui | Compatible with typical Lovable workflows |
| Backend | Supabase PostgreSQL, Auth, Storage, Edge Functions | Managed infrastructure and transactional database |
| Data access | RLS-protected queries; server commands/RPC for mutations | Centralize sensitive business rules |
| Hosting | Static frontend on Vercel or approved equivalent | Low operational overhead; region subject to review |
| Offline | PWA with constrained encrypted local queue | Limited connectivity without uncontrolled replication |
| Source control | GitHub; Claude Code and Lovable | Versioned changes and independent review |
| Testing | Vitest, Playwright, SQL/RLS integration tests | Test business logic, workflows and isolation |
| Monitoring | Sanitized logs, metrics and error tracking (errors: `public.app_errors`, ADR 0003) | Avoid disclosure of health data |

### 3. Logical system architecture
```text
Clinic staff browser / PWA
        | HTTPS + authenticated session
        v
React application (role-specific UI)
        |                         |
        | authorized reads        | validated commands
        v                         v
Supabase API + RLS       Edge Functions / SQL RPC
        |                         |
        +-----------+-------------+
                    v
          PostgreSQL transactions
          domain tables + audit + outbox
                    |
          private object storage
                    |
          background worker / scheduler
                    v
          approved messaging / payment providers
```
Authentication uses Supabase Auth; the database is the authoritative source. External integrations run server-side with secrets held outside source code. Workers consume an outbox with retry and deduplication. No service-role key in the browser. Do not send medical content to telemetry or AI tools.

### 4. Domain boundaries
| Domain | Ownership | Epic |
|---|---|---|
| Identity & tenancy | Organizations, facilities, memberships, roles | 01 |
| Patient registry | Demographics, identifiers, contacts | 02 |
| Scheduling & visits | Appointments, queues, visits | 03 |
| Billing | Services, invoices, payments, allocations | 04 |
| Clinical | Encounters, observations, diagnoses, prescriptions | 05 |
| Laboratory | Orders, specimens, results, validation | 06 |
| Finance | Cash sessions, expenses, journals | 07 |
| Inventory | Items, lots, movements, procurement | 08 |
| Reporting | Read-only views and authorized aggregates | 09 |
| Expansion | Pharmacy, imaging, messaging, branches | 11 |
| Intelligence | Consent-aware, scoped AI services | 12 |

### 5. Conceptual database design
All tenant-owned records include organization_id; facility-scoped records also include facility_id. UUID primary keys; human-readable patient/receipt identifiers scoped to tenant or facility. Use composite foreign keys to prevent cross-tenant references. Store timestamps in UTC and display in facility timezone. Monetary amounts use integer minor units with ISO currency codes (XAF has zero decimal places). Quantities use fixed precision decimals. Never use floating-point for money.

| Tables | Key relationships / purpose |
|---|---|
| organizations, facilities | Organization 1:N facilities |
| profiles, memberships, roles, permissions, role_permissions | Auth user to tenant membership and role; facility scope |
| patients, patient_identifiers, contacts, patient_documents | Organization 1:N patients; patient 1:N identifiers/documents |
| appointments, visits, queue_events | Patient 1:N visits; appointment optionally links to visit |
| encounters, observations, diagnoses, prescriptions, prescription_items | Visit 1:N encounters; encounter 1:N clinical records |
| clinical_versions, signatures | Immutable signed versions and amendments |
| lab_catalog, lab_orders, lab_order_items, specimens, lab_results | Visit 1:N orders; order 1:N items; items link to specimens and result versions |
| services, price_versions, invoices, invoice_items | Visit 1:N invoices; line item snapshots price and service |
| payments, payment_allocations, refunds | Payments N:M invoices through allocations; reversal references original |
| cash_sessions, expenses, journal_entries, journal_lines | Balanced postings; cash sessions link cashier and facility |
| suppliers, purchase_orders, purchase_order_items, goods_receipts | Procurement and receiving |
| inventory_items, stock_locations, stock_lots, stock_movements | Item 1:N lots; movements reference lot/location and source transaction |
| audit_events, outbox_events, idempotency_keys | Traceability, asynchronous delivery and duplicate protection |

Conceptual model only: detailed column definitions, constraints, indexes and migration SQL must be approved before each domain is implemented. Clinical and financial records should not use generic hard-delete operations. Retention and legally required erasure need a controlled policy.

### 6. API and business rules
Use versioned commands with schema validation, authenticated actor, tenant context derived from membership, request ID and idempotency key. Example operations: create_patient, check_in_visit, issue_invoice, record_payment, sign_encounter, validate_lab_result, close_cash_session, post_stock_movement. Return structured error codes and field errors; use cursor pagination for large lists. Validate state transitions on server. Transactions must atomically write business changes, audit events and outbox events where needed.

Visit: planned → checked_in → in_care → clinically_closed; cancelled is a controlled alternative. Invoice: draft → issued → partially_paid / paid; void or credit through authorized adjustment. Lab order: requested → collected → processing → validated; rejected specimens require recollection. Clinical record: draft → signed → amended (new version). Financial status does not automatically close a clinical visit. Payment and stock posting use locking or atomic constraints to prevent double spending and negative stock; authorized exceptions must be explicit.

### 7. Identity, access and tenant isolation
| Role | Default scope |
|---|---|
| Owner / manager | Financial and operational reporting; no automatic clinical-note access |
| Clinic admin | Staff, roles and configuration; no automatic clinical-note access |
| Receptionist / cashier | Demographics, visits, invoices, payments; minimal clinical visibility |
| Nurse | Assigned patient triage and relevant clinical information |
| Doctor | Authorized patient clinical records, orders and signing |
| Lab technician | Assigned orders, specimens and results; minimal necessary demographics |
| Inventory officer | Stock, suppliers and procurement |
| Platform operator | Tenant provisioning; exceptional audited support access only |

RLS enabled on all exposed tenant tables and storage objects; default deny. Enforce membership and facility scope in SQL and server commands, not UI alone. Validate permissions for every action and resource. Separate clinical access from financial/admin access. MFA for privileged users (built in 01.05, optional since ADR 0004: when the clinic requires it or the person turned it on, the sensitive permissions in `permissions.requires_second_factor` count only in a session confirmed with an authenticator code, checked in `app.has_permission`/`app.has_role`); sign-out after 15 minutes without activity; session expiry and revocation; no shared accounts. Log access to sensitive records, exports, role changes, clinical amendments and financial reversals. Audit events append-only to normal users; protect logs against tampering. Emergency access, if required, must be separately designed and audited.

### 8. Offline and low-bandwidth strategy
Do not assume Supabase provides offline synchronization automatically. Prototype early in Epic 00. Cache application shell and non-sensitive reference data. For approved managed devices only, allow a minimal encrypted queue of draft registration or triage entries after device/security assessment. Do not cache entire patient charts. Disable offline clinical signing, result validation, refunds, final payment posting and stock posting initially. Clearly display offline, pending, synced and conflict states; never claim an unsynced transaction is posted.

Pilot decision (ADR 0002): no offline data entry; a lost connection is announced, repeated requests are never recorded twice, and the clinic follows the paper downtime procedure (`docs/runbooks/downtime.md`). Low bandwidth (10.07): each screen and each language is downloaded only when first needed, built files are cached for a year, and CI fails if the first download goes over its size budget (`npm run size`; budgets in `docs/feature-specs/10.07-10.08-performance-mobile.md`). Every screen must fit a 360 px phone and keep tap targets of at least 24 px (`tests/e2e/mobile.spec.ts`).

Use client-generated UUIDs, idempotency keys, record versions and ordered retry. Server revalidates permissions and constraints on reconnect. Conflicts in identity, clinical or financial data require human review; no silent last-write-wins. Define device enrollment, encryption key lifecycle, local expiry, logout purge and lost-device response. Browser storage has limitations; if secure offline persistence cannot be demonstrated, use approved paper downtime procedures or a separately engineered local application. Test interruptions, duplicate retries and multi-device conflicts.

### 9. Financial and inventory integrity
Separate invoice amounts, actual cash received, refunds and expenses. Allocate payments explicitly to invoices. Post balanced journal entries for financial events; use immutable posted records and reversal entries. Cash reconciliation compares expected cash to counted cash, excluding noncash payment methods. Inventory is a movement ledger; stock balances derive from receipts, consumption, transfers and adjustments. Track batches and expiry, with configurable consumption rules and approved wastage. Do not present basic operational reports as statutory accounting statements without accountant review.

### 10. Integrations and localization
Record cash, mobile money, card and bank payments manually in MVP; later integrate MTN/Orange or country-specific providers via adapters. Verify signed webhooks, reconcile provider references, deduplicate callbacks and never trust client payment confirmation. Messaging uses consent-aware templates and minimal content; sensitive results via authenticated access, not plaintext messages. Support English/French translation keys, XAF initially, locale-aware dates and printable A4 documents. Map clinical data to FHIR resources where needed; ICD-10 version and licensing to be confirmed. DHIS2 and government reporting are country-specific later integrations.

### 11. Repository and AI development rules
```text
/docs/                 approved product and architecture documents
/src/features/         domain-specific UI and logic
/src/components/       shared design system
/src/lib/              typed API client, auth, localization
/supabase/migrations/  reviewed versioned SQL migrations
/supabase/functions/   server commands and integrations
/tests/                unit, integration, RLS and end-to-end tests
/CLAUDE.md             project instructions and constraints
```
Use GitHub as source of truth. Lovable can implement UI slices; Claude Code can implement and review code, migrations and tests. One feature branch per backlog item. Never regenerate existing modules without approval. No production secrets or real patient records in prompts, screenshots, fixtures or logs. Require review of migrations, RLS, dependency changes and clinical/financial logic. Maintain architecture decision records for deviations.

### 12. Deployment, reliability and observability
Separate development, staging and production projects with distinct credentials; synthetic data only outside production. CI runs lint, type checks, tests, migration checks and dependency scans. Deploy staging first; production requires approval and rollback plan. Use backward-compatible migrations; test restoration before destructive changes. Private storage with short-lived signed URLs and file validation. TLS in transit, provider encryption at rest, secret rotation and least privilege. Monitor uptime, latency, error rates, sync failures, queue backlog and backup success without patient identifiers or clinical text.

Proposed pilot targets (not measured): 99.5% monthly availability; p95 common read response under 2 seconds on agreed representative network; recovery point objective 24 hours or better; recovery time objective 4 hours or better. Validate backup frequency and point-in-time recovery against selected provider plan and clinical risk. Maintain encrypted backups and regularly test restore. Establish incident response, downtime workflow and breach notification responsibilities.

### 13. Testing and release gates
Every feature: unit tests, server validation, permission tests, tenant isolation, UI states, accessibility and regression tests. Critical scenarios: cross-tenant IDs and storage URLs, revoked staff access, duplicate payment requests, concurrent stock movements, incorrect result units, amended signed notes, offline conflicts and failed backups. Clinical workflows require clinician approval; financial calculations require accountant/manager review. Before pilot: independent security review, privacy impact assessment, country-specific legal review, restore drill, staff training and incident procedures. No real patient data until these gates pass.

### 14. Open decisions and risks
| Decision / risk | Required action |
|---|---|
| Hosting and cross-border health data | Confirm Cameroon requirements, vendor terms, region and contracts with qualified local counsel |
| Offline feasibility | Prototype device security and sync before committing to scope |
| Clinical workflows | Validate roles, signing, critical result escalation and downtime with clinicians |
| Financial controls | Confirm cash handling, discount/refund approval and accounting rules |
| Provider costs | Validate hosting, backup, messaging and support costs against target pricing |
| Data retention | Approve retention, access, export, correction and deletion policy |
| AI features | Defer until privacy, clinical evaluation, consent and provider review. Exception: AI reading of register photos (ADR 0009), with the review settled in December 2026, every row checked by a person, and its accuracy measured in a pilot |

### 15. Implementation order
Epic 00: validate architecture and offline/tenant prototypes. Epic 01: auth, tenancy, migrations, audit, backups and app shell. Epics 02–06: patient registry, visits, billing, clinical and lab vertical slices. Epics 07–09: finance, inventory and reporting. Epic 10: controlled pilot after release gates. Epics 11–12: expansion and AI. Security and testing are continuous, not postponed to Epic 10.
