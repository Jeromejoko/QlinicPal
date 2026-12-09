# Error monitoring (TD-016)

For whoever runs QlinicPal. How errors are recorded: `docs/feature-specs/td-016-error-monitoring.md` and ADR 0003.

## 1. What is recorded, and what is not
- **Recorded:** a screen that crashed, an error nobody caught in the browser, a server answer the app could not explain
  (the person saw "Something went wrong"), and an unexpected failure of the `invite-staff` server function.
- **Each record holds:** the kind, a cleaned message, the code lines involved, the screen's address with every id
  replaced by `:id`, the app version (the deployed commit) and the browser (for example "Chrome 131 mobile").
- **Never recorded:** who it was, which clinic, any patient or clinical text, form values, searches, emails, phone
  numbers, amounts (every number of 3 digits or more in a message becomes `#`).
- **Not recorded at all:** errors on the sign-in, password and invitation pages (before sign-in), a lost connection,
  and the "new version, please reload" case.

## 2. The daily alert
Every morning at 07:17 (Douala), the **Daily error check** (GitHub → Actions) counts the last 24 hours. If there was
anything, it opens a GitHub issue "App errors on <date> (development)" or "… (production)" with counts only, and GitHub
emails you. Nothing is opened on a quiet day.

It checks both projects (TD-181). Each needs, in its GitHub environment (`development`, and `production-jobs` for
production, see `production-deploy.md`):

| Kind | Name | Value |
|---|---|---|
| Variable | `SUPABASE_PROJECT_REF` | The project's ID |
| Secret | `SUPABASE_SERVICE_ROLE_KEY` | Supabase → **Project Settings → API keys** → the secret (service-role) key |

The key is used only to call `public.error_summary()`, which returns three counts. A project without these settings is
skipped with a warning. Run it once by hand (**Run workflow**) to check both lines are green.

## 3. Reading the details
In Supabase: **SQL Editor**, then:

```sql
select day, kind, occurrences, message, route, browser, app_version, first_seen_at, last_seen_at, stack
from public.app_errors
order by last_seen_at desc
limit 50;
```

One row is one kind of error on one day; `occurrences` is how many times it happened that day. A fingerprint seen
for the first time is new. Rows are kept 90 days.

## 4. What to do
1. Is it new since the last deployment (`app_version`)? Then it is probably the last change: look at it first.
2. Many occurrences, or a `screen` kind (a page that did not open): treat as S2 in
   `docs/runbooks/feedback-and-bugs.md`; ask the clinic whether anyone was blocked.
3. `unexpected_answer`: the server refused something with a message the app does not translate. Either a missing
   message (add the code to `src/lib/errors.ts` with EN/FR text) or a real bug.
4. Open a GitHub issue with the **Problem** form for each real bug, link it in the daily issue, and close the daily
   issue.
5. Never copy anything from a patient's record into an issue, even to explain the error.
