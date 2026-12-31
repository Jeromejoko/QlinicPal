# QlinicPal screen standard: simplify the whole flow

Requested by the product owner on 28 December 2026: one simple, standard flow and look across the app.
Work in five phases, one pull request each. **Show a short plan before each phase and wait for approval.**

## Files
| File | Shows |
|---|---|
| `1-whole-app.png` | The visit from start to end, and who sees what |
| `2-standard.png` | Steps, ticket, buttons, labels |
| `3-today.png` | Today, which replaces Queue |
| `4-consultation.png` | The doctor's page |
| `5-end-of-consultation.png` | "What happens next?" |
| `6-laboratory.png`, `7-pharmacy.png`, `8-patient.png` | The other pages |
| `shared-ticket.png`, `shared-menu.png` | The two shared components |
| `source/*.dc.html` | Exact sizes and spacing. Reference only: do not copy this code into the app |

All names and values in the pictures are invented.

## What this changes in earlier decisions
Record these in a new ADR and update the documents they touch, in the pull request that makes each change.
- `docs/feature-specs/03.08d-payment-gate-and-boards.md`: the three Queue tabs become one board; the lab steps go from
  seven to five; a patient who waits for tests today returns to Waiting instead of going to Done.
- `docs/05-Design-System.md` and ADR 0005: 1px `line` borders instead of 2px navy outlines, no blue button edge, one
  solid button per screen, a soft selected menu item, two menu groups.
- `docs/feature-specs/ux-restructure.md` and `today-v2.md`: Queue merges into Today; the number cards go.

Since ADR 0020 a **Home** page (`docs/feature-specs/09.15-home.md`) holds the greeting and three numbers; they stay off every work page.

## What stays as documented
Where a picture differs from these, the document wins.
- **Permissions** (`docs/04-Roles-and-Permissions.md`): no permission changes. Only show each role its own pages.
  The cashier takes money, not the receptionist or pharmacist, unless a person holds that role too. Someone who may not
  take the payment reads whom to ask (on Pharmacy: "Waiting for payment"). An owner sees no clinical notes.
- **Payment gate** (ADR 0011): Paid, Free, Billed to invoice, Emergency pay later, Already covered. Emergency care is
  never held.
- Names on tickets (ADR 0007), signed notes, audit log, tenant isolation, idempotency.
- The red Critical label and a doctor's confirmation of results that are not normal.
- Use the tokens in `src/index.css`, never raw colours. Tap areas at least 44px, contrast at least 4.5:1.

## Rules for every screen
1. **One ticket component** everywhere: number and time / patient / visit type or test / at most two labels / one button.
   Urgent and Critical always show. Other actions go on the page that opens from the ticket.
2. **One solid button per screen.** The button on a ticket is the soft style.
3. Labels: grey for information, green for ready, red for urgent, critical and allergies. On Today and Laboratory, Urgent and
   Critical are red words on the first line, not pills; long lists are rows in groups (ADR 0017).
4. C = doctor, L = lab only. The number stays the same for the whole visit, also in the lab and pharmacy. Long lab order
   numbers appear only in the details and on the report.
5. Plain words in French and English. On a phone, show one step at a time.
6. Steps and allowed moves live in one shared place and are enforced on the server.
7. Do not add features, steps, labels or colours that are not here. If something existing has no place in the designs,
   list it and ask. Do not remove it silently.

## Phase 1: fix what is broken
Seen in the demo clinic on production on 28 December 2026 at 05:15 (Amsterdam), on `f5e8d26`:
- **Backlog:** `/visits?view=backlog` (Consultations) shows "Something went wrong. Please try again."
- **Lab steps:** `DEMO-LAB-2026-000001` and `DEMO-LAB-2026-000004` have results (Abnormal, Critical) but are at
  Requested with the button "Send to payment". Before the release, 000001 was ready to give and 000004 was at Check
  result. Find out why, and put every affected request back at its correct step. Never invent a payment.
- **Count:** the Laboratory tab says 0 while three requests are listed.

Add a test for each. Say if a production database step is needed; the product owner runs it.

## Phase 2: Today and Laboratory
- Merge Queue into Today and redirect `/visits`. Steps (since ADR 0019): Expected, Waiting, With doctor, Done. Payment is
  the word "Unpaid" on the ticket, checked once at check-in.
- Follow-up is a visit type shown on the ticket, not a tab. Keep Backlog as a small filter (since ADR 0017: a text tab beside Queue), with the follow-ups still to
  schedule and older lab requests.
- Laboratory lists (since ADR 0018): Requested, In lab (Take sample, Enter result, Check result), Ready. Payment is the word
  "Unpaid" on the ticket, checked once at check-in. At Ready, results a doctor asked for go to
  that doctor; a walk-in's ticket shows "Give result". Completed requests move to History.
- Check-in offers Consultation and Laboratory. Imaging appears only if the clinic switches it on in Settings (off by
  default). Pharmacy is never a check-in option. Existing P and I tickets must still open.
- Unpaid tests and medicines also appear in Finance, so a cashier can take every payment in one place.

## Phase 3: consultation
- First list everything on the current consultation page that `4-consultation.png` leaves out, and ask where it goes.
- One page: why they came, what you found, diagnosis, tests, medicines. Allergies, vitals and last visit at the side.
- Finish asks "What happens next?":
  - **Finished:** the ticket moves to Done.
  - **Tests today:** the ticket returns to Waiting, labelled "At lab". When all results are ready the label becomes
    "Results ready". No second consultation fee.
  - **Come back another day:** finish the visit and book a follow-up.

## Phase 4: Pharmacy and Patient
- Pharmacy steps: To pay, To give, Done. "New sale" is for walk-ins. Find by name, phone or ticket number. Its Stock tab
  goes; Stock is one page. Keep returns and the list of medicines given.
- Patient: the visits in a list, with allergies, medicines and next appointment at the side. One main button, Check in.
  Personal details and bills are links.

## Phase 5: menu
- Patients: Today, Appointments, Patients, Laboratory, Pharmacy. Clinic: Stock, Finance, Reports, Settings (with Staff).
- Small counts in the menu show what needs attention, replacing the number cards.
- Keep the patient search at the top. Language and sign out move under the person's name.
- Add a rule to `CLAUDE.md`: every new or changed screen follows this standard.

## Later, not now
Alerts for critical results, Imaging pages, and a redesign of Finance, Reports and Appointments.

## Done when
One demo patient goes from booking to payment, doctor, lab, back to the doctor, pharmacy and a follow-up booking, with
one ticket number, and never appears twice on Today. No existing data is lost, and all checks in `CLAUDE.md` pass.
