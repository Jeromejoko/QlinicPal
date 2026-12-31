# QlinicPal
## Database design (feature 00.05)
Version 0.1 | Draft for approval | December 2026

This turns the conceptual model in 02-Software-Architecture.md §5 into concrete rules and tables.
- **Epic 01 (platform foundation) and Epic 02 (patients)** are specified column by column, because they are built first.
- **Later domains** are specified at the level of keys and constraints. Their full columns get approved before their epic starts, as the architecture document requires.

Permissions are specified in 04-Roles-and-Permissions.md. Open questions are in §10.

---

### 1. In plain words
- **Clinic data never mixes.** Every clinic's data lives in the same database, but every row is stamped with the clinic (organization) it belongs to. The database itself refuses to show or link a row to anyone outside that clinic. The app screens are not what enforces this.
- **Nothing important is erased.** Signed notes, issued invoices, payments and stock movements are never edited or deleted. Mistakes are corrected with a new record that points to the original.
- **Every sensitive action leaves a trace.** An append-only audit log records who did what and when.
- **Money is exact.** Amounts are whole numbers in the currency's smallest unit (for XAF, the franc), never decimals.
- **Numbers people see are tidy.** Patients and receipts get short readable numbers per facility, such as `ESP-000123`. Each clinic chooses its own short code (here `ESP`, for an example "Clinique Espoir") when it signs up. Internally, every record also has a long unique ID.

---

### 2. Conventions (apply to every table)

| Topic | Rule |
|---|---|
| Primary key | `id uuid` (default `gen_random_uuid()`). Clients may supply their own UUID so that offline drafts keep their identity. |
| Tenant column | Every tenant-owned table has `organization_id uuid not null`. Facility-scoped tables also have `facility_id uuid not null`. |
| Cross-tenant safety | Every tenant table has `unique (organization_id, id)`. Foreign keys between tenant tables are **composite**: `foreign key (organization_id, patient_id) references patients (organization_id, id)`. This makes it impossible to link a row to another clinic's row, even through a bug. |
| Timestamps | `timestamptz`, stored in UTC. Standard columns: `created_at`, `created_by`, `updated_at`, `updated_by`. Display uses `facilities.timezone` (e.g. `Africa/Douala`). |
| Money | `bigint` minor units + `currency char(3)`. Check `amount >= 0` where negatives make no sense. Never `numeric`/`float` for money. |
| Quantities | `numeric(14,3)` (stock, doses). |
| Concurrency | `row_version integer not null default 1`, incremented on every update. Updates must send the version they read; a mismatch is a conflict, never a silent overwrite. |
| Status fields | `text` with a `check` constraint listing allowed values, plus a transition check in the server command. |
| Deletion | No hard delete for clinical, financial, stock or audit rows. Reference data (services, items, rooms) gets `archived_at` instead. |
| Text | Names and notes are `text` with length checks. Store user input as typed. Search uses normalized helper columns (see §5.2). |
| Naming | `snake_case`, plural table names, `<entity>_id` for foreign keys. |
| Schemas | `public`: tables exposed to the API, with RLS. `app`: helper functions. `private`: internal tables (counters, idempotency, outbox), never exposed to the API. |

---

### 3. How isolation and permissions are enforced

1. **Row Level Security (RLS) is on for every exposed table, with no default access.** A table without a policy returns nothing.
2. **Helper functions** live in the `app` schema. They are `security definer` and `stable`, and read the signed-in user's memberships:
   - `app.is_member(org uuid)`: the user has an active membership in this organization.
   - `app.has_permission(org uuid, permission text)`: one of the user's roles grants this permission (see 04-Roles-and-Permissions.md).
   - `app.can_access_facility(org uuid, facility uuid)`: the membership is for all facilities or includes this one.
3. **Reads:** a policy combines the checks. Example (illustrative):
   ```sql
   create policy patients_select on public.patients for select
     using (app.has_permission(organization_id, 'patient.read'));
   ```
4. **Writes go through server commands, not direct table writes.** Most tables have no insert/update/delete policy for normal users. Changes happen in SQL functions (RPC) or Edge Functions. In one transaction, each such function:
   - checks the permission
   - validates the input and the state transition
   - writes the change
   - writes the audit event
   - writes the outbox event, if needed
   - records the idempotency key
5. **Suspended or removed staff lose access immediately.** The helper functions check `memberships.status = 'active'` on every query, not only at login.
6. **Tests:** every table gets automated tests that try to read and write another clinic's data and must fail (Vitest acting as real users against the real migrations, `tests/db/`).

