# 0015 — A menu in two groups, with what waits for each person

- **Status:** accepted (product owner, 28 December 2026: `docs/design/screen-standard/README.md`, phase 5, decisions A, B, C, D)
- **Context:** the menu had seven items and a closed Admin group. What waited for a person was a line of counts on Today, which the
  people who do not work on Today had to open for nothing. The top bar held the language, the name and Sign out.
- **Decision:**
  - **Two groups.** Patients: Today, Appointments, Patients, Laboratory, Pharmacy. Clinic: Stock, Finance, Reports, Settings.
    Icons stay (C). **Staff** is a tab of Settings; its address is unchanged.
  - **Small numbers** replace the "Needs action" line. Each counts only what this person handles, at the site this device works at;
    zero is not shown. **Stock**: items under their minimum, corrections and counts to approve. **Finance**: discounts,
    cancellations and refunds, expenses, supplier bills, closed registers to approve. **Pharmacy**: To give today, as on its
    board. The same number is on the page's tab. A doctor's consultations of earlier days are counted on Today's **Backlog**
    button. Lab results stay behind the bell and on the tickets.
  - **Start page.** A person starts on the first page of their menu. The laboratory and the pharmacy have no Today: they start on
    their own board (A). The older lab requests move from Today's Backlog to Laboratory → **Backlog**.
  - **Settings is for whoever can change something there** (B). The others find the lists they may read (prices, lab tests, staff)
    under their name.
  - **The person's name** opens My account, those lists, Language and Sign out.
- **What does not change:** who may do what (the menu hides, the server decides), every older address, the bell, the patient search.
- **Consequences:**
  - One read-only command, `menu_counts`, asked every 30 seconds, when the page is opened again and when the page changes.
  - The app works with a database from before `20270326000001` (TD-321).
  - The heavier borders of the pages not redesigned yet (Stock, Finance, Reports, Staff) were changed
    right after, in a separate change of look only (D).
