# Screen standard, phase 5 — The menu

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Brief:
`docs/design/screen-standard/README.md`. Decisions: ADR 0015. Plan approved by the product owner on 28 December 2026.
Replaces, where they disagree: ux-restructure.md (PR 5), today-v2.md and screen-standard-phase-2.md ("Needs action").

| Field | Content |
|---|---|
| Feature ID | 09.01 (what needs action), 01.06 (navigation by role) |
| Actor(s) | Everyone |
| User story | As a member of the clinic, I want a short menu that shows my pages and what waits for me there |
| Dependencies | ADR 0011 to 0014 |

## Scope
In: the menu, its numbers, the name menu, Staff inside Settings, the start page of each role, Laboratory → Backlog.
Out: the look of Stock, Finance, Reports and Staff (a separate change right after); alerts for critical results.

## Business rules
1. An item is shown when the person may open its page. A group without items is not shown.
2. A number counts what this person can handle: never their own requests, never another site's, never a kind of item they do not see.
3. Pharmacy's number is the To give column of its board. The numbers on the tabs of Stock and Finance add up to the menu's.
4. A person starts on the first page of their menu; a page they may not open leads there.
5. When the numbers cannot be read, the menu works without them. Nothing in the menu blocks care.

## Permissions
No new key. Today: `queue.manage`, `visit.assign`, `visit.checkin`, `payment.record`, `invoice.bill_later` or
`visit.close_clinical`. Settings: any key that changes something there (`canChangeSettings`). The others as before.
`menu_counts` checks each count: `discount.approve`, `invoice.void`, `refund.issue`, `expense.approve`, `stock.adjust.approve`,
`cash_session.reconcile`, `stock.read` or `stock.movement.post`, `pharmacy.dispense`, `visit.close_clinical`.

## Data changes
Migration `20270326000001_menu_counts.sql` (needs human review): one new function, `menu_counts`, that only counts. No table or row
changed. Not audited: numbers only, no names. The app works before and after it (TD-321).

## UI states
Desktop: one column. Phone: one row to swipe, and nothing makes the page wider. The selected page is soft blue-grey. Screen readers
hear "4 to handle". The name menu closes with Escape, a click outside, or a choice. English and French.

## Acceptance criteria
- Given each role, then the menu has only its pages, and the person starts on the first.
- Given an approver, then Finance shows what waits for them, and the same number is on the right tab; at zero nothing is shown.
- Given two prescriptions at To give, then the pharmacist's menu shows 2.
- Given a doctor with an unfinished consultation of yesterday, then Today's Backlog button shows 1.
- Given an older address (`/staff`, `/dashboard`, `/visits`), then it opens the same thing.
- Given one patient who goes from booking to payment, doctor, lab, doctor, pharmacy and follow-up, then the ticket number never
  changes and the patient is never twice on Today.

**Tests:** `tests/db/menu-counts.test.ts` (with the whole visit), `access-sweep.test.ts`; `tests/unit/menu.test.ts`;
`tests/e2e/navigation.spec.ts`, `dashboard.spec.ts`, `queue-board-uat.spec.ts`.
