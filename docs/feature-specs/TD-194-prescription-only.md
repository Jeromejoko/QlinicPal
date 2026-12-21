# TD-194 — Prescription-only medicines at the counter

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md.

| Field | Content |
|---|---|
| Feature ID | TD-194 (11.01 counter sales, decision S4) |
| Actor(s) | Pharmacist (the pharmacy keeper: flags medicines and sells), owner and clinic admin (flag) |
| User story | As a clinic owner, I want medicines such as antibiotics marked "prescription only", so that the pharmacy keeper is warned at the counter and records whose prescription it is |
| Dependencies | 11.01 part 2 (counter sales), tasks 11-12 (medicine prices) |

Decision (product owner, 20 December 2026): **flag, warn and record, never block**. Replaces decision S4 of
docs/feature-specs/11.01-counter-sales.md ("no rule in the software").

## Scope
In scope: a "prescription only" flag on medicines; at the counter, a warning on the line and two fields the pharmacy
keeper fills in (who prescribed, where the prescription is from); both kept on the sale line and shown on the sale.
Out of scope:
- checking the prescription itself (no scan, no link to a doctor in the system);
- medicines given against the clinic's own prescriptions (Pharmacy → Prescriptions): they already have one;
- a report of prescription-only sales (the data is on the lines; a report can come later).

## Workflow
1. In Pharmacy → Stock, someone who sets medicine prices marks a medicine **Prescription only** (or removes the mark).
2. At Pharmacy → Sell, a line with such a medicine shows a warning: "Prescription only: ask for the prescription".
3. When at least one such line is on the sale, a **Prescription** section asks for the prescriber and where the
   prescription is from. The sale is created once both are filled in.
4. The sale card in Pharmacy → Sales shows the prescription on those lines.

## Business rules
1. Only items in a medicines category can be flagged (`INVALID_REQUEST` otherwise).
2. The flag is read when the sale is created and kept on the line (`prescription_only`): a later change of the flag
   does not change past sales.
3. A flagged medicine needs `prescriber` and `prescription_from`, each 2-120 characters after trimming
   (`PRESCRIPTION_REQUIRED`). The pharmacy keeper always can sell once they are recorded: the software never refuses the
   sale for the medicine itself.
4. On a medicine that is not flagged, the two fields are ignored (not stored).
5. The line stays append-only; the prescription is never changed after the sale.
6. Audit: `stock.item.prescription_only` (item name and new value) and `counter_sale.create` with the number of
   prescription-only lines. The prescriber's name is not in the audit.

## Permissions
- Flag: `medicine.price.manage` (owner, clinic admin, pharmacist), any site; other clinics `NOT_FOUND`.
- Sell: unchanged (`pharmacy.dispense`, at the pharmacy's site).

## Data changes
Migration `20270307000001_prescription_only.sql`:
- `inventory_items.prescription_only boolean not null default false`;
- `counter_sale_lines.prescription_only`, `prescriber`, `prescription_from`, with a check that a prescription-only line
  has both and other lines have neither;
- new command `set_prescription_only(org, item, row_version, value, idempotency_key)`;
- `create_counter_sale` (same signature) accepts `prescriber` and `prescription_from` on each line;
- `inventory_item_json` and `counter_sale_json` show the new fields.

## UI states
- Stock list: a "Prescription only" badge on the medicine; a button to mark or unmark it, for those who set prices.
- Sell: the warning on the line; the Prescription section with two fields; the error when they are missing.
- Sales: "Prescription: <prescriber>, <from>" under the line.
- English and French strings in the Stock language area.

## Acceptance criteria
- Given a flagged medicine, when a sale is created without the prescriber, then it is refused with `PRESCRIPTION_REQUIRED`;
  with both fields it is created and the line keeps them.
- Given a medicine that is not flagged, when the fields are sent, they are not stored.
- Given a sale made while the medicine was flagged, when the flag is removed, the sale still shows the prescription.
- A cashier, a nurse, a doctor or an inventory officer cannot change the flag; another clinic cannot see or change the item.
