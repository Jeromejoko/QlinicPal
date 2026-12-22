# Go-live plan (status on 22 December 2026)

For the product owner. It puts the remaining steps in order, says who does each one, and points to the runbook that
has the details. The go / no-go list itself is in `pilot-launch.md` §1, and the decision is recorded there.

**Where things stand**
- All the software for the pilot is on `main` (last change: PR #137, cancelled-test credit and prescription-only
  medicines). No 🔴 row is left in `docs/tech-debt.md`.
- **Step 1 is done.** On 21 December 2026 the production database was updated up to `20270307000001` (runs of
  *Apply database migrations* at 04:10 and 04:38 UTC). `20270303000001` to `20270305000001` were already applied
  when the first run started; `20270306000001` and `20270307000001` were applied by the second. Both runs deployed
  every server function, `register-page-read` included.
- AI reading of register photos is **waiting for zero data retention (ZDR)** (step 3). ZDR was requested from
  Anthropic on 21 December 2026 for the organization "Qola Health" (workspace "QlinicPal"), which is on 30-day
  retention until then. AI reading stays off and no API key is set until Anthropic confirms. The legal review and the
  patient notice are settled (ADR 0009).
- **Step 4 is decided:** old patients are added when they come; whole books are imported only after go-live.

| # | Step | Who | Details |
|---|---|---|---|
| 1 | ✅ Update the production database and server functions (done 21 Dec) | Owner (approves the run) | `production-deploy.md` |
| 2 | Check the web app and the database are the same version | Owner | below |
| 3 | ⏳ Turn on AI reading of register photos and run its pilot (waiting for ZDR) | Owner, records clerk | below, ADR 0009 |
| 4 | ✅ Choose how old patients come in from the paper register (decided 22 Dec) | Owner, manager | below |
| 5 | Train on what changed since the training plan was written | Trainer | below, `docs/training/` |
| 6 | Run the test script in the training clinic | Each role | `docs/testing/uat-scripts.md` |
| 7 | Go / no-go meeting, one week before | Owner, Kintsugi's manager | `pilot-launch.md` §1 |
| 8 | Set up the real clinic, then the go-live day | Owner, all staff | `pilot-launch.md` §2–3 |

## 1. Update the production database ✅ done 21 December 2026
Production is at `20270307000001` and `register-page-read` is deployed (see above). For later updates, follow
`production-deploy.md` §"Each time", steps 3 to 6: **Actions → Apply database migrations → Run workflow →
production**, then approve. Afterwards every migration must show a value in the *Remote* column.

## 2. Web app and database at the same version
The web app on Vercel and the database are updated separately. While the database is behind, the newest screens
(today: the simpler queue board, and discarding a batch, stopping a reading and other conditions in register import)
call database commands that production does not have yet, and staff see errors there.
- In Vercel: **QlinicPal production project → Settings → Git**: note which branch is deployed to production.
- If it deploys `main` automatically, do step 1 as soon as possible after each merge, or turn off automatic
  production deploys and promote a deploy by hand after the database run (**Deployments → … → Promote to
  Production**).
- After step 1, open the Queue board and **Settings → Import patients** on production: both should load without
  an error.

## 3. AI reading of register photos ⏳ waiting for zero data retention
Optional, and not needed for go-live: the photo import works without it, with staff typing the rows beside the
photo, and whole books come in only after go-live (step 4).

**Status (22 December 2026):** the zero-data-retention agreement is **not signed yet**. It was requested from Anthropic
on 21 December 2026 for the organization "Qola Health", workspace "QlinicPal", which is on 30-day retention until
then. Until Anthropic confirms ZDR for that workspace:
- no `ANTHROPIC_API_KEY` is set, and `VISION_PROVIDER` stays unset or `off`;
- AI reading stays off in **Settings → Import patients**;
- no real register page is sent to any AI model, not even for a test.

When the confirmation arrives, keep it with the clinic's records, then do the steps below with a key from that
workspace only.
1. Supabase, QlinicPal-Prod: **Edge Functions → Secrets**: `VISION_PROVIDER` = `anthropic` and
   `ANTHROPIC_API_KEY` = the key of the account covered by the no-retention agreement. Type the key only there:
   never in code, a chat or an email. `VISION_MODEL` stays unset (the default model, `claude-opus-5-5`).
2. The function is deployed by step 1. Its secrets take effect without another deploy.
3. The owner: **Settings → Import patients → AI reading**: turn on; keep the highlight threshold at 80 %.
4. **Pilot:** a records clerk (role *Register import*) or a nurse reads about **20 real pages** and checks every row as
   usual. Then send the developer, per page: the rows extracted, checked and rejected (batch summary), how many rows are
   marked *Corrected*, and which fields were corrected most often. No names or photos are needed. The threshold is then set from these
   counts, and TD-243 is closed.
5. To stop sending pages at any time: turn AI reading off in Settings, or set `VISION_PROVIDER` = `off`.

## 4. Old patients from the paper register ✅ decided 22 December 2026
**Decision (product owner):** old patients are added **when they come** (**Add from register**). Whole books are
imported (spreadsheet or photos) only **after go-live**, one book at a time. Nothing is imported before go-live day.

`pilot-launch.md` §2 step 8 first said that no old records are imported. Three ways now exist, and they can be mixed:
- **When they come:** reception searches first, then **Add from register** with the old number, book and page
  (02.12). This is the safest way and needs no preparation.
- **Spreadsheet:** a book already typed into Excel or CSV, using the template from **Settings → Import patients**.
  The file is previewed and possible duplicates are settled before anything is saved. Undo is possible for 24 hours.
- **Photos of whole pages:** typed beside the photo, or read by AI (step 3). A person checks every row.

As decided: start with *when they come*. Import whole books only after go-live, once the staff are at ease with the
app, one book at a time, and never on a busy day. Imported patients are not counted as new patients in the reports or
the DHIS2 form.

## 5. Training: what changed since the training plan
Add to the sessions of `docs/training/training-plan.md` §2:
- **Queue board** (03.08c, all roles): the simpler board, moving a patient between columns, a visit that finishes on
  its own once it is settled, visits open from earlier days, and the list of patients expected today.
- **Register import** (reception, the records clerk, nurses and doctors): adding a patient from the register; the
  history from the register "to confirm" in the patient file; for the records clerk, batches, undo and discard.
- **Government reports** (owner and clinic admin): preparing, correcting with a reason, approving the monthly form.

The test script has the new sections 9d and 9e for these.
