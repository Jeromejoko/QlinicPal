# Pilot launch at Kintsugi (10.13)

The steps still to do before the go / no-go meeting, in order, are in `go-live-plan.md`.

For the product owner. The pilot starts only when every box in section 1 is ticked; the Epic 10 exit criterion is
clinical, security and compliance sign-off before real patient data.

## 1. Go / no-go (one week before)

**Software and security**
- [ ] Every 🔴 row in `docs/tech-debt.md` closed, or accepted in writing by the product owner with a reason.
      None was left on 20 December 2026; check again on the day, and read the 🟡 rows with Kintsugi's manager.
- [ ] Production database and server functions at the same version as `main`, and the web app too
      (`go-live-plan.md` steps 1–2). Scheduled jobs green on production: daily error check, weekly files backup,
      closing visits left open, reminders (`production-deploy.md`).
- [ ] Production Supabase project in the region chosen with counsel; production Vercel project; the checks of
      `docs/security/review-2026-12.md` §4 done on both.
- [ ] First restore drill done on production (`docs/runbooks/backup-restore.md` §5).

**Sign-offs** (names and dates in each document)
- [ ] Compliance: `docs/compliance/cameroon-review.md` §4 (counsel, product owner, Kintsugi).
- [ ] Security: `docs/security/review-2026-12.md` (product owner).
- [ ] Files backup: **Weekly files backup** run once by hand and green, and that copy checked with `verify` on the
      owner's computer (`docs/runbooks/backup-restore.md` §2b).
- [ ] Error alerts: **Daily error check** run once by hand and green; the owner receives GitHub's email for a test issue
      (`docs/runbooks/error-monitoring.md`).
- [ ] Clinical: Kintsugi's medical lead has done the doctor, nurse and lab parts of the test script and agrees the
      notes, prescriptions, results and reports are safe to use.
- [ ] Finance: Kintsugi's accountant has checked receipts, numbering (D3), the cash close and the finance reports.

**Clinic**
- [ ] Test script (`docs/testing/uat-scripts.md`) passed in the training clinic with no open S1 or S2 problem.
- [ ] Every person on the first two weeks' rota trained and ticked "ready" (`docs/training/training-plan.md` §3).
- [ ] Devices: each desk has a working device, signed-in browser bookmark, and a printer where receipts, labels and
      reports are printed. Internet tested at each desk; backup connection (clinic phone data) known.
- [ ] Paper downtime kit at each desk (`docs/runbooks/downtime.md` §2).
- [ ] Patient information notice displayed at reception (TD-170).
- [ ] Targets agreed with the staff (section 4).

Decision recorded: go / no-go, date, by whom.

## 2. Setting up the real clinic (the days before)
1. Owner signs up on production and creates **Kintsugi** with its real code (patient numbers `<code>-000001`).
2. **Paramètres**: clinic details, logo, site and timezone (Africa/Douala), patient registration rules (D4, D5),
   discount limit (D8), when patients pay (D12), lab second validation (D9).
3. **Paramètres → Services et tarifs**: the real price list. Checked line by line by the manager.
4. **Paramètres → Examens de laboratoire**: the real tests, with normal values and prices. Checked by the lab lead.
5. **Stock → Plus → Catalogue**: add a location of the kind *Pharmacie* for the Pharmacy page; categories, items, locations; then an **opening count** on the evening before go-live so
   that the stock on the screen matches the shelves.
6. **Rendez-vous**: each doctor's working hours.
7. **Paramètres → Personnel**: invite each person with their role; nobody gets the owner role except the owner. Decide whether to
   require the authenticator app for the roles that approve money or manage staff (**Settings → Sign-in security**,
   ADR 0004); if so, each sets it up on their own phone at their next sign-in: check each can sign in with their code
   before go-live.
8. Old patients: they are added from the register when they come (search first, so nobody is registered
   twice; **Add from register**). Importing whole books, from a spreadsheet or page photos, happens only after
   go-live, one book at a time, once the staff are at ease with the app (decided 22 December 2026,
   `go-live-plan.md` §4). Paper files stay the reference for past history; what is
   copied from the register shows in the patient file as "to confirm".

## 3. Go-live day
- Start on a quiet weekday morning, never before a holiday.
- 07:30: the trainer checks each desk can sign in; the owner opens nothing for patients yet.
- Cashier opens the register with the real float.
- Through the day: a trainer or super-user on the floor; problems logged as in `docs/runbooks/feedback-and-bugs.md`.
- If the software blocks care at any point: switch to paper at once (downtime procedure) and report an S1.
- End of day: cashier closes and counts; owner reconciles; the manager compares the day's patients and cash with a
  paper tally kept in parallel on the first day only.
- 30-minute debrief with all staff: what went wrong, what was slow.

## 4. First month: measures and targets
Measure a baseline in the week before go-live (on paper), then each week. Targets are agreed with the staff before
launch (docs/01, pilot success measures).

| Measure | How it is measured in QlinicPal | Baseline | Target |
|---|---|---|---|
| Registration time | Timed by hand at reception on 10 patients | | |
| Visits completed in the app | **Rapports → Fréquentation**: visits closed ÷ visits opened | | |
| Payments with a receipt | **Rapports → Recettes** receipts ÷ patients billed | | |
| Cash difference at closing | **Finances → Caisse → Écarts** (registers with a difference) | | |
| Lab time to result | **Finances → Recettes → Recettes du laboratoire**: average time to result; **Rapports → Laboratoire** | | |
| Stock differences | **Stock → Inventaires**: difference per count | | |
| Staff using the app | **Paramètres → Personnel**: active accounts; problems reported per week | | |
| Outages | Downtime incident log: number and total time | | |

## 5. Stop or roll back
Stop the pilot and go back to paper (keeping the data, nothing is deleted) if:
- patient care was delayed or put at risk by the software and the cause is not fixed within one day;
- a record was shown to a person who should not see it (also a possible breach: see the compliance review, question 7);
- records were lost or wrong and could not be corrected from the audit trail or a backup;
- the cash or stock figures cannot be trusted for a week.

The product owner and Kintsugi's manager decide together; the decision and its reason go in the incident log.

## 6. End of the pilot
After 4 to 8 weeks: compare measures with targets, list what must change before a second clinic (🟠 rows in the tech
debt list), and decide with Kintsugi whether to continue on the same project as a normal client.
