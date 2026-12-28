# QlinicPal: instructions for AI coding agents

QlinicPal is a multi-tenant clinic management system for private outpatient clinics in Africa,
starting in Cameroon (pilot: Kintsugi Clinics). It is bilingual (French/English) and uses XAF initially.

The source of truth is in `docs/`:
- `docs/01-Product-Features-and-Epics.md`: feature IDs (e.g. 02.01), epics, priorities, cross-module rules
- `docs/02-Software-Architecture.md`: architecture, data model, security and testing rules
- `docs/03-Database-Design.md`: table conventions, isolation pattern, detailed tables (once approved)
- `docs/04-Roles-and-Permissions.md`: roles, permission keys and matrix, separation-of-duty rules
- `docs/05-Design-System.md`: approved look (direction A); use the tokens in `src/index.css` and `src/components/ui/`, never raw colours
- `docs/design/screen-standard/README.md`: the screen standard. **Every new or changed screen follows it.**
- `docs/tech-debt.md`: known gaps and postponed work. Add a row whenever you skip, simplify or notice something;
  remove the row in the pull request that fixes it

Read the relevant sections before changing anything. If a request conflicts with these documents,
stop and say so instead of guessing. Record deviations as an ADR in `docs/adr/`.

## Non-negotiable rules
- **No real patient data** anywhere: prompts, fixtures, seeds, screenshots, logs, tests. Synthetic data only.
- **No secrets in code.** The browser uses only the Supabase anon key. Never use the service-role key in `src/`.
- **Tenant isolation:** every tenant-owned table has `organization_id` (and `facility_id` when facility-scoped),
  RLS enabled with default deny, and composite foreign keys that prevent cross-tenant references.
  Enforce access in SQL and server commands, never in the UI alone.
- **Money:** integer minor units plus ISO currency code (use `src/lib/money.ts`). Never floating point.
  XAF has zero decimal places.
- **Immutable records:** signed clinical notes and posted financial transactions are never updated or
  hard-deleted. Corrections are amendments or reversal entries that reference the original.
- **Mutations go through server commands / RPC** with validation, idempotency key, audit event and, where
  needed, an outbox event in the same transaction. State transitions are validated on the server.
- **Emergency care must not be blocked by software** (billing, offline or subscription state).
- **Every user-facing string** uses a translation key with both English and French (`src/lib/i18n/`).
- **Timestamps** are stored in UTC and displayed in the facility timezone.
- **Never send medical content** to telemetry, logs or AI tools.

## How to work
- One feature branch per backlog item, named after its feature ID (e.g. `feature/02.01-patient-registration`).
- Before implementing, write the feature spec using `docs/feature-specs/TEMPLATE.md`.
- Implement one vertical slice at a time. Do not regenerate or rewrite existing modules without approval.
- New SQL goes in `supabase/migrations/` as a new, reviewed migration. Never edit an applied migration.
- Changes to migrations, RLS, dependencies, or clinical/financial logic need human review.
- A working screen is not proof of backend correctness: add server, permission and isolation tests.

## Layout
- `src/features/<domain>/`: domain UI and logic
- `src/components/`: shared design system
- `src/lib/`: API client, auth, localization, money
- `supabase/migrations/`, `supabase/functions/`: database and server commands
- `tests/unit/`, `tests/db/`, `tests/e2e/`: unit, database security and browser tests

## Commands
- `npm run dev`: start the app
- `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`: must all pass before a commit
- `npm run test:db`: database security tests against a disposable PostgreSQL (see `tests/db/README.md`)
- `npm run test:e2e`: Playwright (run `npx playwright install chromium` first, or set `PW_CHROMIUM_PATH`)
