# 0017 — Calm lists, and red words instead of pills for Urgent and Critical

- **Status:** accepted (product owner, 29 December 2026); ADR 0018: Backlog also holds paid requests not checked in, the rule is now
  `isOlderRequest`, and an unpaid request says so in a word
- **Context:** with 40 patients or more, Backlog was a wall of cards, and labels in pills all looked equally important. An unpaid
  lab request of an earlier day was both at To pay and in Backlog.
- **Decision** (changes ADR 0012 for the screens named here):
  - **Follow-ups to come** and **Laboratory → Backlog** are one-line rows in groups that open and close. Overdue follow-ups are
    always all shown. Nothing urgent is hidden: urgent requests come first, and a closed group says how many it has.
  - On the tickets of **Today** and **Laboratory**, Urgent and Critical are red words on the first line, Critical with a warning
    sign. The word carries the meaning, not the colour. Abnormal is a bold word next to its test.
  - Laboratory tickets have no pills. On Today, "Nothing to pay" is grey text; the other labels keep their pill.
  - In a Laboratory column: Critical, then Urgent, then the oldest.
  - An unpaid lab request of an earlier day is in **Backlog only**. Both pages read the same list (`list_lab_worklist`) and use the
    same rule (`isOlderUnpaid`), so a request is always on exactly one of them.
  - **Today** has two text tabs under its title, Queue (the board, open first) and Backlog, the same component as on Laboratory
    (`TextTabs`), in place of the Backlog pill button.
- **What does not change:** the database, the payment gate, who may see or do what.
- **Consequences:** at midnight an unpaid request leaves To pay for Backlog, urgent or not; whoever takes payments has to look there.
  Pharmacy, the lab history and the appointments to come keep their look for now (TD-328).
