# Database tests

These tests run the real migrations on a disposable PostgreSQL and act as real users
(role `authenticated` with a JWT `sub`), exactly as the app does through Supabase. They prove
that clinics cannot see or change each other's data and that permission rules hold.

`tests/db/supabase-stub.sql` stands in for the parts of Supabase the migrations use
(`auth.users`, `auth.uid()`, the `anon` and `authenticated` roles). It is only for tests.

Run locally with any PostgreSQL 15+ you can reach as a superuser:

```bash
TEST_DATABASE_ADMIN_URL=postgres://postgres@127.0.0.1:5432/postgres npm run test:db
```

The test database `qlinicpal_test` is dropped and recreated on every run. Data is synthetic only.

The backup test (`backup-restore.test.ts`) also needs `pg_dump` and `pg_restore` of the same major version as the
server. If the ones on your `PATH` differ, point `PG_BIN` at the right folder, for example
`PG_BIN=/usr/lib/postgresql/17/bin`. It creates and drops a second database, `qlinicpal_restore`.
