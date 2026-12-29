# 0018 — In the laboratory, payment is a status checked once, at check-in

- **Status:** accepted (product owner, 29 December 2026). Laboratory only; Today keeps To pay until its own phase.
- **Context:** To pay was a step of the laboratory. A request could only be waiting for money or waiting for a sample, so staff had to
  know who does what next, and a paid patient who was not there yet stood at Take sample.
- **Decision** (changes ADR 0011, 0012 and 0017 for the laboratory):
  - Three lists: **Requested** (asked for, not checked in), **In lab** (Take sample, Enter result, Check result, with a filter) and
    **Ready**. Requested has an Unpaid filter.
  - A request stays at Requested, **paid or not**, until someone checks it in. No sample is taken before.
  - **Check-in is one server command.** Paid or nothing to pay: it goes on. Unpaid or part-paid: refused, unless the payment or a
    reason (Urgent, Insurance, Pay later, Other with a few words) comes with it. The payment and the check-in succeed or fail together.
  - The reason, the person, the time and the amount left are kept for ever (`lab_check_ins`), and Finance → Unpaid shows them.
  - **Unpaid** is a word on the ticket at every step until the bill is settled, also when an insurer or the patient was billed for later.
    Paid and nothing to pay are not said. The payment can be taken on the request's page at any step.
  - **Undo** after Check in and Sample taken: about ten seconds on screen, two minutes on the server, always logged. It never cancels a
    payment. Samples undone keep their numbers, as rejected.
  - Requests of earlier days not checked in are in **Backlog only**, paid or not.
- **What does not change:** who may do what; Free and Billed to invoice (on the request's page); a doctor confirms results that are not
  normal; a signed note or a posted payment is never changed.
- **Consequences:**
  - Payment never blocks an urgent test: Urgent is already selected and nothing else is asked.
  - A paid patient needs one tap that was not needed before.
  - More requests may go on unpaid, because it is easier; each has a name and a reason in Finance.
  - The migration moves requests at To pay to Requested, still unpaid, and leaves every other one at its step. It can be taken back with
    `supabase/rollbacks/20270328000001_lab_check_in_rollback.sql`.
