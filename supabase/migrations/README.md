# Migrations

Reviewed, versioned SQL migrations. None yet: the first ones come with Epic 01
(organizations, facilities, memberships, roles, audit) after the schema is approved (00.05).

Rules: RLS enabled with default deny on every tenant table; `organization_id` on every
tenant-owned row; never edit a migration that has been applied; no hard delete of clinical or
financial records.
