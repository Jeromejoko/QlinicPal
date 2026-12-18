# 0008 — Waivers need a named approver; a visit is Done only when settled

- **Status:** accepted (queue fixes plan approved 18 December 2026)
- **Context:** the board offered "Free", which anyone at the desk could pick, and visits left the board when the doctor
  ended them whatever the bill. docs/04 already separates asking for a discount from approving it (04.10,
  `SELF_APPROVAL`), and the product owner asked that a waiver record who approved it and that a visit move to Done only
  once its bill is settled.
- **Decision:**
  - "Free" is replaced by **Waive**: the desk picks an approver who holds `discount.approve` and is not themselves, with
    a required reason. The approver confirms in Finance → Approvals. Meanwhile the card shows "Waiver pending", which
    blocks Lab, Pharmacy and taking money, never the doctor. Approving keeps the bill lines with a 100 % discount
    (0 total) and makes a numbered 0 receipt marked Waived; rejecting issues the bill.
  - A stored "Free" on an appointment paid in advance stays possible before the day, but at check-in it opens Waive.
  - **Done only when settled** (paid, waived, or invoiced to pay later). Finish refuses with `NOT_SETTLED`; when the
    doctor ends a visit with money due, the visit waits at the "Cashier" stop. "Patient left" with a reason is the way
    out for a patient who goes without paying (the bill stays due in Finance). The nightly close of the day is not held.
  - Lab and Pharmacy start only once their lines are paid or waived, whatever the clinic's payment timing setting
    (before the doctor / after the visit); urgent visits and orders are exempt.
  - Cash taken from the board needs the cashier's open register (`NO_OPEN_REGISTER`); a 0 waiver receipt does not.
- **Consequences:**
  - A clinic with one owner and no other approver cannot waive (no one else may approve); the popup says so. It can add
    the Discount approver role to someone.
  - The "after the visit" payment timing now only affects the consultation; lab tests and medicine are always paid
    first (deviation from queue-flow.md, which let them be billed after).
  - Issued unpaid bills are voided when a waiver is approved (a void with the reason, not an edit), so the history shows
    the original bill and its cancellation.