---

### 4. Epic 01: platform foundation tables (detailed)

#### 4.1 `organizations`: a customer clinic business (the tenant)
| Column | Type | Notes |
|---|---|---|
| id | uuid pk | |
| name | text not null | Legal or trading name |
| slug | text unique not null | Short code used in URLs and default number prefixes |
| country_code | char(2) not null | `CM` for the pilot |
| default_currency | char(3) not null | `XAF` |
| default_locale | text not null | `fr-CM` or `en-CM` |
| status | text not null | `trial`, `active`, `suspended`, `closed` |
| setup_checklist_dismissed_at | timestamptz | When the dashboard's setup list was hidden (01.02); null = shown |
| created_at, updated_at, row_version | | |

#### 4.2 `facilities`: a physical site of an organization
| Column | Type | Notes |
|---|---|---|
| id | uuid pk | |
| organization_id | uuid not null → organizations | |
| name | text not null | |
| code | text not null | Prefix for patient and receipt numbers, e.g. `ESP`. Chosen by the clinic at onboarding (01.02): 2–6 capital letters or digits, suggested from the clinic name. Unique within the organization; two different clinics may use the same code, because their numbers never mix. Changing it later affects only new numbers; existing numbers are never rewritten. |
| timezone | text not null | IANA name, e.g. `Africa/Douala` |
| address, phone, email | text | Printed on receipts and reports |
| archived_at | timestamptz | |

Even with one site, every clinic has one facility. This makes multi-branch (11.10) an addition rather than a rewrite.

#### 4.3 `profiles`: a person who can sign in
| Column | Type | Notes |
|---|---|---|
| id | uuid pk → `auth.users.id` | Created by Supabase Auth |
| full_name | text not null | |
| phone | text | |
| preferred_locale | text | Overrides the organization default |
| created_at, updated_at | | |

A profile is not tenant-owned: one person can work at two clinics. What they can see depends on their memberships.

#### 4.4 `memberships`: a person's employment at an organization
| Column | Type | Notes |
|---|---|---|
| id | uuid pk | |
| organization_id | uuid not null | |
| user_id | uuid not null → profiles | `unique (organization_id, user_id)` |
| status | text not null | `invited`, `active`, `suspended`, `removed` |
| all_facilities | boolean not null default true | If false, see `membership_facilities` |
| job_title | text | Display only; permissions come from roles |
| professional_reg_no | text | E.g. medical council number, printed on prescriptions and certificates |
| invited_by, invited_at, activated_at, removed_at | | |

`membership_facilities (organization_id, membership_id, facility_id)` restricts a person to some sites.

#### 4.5 Roles and permissions
| Table | Purpose |
|---|---|
| `permissions (key text pk, description, category)` | Fixed list defined by us, e.g. `patient.read`, `invoice.void`. Global, not per clinic. |
| `roles (id, organization_id null, key, name, is_system)` | `organization_id` is null for the standard roles we ship (doctor, nurse and so on). Clinics may get custom roles later. |
| `role_permissions (role_id, permission_key)` | Which permissions each role has |
| `membership_roles (organization_id, membership_id, role_id)` | A person can hold several roles, e.g. owner **and** doctor. `memberships.main_role_key` says which one leads on Home: an order, never a permission |

#### 4.5b `app_errors` (TD-016)
Cleaned error reports, one row per fingerprint per day with a counter. A platform table with no clinic and no person:
RLS on and no access for signed-in people; written only through `report_client_error` (signed-in browser) and
`report_server_error` (server functions); counted for the daily check by `error_summary()` (service key only, three
counts, TD-181). Kept 90 days. ADR 0003, `docs/runbooks/error-monitoring.md`.

#### 4.6 `departments` and `specialties` (01.09)
`departments (id, organization_id, facility_id, name, archived_at)` and
`specialties (id, organization_id, name, archived_at)`, plus `membership_specialties`.

#### 4.7 Audit, idempotency, outbox
| Table | Key columns | Rules |
|---|---|---|
| `audit_events` | id, organization_id, facility_id, occurred_at, actor_user_id, action (e.g. `invoice.void`), entity_type, entity_id, request_id, summary jsonb | Insert-only. No update/delete policy for anyone, and a trigger rejects updates. **Never stores clinical text**: only which fields changed. Clinical content lives in its versioned tables. Readers need `audit.read`. |
| `private.idempotency_keys` | organization_id, key, command, request_hash, response jsonb, created_at | `primary key (organization_id, key)`. A repeated request returns the stored response instead of acting twice, e.g. a double-tapped "Record payment". Expires after 7 days. |
| `private.outbox_events` | id, organization_id, topic, payload jsonb, created_at, processed_at, attempts | Written in the same transaction as the business change. A background worker delivers events (SMS, emails, webhooks later). |

