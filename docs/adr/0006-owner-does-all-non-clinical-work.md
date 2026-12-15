# 0006 — The owner can do all non-clinical work

- **Status:** proposed (for owner review in the owner-rights pull request)
- **Context:** in docs/04 §3 the owner approves, checks and reports, but cannot register a patient, check one in, book,
  take a payment, open a register, give out medicine or receive stock. In testing, the product owner signed in as the
  owner and found no way to register a patient or take a walk-in on the Today page. In a small Cameroonian clinic the
  owner often covers the front desk, the register or the pharmacy, and adding roles to oneself is not obvious.
  The product owner decided (12 December 2026): the owner does everything that is not clinical.
- **Decision:**
  - The system role *Owner* also gets: `patient.create`, `patient.update`, `patient.documents.upload`,
    `visit.checkin`, `queue.manage`, `appointment.manage`, `invoice.create`, `payment.record`, `receipt.print`,
    `billing.adjustment.request`, `cash_session.open`, `cash_session.close`, `pharmacy.dispense`,
    `stock.movement.post`, `stock.adjust.request`, `procurement.manage`
    (migration `20270124000001_owner_operational_rights.sql`).
  - Clinical work is **not** added: notes, vital signs, prescriptions, lab requests, lab specimens and results,
    certificates, referrals, reading patient documents, `visit.close_clinical` and `patient.record.export`.
    An owner who consults adds *Doctor* or *Nurse* to themselves in Admin → Staff (owners may change their own roles).
  - Separation of duties stays in the database: whoever asked for a discount, refund, stock adjustment, count,
    expense or supplier bill, or opened a register, can still not approve it (`SELF_APPROVAL`). A register is closed
    only by whoever opened it.
  - The Today page of the owner shows **Register a patient** and **Check in** next to the main button.
- **Consequences:**
  - A deviation from docs/04 §3 (matrix and owner description updated, with a note).
  - The owner can take money and also approve a refund or discount that a cashier asked for, so one person can both
    take cash and approve its return on someone else's invoice. Mitigations: the audit log, the cash reconciliation,
    and the approvals report; a clinic that wants stricter control gives refund approval to someone else.
  - In a clinic with a single owner and no approver role, an owner's own discount, refund or stock-adjustment request
    waits for an approver who does not exist; the owner cancels it or adds an approver. Likewise, a register the
    owner opened that closes with a shortfall or surplus can only be accepted by another owner (TD-206).
  - The owner's role reaches about three quarters of the server commands (the access sweep allows 80 % for the owner,
    60 % for every other role).

## Confirmed again (14 December 2026, backlog task 23)
The roles grid in the 14 Dec 2026 backlog showed the owner reading consultation notes, prescriptions and lab results and
recording vital signs. Asked about this conflict, the product owner chose to keep this decision: the owner gets clinical
access only by also taking Doctor, Nurse or Lab technician. The roles page marks those cells "✗ *" with a footnote.
