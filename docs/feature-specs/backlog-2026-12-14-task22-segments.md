# Backlog 14 Dec 2026, task 22: patient segments and News messages

## Goal
The owner and the clinic admin find groups of patients, save the filter as a segment, and send a News message to the
patients in it who agreed to News (task 20), seeing first how many will get it and what it will cost.

## Design
- **Patients → Segments** (new tab, owner and clinic admin only: `reports.operational.read` + `clinic.settings.manage`
  + `patient.read`; checked on the server in every command).
- **Filters** (kept in the page address):
  - visits: seen / new / returning in a period, or lapsed (no visit for the clinic's "lapsed after" months, task 21);
  - age from / to, sex, town (as typed, case ignored), a service billed (in the period, or ever), last visit from / to.
- **Results:** count, how many agreed to News, and the patients (name, number, age, sex, town, last visit, News answer),
  50 at a time, each linking to the patient file.
- **Reports → Patients:** "View patients" links for seen, new, returning, lapsed, and for each age band, sex and town
  row. They open Segments with the matching filter.
- **Saved segments:** a name and a filter (`patient_segments`), unique per clinic, archived not deleted, audited.
- **Send a News message:**
  1. Write the text (500 characters at most).
  2. "Check recipients and cost" shows: recipients (by WhatsApp / by SMS), the patients left out because they did not
     agree, the estimated cost and what is left of the month's budget.
  3. "Send to N patients". If the count changed since it was shown, the send is refused (CONFLICT) and the new count is
     shown. If the cost is above what is left of the budget, it is refused (BUDGET_EXCEEDED).
  - The send is recorded (`news_broadcasts`, one `news_recipients` row per patient, no phone numbers) and audited with
    counts only.
  - The `send-reminders` job sends them (`claim_news`, service key only), checking News consent and the number again
    just before each message (a patient who replied STOP in between is left out). WhatsApp when the patient has a
    WhatsApp number, otherwise SMS. Each message ends with the clinic's name and "Reply STOP to unsubscribe" (task 20).
  - "News messages sent" lists each send with sent / waiting / failed / left out.

## Data changes ⚠️
- New tables: `patient_segments`, `news_broadcasts` (never deleted), `news_recipients`. RLS on, no direct access.
- `message_log.template` accepts `news`.
- New commands: `find_segment_patients`, `list_patient_segments`, `save_patient_segment`, `archive_patient_segment`,
  `preview_news`, `send_news`, `list_news_broadcasts`, `claim_news` (service key only).

## Differences from the backlog
- Messages go out with the scheduled job, within about 10 minutes, not at the click.
- One send reaches at most 5,000 patients.
- The text is the same for every patient; the STOP line is in the patient's message language.

## Tests
- `tests/db/segments-news.test.ts`: every filter, saved segments, who may use them, count / cost / budget checks,
  consent checked again at sending, audit without the text.
- `tests/unit/automatic-reminders.test.ts`: the job sends News by WhatsApp (template) and SMS.
- `tests/e2e/segments.spec.ts`: filter, save, check then send, budget refusal, report links, no access for others.
