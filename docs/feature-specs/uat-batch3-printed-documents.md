# UAT batch 3, part B: printed documents (UAT-53, 54)

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Source: the UAT tab of the backlog
sheet. Part A (the lab test list) is `uat-batch3-lab-tests.md`. Changes 06.12 (the lab report), 05.09-05.13 (printed
clinical documents) and 04.05 (the receipt).

| Field | Content |
|---|---|
| Feature ID | 06.17 (UAT-53, 54) |
| Actor(s) | Lab technician, doctor, nurse, cashier, owner (logo) |
| User story | As the clinic, I want every paper we hand to a patient to carry our own logo and details, and the lab report to be in the patient's language, clear and signed, so that it looks professional and cannot be misread. |
| Dependencies | 01.03 clinic settings (the logo), 06.12 lab report, 05.09-05.13 PrintShell, 04.05 receipt |

## Scope
In scope:
- **UAT-53: the lab report.**
  - **One language, the patient's own.** The patient's language if set, else the clinic's. The labels and dates are in
    that language, whatever the screen's language. Test and result names stay as the lab typed them.
  - **Normal values and unit on every line that has them.** Numbers show their range with the unit, as before. Choice
    results now show their normal answers: Goutte épaisse shows "Négatif" (it had nothing).
  - **The patient:** name large on its own line, then "Patient no. ESP-…" on its own line, then sex and age.
  - **A signature area** ("Signature of the lab in charge") and **a stamp area** ("Laboratory stamp").
  - **No diagnosis on the paper.** The request's clinical information, which can hold the consultation's diagnoses,
    is no longer printed.
  - **One A4 page for a short report:** tighter print spacing; a section never splits across pages.
- **UAT-54: the clinic's logo on every printed document.** The lab report, the prescription and the other clinical
  documents (certificate, referral, exam request: all through `PrintShell`) and the receipt start with one
  `Letterhead`:
  - the clinic's logo (the one uploaded in Settings), then its name, site, address and phone;
  - never QlinicPal's logo;
  - the logo prints in black and white with more contrast, so it stays sharp on a black-and-white printer;
  - without a logo, the clinic's name is larger and takes its place.
  - Settings no longer says the logo comes "later" on documents.

Out of scope:
- QlinicPal prints no separate bill: the receipt, which lists the bill's lines, is the printed bill (TD-284).
- Prescriptions, certificates and receipts are still printed in the screen's language (TD-285).
- The patient record print and government reports do not get the letterhead (TD-285).

## Business rules
1. `get_lab_report` returns `language`: the patient's `preferred_language`, else the first two letters of the clinic's
   `default_locale`.
2. `get_lab_report` returns `choice_normals`: for each confirmed test, its choice results' normal answers (choices not
   marked abnormal). They are read from the test as it is now; number ranges and units come from the result itself
   (TD-283).
3. Who may read the report, the audit event and the other fields are unchanged.

## Data changes
Migration `20270315000001_lab_report_print.sql`: `public.get_lab_report` replaced, with two more fields. No table,
column or data change.

## Tests
- DB `lab-validation.test.ts`: the report's language (clinic's, then the patient's once set) and the smear's normal
  answer.
- e2e `lab-report-print.spec.ts`:
  - an English report on a French screen, with the logo, the patient number line, the normal answer, the signature
    and stamp areas, and no diagnosis;
  - with no language and no logo, the clinic's language and a larger name;
  - a short report prints on one A4 page (PDF page count).
- The existing print tests (prescriptions, receipts, the lab report) still pass.
