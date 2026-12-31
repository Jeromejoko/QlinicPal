# 0020 — A Home page, with a greeting and three numbers

- **Status:** accepted (product owner, 31 December 2026)
- **Context:** ADR 0012 took the greeting and the number cards off Today, and ADR 0015 made each person start on the first page of
  their menu. The boards became calm, but nobody sees at once how the day stands or what was forgotten (a missed appointment, a
  follow-up never booked).
- **Decision** (changes ADR 0012 and 0015 for the start page only):
  - **Home** is the first menu item, the landing page after signing in and the logo's link. It has a greeting with the date, three
    numbers, the quick actions and at most five things to follow up.
  - **One layout, a setup per role.** Not a page per role and no role switcher.
  - **It only sums up and links.** No board, no long list, no work done on it. Today and the other work pages keep their look; the
    greeting and the cards do not come back there.
  - **A number is counted by the page it opens**, with the same functions. Where a page could not open on that list, it reads the
    filter from the link.
  - **The server still decides.** Home never asks for a number the person may not read. The cashier sees how many payments were
    taken, not the amount, because the register is counted blind (07.05).
  - **Record expense** from Home sends the expense for approval like any other; it is money out once it is paid (docs/04, §4 rule 1).
  - "Manager" means the Owner. A Clinic admin has a setup without money totals.
- **In steps:** Reception first; then the other roles; then people with several roles, with a main role that only changes the order.
  Until its step, a role starts where it did.
- **Added with the other roles (pull request 2):** a doctor's "waiting for me" includes patients with no doctor yet, because a clinic
  that does not assign patients would always read 0. "Paid from" on an expense is what was announced; the payment records what was done.
- **Several roles (pull request 3):** one merged Home. The main role gives the first two numbers and the next role the third, so that no
  role disappears. The main role is kept on the membership, as an order: nothing that decides a permission reads it.
- **Consequences:**
  - One more tap to reach the board, less searching for what was forgotten.
  - A new role or a new number is a row in `src/features/home/setups.ts`, in English and French.
