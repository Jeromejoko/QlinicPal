# Go-live plan (status on 20 December 2026)

For the product owner. It puts the remaining steps in order, says who does each one, and points to the runbook that
has the details. The go / no-go list itself is in `pilot-launch.md` §1, and the decision is recorded there.

**Where things stand**
- All the software for the pilot is on `main` (last change: PR #131). No 🔴 row is left in `docs/tech-debt.md`.
- The production database is **nine migrations behind** `main`: the run stopped at `20270225000001_queue_fixes.sql`
  because some doctors have more than one patient in the room (step 1).
- The legal review, the no-retention agreement and the patient notice for AI reading are settled (ADR 0009). Its
  accuracy pilot is still to do (step 4).

| # | Step | Who | Details |
|---|---|---|---|
| 1 | Clear the "more than one patient in the room" block | Clinic, then the owner | below |
| 2 | Update the production database and server functions | Owner (approves the run) | `production-deploy.md` |
| 3 | Check the web app and the database are the same version | Owner | below |
| 4 | Turn on AI reading of register photos and run its pilot | Owner, records clerk | below, ADR 0009 |
| 5 | Choose how old patients come in from the paper register | Owner, manager | below |
| 6 | Train on what changed since the training plan was written | Trainer | below, `docs/training/` |
| 7 | Run the test script in the training clinic | Each role | `docs/testing/uat-scripts.md` |
| 8 | Go / no-go meeting, one week before | Owner, Kintsugi's manager | `pilot-launch.md` §1 |
| 9 | Set up the real clinic, then the go-live day | Owner, all staff | `pilot-launch.md` §2–3 |

## 1. Clear the "more than one patient in the room" block
Since migration `20270225000001` a doctor can have only one patient in the room. The migration refuses to run while
a doctor already has more than one, and it never changes those visits itself: that is the clinic's choice.

**Find them** (read only; shows staff names and ticket numbers, no patient names). In the Supabase dashboard of
QlinicPal-Prod: **SQL Editor → New query**:

```sql
select pr.full_name as doctor, f.name as site, v.ticket_date, v.ticket_number, v.checked_in_at
from public.visits v
join public.memberships m on m.id = v.with_membership_id
join public.profiles pr on pr.id = m.user_id
join public.facilities f on f.id = v.facility_id
where v.status = 'in_care' and v.waiting_for = 'doctor'
  and v.with_membership_id in (
    select with_membership_id from public.visits
    where status = 'in_care' and waiting_for = 'doctor' and with_membership_id is not null
    group by with_membership_id having count(*) > 1)
order by doctor, v.checked_in_at;
```

**Fix them in QlinicPal**, never in the SQL editor: for each doctor, keep the patient really in the room. On the
**Queue** board, open each of the other visits and **Finish visit**, or **Move to…** the waiting column. Run the
query again: it must return no rows.

Then step 2. If the run stops again, read the message in the failed step and tell the developer.

## 2. Update the production database
`production-deploy.md` §"Each time", steps 3 to 6: **Actions → Apply database migrations → Run workflow →
production**, then approve. The same run deploys the server functions (`register-page-read` among them) and the
sign-in email templates. After the run, all nine migrations, from `20270225000001` to `20270305000001`, must show a
value in the *Remote* column.

## 3. Web app and database at the same version
The web app on Vercel and the database are updated separately. While the database is behind, the newest screens
(queue board, register import, government reports, FHIR export) call database commands that production does not have
yet, and staff see errors there.
- In Vercel: **QlinicPal production project → Settings → Git**: note which branch is deployed to production.
- If it deploys `main` automatically, do step 2 as soon as possible after each merge, or turn off automatic
  production deploys and promote a deploy by hand after the database run (**Deployments → … → Promote to
  Production**).
- After step 2, open the Queue board and **Settings → Import patients** on production: both should load without
  an error.

## 4. AI reading of register photos
Optional: the photo import works without it, with staff typing the rows beside the photo.
1. Supabase, QlinicPal-Prod: **Edge Functions → Secrets**: `VISION_PROVIDER` = `anthropic` and
   `ANTHROPIC_API_KEY` = the key of the account covered by the no-retention agreement. Type the key only there:
   never in code, a chat or an email. `VISION_MODEL` stays unset (the default model, `claude-opus-5-5`).
2. The function is deployed by step 2. Its secrets take effect without another deploy.
3. The owner: **Settings → Import patients → AI reading**: turn on; keep the highlight threshold at 80 %.
4. **Pilot:** a records clerk (role *Register import*) or a nurse reads about **20 real pages** and checks every row as
   usual. Then send the developer, per page: the rows extracted, checked and rejected (batch summary), how many rows are
   marked *Corrected*, and which fields were corrected most often. No names or photos are needed. The threshold is then set from these
   counts, and TD-243 is closed.
5. To stop sending pages at any time: turn AI reading off in Settings, or set `VISION_PROVIDER` = `off`.

## 5. Old patients from the paper register
`pilot-launch.md` §2 step 8 first said that no old records are imported. Three ways now exist, and they can be mixed:
- **When they come:** reception searches first, then **Add from register** with the old number, book and page
  (02.12). This is the safest way and needs no preparation.
- **Spreadsheet:** a book already typed into Excel or CSV, using the template from **Settings → Import patients**.
  The file is previewed and possible duplicates are settled before anything is saved. Undo is possible for 24 hours.
- **Photos of whole pages:** typed beside the photo, or read by AI (step 4). A person checks every row.

Advice for the pilot: start with *when they come*. Import whole books only once the staff are at ease with the app,
one book at a time, and never on a busy day. Imported patients are not counted as new patients in the reports or
the DHIS2 form.

## 6. Training: what changed since the training plan
Add to the sessions of `docs/training/training-plan.md` §2:
- **Queue board** (03.08c, all roles): the simpler board, moving a patient between columns, a visit that finishes on
  its own once it is settled, visits open from earlier days, and the list of patients expected today.
- **Register import** (reception, the records clerk, nurses and doctors): adding a patient from the register; the
  history from the register "to confirm" in the patient file; for the records clerk, batches, undo and discard.
- **Government reports** (owner and clinic admin): preparing, correcting with a reason, approving the monthly form.

The test script has the new sections 9d and 9e for these.
