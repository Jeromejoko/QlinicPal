# TD-294, TD-295, TD-296 — Consent texts out of the first load, Pharmacy's main button, one header everywhere

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Browser only: no database change.

| Field | Content |
|---|---|
| Feature ID | TD-294, TD-295, TD-296 (tech debt from UAT batches 6 and 7) |
| Actor(s) | Reception (registration), pharmacist and inventory officer (Pharmacy → Stock), every member (page headers) |
| User story | As clinic staff, I want every page to start the same way, the main button top right, and the app to stay quick to open, so that I find things where I expect them |
| Dependencies | UAT-33 (`uat-batch6-patient-record.md`), UAT-38 (`uat-batch7-page-header.md`) |

## Scope
In scope:
- **TD-294:** the 26 consent texts (`msg.*`) of registration and the patient record move from the main language files
  to the messages area, which those two screens download.
- **TD-295:** on Pharmacy's Stock tab, "Add a medicine" is the header's action, top right.
- **TD-296:** the pages outside the menu use the shared `PageHeader`: patient record, registration, merge and
  duplicates, patient messages, the record print and FHIR export forms, consultation, bills (visit, patient,
  counter, history), cash session, expense categories, lab request, lab walk-in, lab to confirm, lab test, staff
  person, roles, government reports, booking, account, and the import batch page.

Out of scope: the printed documents (receipt, lab report, printed record, FHIR summary) keep their own document title;
the sign-in pages keep their own layout; the merge result card keeps its title inside the card.

## Business rules
1. Registration never waits for the consent texts. Until they are in, or if their download fails, the form has no
   consent card; the patient is registered and the choice can be set later on the record.
2. `PageHeader` gains two optional slots: `back` (the page's link back, above the title) and `badges` (status tags just
   after the title, on its line). Its title is the same size everywhere: 22 px on a phone, 26 px from `sm`.
3. Pharmacy keeps the add form's state per pharmacy: choosing another pharmacy or tab closes the form and clears its
   message. The button shows only on the Stock tab, to those who may add a medicine with its price (unchanged).

## Permissions
Unchanged.

## Data changes
None.

## UI states
- Registration: consent card once the messages texts are in; none if they fail (rule 1).
- Pharmacy → Stock: "Add a medicine" top right; while the form is open the button is hidden.
- No new strings.

## Acceptance criteria
- Given the messages texts fail to download, when reception registers a patient, then the patient gets a number and
  no consent call is made (`tests/e2e/patients.spec.ts`).
- Given a pharmacist on Pharmacy → Stock, then "Add a medicine" is in the header's action and opens the form
  (`tests/e2e/pharmacy.spec.ts`).
- Given a patient record at 1280 px and 375 px, then the name is the page title and ⋯ sits on its line, inside the
  screen (`tests/e2e/patient-record-uat.spec.ts`).
- The first load stays within its 210 kB budget (`npm run size`): 209.4 kB, from 210.0 kB.
