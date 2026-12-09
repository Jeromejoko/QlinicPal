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
| Uploaded patient files and clinic logos | Supabase Storage (bucket `clinic-files`) | **Not in database backups**: our weekly locked copy (section 2b) |
| The app itself | GitHub (code) and Vercel (deploys) | Redeploy from GitHub |
| Settings and keys | Supabase, Vercel and GitHub dashboards | Written down in a password manager by the product owner |

## 2. Proposed plan (to approve in TD-033)
- **Supabase daily backups** (paid plan), kept 7 days at least; point-in-time recovery if the budget allows, to undo a
  mistake to the minute.
- **Our own copy, weekly**, outside Supabase: a full database dump (`supabase db dump`, or `pg_dump --format=custom`
  with the database connection string), encrypted before it leaves the machine, kept 3 months. It protects against
  losing the Supabase account itself.
- **Files**: a weekly copy of the `clinic-files` bucket to the same encrypted store (built: section 2b).
- Every copy holds all patient data: only the product owner and the administrator can reach it.

## 2b. Weekly copy of the files (TD-168)
Built and waiting for the store to be chosen (TD-033, TD-178). Until then the **Weekly files backup** workflow only warns.
Spec: `docs/feature-specs/td-168-files-backup.md`.

**Set-up, once**
1. Choose an S3-compatible store (for example Cloudflare R2, Backblaze B2 or AWS S3). Its location is a hosting
   question for counsel (TD-032). Create a private bucket, for example `qlinicpal-backups`, with a rule that deletes
   copies older than 3 months, and an access key that can write to that bucket only.
2. On your own computer, in the QlinicPal folder, make the key pair (choose a passphrase of 4 words or more):
   ```bash
   BACKUP_KEY_PASSPHRASE='your passphrase' node scripts/storage-backup.mjs keygen ~/qlinicpal-keys
   ```
   Put `qlinicpal-backup-private.pem` on two USB keys kept in two places, and the passphrase in your password
   manager. **Without both, the copies cannot be opened.** Then delete the private key from the computer.
3. In GitHub: **Settings → Environments**, in **development** and in **production-jobs** (production, see
   `production-deploy.md`; the same key pair and store can serve both), add:

| Kind | Name | Value |
|---|---|---|
| Secret | `SUPABASE_SERVICE_ROLE_KEY` | That project's Supabase → **Project Settings → API keys** → the secret (service-role) key (also used by the daily error check) |
| Variable | `SUPABASE_PROJECT_REF` | That project's ID (already in `development`) |
| Variable | `BACKUP_PUBLIC_KEY` | The whole content of `qlinicpal-backup-public.pem` |
| Variable | `BACKUP_S3_ENDPOINT` | The store's S3 address, for example `https://<account>.r2.cloudflarestorage.com` |
| Variable | `BACKUP_S3_BUCKET` | The bucket name |
| Variable | `BACKUP_S3_REGION` | Only if the store asks for one (R2: leave it out) |
| Secret | `BACKUP_S3_ACCESS_KEY_ID` and `BACKUP_S3_SECRET_ACCESS_KEY` | The store's access key |

4. **Actions → Weekly files backup → Run workflow**. Each project's line should end green with "Backed up N file(s)"
   and list the new `development/files/<date>.qpfiles` or `production/files/<date>.qpfiles`.

**Checking a copy** (in the restore drill, section 5): download a copy from the store, then on your computer:
```bash
BACKUP_PRIVATE_KEY="$(cat /path/to/qlinicpal-backup-private.pem)" BACKUP_KEY_PASSPHRASE='your passphrase' node scripts/storage-backup.mjs verify files-2027-01-03.qpfiles
```
It says "complete and unchanged" with the number of files, or refuses the copy.

**Restoring** into a project (after its database is restored): the same, with `restore` instead of `verify`, plus
`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` of that project. Files already there are left alone, so it can be run
again. Never type a key in a chat or a ticket.

## 3. Restoring

Never restore over the live database first. Restore into a **new** Supabase project, check it (section 4), then decide
to switch.

**A. A recent mistake or damage** (for example records wrongly changed this morning): Supabase dashboard → Database →
Backups → restore the last good daily backup or point in time **into a new project**. Compare with the live one before
switching; records added since the backup are entered again from the live system or from paper.

**B. The Supabase project is lost**: create a new project in the same region, then restore our own copy following
Supabase's current guide for restoring a CLI dump (roles first, then schema, then data). Restore the files to the new
`clinic-files` bucket with `scripts/storage-backup.mjs restore` (section 2b). Point Vercel's `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` at the new project and redeploy;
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
6. Open an uploaded file from a patient record (restored with section 2b), and the clinic logo.

## 5. Restore drill
Before go-live, then every 3 months: restore the latest backup into a scratch project, restore the latest files copy into it (section 2b), run section 4, delete the
scratch project. Write in the incident log: date, backup used, how long it took, what failed. A drill that fails is
treated as an incident.
