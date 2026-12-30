# 0012 — One board for the day: Today replaces the Queue, five lab steps, two check-in services

- **Status:** accepted (product owner, 28 December 2026: `docs/design/screen-standard/README.md`, phase 2); the steps of the
  laboratory are changed by ADR 0018, To pay on Today is removed by ADR 0019
- **Context:** the Queue had three tabs (Consultations, Follow-up, Laboratory) beside a Today page that listed the same
  patients again with number cards; the lab had seven steps, two of which (Requested, Payment) waited for the same
  thing; check-in offered Pharmacy, although nobody needs a ticket to buy medicine. The product owner asked for one
  simple standard across the app, in five phases.
- **Decision:**
  - **Today is the board**: Expected → To pay → Waiting → With doctor → Done. The Queue leaves the menu and `/visits`
    redirects. A follow-up is a visit type written on its ticket. What is not for today is behind one small filter,
    **Backlog**: visits left open on earlier days, follow-ups to schedule, future bookings, older lab requests.
  - **One ticket everywhere**: number and time, patient, visit type or tests, at most two labels (Urgent and Critical
    always show), one button. Tapping it opens its page, which has every other action. Someone who may not take money
    reads "Waiting for payment" instead of the button; a decision they may record (Emergency, Free, invoice) is on the page.
  - **Laboratory**: To pay → Take sample → Enter result → Check result → Ready. A new request is at To pay at once;
    "Requested" and "Send to payment" are gone. It passes on by itself when it is settled, or when its consultation was
    billed to invoice or marked pay later. A finished request is in History.
  - **Ready**: a walk-in's ticket has "Give result". A result a doctor asked for leaves the board when that doctor opens
    it; the lab can still mark it given to the patient.
  - **Check-in** offers Consultation and Laboratory. Imaging is off until the clinic turns it on. Pharmacy is never
    offered: a purchase is a counter sale. Tickets already open for Pharmacy or Imaging are still finished as before.
  - **Off Today**: the number cards (revenue is in Finance), greeting, clock, recent activity, Register and Book (each on
    its own page). "Needs action" stays as one small line until the menu shows counts (phase 5: done, ADR 0015). The setup list is in
    Settings.
  - **Look** (changes ADR 0005 page by page, Today and Laboratory first): 1px `line` borders instead of 2px navy
    outlines, no blue button edge, one solid button per screen, soft buttons on tickets.
- **What does not change:** the payment gate (ADR 0011). An urgent request is first in its step but still needs
  "Emergency, pay later" with a reason, always one tap away at To pay; no decision is recorded without a person.
  Permissions, except that a pharmacist no longer checks patients in (there is nothing left for them to check in for).
- **Consequences:**
  - The app and the database are updated separately (TD-300): the screens accept a database from before
    `20270323000001` (TD-314), and the old commands stay.
  - Requests waiting at Requested move to To pay, or further if already covered. No payment is invented, nothing is deleted.
  - Until phase 3, a patient sent for tests is still in Done on Today and followed on Laboratory. Since phase 3 the
    patient waits on Today with the same number (ADR 0013).
