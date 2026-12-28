# UAT batch 2: the lab flow (UAT-40, 42, 43, 44, 45, 46, 49, 56)

> **Update (screen standard, phase 2, 28 December 2026):** the steps are To pay → Take sample → Enter result → Check result →
> Ready. UAT-43: a result a doctor asked for also leaves the worklist when that doctor opens it. UAT-44: an urgent request
> is first in its step; it passes To pay with "Emergency, pay later" and a reason (ADR 0011). See
> `screen-standard-phase-2.md`.

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Source: the UAT tab of the backlog
sheet. UAT-46 was decided by the product owner on 23 December 2026: **the lab technician confirms normal results; only
a doctor confirms abnormal ones.** Doctors could only read lab results before; they now get the right to confirm.
Changes 06.11-06.14 (validation) and the lab redesign (delivery, history) where noted.

| Field | Content |
|---|---|
| Feature ID | 06.15 (UAT-40, 42, 43, 44, 45, 46, 49, 56) |
| Actor(s) | Lab technician, doctor, nurse, cashier |
| User story | As the lab, I want one clear next step per request, with the same step names everywhere, so that nothing is missed. As a doctor, I want to confirm results that are not normal and to be told when my patients' results are ready. |
| Dependencies | 06.06-06.10, 06.11-06.14, lab-redesign.md, UAT batch 1 (UAT-41, pay first), backlog task 19 (the bell) |

## Scope
In scope:
- **UAT-40, step names.** The worklist tabs and the request page show the same steps, in this order: Waiting for
  payment, Take sample, Enter result, Check result, Give result (FR: En attente de paiement, Prélever, Saisir le
  résultat, Vérifier le résultat, Remettre le résultat), then "Given to patient" once handed over. Today's lab list uses
  the same names.
- **UAT-42, one main button per step.** Take payment (or "Waiting for cashier" for those who cannot take it), Sample
  taken, Enter result, Confirm result (was "Validate"), Print the report / Given to patient. Cancelling the request
  moves into the ⋯ menu (the queue's menu, now shared). When a result needs a doctor the lab sees "Not normal: a doctor
  confirms this result" instead of the button.
- **UAT-43, handover.** "Given to patient" records who and when. The request then leaves the worklist and appears in
  History; the worklist's "Give result" tab holds confirmed requests not handed over yet. Printing is still logged
  (who, when) but no longer counts as handed over.
- **UAT-44, urgent.** An urgent request, or any request for an urgent visit, is never held for payment: it goes to Take
  sample, first in the list, tagged Urgent. Its bill stays owed (Finance → Unpaid).
- **UAT-45, cards.** The patient's name is the card's headline; the request number is small; the whole card opens the
  request. The request page has the same header.
- **UAT-46, who confirms.** See Business rules 1-3. A doctor's page "Lab results to confirm" (`/lab/confirm`) lists
  the requests waiting for a doctor at the site: critical first, then urgent, then oldest. It is linked from the bell
  and from Today ("Lab results to confirm"). The doctor opens a request (`/lab/orders/:id`), checks and confirms each
  result.
- **UAT-49, no SMS or WhatsApp.** The buttons are gone; only "Print the report" and "Given to patient". The server
  refuses `sms` and `whatsapp` (`NOT_AVAILABLE`) until sending really works (TD-217); nothing is shown as sent unless
  it was.
- **UAT-56, the doctor is told.** The doctor's bell gets "Lab results today": requests they asked for with results
  confirmed today, newest first, "Result ready" (or "Part of the result ready"), abnormal and critical marked, opening
  the report. Opening the bell marks them seen. A doctor also sees how many results wait for a doctor.

Out of scope: sending the report by SMS or WhatsApp (TD-217); a push or WhatsApp message to the doctor; a lab entry in
the doctor's side menu (TD-279).

## Workflow
Waiting for payment → (Take payment, or the cashier) → Take sample → (Sample taken) → Enter result → (Enter result) →
Check result → (Confirm result: the lab if normal, else a doctor) → Give result → (Print the report; Given to patient)
→ History.

## Business rules
1. `validate_lab_result` accepts `lab.result.validate` (lab technician) or the new `lab.result.confirm_abnormal`
   (doctor). A result that is not normal needs `lab.result.confirm_abnormal`, else `DOCTOR_CONFIRMS`.
2. "Not normal" is any flag other than `normal`: abnormal, critical, and no flag (a text result or a value with no
   normal range, which nobody compared). A doctor may also confirm a normal result.
3. The second-technician setting (D9, `SAME_VALIDATOR`) still applies. The audit `patient.lab_validate` adds who
   confirmed (`by`: `lab` or `doctor`), never values.
4. A doctor opens a request (`get_lab_order`) with `lab.result.confirm_abnormal`; reading stays written to the
   patient's access list (`patient.lab_open`). Doctors still cannot take samples or enter results.
5. `record_lab_delivery` methods: `print` (anyone who reads results: the lab, nurses, doctors; logged only) and `given`
   (`lab.specimen.manage`: sets `delivered_at` once, closes a lab walk-in's visit as before). Both only once every test
   is confirmed or cancelled (`NOT_VALIDATED`). `sms` and `whatsapp` give `NOT_AVAILABLE`; anything else
   `INVALID_REQUEST`. The rights check comes first.
6. The worklist lists a confirmed request until it is given (`delivered_at` set); History lists only given requests.
7. Pay first (`private.lab_unpaid_before_sample`) is unchanged on the server: never for an urgent request or an urgent
   visit. The worklist now reports such a request as `urgent` and sorts it first.
8. The bell's lab notices hold the order number, time, flag summary, whether all tests are confirmed and the patient's
   name (only with `patient.read`); never test names or values. They are new while confirmed after the doctor last
   opened the bell (`staff_notice_settings.lab_seen_at`).

## Data
Migration `20270313000001_lab_flow_uat.sql`: permission `lab.result.confirm_abnormal` (granted to the system role
doctor), delivery method `given`, `staff_notice_settings.lab_seen_at`, `private.lab_needs_doctor`, new RPC
`list_lab_to_confirm`, and new versions of `validate_lab_result`, `get_lab_order`, `record_lab_delivery`,
`list_lab_worklist`, `list_lab_history`, `list_my_notices`, `mark_notices_seen`.

## Audit
`patient.lab_validate` (with `by`), `patient.lab_deliver` (method), `lab.to_confirm_open` (counts only),
`patient.lab_open`.

## Acceptance
- The lab confirms a normal result; an abnormal, critical or text result shows "a doctor confirms" and the server
  refuses the lab (`DOCTOR_CONFIRMS`); a doctor confirms it.
- Only doctors list results to confirm; other clinics and sites are refused.
- Printing is logged and the request stays in Give result; "Given to patient" moves it to History.
- No SMS or WhatsApp button; the server refuses them.
- An urgent visit's unpaid request is in Take sample, first, tagged Urgent; its bill stays owed.
- The doctor's bell lists today's confirmed results of their requests, abnormal marked, and opens the report.
- Tests: `tests/db/lab-flow-uat.test.ts`, `tests/e2e/lab-flow-uat.spec.ts`, and the updated lab specs.

## Notes for review
- Requests printed before this change but never marked given are now in "Give result" until the lab marks them given
  (TD-278).
- Migration, permission change and the clinical rule need a human review before merge.
