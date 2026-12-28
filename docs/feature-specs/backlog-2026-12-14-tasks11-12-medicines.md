# Backlog 14 Dec 2026, tasks 11–12: "Add medicine" and required selling prices

*Since ADR 0014 (`screen-standard-phase-4.md`): Add medicine and the selling prices are on the Stock page, for the same people.*

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md.

| Field | Content |
|---|---|
| Feature ID | 11.01 Pharmacy, 08.01 Stock catalogue (extension) |
| Actor(s) | Pharmacist, inventory officer, owner, clinic admin |
| User story | As a pharmacist, I want to add a medicine with its selling price in one place, so that it can be sold and billed at once. |
| Dependencies | Task 10 (Pharmacist role), 11.01 dispensing and counter sales, 04.01 price list |

## Decisions (product owner, 14 Dec 2026)
- New medicines require a selling price. Existing medicines without one are **flagged, not blocked**.
- Database changes approved for the backlog.

## Scope
- Pharmacy → Stock: an **"Add medicine"** button. Form: name, code, unit, minimum, **selling price per unit (required)**,
  and optionally a first delivery (quantity, batch number, expiry date) received into that pharmacy.
- The price column: the price with "Change", or a red **"No price"** badge with "Set price" for medicines without one.
  A line above the list counts unpriced medicines.
- Setup checklist: new task "Give every medicine a selling price" (done when none is missing), linking to Pharmacy → Stock.
- Stock → More → Catalogue → New item: choosing a medicines category says to add it in Pharmacy, with a link; other
  categories are saved there as before.
- The demo clinic's four medicines are added with selling prices (2 000, 350, 2 500 and 1 200 FCFA).

## Business rules
1. A medicine is an item in a stock category of kind `medicine`. Existing categories get their kind from the names the
   product created them with (Médicaments / Medicines → medicine, and so on); others are `other`.
2. The selling price is the current price of the medicine's own "medication" service, created on first price; a service
   of the same name not sold as another item is reused. A new price applies from now on; the old one stays in the history.
3. The price must be above 0 (`INVALID_AMOUNT`); `add_medicine` without a price is `PRICE_REQUIRED`; no medicine category
   is `NO_MEDICINE_CATEGORY`.
4. Adding a medicine is one transaction: the item, its price, and its first delivery if given.

## Permissions
`medicine.price.manage` (new): Owner, Clinic admin, Pharmacist, Inventory officer. `add_medicine` also needs the stock
set-up keys (`procurement.manage` or `clinic.settings.manage`), and `stock.movement.post` for a first delivery.

## Data changes
Migration `20270130000001_medicine_prices.sql` (needs review): `stock_categories.kind`; permission
`medicine.price.manage`; `add_medicine`, `set_medicine_price`, `private.price_medicine`, `private.unpriced_medicines`;
`inventory_item_json` (adds `category_kind`), `stock_category_json` (adds `kind`), `seed_stock_categories` and
`setup_progress` (adds `medicine_prices` and `unpriced_medicines`) replaced.

## Known gap
TD-210: the server does not yet refuse an unpriced medicine made with the older `save_inventory_item`; such items are
flagged.

## Tests
`tests/db/medicine-prices.test.ts` (5), demo clinic test (4 priced medicines), `tests/e2e/pharmacy.spec.ts` (set price,
add medicine), `tests/e2e/stock.spec.ts` (catalogue sends medicines to Pharmacy).
