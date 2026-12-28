# Screen standard, phase 3 — Consultation

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Brief: `docs/design/screen-standard/README.md`,
pictures 4 and 5. Decisions: ADR 0013. Plan approved by the product owner on 28 December 2026.

| Field | Content |
|---|---|
| Feature ID | 05.04-05.14 (consultation), 03.08 (patient queue), 03.09-03.12 (closure and follow-ups), 06.03 (lab requests) |
| Actor(s) | Doctor, nurse; the lab and reception see the effect |
| User story | As a doctor, I want one simple page for the patient in front of me and one button to end, so that I write, order tests and decide what happens next without looking for anything |
| Dependencies | screen-standard-phase-2.md, ADR 0011, ADR 0012, 05.01-05.13, 06.03-06.13 |

## Scope
In: the consultation page, the nursing note, "What happens next?", a patient waiting for tests, older lab requests in Backlog on
the shared ticket, and the Laboratory button "New test".
Out: Pharmacy and the patient's page (phase 4), the menu (phase 5).

## Workflow
1. **Start** on Today opens the consultation: Why they came, What you found, Diagnosis, Tests, Medicines. Beside it: Allergies (with
   one line of current medicines and long-term illnesses), Vitals, Last visit.
2. **Add more** holds History, Assessment, Plan, advice, review in N days, referral, certificates and the nursing note. It opens
   by itself when one of them has something in it.
3. The writing saves by itself. If saving fails, the page says so, tries again, and offers "Try again".
4. **Finish** → **What happens next?**
   - **Finished**: signs, sends the tests, the visit is Done.
   - **Tests today**: sends the tests, keeps the draft, the patient waits with the same number: "At lab", then "Results ready".
   - **Come back another day**: as Finished, with a follow-up: a day and a time, a day only, or no day (Backlog).
   - **Finish and sign later**: ends the visit and keeps the draft.
5. After Finish the page stays open when there is something to print; otherwise it returns to Today.
6. A nurse has the same page with **Sign**. A signed note, a correction and a late note keep their own Sign.

## Where everything went
| Before | Now |
|---|---|
| Save draft | Saved by itself |
| Sign | Finish (consultation); Sign (nursing note, correction, note written after the visit) |
| Urgent, note to the lab, remove or cancel a test | "Change" on the test's line |
| Lab results and report | "See the result" on the test's line |
| Current medicines, medical history, chronic follow-up, past diagnoses | "Medical history", in a window over the page |
| Earlier vitals, charts | "Earlier vitals and charts" |
| Patient number, date, site | The patient's page and the printed papers |
| Outcome | One small line in "What happens next?": Home, or Referred when there is a referral |
| Print, Amend, earlier versions | On the signed note |

## Business rules
1. One transaction: note, tests, visit and follow-up succeed or fail together, once per idempotency key.
2. Signing needs a reason for the visit and a diagnosis, and a confirmation when a medicine matches an allergy on record.
3. "Tests today" needs at least one test for the clinic's lab that is not ready (`TESTS_REQUIRED`).
4. A test goes to the lab once. The payment gate applies to every request (ADR 0011); a consultation paid once is not paid again.
5. A visit sent for tests cannot be cancelled or marked "left before being seen". The next day it is in Backlog.
6. Text typed in Diagnosis and not picked from the list is kept, as a provisional diagnosis without a code.
7. An emergency is never held back: a visit can always be ended without signing.

## Permissions
No new keys (docs/04). `finish_consultation`: `visit.close_clinical`; signing as `sign_note`; tests `lab.request`. Another doctor sees
results, never the draft. Tests: other roles, another site and another clinic are refused.

## Data changes
Migration `20270324000001_consultation_finish.sql` (needs human review): `visits.at_lab_since` and its trigger, `finish_consultation`,
`private.sync_note_lab_orders` (used when signing and at Finish), `lab_orders.note_id` no longer unique, `open_visit_notes`
(`finish`, `last_visit`), `reception_board` (`lab_wait`), `list_backlog` (`service_label`), `close_visit_left_open` and
`close_stale_visits` for visits sent for tests. Nothing is deleted or rewritten. The app works before and after it.

## UI states
Loading and errors as before. Vitals from an earlier visit say so. "Not asked yet" for allergies stays red. Someone changed the visit
meanwhile: the page is read again and says so. No network: the text stays on the page and is saved when the network is back.
Old database: no "Tests today". All texts in English and French.

## Acceptance criteria
- Given text in the note, when the doctor stops typing, then "Saved" appears and the text is there after reopening.
- Given a test asked for, when "Tests today" is confirmed, then the patient is in Waiting with the same number and "At lab", and the
  request is at To pay on Laboratory.
- Given all results confirmed, then the ticket says "Results ready", and Start opens the same draft with the results.
- Given a note without a diagnosis, when the doctor confirms Finished, then the window says what is missing and offers to sign later.
- Given a visit already With doctor before the update, then Finish works on it.
- Given a signed note, then it shows every part and is corrected only with a reason.

**Tests:** `tests/db/consultation-finish.test.ts`, `lab-orders.test.ts`, `close-consultation.test.ts`; `tests/unit/consultation.test.ts`;
`tests/e2e/consultation-next.spec.ts`, `consultation.spec.ts`, `documents.spec.ts`, `prescriptions.spec.ts`, `finish-visit.spec.ts`,
`queue-boards.spec.ts`.
