# 0013 — Finish signs the note; "Tests today" keeps the patient in Waiting

- **Status:** accepted (product owner, 28 December 2026: `docs/design/screen-standard/README.md`, phase 3, decisions A, B, C)
- **Context:** ending a consultation took three separate things (save, sign, close), text was lost when a page closed before
  "Save draft", and a patient sent for tests was moved to Done and had to be checked in again to see the doctor. Lab
  requests existed only once the note was signed, so a doctor had to sign before knowing the results.
- **Decision:**
  - **Finish** asks "What happens next?" and does everything in one transaction (`finish_consultation`): the note, its tests,
    the visit and the follow-up, or nothing.
  - **Finished** and **Come back another day** sign the note (reason for the visit and a diagnosis, as before). "Finish and sign
    later" ends the visit and keeps the draft, so an unsigned note never holds a patient back; Today still reminds its author.
  - **Tests today** sends the note's tests to the lab at once and leaves the note a **draft**. The visit goes back to Waiting with
    the same number, without a second fee, labelled "At lab", then "Results ready". A doctor can start it again at any time.
  - A note may therefore have several lab requests. Tests go to the lab once: signing sends only those not sent yet, and a
    test cancelled with a reason is not sent again.
  - The note saves by itself.
- **What does not change:** signed notes are never rewritten and corrections need a reason; only its author sees a draft; the
  payment gate (ADR 0011) applies to every lab request; another doctor who takes the patient sees the tests and results.
- **Consequences:**
  - A visit sent for tests cannot be cancelled or marked "left before being seen": the patient was seen. If the patient does not
    return, it is in Backlog the next day, where a person closes it; the nightly job leaves it alone.
  - Lab requests can now rest on a note that is not signed. The audit log names who sent them.
  - `close_consultation` stays while the app accepts an older database (TD-317).
  - A clinician should review the page before the pilot uses it (docs/02 §10).
