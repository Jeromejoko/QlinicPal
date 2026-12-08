# TD-168 — Separate backup copy of uploaded files

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Closes TD-168 (security review,
`docs/security/review-2026-12.md`). Part of the backup plan still to approve (TD-033, `docs/runbooks/backup-restore.md`).

| Field | Content |
|---|---|
| Feature ID | TD-168 (01.12 Backup and recovery) |
| Actor(s) | The product owner (holds the private key); the weekly workflow |
| User story | As the product owner, I want a weekly locked copy of every uploaded patient file and logo kept outside Supabase, so that losing the Supabase project or its storage does not lose the clinic's documents |
| Dependencies | 02.09 (patient documents), 01.08 (clinic logo), 10.10 (backup and restore runbook) |

## Scope
In scope:
- A tool, `scripts/storage-backup.mjs`, with four commands: make the key pair, back up, check a backup, restore.
- A weekly GitHub Actions workflow that backs up the `clinic-files` bucket and stores the locked copy in an
  S3-compatible store chosen by the owner (for example Cloudflare R2, Backblaze B2 or AWS S3).
- Runbook steps: set-up, checking a copy, restoring, the quarterly drill.

Out of scope:
- Choosing and paying for the store, its location and how long copies are kept (TD-033, with counsel for hosting
  outside Cameroon, TD-032). Until it is set up, the workflow only warns.
- Our own copy of the database (TD-027): Supabase's backups cover it for now; the same store and key can hold it later.

## Workflow
1. Once, on the owner's computer: `keygen` makes a key pair. The **public** key goes into GitHub (it can lock, not
   unlock). The **private** key and its passphrase stay offline with the owner, in two separate places.
2. Every Sunday at 03:13 (Douala), the workflow lists every file in the bucket, downloads each one, and writes them into
   one file locked with the public key. It uploads that file to the store as `files/<date>.qpfiles`.
3. To check or restore, the owner runs `verify` or `restore` on their own computer with the private key.

## Business rules
1. **Locked before it leaves the machine:** AES-256-GCM with a fresh random key per copy; that key is locked with the
   owner's RSA-4096 public key (OAEP, SHA-256). Without the private key and its passphrase, the copy is unreadable,
   including by GitHub, the store, or anyone holding the service-role key.
2. **Nothing kept on GitHub:** no artifact, no cache, no file names in the log (paths hold clinic and patient ids):
   only counts and sizes.
3. **Checked before use:** a copy that was changed by even one byte, cut short, or locked with another key is refused
   as a whole, before a single file is restored. Each file also carries its SHA-256.
4. **Restore never overwrites:** a file already in the bucket is left as it is and counted; running a restore again is
   safe.
5. The file's type (PDF, image) is kept, so a restored file opens the same way.

## Permissions
- The workflow uses the service-role key (new GitHub secret `SUPABASE_SERVICE_ROLE_KEY` in the `development`
  environment) only to read the bucket. It never holds the private key.
- Only the product owner holds the private key and passphrase. The store's keys allow writing new copies; deleting old
  ones is left to the store's own retention rule.

## Data changes
None in the database. New files: `scripts/storage-backup.mjs`, `.github/workflows/files-backup.yml`.

## UI states
No screen. Command-line messages in English, for the administrator.

## Acceptance criteria
- Given a bucket with files in nested folders, when a backup runs, then every file is in the copy and no path or
  content can be read from the copy without the private key.
- Given a copy, when it is restored into an empty project, then every file is back byte for byte with its type; a
  second restore adds nothing.
- Given a copy with one byte changed, or cut short, or a wrong passphrase, then nothing is restored.
- Given the store is not set up, when the workflow runs, then it finishes with a warning that names what is missing.
