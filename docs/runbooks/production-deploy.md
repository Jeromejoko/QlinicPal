# Updating the production database (TD-017)

The production Supabase project (**QlinicPal-Prod**) holds real patients. It is never updated automatically: every
change is started by hand and approved by the reviewer set on the GitHub environment `production`.

Development is still updated automatically after CI passes on `main`.

## Settings (done once)
In GitHub: **Settings → Environments → production**:

| Kind | Name | Value |
|---|---|---|
| Secret | `SUPABASE_ACCESS_TOKEN` | A Supabase access token (supabase.com → avatar → **Account preferences → Access tokens**) |
| Secret | `SUPABASE_DB_PASSWORD` | The database password of QlinicPal-Prod |
| Variable | `SUPABASE_PROJECT_REF` | QlinicPal-Prod's project ID (the part after `/project/` in its dashboard address) |

Protection rules: **Required reviewers** (at least one person), and **Deployment branches and tags → Selected
branches → `main`**.

The Supabase sign-in settings of section 2 of `supabase-setup.md` (Site URL, redirect URLs, second factor, email
sender) must also be set on QlinicPal-Prod, with the production web address only (no `*.vercel.app` previews).

## Jobs run by the database (Supabase Cron)
Since migration `20270310000001`, each project runs two jobs itself (`docs/feature-specs/jobs-in-database.md`):
closing old visits (`close-old-visits`, at 7 and 37 minutes past each hour) and asking for due reminders
(`send-reminders`, every 10 minutes). GitHub's schedule started them only every 4 to 10 hours.

Closing old visits needs nothing more. **Reminders need two Vault secrets, once per project** (development and
QlinicPal-Prod): in the project's dashboard, **Integrations → Vault → Add new secret**:

| Name | Value |
|---|---|
| `qlinicpal_project_url` | The project's address, `https://<project ID>.supabase.co` |
| `qlinicpal_service_role_key` | **Project Settings → API keys** → the secret key (the same as in `production-jobs`) |

Until both are there, the reminder job runs and does nothing. To check a job: **Integrations → Cron → Jobs →** the job
**→ History**: each run is *succeeded* or *failed*, with no patient data. To run one now, use the GitHub workflow
(**Close visits left open** or **Send patient reminders → Run workflow**), which reads its counts back.

## Scheduled jobs on production (TD-181)
The daily error check and the weekly files backup also run on production, and the two workflows above can be run by
hand there. They cannot use the `production`
environment, because its required reviewer would have to approve every run. They use a second environment instead:

**Settings → Environments → New environment** named `production-jobs`:
- **Required reviewers:** none. **Deployment branches and tags → Selected branches → `main`.**
- Variable `SUPABASE_PROJECT_REF`: QlinicPal-Prod's ID (the same as in `production`).
- Secret `SUPABASE_SERVICE_ROLE_KEY`: QlinicPal-Prod → **Project Settings → API keys** → the secret key.
- For the files backup, also the store settings of `backup-restore.md` §2b, step 3.

It never holds `SUPABASE_ACCESS_TOKEN` or the database password: those can change the database and stay behind the
approval of `production`. Until it is set up, these workflows skip production with a warning.

## Each time
1. Merge the pull request into `main` and wait for **CI** to finish green on `main`.
2. Check that the automatic **Apply database migrations** run on development finished green.
3. **Actions → Apply database migrations → Run workflow**: *Use workflow from* `main`, *Which Supabase project to
   update* `production`, then **Run workflow**.
4. The `guard` job checks the run is from `main` and that CI passed on that commit. Then the run waits:
   **Review deployments → tick `production` → Approve and deploy**.
5. The run also deploys the server functions and puts the sign-in email templates of `supabase/templates/` into the
   project (`email-templates.md`).
6. Read the step **Show pending migrations** before and **Show migrations after the run**: every migration should
   now have a value in the *Remote* column.
7. Check it was production: in **Actions → Apply database migrations**, the run's event is *workflow_dispatch* and it
   waited for the `production` approval. The automatic runs after CI (event *workflow_run*) update **development**
   only (on 21 December 2026 two of them were mistaken for production runs; see `go-live-plan.md`).

## If something goes wrong
- A run stopped by `guard` changed nothing.
- Migrations are applied one after another and the run stops at the first one that fails; the ones before it stay
  applied. Fix it with a **new** migration (never edit an applied one), merge, and run again.
- There is no automatic undo of an applied migration. Before a risky change, take a backup first
  (`backup-restore.md`).