**Tamper evidence (proposed):** each audit row stores a hash of its content plus the previous row's hash for that organization. A daily job checks the chain.

#### 4.8 Readable number sequences
`private.number_sequences (organization_id, facility_id, kind, period, next_value)`
- `kind` is `patient`, `receipt` or `invoice`. `period` is the year for receipts and invoices, and `all` for patients.
- A number is taken inside the same transaction that creates the record, using `select … for update`. If the transaction fails, the number is not used. **Receipt and invoice numbers therefore have no gaps,** which auditors usually require.
- Formats: patient `ESP-000123`; invoice `ESP-INV-2027-000045`; receipt `ESP-REC-2027-000045`. Facility code + kind + year + zero-padded number. `ESP` stands for whatever code the clinic chose; nothing is fixed to any one customer.

#### 4.9 Storage (documents and logos)
- One private bucket. Object paths start with the organization ID: `org/<organization_id>/patients/<patient_id>/<document_id>`.
- Storage RLS policies check that the first path segment matches an organization where the user has the right permission.
- Files are downloaded only through short-lived signed URLs.

---

### 5. Epic 02: patient tables (detailed)

#### 5.1 `patients`
| Column | Type | Notes |
|---|---|---|
| id | uuid pk | |
| organization_id | uuid not null | Patients belong to the organization, so all its branches can see the same patient |
| registered_facility_id | uuid not null | Where first registered |
| patient_number | text not null | `unique (organization_id, patient_number)`. Never reused. |
| family_name | text not null | |
| given_names | text not null | |
| sex | text not null | `female`, `male`, `other`, `unknown` |
| date_of_birth | date | Nullable when unknown |
| dob_is_estimated | boolean not null default false | For when only the age is known |
| phone_primary, phone_secondary | text | Stored in international format (+237…) |
| address_text, city | text | |
| preferred_language | text | `fr`, `en` |
| occupation | text | |
| status | text not null | `active`, `deceased`, `merged` |
| merged_into_patient_id | uuid | Set when this record was merged into another (02.10). Never deleted. |
| search_name | text not null | Lowercased, accents removed: "Ngo Bilong Hélène" → "ngo bilong helene". Kept up to date by a trigger. |
| created_at/by, updated_at/by, row_version | | |

Indexes: `(organization_id, patient_number)`; a trigram index on `search_name`; `(organization_id, phone_primary)`.

#### 5.2 Related patient tables
| Table | Purpose and key rules |
|---|---|
| `patient_identifiers` | National ID card, passport, insurance member number. `(organization_id, patient_id, type, value)`; unique per `(organization_id, type, value)`. |
| `patient_contacts` | Emergency contacts and next of kin: name, relationship, phone, is_emergency. |
| `patient_insurance` | Insurer, policy number, coverage %, valid from/to. Details are finalized in Epic 04. |
| `patient_documents` | Metadata for uploaded files: type, file name, storage path, size, uploaded_by. The file itself lives in storage. |
| `patient_merges` | Record of each merge: kept patient, merged patient, who, when and why. Merges can only be undone by an authorized user, and the record is never deleted. |

---

### 6. Later domains (keys and constraints; full columns approved before each epic)

