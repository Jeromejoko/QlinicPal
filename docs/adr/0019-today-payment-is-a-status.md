# 0019 — On Today, payment is a status checked once, at check-in

- **Status:** accepted (product owner, 29 December 2026). The same rule as the laboratory (ADR 0018). Pharmacy keeps To pay.
- **Context:** To pay was a step of Today: a patient could not reach the doctor before a decision about money, and staff had to look in two
  lists for the people who were there.
- **Decision** (changes ADR 0011, 0012 and 0016 for Today):
  - Four lists: **Expected**, **Waiting**, **With doctor**, **Done**. Waiting has an Unpaid filter.
  - **Check-in is one server command** (`check_in_visit`) from a ticket, the Check in window and the patient's own page. Nothing to pay, or
    paid in advance: one tap. Money owed: refused with the amount, unless the payment, a reason (Urgent, Insurance, Pay later, Other with a
    few words), Free or an invoice comes with it. All of it succeeds or fails together; otherwise the patient stays in Expected.
  - **Unpaid** is a word on the ticket from Waiting on, until the consultation is settled, also when it is billed for later. Not in Expected,
    where nothing is owed yet. Paid and nothing to pay are not said. It is the consultation only: tests and medicines have their own pages.
  - **Unpaid never holds a patient back**: a doctor can always start someone in Waiting. The trigger that refused it is gone.
  - Payment can be taken from the ticket's page at any step. Someone who only takes money has Take payment on the ticket itself.
  - Free and Billed to invoice are on the ticket's page in Expected; choosing one checks the patient in. A Free asked of an approver no longer
    holds the patient: refused, the balance goes to Finance.
  - Every check-in is kept for ever with the amount left, the reason and who (`visit_check_ins`), and Finance → Unpaid shows it.
  - **Undo** after a check-in: about ten seconds on screen, two minutes on the server, only while no money was taken, no Free or invoice was
    chosen and the doctor has not started. The visit is cancelled, its unpaid bill is voided and the patient is back in Expected. Logged.
- **What does not change:** who may do what; approvals; refunds; a posted payment, a bill, a decision and the audit log are never changed.
- **Consequences:**
  - More consultations may go on unpaid, because it is easier; each has a name and a reason in Finance.
  - An urgent patient is never stopped, also with no price linked; that visit is in Finance → No bill yet.
  - The migration moves patients at To pay to Waiting, still unpaid. It can be taken back with
    `supabase/rollbacks/20270329000001_today_check_in_rollback.sql`.
