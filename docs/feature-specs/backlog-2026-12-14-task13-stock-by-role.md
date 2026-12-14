# Backlog 14 Dec 2026, task 13: stock by role

## Goal
One stock catalogue, filtered by what each role handles:

| Role | Sees | Adds to catalogue | Receives, moves between stores | Records use |
|---|---|---|---|---|
| Pharmacist | Medicines | Medicines (with price, in Pharmacy → Stock) | Medicines | Medicines |
| Lab technician | Lab items, consumables | Lab items, consumables | Lab items, consumables | Lab items, consumables |
| Nurse | Everything | — | — | Everything |
| Inventory officer, Clinic admin, Owner | Everything | Everything | Everything (admin: no movements, as before) | Everything (not admin) |

## What a lab technician could do before (checked first, as asked)
- Saw **all** stock, medicines included (`stock.read`).
- Could receive, give out and move **any** item, medicines included (`stock.movement.post`).
- Could set the reagents used per lab test (`lab.catalog.manage`).
- Could **not** add items to the catalogue (no `procurement.manage`).

The nurse could also receive deliveries and move stock between stores. The pharmacist (`procurement.manage`) could add
lab items, set up store locations and run purchase orders.

## Design
- Two new permissions: `stock.items.medicine`, `stock.items.lab` (lab items and consumables).
- The kind of an item is its category's kind (task 11).
- Server helpers: `private.stock_kinds` (seen), `set_up_kinds` (added), `receive_kinds` (received/moved).
- Checked in `check_movement` (every movement), `receive_stock`, `transfer_stock`, `save_inventory_item`, `add_medicine`,
  `set_lab_test_reagents`; reads filtered in `list_stock_setup`, `stock_on_hand`, `stock_alerts`, `list_stock_movements`,
  `stock_consumption`.
- Role changes: pharmacist −`procurement.manage` −`stock.read` +`stock.items.medicine`; lab technician −`stock.read`
  +`stock.items.lab`; owner and inventory officer get both keys. Clinic-made roles with `stock.movement.post` get both
  keys so nothing they did before is taken away.

## Screens
- Stock → Catalogue opens for the pharmacist and the lab technician, showing only their kinds, with a note saying so.
  Locations and categories stay for set-up roles. The category list in "New item" shows only kinds the person may add.
- Stock → In and out: the nurse sees only "Stock out". Receive and transfer list only items the person may bring in.
- Pharmacy → Stock: "Add medicine" for the pharmacist.

## Tests
- `tests/db/stock-by-role.test.ts`: each role, allowed and refused.
- Updated: `stock-moves.test.ts` (nurse transfer refused), `pharmacist-role.test.ts` (keys; no store set-up).
- Browser: `stock.spec.ts` (lab technician catalogue and receive list; nurse stock out only), `stock-moves.spec.ts`.
