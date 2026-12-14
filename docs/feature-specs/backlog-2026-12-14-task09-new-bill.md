# Backlog 14 Dec 2026, task 9: "New bill" for a patient

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md.

| Field | Content |
|---|---|
| Feature ID | 04.03 Invoice generation (extension) |
| Actor(s) | Cashier and owner (`invoice.create`); billing readers see it |
| User story | As a cashier, I want to bill a patient for a certificate or a copy of their record without checking them in, so that the money is recorded against the right person. |
| Dependencies | 04.01 price list, 04.03–04.13 billing, task 8 (bill at check-in), 11.01 counter sales (bill kinds) |

## Decision (owner, 14 Dec 2026: "yes" to option A)
- A bill can exist **without a visit**, linked to the patient.
- If the patient has an **open visit**, "New bill" goes on that visit's bill (as before).
- Patients who come only for the lab are still checked in as "Lab only": lab orders need a visit.
- Money reports include these bills.

## Scope
In scope:
- Patient file action "Bill" renamed **"New bill"** ("Nouvelle facture"). With an open visit it opens the visit's bill;
  without one it starts a bill for the patient. One site: it starts at once; several: the person picks the site.
- New page Finance → bill for the patient (`/finance/invoices/bills/:id`): add lines from the price list, discount, issue,
  take the payment, reprint receipts, with the same card as a visit bill. Labelled "Not for a visit".
- The patient's billing history, the unpaid list, approvals, receivables and the revenue report list these bills and link
  to this page. The receipt's back link goes to the bill (any kind): "Back to the bill" ("Retour à la facture").

Out of scope: choosing a doctor or department for these bills (they count under "No department" in revenue).

## Business rules
1. `start_patient_bill` needs `invoice.create` and the site; at most one draft per patient and site (a second click or a
   retry reopens it). Archived site or unknown patient: `NOT_FOUND`; merged record: `PATIENT_MERGED`.
2. A patient bill never has a visit or a buyer, and never changes what it is for (check constraint and the existing
   `protect_issued_invoice` trigger).
3. What the patient owes, their history and their receipts include these bills, also those of records merged into theirs.
4. Revenue by department: visit bills without a department and patient bills share one "No department" row.

## Permissions
- `start_patient_bill`: `invoice.create` (owner, cashier) + site membership.
- `get_patient_bill`: billing view + site membership.
- Everything else: the existing bill commands and their permissions.

## Data changes
Migration `20270128000001_patient_bills.sql` (needs review):
- `invoices.kind` allows `patient`; `invoices_kind_links` extended; unique index `invoices_one_patient_draft`.
- `private.patient_and_merged`, `private.patient_invoices`; `private.patient_due` and `get_patient_billing` replaced
  (adds `kind`; the date of a patient bill is its creation day at the site).
- New `start_patient_bill`, `get_patient_bill`; `report_revenue` replaced (department grouping only).
- Audit: `invoice.create` with `source: patient` (no service names).

## UI states
- Start page: loading; site choice with "Start the bill"; errors shown in place.
- Bill page: as a visit bill (draft editable by `invoice.create`, payment by `payment.record`).
- Strings in the `billing` language area (TD-201), English and French; "New bill" and "Back to the bill" in the main file.

## Acceptance criteria
- Given a patient with no open visit, when the cashier clicks "New bill", then a draft bill for the patient opens; they
  add "Certificat médical", issue it and take the money; the receipt shows the patient.
- Given an open visit, "New bill" opens the visit's bill.
- Given a clinic with two sites, the cashier picks the site first.
- Reception and doctors cannot start one; another clinic cannot see it.
- The bill appears in the patient's history, the unpaid list, receivables and revenue.

## Tests
`tests/db/patient-bills.test.ts` (5), `tests/e2e/patient-bills.spec.ts` (2), `tests/e2e/patient-file.spec.ts` updated.
