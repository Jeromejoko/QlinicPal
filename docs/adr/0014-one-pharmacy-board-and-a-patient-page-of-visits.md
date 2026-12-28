# 0014 — One Pharmacy board, and a patient's page made of visits

- **Status:** accepted (product owner, 28 December 2026: `docs/design/screen-standard/README.md`, phase 4, decisions A, B, C, D)
- **Context:** Pharmacy had five tabs (To give out, Sell, Sales, Given out, Stock) and did not say who still had to pay. The
  patient's page had six tabs and up to five buttons, so finding what happened at the last visit took several clicks.
- **Decision:**
  - **Pharmacy** is one board of the day: To pay → To give → Done, for prescriptions and walk-in sales together. A
    prescription keeps the patient's number (C-009); a sale shows "Sale" and the last digits of its bill (B). A new
    prescription that must be paid first starts at To pay with **Prepare** (A): the pharmacist chooses the medicines, the bill
    is made, then it waits for the payment. Emergencies and clinics without payment first go straight to To give.
  - The board shows today only; unfinished prescriptions and sales of earlier days are behind **Backlog** (C).
  - The Pharmacy "Stock" tab is gone: prices, adding a medicine, who received a batch and giving out without a prescription
    are on **Stock**, for the same people.
  - The board can be searched by name, ticket or bill number, or a **whole** phone number. The number is compared by the
    database and never sent back (D).
  - **The patient's page** is the list of visits, with allergies, medicines and the next appointment beside it. Everything else is one
    link away. Nurses and doctors read one line per visit, from the signed note and checked results only; the others see
    the date, the type and the doctor. The main button is **Check in**, or **Open visit** when the patient is already here (D).
- **What does not change:** who may do what, the payment gate (ADR 0011), first to expire first, returns and refunds, the
  opening of a record being logged, and every older address (`?tab=`), which opens the new place.
- **Consequences:**
  - Order lab test and Prescribe are asked for in the consultation only (Open visit).
  - Someone who reads the stock but gives nothing out no longer has Pharmacy in the menu: what they saw there is on Stock.
  - The app works with a database from before `20270325000001` (TD-319).
