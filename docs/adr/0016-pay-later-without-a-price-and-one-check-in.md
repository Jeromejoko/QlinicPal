# 0016 — Pay later stays pay later without a price; one check-in for a walk-in

- **Status:** accepted (product owner, 29 December 2026, after the first demo visit); ADR 0019: Paid and Nothing to pay are no longer said on
  Today, and check-in asks for the payment
- **Context:** ADR 0011 passed a visit as "Already covered" whenever nothing was due, whatever was chosen. With no price linked to
  the visit type, "Emergency, pay later" was recorded as covered, its reason was lost, the ticket said Paid, and nothing in
  Finance called for a bill. A walk-in chosen in the Check in window had to be checked in a second time on the board.
- **Decision:**
  - **Emergency, pay later** is recorded as chosen, with its reason, also when nothing is due because no price is known. This
    replaces the "nothing due" rule of ADR 0011 for this outcome only. Money already paid in advance still covers the visit.
  - **Paid** is shown only when money was received, at the gate or in advance. Already covered without money reads **Nothing to pay**.
  - Finance → Unpaid starts with **No bill yet**: visits that went on to be paid later without a price, until their service is on
    a bill. No amount is guessed.
  - **One check-in.** Choosing a patient in the Check in window gives the ticket at once (To pay, or Waiting). Someone expected
    today is checked in on their own appointment. The two steps came from the time when payment and vital signs were
    chosen on the card before arrival; payment has its own step now, and vital signs are taken on the ticket.
  - **An unsigned consultation note** is announced to colleagues who open the visit: its author and its start, never its text.
- **What does not change:** decisions are never rewritten; only its author reads a draft; who may choose each outcome; emergency
  care is never held.
- **Consequences:**
  - Lab tests of a consultation paid later without a price follow it as pay later, as they did when it had a price.
  - Visits recorded as covered before the change keep that record. They read Nothing to pay and are listed under No bill yet,
    without the reason, which was not kept.
  - The app works with a database from before `20270327000001` (TD-325).
