# Fixes from the first demo visit

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Decisions: ADR 0016. Plan approved by the
product owner on 29 December 2026. Replaces, where they disagree: 03.08d-payment-gate-and-boards.md (Workflow 1),
queue-arrival-controls.md (walk-in card) and screen-standard-phase-2.md.

| Field | Content |
|---|---|
| Feature ID | 03.05, 03.08 (check-in), 04.09 (unpaid), 05.04 (consultation note), 01.06 (Settings) |
| Actor(s) | Reception, cashier, doctor, owner, clinic admin |
| User story | As the clinic, I want the board to say what is true about payment, so that no visit is forgotten |
| Dependencies | ADR 0011 to 0013 |

## Scope
In: the label and record of a pay-later visit without a price, the No bill yet list, the notice of an unsigned note, one check-in,
Settings tabs, the No price message. Out: a request for a lab test without a price (TD-326), a follow-up due today chosen
as a walk-in (TD-327).

## Business rules
1. "Emergency, pay later" is kept with its reason, whatever is due, unless money paid in advance settles the visit.
2. A ticket reads Paid only when money was received; Nothing to pay when nothing was due and nothing received.
3. No bill yet lists a visit when its gate had nothing due although it was to be paid later, nothing was paid in advance, it is not
   cancelled, and its bills hold only tests or medicines. Adding the service takes it off; the bill is then in Unpaid.
4. Choosing a patient in Check in opens the visit: their appointment of today when they have one, else a walk-in. The message
   gives the ticket number.
5. Without a linked price nothing is opened: the patient is in Expected and the message offers Emergency check-in and, for who may
   change it, "Link a price", which opens the visit type's line under Billed at check-in. Others are told whom to ask.
6. A colleague's consultation note that was never signed is announced with its author and start.

## Permissions
No new key. `list_unbilled_visits`: as the unpaid list (`invoice.read` with a billing key), the person's sites only. The note's
notice: as `open_visit_notes`. Linking a price: `service.catalog.manage`.

## Data changes
Migration `20270327000001_demo_visit_fixes.sql` (needs human review): new `private.visit_prepaid`, `public.list_unbilled_visits`;
replaced `private.gate_decide`, `private.board_visit_json` (`gate_prepaid`), `private.payment_decision_json` (`prepaid`),
`public.open_visit_notes` (`unsigned_notes`). No table, policy or row changes.

## UI states
No bill yet is hidden when empty. Settings tabs go to a second line when they do not fit. English and French.

## Acceptance criteria
- Given no price linked, when a patient is checked in as an emergency, then the ticket says Pay later, the bill page has the
  reason, and Finance → Unpaid lists the visit until its consultation is on a bill.
- Given a walk-in, when they are chosen in Check in, then they are at To pay or Waiting with a ticket, without a second step.
- Given a booked patient chosen there, then their appointment is checked in and they are on the board once.
- Given a colleague's draft, when a doctor opens the visit, then they read who started it and when, and never its text.
- Given a laptop or a phone, then every Settings tab is in view without scrolling sideways.

**Tests:** `tests/db/demo-visit-fixes.test.ts`, `access-sweep.test.ts`; `tests/unit/board-stages.test.ts`;
`tests/e2e/demo-visit-fixes.spec.ts`, `reception-queue.spec.ts`, `queue-simplify.spec.ts`.
