# TD-213 / TD-220 — Scheduled jobs run by the database (Supabase Cron)

| Field | Content |
|---|---|
| Feature ID | TD-213 (reminder schedule), TD-220 (nightly close schedule) |
| Actor(s) | None at run time (the database); the owner sets it up once per project |
| User story | As a clinic manager, I want visits of earlier days closed and reminders sent on time, so that the board, the bills and the patients' reminders do not wait for GitHub. |
| Dependencies | reception-queue (`close_stale_visits`), uat-batch1-queue-board, backlog task 18 (automatic reminders) |

## Scope
- Two jobs move from GitHub's schedule to Supabase Cron in each project (development and production):
  closing old visits (`close-old-visits`) and asking for due reminders (`send-reminders`).
- The GitHub workflows **Close visits left open** and **Send patient reminders** stay, for a run by hand only.
- Out of scope: the daily error check and the weekly files backup stay on GitHub (a few hours late does not matter
  for them); counting SMS separately in the sending summary (rest of TD-213).

## Workflow
1. The migration turns on `pg_cron` and `pg_net` and schedules both jobs. Closing old visits works at once.
2. For reminders, the owner adds two Vault secrets to the project once (`production-deploy.md`): its address and its
   service key. Until both are there, the reminder job runs and does nothing.
3. Every 10 minutes the job asks the `send-reminders` server function to send what is due, as the GitHub workflow
   did. Twice an hour (7 and 37 minutes past) the database runs `close_stale_visits`.

## Business rules
- Why: between 16 and 23 December 2026, GitHub started the "twice an hour" and "every 10 minutes" schedules only 3 to
  5 times a day, with gaps of up to about 10 hours. Reminders expire (`expires_at`), so most 1-hour reminders and many
  booking confirmations would never have been sent; old visits stayed open until the morning.
- Same rules as before: `close_stale_visits` and `send-reminders` are unchanged. Both are idempotent, and pg_cron never
  starts a job while its last run is still going.
- Nothing is sent while a clinic has automatic reminders off, or while `MESSAGING_PROVIDER` is not `twilio`
  (unchanged).
- The service key stays out of the repository: it is read from Supabase Vault at run time. The job's result and the
  run history hold no patient data (a status and a request number).

## Permissions
`private.request_reminder_sending()` is not callable by `anon`, `authenticated` or `service_role`: only the database
owner (the cron job) runs it. `close_stale_visits` keeps its rights (service key and the database owner).

## Data changes
Migration `20270310000001_jobs_in_database.sql`: extensions `pg_cron` and `pg_net` (where available); function
`private.request_reminder_sending()`; cron jobs `close-old-visits` (`7,37 * * * *`) and `send-reminders`
(`*/10 * * * *`). No table, RLS, audit or permission change. Where the extensions are missing (the test database),
nothing is scheduled.

## Alerts (TD-277)
The daily error check (`.github/workflows/error-check.yml`) calls `public.job_health()` with the service key and opens
an issue "Database jobs need attention" when a job failed, is late (no success for 2 hours for `close-old-visits`, 1
hour for `send-reminders`), is missing or paused, when a Vault secret is missing or empty, or when calls to the
send-reminders function failed (pg_net answers). Counts, times and secret names only; no job message, address or key
(migration `20270312000001_job_health.sql`, `scripts/job-health.mjs`, `docs/runbooks/error-monitoring.md`).

## UI states
None. The run history is in Supabase: **Integrations → Cron → Jobs → (job) → History**.

## Acceptance criteria
- Given the migration is applied on a Supabase project, when 7 or 37 minutes past the hour comes, then
  `close_stale_visits` runs and its run shows as succeeded in the job history.
- Given the two Vault secrets are missing, when the reminder job runs, then it returns `not_set_up` and sends nothing.
- Given both secrets are set, when the reminder job runs, then it calls `/functions/v1/send-reminders` with the service
  key, and due reminders are sent as with the GitHub workflow.
- Given a staff member, the browser keys or the service key, when they call `private.request_reminder_sending()`, then
  it is refused.
- Tests: `tests/db/jobs-in-database.test.ts`.
