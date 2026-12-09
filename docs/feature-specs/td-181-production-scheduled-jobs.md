# TD-181 — Daily error check and weekly files backup on production

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Closes TD-181.

| Field | Content |
|---|---|
| Feature ID | TD-181 (operations; follows TD-016 error monitoring, TD-168 files backup, TD-017 production project) |
| Actor(s) | Product owner (receives the alerts, owns the backups) |
| User story | As the product owner, I want the daily error check and the weekly files backup to cover the production project too, so that errors seen by the clinic reach me and real patients' files are copied |
| Dependencies | TD-016, TD-168, TD-017 |

## Scope
In scope:
- Both workflows run once per project: development and production.
- Production settings come from a new GitHub environment `production-jobs` (main only, no reviewer), because the
  `production` environment asks for approval on every run.
- The error check no longer uses the Supabase account token: it calls a new database function `public.error_summary()`
  with the project's service key. `production-jobs` therefore never holds the account token or the database password.
- Issues are titled "App errors on <date> (development)" or "(production)". File copies go to
  `development/files/<date>.qpfiles` or `production/files/<date>.qpfiles`.

Out of scope: an alert when the app is down (TD-175); a narrower key than the service key (TD-182).

## Business rules
1. A project whose settings are missing is skipped with a warning; the other project still runs.
2. `error_summary()` returns three counts only (kinds, total, new kinds) for the last 24 hours, the same as
   `scripts/error-summary.sql`. Only the service role can call it.
3. The issue text holds counts only (public repository).

## Permissions
`error_summary()`: service role only. Signed-in people and visitors are refused.

## Data changes
Migration `20270114000001_error_summary.sql`: function `public.error_summary()`. No table change.

## UI states
None (no screen).

## Acceptance criteria
- Given errors in the last 24 hours, `error_summary()` called with the service key returns their counts; a signed-in
  person or a visitor gets "permission denied" (`tests/db/error-monitoring.test.ts`).
- Given `production-jobs` is not set up, both workflows end with a warning for production and run development normally.
- Given it is set up, a manual run of each workflow shows two green lines.
