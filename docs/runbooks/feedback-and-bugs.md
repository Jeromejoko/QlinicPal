# Feedback and bug resolution (10.14)

How a problem seen at the clinic becomes a fix in QlinicPal, during the pilot and after.

**Never put patient data in a report**: no name, phone number, patient number, diagnosis, result or screenshot showing
a patient. Describe the situation instead ("a patient with two first names", "a malaria test with a density"); the
developer reproduces it with made-up data. This applies to the feedback log, messages, emails and GitHub.

## 1. At the clinic
1. Staff tell the manager or the shift's super-user: the time, the screen, what they did, what they expected, what
   happened. If the problem blocks care: paper at once (`downtime.md`), then report.
2. The manager writes it in the **feedback log** (a shared sheet or notebook): date, time, role, screen, description,
   severity (section 2), and whether paper was used.
3. The manager sends new entries to the product owner every day during the first two weeks, then every week. An S1 is
   phoned in at once.

## 2. Severity

| Level | Meaning | Examples | First answer | Fix |
|---|---|---|---|---|
| **S1** critical | Care blocked or endangered; data shown to the wrong person; data lost or wrong; money wrong; the app is down | A validated result shown on the wrong patient; a receipt total different from the payment; nobody can sign in | Within 1 hour | Same day; work on paper meanwhile |
| **S2** major | A task cannot be done in the app, with no workaround | The lab cannot validate one test type | Same day | Within 3 working days |
| **S3** minor | A task is harder than it should be, a workaround exists | A list is slow; a label is cut off when printed | Within 2 working days | Next planned release |
| **S4** wish | An improvement or new need | "Show the patient's age on the receipt" | Weekly review | Planned with the owner (may become a roadmap item) |

A possible data breach (a record seen by someone who should not see it, a lost unlocked device, a leaked password) is
always S1: suspend the accounts concerned, keep the audit trail, and follow counsel's answer on reporting
(`docs/compliance/cameroon-review.md`, question 7).

## 3. From report to fix
1. **Issue**: the product owner opens a GitHub issue with the "Problem" or "Wish" form (`.github/ISSUE_TEMPLATE/`),
   with the severity and the steps, **without patient data**.
2. **Weekly review** (product owner, developer, clinic manager on call): S3 and S4 are ordered and planned; nothing
   reported stays without an answer for more than a week.
3. **Fix**: one branch per issue (`fix/<issue number>-<short name>`). First a test that fails the way the clinic saw it
   (database, unit or browser test, made-up data), then the fix, then the full checks. Fixes to money, clinical
   records, permissions or the database are reviewed by a person before merging, as for any change (CLAUDE.md).
4. **Release**: merged to `main`, deployed by the usual workflow. S1 fixes are deployed as soon as they pass; others
   are grouped, preferably outside clinic hours.
5. **Tell the clinic**: a short note in French (and English) to the manager: what was fixed, what changes for staff.
   The issue is closed when the clinic confirms it works.

## 4. Data corrections
A fix never edits records directly in the database. Mistakes in records are corrected in the app, the normal way
(amendment of a note, reversal of a payment, stock adjustment, correction of identity), so that the audit trail stays
whole. If a correction cannot be done in the app, that is itself an S2 issue.

## 5. Every month
The product owner reviews: number of problems per severity, time to fix, problems that came back, outages (downtime
log), and adds anything that is a gap rather than a bug to `docs/tech-debt.md`.
