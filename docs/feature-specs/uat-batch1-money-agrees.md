# UAT batch 1, part 1: money agrees on every screen (UAT-12, UAT-13, UAT-14, UAT-41)

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Source: the UAT tab of the backlog
sheet, written on 22 December 2026 from the live app. Decisions taken by the product owner on 22 December 2026
("use the recommendations"): conflicts 5, 6 and 8 below.

| Field | Content |
|---|---|
| Feature ID | UAT-12, UAT-13, UAT-14, UAT-41 (changes 04.09, today-v2, lab redesign) |
| Actor(s) | Cashier, receptionist, owner, lab technician |
| User story | As a cashier, I want the Queue, Today and Finance to show the same bills as owed, so that no patient leaves owing money that only one screen shows. |
| Dependencies | 04.09 balances, queue flow, 03.08b Pay tag, today-v2, lab redesign |

## Scope
In scope:
- One definition of a bill still owed, used by Finance → Unpaid and Today's To pay, matching the board's Pay tag.
- Today's To pay: every bill still owed at the site, split into today and older days; the tile opens Finance → Unpaid.
- Lab worklist: a "Waiting for payment" stage before "To sample".
- Screens read again every 5 seconds and when the tab comes back: Today, Finance (day view and Unpaid), Lab worklist
  (the Queue already did).
- Today opens on the same site as the Queue and Finance (the site this device works at).

Out of scope: instant updates (Supabase Realtime, TD-224); issuing a bill earlier; the board columns (part 2).

## Decisions (they replace earlier rules)
- **Conflict 5 (drafts owed), option B.** 04.09 said "Drafts are not owed". Now the open (draft) bill of a visit is
  owed and listed in Finance → Unpaid, marked **Bill open**, as the board's Pay tag already counted it. Bills are still
  issued as before (at the desk or when the visit closes). Patient statements and balances (04.13) are unchanged:
  they still count issued bills only.
- **Conflict 6 (To pay scope).** today-v2 said "To pay: visits of the day". Now it is every bill still owed at the
  site, today and older.
- **Conflict 8 (refresh).** TD-224 stays: no Realtime. "Without a refresh" means within 5 seconds, or at once when the
  person comes back to the tab.

## Business rules
1. A bill is **owed** when it is issued or partly paid with a balance, or when it is the open (draft) bill of a visit
   that is not cancelled, has a total above zero and has no waiver waiting for approval
   (`private.owed_bills`). Its amount owed is total − paid (a draft: its total).
2. Finance → Unpaid lists the owed bills at the person's sites, oldest first (by issue date, or the date the bill was
   opened). An open bill has no number yet and shows **Bill open**; Collect opens the visit's bill as before.
3. Today's To pay counts the owed bills at the site: count and total, and when some are older, how many of them and
   their total. "Today" is the visit's ticket date, or the day the bill was issued (or opened) for a bill without a visit,
   in the site's time zone. The tile opens Finance → Unpaid.
4. A lab request that must be paid before its sample (`pay_first`: not urgent, billing in use, a test line not paid)
   is in **Waiting for payment**, not in To sample. Once paid, it moves to To sample. The server rule is unchanged: a
   sample is refused while unpaid (`NOT_PAID`), and urgent tests never wait.
   Today's lab list says the same: such a request shows **To pay before the sample** (the badge Lab shows), not
   To collect (added 23 December 2026: Today had kept To collect).
5. Today, Finance (day view and Unpaid) and the Lab worklist read again every 5 seconds and when the tab is shown again.

## Permissions
Unchanged. Finance → Unpaid needs the full billing view and site membership (`PERMISSION_DENIED` otherwise, other
clinics included). Today's To pay needs `invoice.read`. `private.owed_bills` is not callable by any role.

## Data changes
Migration `20270308000001_money_agrees.sql`: new `private.owed_bills`; `public.list_unpaid_invoices` replaced, with a
new column `bill_open`; `public.today_board` replaced (To pay gains `today_count`, `today_minor`, `older_count`,
`older_minor`). No table, RLS, bill, payment or posting changes; no audit change.

## UI states
- Unpaid: "Bill open" / "Facture ouverte"; "opened today" / "ouverte aujourd'hui"; "opened {days} days ago" /
  "ouverte il y a {days} jours".
- Today: "{total} · {today} today, {older} older ({olderDue})" / "{total} · {today} aujourd'hui, {older} plus
  anciennes ({olderDue})", shown only when some bills are older.
- Lab: "Waiting for payment" / "En attente de paiement".
- Today's lab list: "To pay before the sample" / "À payer avant le prélèvement".

## Acceptance criteria
- Given a visit whose consultation is paid and whose lab test is not, when the cashier opens Finance → Unpaid, then
  the open bill of the test is listed with its amount, marked Bill open, and the board shows the visit as Partly paid.
- Given every visit marked Unpaid or Partly paid on the board, then each is in Finance → Unpaid, and nothing else is.
- Given one bill owed today and one from an earlier day, then Today's To pay shows 2, the total, and "1 today, 1 older".
- Given an unpaid lab request, then it is in Waiting for payment; when it is paid, it moves to To sample within
  5 seconds without a reload.
- Tests: `tests/db/money-agrees.test.ts`, `tests/db/balances-history.test.ts`, `tests/db/queue-flow.test.ts`,
  `tests/e2e/billing-history.spec.ts`, `tests/e2e/lab-redesign.spec.ts`.
