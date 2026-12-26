# TD-016 — Error monitoring without medical data

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Closes TD-016 (security review,
`docs/security/review-2026-12.md` §3). Decision on where errors go: ADR 0003.

| Field | Content |
|---|---|
| Feature ID | TD-016 (cross-cutting; docs/02 §1 "Monitoring", §12) |
| Actor(s) | The app itself; the person who runs QlinicPal (product owner or developer) |
| User story | As the person who runs QlinicPal, I want to learn about crashes and unexpected errors the same day, without any patient or clinical information leaving the clinic's database, so that I can fix them before staff stop trusting the app |
| Dependencies | 10.06 (screen error boundary), 10.09 (security review) |

## Scope
In scope:
- Errors are recorded in our own Supabase database (`public.app_errors`), not sent to an outside service (ADR 0003).
- What is recorded: a screen that crashed, an error nobody caught in the browser, an answer from the server the app
  did not expect (shown to the person as "Something went wrong"), and an unexpected failure of the `invite-staff`
  server function.
- Every message is cleaned twice (in the browser and again in the database) before it is stored.
- A daily check (GitHub Actions) opens a GitHub issue when errors were recorded in the last 24 hours. The issue holds
  **counts only**, because the repository is public.
- A runbook: how to read the error list and what to do.

Out of scope:
- Errors before sign-in (the sign-in, password-reset and invitation pages; TD-176): the database accepts reports only from
  signed-in people, so nobody on the internet can fill the table. These pages are small and covered by browser tests.
- Uptime, speed and backup-success monitoring (docs/02 §12). Supabase and Vercel show uptime in their dashboards; a
  real alert on them is TD-175.
- A screen inside the app to read errors. The list is read in the Supabase dashboard.

## Workflow
1. Something fails in the browser of a signed-in person.
2. The app cleans the details (below), works out a short fingerprint (kind + cleaned message + first stack line), and
   sends them with `report_client_error`. It sends at most 20 reports per page load, never the same fingerprint twice
   per page load, and nothing while offline. If sending fails, the report is dropped (nothing is kept on the device,
   ADR 0002); the person's work is not affected.
3. The database cleans again, then adds the report to today's row for that fingerprint (one row per fingerprint per
   day, with a counter, first and last time seen).
4. Every morning the check counts the last 24 hours. If anything was recorded, it opens an issue
   "App errors on <date>" with: kinds of error, total times, kinds never seen before. GitHub emails the repository
   owner.
5. The owner reads the details in Supabase (runbook) and opens a bug in the normal way (`docs/runbooks/feedback-and-bugs.md`).

## Business rules
1. **Never stored:** the person's name, email or id; the clinic; patient or clinical content; form values; the
   address bar's query (`?q=` holds searches) or anything after `#`; server error details (`details`, `hint`).
2. **Stored:** kind; cleaned message (≤ 300 characters, first line only); cleaned stack (≤ 15 lines of
   `function file:line:column`, ≤ 2000 characters); the screen's address with every id and number replaced by `:id`;
   the app version (the deployed commit); the browser family and version and whether it is a phone.
3. **Cleaning** (browser and database): email addresses → `[email]`; anything in quotes → `"…"`; ids (UUID) → `:id`;
   runs of 3 or more digits in a message (phone numbers, amounts, patient numbers) → `#`; in a stack, runs of 7 or more
   digits → `#` (line and column numbers stay).
4. **Not reported** (not bugs): a lost connection (10.06), a call not sent because the sign-in could not be renewed yet
   (issue #146, `src/lib/session-fetch.ts`; shown as a lost connection), a screen file that could not be downloaded after a new
   version was deployed (the person is already offered a reload), the browser's "Script error." from other sites, and
   `ResizeObserver loop` warnings.
5. **Limits:** at most 500 different fingerprints a day; beyond that only existing rows are counted. Rows older than
   90 days are deleted.
6. Reporting is not a clinic action: no audit event and no idempotency key (a repeated report only adds to the
   counter).

## Permissions
- `report_client_error`: any signed-in person (`authenticated`), whatever their clinic or roles. Refused for `anon`.
- `app_errors`: no access for `anon` or `authenticated` (RLS on, no policies, privileges revoked). Read only in the
  Supabase dashboard by whoever runs the project, and by the daily check with its access token.

## Data changes
- New table `public.app_errors` (platform table, not tenant-owned: it holds no clinic and no person).
- New functions `app.scrub_error_text(text, int)` and `public.report_client_error(...)`.
- `invite-staff` writes a row on an unexpected failure, through its existing service-role client.

## UI states
No new screen and no new text: the person sees the same messages as before.

## Acceptance criteria
- Given a signed-in person, when a screen crashes, then one report reaches `report_client_error` with no email, phone
  number, quoted text or id in it, and the address without its query.
- Given the same error twice on one page, then it is sent once.
- Given an unknown answer from the server, when the person sees "Something went wrong", then a report of kind
  `unexpected_answer` is sent; a known error code or a lost connection sends nothing.
- Given a report holding an email, a phone number and a quoted value, when the database stores it, then they are
  replaced even if the browser did not clean them.
- Given an anonymous caller, then `report_client_error` is refused, and no one but the project owner can read `app_errors`.
- Given the same fingerprint reported three times today, then there is one row with a count of 3.
