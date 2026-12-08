# Backup and restore (10.10)

For the administrator. A backup is only trusted once it has been restored and checked: the test
`tests/db/backup-restore.test.ts` proves on every pull request that a full copy of the database restores to an
identical, working database (same records, same rules and commands, audit chain intact, numbering carries on). This
runbook is the same thing for the live clinic. The plan's cost and retention are still to be decided (TD-033).

No password, connection string or key is written in this file, in the code or in a chat.

## 1. What must be backed up

| What | Where it lives | Covered by |
|---|---|---|
| All records: patients, visits, notes, results, bills, payments, stock, audit trail, settings | Supabase database | Supabase backups, plus our own copy (section 2) |
| Uploaded patient files and clinic logos | Supabase Storage (bucket `clinic-files`) | **Not in database backups**: needs its own copy (TD-168) |
| The app itself | GitHub (code) and Vercel (deploys) | Redeploy from GitHub |
| Settings and keys | Supabase, Vercel and GitHub dashboards | Written down in a password manager by the product owner |

## 2. Proposed plan (to approve in TD-033)
- **Supabase daily backups** (paid plan), kept 7 days at least; point-in-time recovery if the budget allows, to undo a
  mistake to the minute.
- **Our own copy, weekly**, outside Supabase: a full database dump (`supabase db dump`, or `pg_dump --format=custom`
  with the database connection string), encrypted before it leaves the machine, kept 3 months. It protects against
  losing the Supabase account itself.
- **Files**: a weekly copy of the `clinic-files` bucket to the same encrypted store.
- Every copy holds all patient data: only the product owner and the administrator can reach it.

## 3. Restoring

Never restore over the live database first. Restore into a **new** Supabase project, check it (section 4), then decide
to switch.

**A. A recent mistake or damage** (for example records wrongly changed this morning): Supabase dashboard → Database →
Backups → restore the last good daily backup or point in time **into a new project**. Compare with the live one before
switching; records added since the backup are entered again from the live system or from paper.

**B. The Supabase project is lost**: create a new project in the same region, then restore our own copy following
Supabase's current guide for restoring a CLI dump (roles first, then schema, then data). Restore the files to the new
`clinic-files` bucket. Point Vercel's `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` at the new project and redeploy;
set the server function's secrets again (runbook `supabase-setup.md`).

During a restore the clinic works on paper (`downtime.md`).

## 4. Checking a restored copy
The same checks as the automated test, on the real data:
1. Counts: patients, visits, invoices, payments and stock movements match the last report taken before the incident
   (or the live database, for case A).
2. Audit chain: in the SQL editor, `select private.verify_audit_chain('<clinic id>')` returns `true`.
3. Sign in as a doctor, open a known patient: the record, the last signed note and lab results are there.
4. Sign in as a cashier: yesterday's receipts and the cash register totals match the paper or the report.
5. Register a test patient in a test clinic: the new number follows the last one (no number reused).
6. Open an uploaded file from a patient record.

## 5. Restore drill
Before go-live, then every 3 months: restore the latest backup into a scratch project, run section 4, delete the
scratch project. Write in the incident log: date, backup used, how long it took, what failed. A drill that fails is
treated as an incident.
