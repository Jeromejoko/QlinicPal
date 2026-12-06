# Migrations

Reviewed, versioned SQL migrations, applied in file-name order.

- `20261206000001_tenant_foundation.sql`: clinics, facilities, staff, roles, permissions, audit log,
  idempotency, number sequences, and the first commands (01.04, 01.08, 01.11). Tested by `tests/db/`.

Rules: RLS enabled with default deny on every tenant table; `organization_id` on every
tenant-owned row; never edit a migration that has been applied; no hard delete of clinical or
financial records.
