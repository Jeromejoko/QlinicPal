# Go-live plan (status on 25 December 2026)

For the product owner. It puts the remaining steps in order, says who does each one, and points to the runbook that
has the details. The go / no-go list itself is in `pilot-launch.md` §1, and the decision is recorded there.

**Where things stand**
- All the software for the pilot is on `main` (last change: PR #151, UAT batch 3 printed documents, merge commit
  `798f5f0`). No 🔴 row is left in `docs/tech-debt.md`.
- **The production database is at `20270315000001`** (25 December 2026): run #157 of *Apply database migrations*
  (commit `798f5f0`, project QlinicPal-Prod) applied `20270312000001` to `20270315000001`: the job alerts (TD-277,
  #148), UAT batch 2 lab flow (#147, renamed in #149), UAT batch 3 lab test list (#150) and printed documents
  (#151). See §1b.
- **Step 1 is done (23 December 2026, corrected).** The production database was then at `20270309000001` (it is
  now at `20270315000001`, see above) and every server function is deployed, `register-page-read` included: the run of *Apply database migrations* started by hand
  on 23 December 2026 at 08:33 UTC (commit `490fb55`, project QlinicPal-Prod) applied `20270303000001` to
  `20270309000001`. **Correction:** this plan said on 21 December that production was at `20270307000001`. That was
  wrong. The two runs of 21 December (04:10 and 04:38 UTC) were the automatic runs on **development**; production
  had last been updated on 19 December, up to `20270302000001`. That is why the live Queue still showed visits of
  earlier days on 22 December (backlog row 39). To tell the two apart in **Actions**: a production run is
  *workflow_dispatch* (started by hand) and waits for approval; an automatic run after CI is development.
- AI reading of register photos is **waiting for zero data retention (ZDR)** (step 3). ZDR was requested from
  Anthropic on 21 December 2026 for the organization "Qola Health" (workspace "QlinicPal"), which is on 30-day
  retention until then. AI reading stays off and no API key is set until Anthropic confirms. The legal review and the
  patient notice are settled (ADR 0009).
- **Step 4 is decided:** old patients are added when they come; whole books are imported only after go-live.

| # | Step | Who | Details |
|---|---|---|---|
| 1 | ✅ Update the production database and server functions (done 23 Dec) | Owner (approves the run) | `production-deploy.md` |
| 1a | Deploy UAT batch 1 (#140, #141): database ✅ (23 Dec); web app and nightly job to do | Owner | below |
| 2 | Check the web app and the database are the same version | Owner | below |
| 3 | ⏳ Turn on AI reading of register photos and run its pilot (waiting for ZDR) | Owner, records clerk | below, ADR 0009 |
| 4 | ✅ Choose how old patients come in from the paper register (decided 22 Dec) | Owner, manager | below |
| 5 | Train on what changed since the training plan was written | Trainer | below, `docs/training/` |
| 6 | Run the test script in the training clinic | Each role | `docs/testing/uat-scripts.md` |
| 7 | Go / no-go meeting, one week before | Owner, Kintsugi's manager | `pilot-launch.md` §1 |
| 8 | Set up the real clinic, then the go-live day | Owner, all staff | `pilot-launch.md` §2–3 |

## 1. Update the production database ✅ done 23 December 2026
Production is at `20270315000001` (last run: #157, 25 December 2026) and `register-page-read` is deployed (see
above). For later updates, follow
`production-deploy.md` §"Each time", steps 3 to 6: **Actions → Apply database migrations → Run workflow →
production**, then approve. Afterwards every migration must show a value in the *Remote* column.

## 1a. Deploy UAT batch 1 (PR #140 and PR #141)
Both are merged on `main` (merge commit `3a7ad0c`, 23 December 2026). **Step 5 is done:** the production database
is at `20270309000001` (run of 23 December, 08:33 UTC). The UAT tasks marked "Ready to test" (UAT-12 to UAT-23,
UAT-41) can be tested on production once steps 6 and 7 are done. The run applied seven migrations, in order
(`20270303000001` to `20270309000001`), batch 1's being `20270308000001_money_agrees.sql` (#140) and
`20270309000001_queue_board_uat.sql` (#141).

1. **CI green on `main`.** In **Actions**, the **CI** run for `3a7ad0c` and the automatic **Apply database
   migrations** run on development that follows it must both finish green.
2. **Look at development first** (optional, 5 minutes). Queue: Expected, Checked in, With doctor, After
   consultation, and "Done today" under the board. Today: "Waiting now" opens Checked in; "To pay" counts older
   bills too. Finance → Unpaid: open bills show "Bill open".
3. **Note what is left open on production.** On production, open **Queue → Open from earlier days** and write down
   how many visits are listed. Once the nightly job runs on production (step 7), it closes them at once:
   - still waiting → cancelled, "Left without being seen" (the bill stays as it is);
   - After consultation → closed; draft bills are **issued** and stay due in **Finance → Unpaid**;
   - still With doctor → left open, in the doctor's "My visits to close".

   Close by hand, now, any visit that should end differently.
4. **Take a backup** (`backup-restore.md`): the job issues bills, and an applied migration has no automatic undo.
5. ✅ **Update the database** (done 23 December 2026, 08:33 UTC): **Actions → Apply database migrations → Run
   workflow**, *Use workflow from* `main`, *Which Supabase project to update* **`production`** (the default is
   development), then **Review deployments → production → Approve and deploy** (`production-deploy.md` §"Each
   time"). In **Show migrations after the run**, every migration up to `20270309000001` must have a value in the
   *Remote* column.
6. **Update the web app after the database.** In Vercel, **QlinicPal production project → Deployments**: the
   Production deployment must be commit `3a7ad0c` (or later) of `main`. If not, open that commit's deployment →
   **… → Promote to Production**. In **Settings → Environment Variables**, `VITE_SUPABASE_URL` for Production must
   be the QlinicPal-Prod address (backlog row 39).
7. ✅ **Turn on the nightly job for production** (done 23 December 2026): `production-jobs` is set up, limited to
   `main`; run #34 of **Close visits left open** on production returned closed 2, no_show 9, left_queue 9, to_close 2,
   skipped 0 (demo data only). `skipped` above 0 means a visit could not be closed (for example a bill adjustment
   waiting for approval); close it by hand (TD-276).
7b. **Jobs on time** (after the database run of `20270310000001`): GitHub started its schedule only every 4 to 10
   hours, so both jobs now run in the database (`production-deploy.md` §"Jobs run by the database"). Add the two Vault
   secrets to QlinicPal-Prod (and to development), then check **Integrations → Cron → Jobs**: `close-old-visits` and
   `send-reminders` show runs that *succeeded*. Until then, keep automatic reminders off for the pilot clinic.
   ✅ Done 23 December 2026 (both projects).
7c. **Alerts for the jobs (TD-277).** ✅ `20270312000001_job_health.sql` is on production (run #157, 25 December
   2026). Then **Actions → Daily error check → Run workflow**:
   both lines green. Each project then gets a "Database jobs need attention" issue only when a job fails, is late, or
   lacks a Vault secret (`error-monitoring.md` §"The database jobs"). With no messaging provider yet, a run of
   `send-reminders` that sends nothing is fine and raises no issue.
8. **Check production** (as the owner, without changing records): Queue loads with the four columns; Today shows
   "Waiting now" and "To pay"; **Finance → Unpaid** loads; **Lab** shows the tab "Waiting for payment". Then tell the
   testers that batch 1 can be tested.

If a screen shows an error after step 6, promote the previous Vercel deployment again; fix the database with a new
migration (never edit an applied one).

## 1b. UAT batches 2 and 3 and the job alerts ✅ database done 25 December 2026
Run #157 of **Apply database migrations** (commit `798f5f0` of `main`, project QlinicPal-Prod, 25 December 2026)
applied four migrations, in order:

| Migration | Pull request |
|---|---|
| `20270312000001_job_health.sql` | #148, job alerts (TD-277) |
| `20270313000001_lab_flow_uat.sql` | #147, UAT batch 2 lab flow (renamed in #149) |
| `20270314000001_lab_tests_uat.sql` | #150, UAT batch 3 lab test list |
| `20270315000001_lab_report_print.sql` | #151, UAT batch 3 printed documents |

Still to do:
1. **Web app after the database.** In Vercel, the Production deployment must be commit `798f5f0` (or later) of `main`
   (as in §1a step 6).
2. **Job alerts:** **Actions → Daily error check → Run workflow**: both lines green (step 7c).
3. **Blood count (UAT-48):** at the pilot clinic, **Laboratory → Test list**: the lab service "Numération formule
   sanguine" is flagged; add it from the starter list, then check its measures and normal values before ordering it.
4. Tell the testers that UAT-40 to UAT-51 and UAT-53 to UAT-56 can be tested on production.

## 1c. Queue and Laboratory alignment (03.08d) ⏳ after the four pull requests are merged
Pull requests [#165](https://github.com/Jeromejoko/QlinicPal/pull/165) (payment gate),
[#166](https://github.com/Jeromejoko/QlinicPal/pull/166) (Close consultation, follow-ups, backlogs),
[#167](https://github.com/Jeromejoko/QlinicPal/pull/167) (screens) and
[#168](https://github.com/Jeromejoko/QlinicPal/pull/168) (Finance and clean-up) go out
**together**: the screens need the new commands, and the last migration drops the old ones. Spec:
`docs/feature-specs/03.08d-payment-gate-and-boards.md`.

1. **Backup first.** Download a backup of QlinicPal-Prod (`backup-restore.md`) and note open tickets: **Queue → Open
   from earlier days** and the number of cards on today's board.
2. **Database.** **Actions → Apply database migrations → Run workflow → production**, then approve. It applies every
   pending migration in order, 03.08d's being `20270319000001_payment_gate_stages.sql`,
   `20270320000001_close_consultation_follow_ups.sql` and `20270321000001_gate_in_finance_retire_old_queue.sql`.
3. **Web app right after.** Promote the Vercel deployment of the same `main` commit (§2). Between steps 2 and 3, the
   old screens' Next, Send on and Finish buttons are refused: keep the gap to a few minutes, outside clinic hours.
4. **Check.** In the Supabase SQL editor of production, run `scripts/gate-check.sql` (read-only, counts only). Earlier
   tickets show as `before_gate` or a money outcome; `payment` only for tickets still to settle. Then open the Queue
   (3 tabs), /lab and **Finance → a visit**: the "Payment gate" section is there.
5. **Tell reception.** "Pay before or after the doctor" is gone from Settings: every patient with money due stops at
   Payment, where reception chooses Paid, Free, Billed to invoice or Emergency, pay later.
6. **Sheet:** row 43 can be tested on production.

If a screen shows an error, promote the previous Vercel deployment only if the database was not migrated; otherwise fix
forward with a new migration (never edit an applied one; restore the backup only as a last resort).

## 1d. Screen standard ⏳ one production database update after each phase that has one
Brief: `docs/design/screen-standard/README.md`. The app works before and after each update, so there is no hurry between the
two.

- **Phase 1**: `20270322000001`.
- **Phase 2** (Today and Laboratory, ADR 0012): `20270323000001_today_and_laboratory.sql`, after phase 1's.
- **Phase 3** (consultation, ADR 0013): `20270324000001_consultation_finish.sql`, after phase 2's. Until it runs, "Tests today"
  is not offered and older lab requests in Backlog keep their long number.
- **Phase 4** (Pharmacy and patient page, ADR 0014): `20270325000001_pharmacy_and_patient.sql`, after phase 3's. Until it runs, the
  Pharmacy board has no urgent mark and no search by phone, and a patient's visits have no medical line.
- **Phase 5** (menu, ADR 0015): `20270326000001_menu_counts.sql`, after phase 4's. Until it runs, the menu's numbers come from the
  older commands, and Pharmacy has none.

1. **Backup first**, then **Actions → Apply database migrations → Run workflow → production**, and approve.
2. **Check.** Laboratory has five steps and no request at Requested; Check in offers Consultation and Laboratory; Finance →
   Unpaid says what each bill is for.
   Phase 3: a test patient sent for "Tests today" is back in Waiting with the same number and the label "At lab".
   Phase 4: a test prescription is on Pharmacy at To pay or To give, and the test patient's visits show their diagnosis to a doctor
   and only the date, type and doctor to reception.
   Phase 5: the number beside Pharmacy is the one at To give on its board; the number beside Stock is what Alerts, Adjustments and
   Counts show together.
3. **Tell the staff**: Finish now signs the note (or "Finish and sign later"); the Queue is now Today; the other actions of a ticket are on its page; Pharmacy is no longer a
   check-in (use the counter sale). A clinic that does imaging turns it on in **Settings → Check-in services**.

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