| Domain | Tables | Essential constraints |
|---|---|---|
| Visits (03) | appointments, visits, queue_events, payment_decisions, stage_moves, visit_check_ins | `visits.status` ∈ planned, checked_in, in_care, clinically_closed, cancelled. Visit has `facility_id`, `patient_id`, `assigned_clinician_id`, `department_id`. Financial status is a separate column. 03.08d: one append-only `payment_decisions` row per visit gate and per lab request gate (`visits.gate_outcome`, `lab_orders.gate_outcome` and `lab_orders.board_stage` are kept from it by the database); `stage_moves` logs every stage change (who, when, from, to, reason). `visits.at_lab_since` (ADR 0013): sent for tests from With doctor, back in Waiting with the same number; cleared when the patient is seen again. `follow_ups.due_on` is optional (To schedule); `follow_ups.lab_order_id` / `lab_results_needed` link a follow-up to the lab request it waits for; `arrived_visit_id` is the visit it became; a `walk_in_cards` row may be a follow-up's card (`follow_up_id`, `visit_type`, `membership_id`). ADR 0019: payment is no step of a visit; `visit_check_ins` is the append-only log of check-ins and undos, with the bills, the amount left to pay, the reason and who. |
| Billing (04) | services, price_versions, visit_type_services, invoices, invoice_items, payments, payment_allocations, refunds | Invoice lines **copy** the price at the time of billing. `visit_type_services` names the service each type of visit bills at check-in (a trigger on `visits` opens the draft with it). An invoice is for a visit (`kind` visit), a pharmacy counter sale (counter: no visit, no patient) or a patient without a visit (patient: a certificate, a copy of the record; one draft per patient and site). Sum of allocations ≤ payment amount, and sum of allocations to an invoice ≤ invoice total, both checked under a row lock. Issued invoices are immutable; voids and credits are new rows. |
| Clinical (05) | encounters, observations, diagnoses, prescriptions, prescription_items, clinical_versions, signatures | A signed version is immutable. An amendment creates a new version pointing to the previous one. Observations store a code, value and unit. |
| Laboratory (06) | lab_catalog, lab_orders, lab_order_items, specimens, lab_results, lab_check_ins | A note may have several requests (`lab_orders.note_id` is no longer unique, ADR 0013). A result has value, unit and reference range copied at entry. A validated result is immutable; corrections are new versions. ADR 0018: `lab_orders.checked_in_at` moves a request from Requested to Take sample, whatever the payment; `lab_check_ins` is the append-only log of check-ins and undos, with the amount left to pay, the reason and who. |
| Finance (07) | cash_sessions, expense_categories, expenses, suppliers, supplier_bills, supplier_payments, journal_entries, journal_lines | One open cash session per cashier per facility (partial unique index). For each journal entry, sum(debits) = sum(credits) (checked by a deferred constraint trigger). |
| Inventory (08) | stock_categories, inventory_items, stock_locations, stock_lots, stock_movements, lab_test_reagents, stock_shortfalls, stock_adjustments, stock_counts, stock_count_lines, suppliers, purchase_orders, purchase_order_items, goods_receipts | `stock_categories.kind` (medicine, consumable, lab, equipment, other) says what a category holds; a medicine is an item in a `medicine` category, and its selling price is its linked service's current price. Stock balance = sum of movements. Negative balance is rejected unless an authorized override is recorded. Every movement references its source (receipt, consumption, adjustment). |

---

### 7. Offline drafts (ties to the offline prototype)
- Offline-capable records (initially only draft registration and triage) use client-generated UUIDs and an idempotency key.
- They arrive with `row_version` and `client_created_at`.
- The server re-runs every check on upload. If something conflicts (e.g. a possible duplicate patient), the record is marked `needs_review`; it is never silently overwritten.

### 8. Retention and erasure
- Clinical and financial records are kept for the legal retention period. The period is to be confirmed for Cameroon.
- Legally required erasure of a person's data goes through a controlled, audited procedure, never a plain `delete`.
- Audit events are kept at least as long as the records they describe.

### 9. Migrations
- One migration per feature slice, reviewed before merge. Never edit a migration that has been applied.
- Every migration that adds a tenant table must also add its RLS policies and its isolation tests.
- Seed data is synthetic only.

### 10. Decisions (defaults approved, December 2026)
"Clinic setting" means each clinic can change it in its settings screen. "Fixed" means it is part of the design and is hard to change later.

| # | Decision | Approved | Changeable later? |
|---|---|---|---|
| D1 | Patients shared across branches of the same clinic business | **Yes**: patients belong to the organization; visits belong to a facility | Fixed |
| D2 | Format of patient numbers | `<clinic's own code>-<6 digits>`, e.g. `ESP-000123`; each clinic picks its code at sign-up | Clinic setting (code); only new numbers change |
| D3 | Receipt and invoice numbers gapless and restart every year | **Yes** to both (confirm with Kintsugi's accountant) | Gapless is fixed; yearly restart can change only at the start of a year |
| D4 | Date of birth required | **No**: an estimated age is allowed | Clinic setting |
| D5 | ID documents to record | National ID card (CNI), passport, insurance number, other | Clinic setting (list) |
| D6 | Retention period for clinical and financial records | To be confirmed with local counsel | Platform policy set by law, not per clinic |

Clinic-changeable items become fields in the clinic settings (01.03, 01.10). Every change is audited.
