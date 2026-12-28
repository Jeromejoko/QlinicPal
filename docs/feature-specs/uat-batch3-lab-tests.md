# UAT batch 3, part A: the lab test list (UAT-47, 48, 50, 51, 55)

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Source: the UAT tab of the backlog
sheet. Part B (UAT-53 lab report layout, UAT-54 clinic logo on printed documents) is a separate pull request.
Changes 06.01, 06.02, 06.04 and 06.09 (`06.01-06.02-06.09-lab-catalogue.md`) and the lab redesign where noted.

**UAT-50 was decided by the product owner on 25 December 2026**, and it changes what the sheet asked for:
- **A test needs a price before it can be ordered.** A price of 0 is allowed: the test is free.
- **A free test still uses its reagents.** They leave stock when its first result is entered, as for any test.
- **No doctor approval.** The lab must not be held up, so a test the lab adds or changes can be ordered at once once
  it has a price. The doctor-approval steps in the sheet ("draft until a doctor approves", "changing normal values needs
  approval again", "a doctor confirms converted values") are not built.

| Field | Content |
|---|---|
| Feature ID | 06.16 (UAT-47, 48, 50, 51, 55) |
| Actor(s) | Lab technician, Lab prices add-on, owner, doctor, receptionist |
| User story | As the lab, I want each test to have a price before anyone can order it, to pick tests by typing, and to choose units from a list that converts the normal values, so that requests, bills and results agree. |
| Dependencies | 06.01-06.02-06.09 catalogue, 06.04 requests, lab-redesign.md (walk-in, prices), backlog tasks 14-15 (reagents) |

## Scope
In scope:
- **UAT-47: clear button names.**
  - "New test" (FR "Nouvel examen"; "+ New request" until the screen standard, phase 3) orders tests for a patient, and
    its page is called "New test".
  - "Add to test list" (FR "Ajouter à la liste des examens", was "Add a test") adds a test to the clinic's list. It
    shows only on the test list page.
- **UAT-48: the blood count can be ordered.** The test list flags every lab service that has a price but no test
  behind it ("Lab services with a price but no test"). Each one has two buttons:
  - when its name or code matches a starter test, "Add NFS from the starter list, with its measures" creates that
    test, with its measures, units and normal values, linked to the service, so it is orderable at the service's price;
  - "Create the test for …" opens a new test with the service and its name already filled in.
  For the pilot clinic: open Laboratory → Test list, use the button on "Numération formule sanguine", check its normal
  values, then enter results as usual.
- **UAT-50: the price comes first.**
  - A test with no price says "Cannot be ordered until it has a price (0 for free)" on the test list.
  - A price of 0 shows as "Free" everywhere.
  - Only Lab prices (`lab.price.manage`) or price rights set a price. The lab technician alone still cannot.
  - The Roles page lists "Lab test list (tests, normal values, units)" as a right of the lab technician, owner and
    admin. Everyone else can only look.
- **UAT-51: pick tests by typing.** One picker is used for the lab walk-in and the lab's request form.
  - Before typing it shows the most ordered tests (last 90 days); while typing, the matches. Each shows its name and
    price.
  - One click adds the test to the Selected list, updates the total and clears the field. ✕ removes it.
  - A test already selected is not offered again.
  - The consultation's exam requests get the same "Most ordered" list and prices, and the same rule for tests with
    no price.
- **UAT-55: the unit comes from a list.** A number result's unit is picked from a list grouped by kind: mass per
  volume, moles per volume, counts, enzyme activity, other.
  - Changing the unit converts the normal and critical values when the two units convert: same kind by a factor
    (g/dL to g/L), or moles to mass for glucose, creatinine, urea, uric acid, triglycerides, cholesterol, bilirubin and
    calcium. A note says what was converted.
  - When the units do not convert, the values are kept and the note says to check them.
  - A unit typed before this change stays, shown as "(typed earlier)".
  - Old results keep the unit and normal values they were recorded with (unchanged since 06.09).

Out of scope: doctor approval of tests (see the decision above); lab result trends (there are none today, only
vital-sign trends, so nothing mixes units: TD-281); a server-side unit list (TD-282).

## Business rules
1. `create_lab_order` (and so the walk-in request, which goes through it) refuses a test with no current price in the
   clinic's currency, with `TEST_NO_PRICE`. It is never refused when the request or the visit is urgent: emergency care
   is never blocked by billing. The walk-in is refused before a new patient is registered.
2. A free test (price 0) is recorded with `price_minor = 0` and gets **no bill line**. A 0 line would sit on a draft
   bill and hold the sample until it was "paid". A priced test adds its line as before.
3. Reagents leave stock when a test's first result is entered, whatever its price (unchanged; covered by
   `lab-reagents-extra.test.ts`, whose test is now free).
4. A test asked for in a signed consultation is never refused: signing a note is never blocked. The consultation
   offers only priced tests from the clinic's lab; a test with no price can still be asked for by name, and the lab
   enters it (TD-280).
5. `list_lab_tests` gives each test `orderable` and `recent_orders` (requests in the last 90 days, cancelled ones
   left out). `list_lab_services_without_test` lists lab services with a current price and no active test. Both are
   for every member of the clinic, like the test list.

## Data changes
Migration `20270314000001_lab_tests_uat.sql`:
- new: `private.lab_test_orderable`, `public.list_lab_services_without_test`;
- replaced: `private.add_lab_item` (free tests get no bill line), `public.create_lab_order` (the price rule) and
  `public.list_lab_tests` (`orderable`, `recent_orders`).
No new table or column; no data is changed.

## Screens
- Test list: the "New test" and "Add to test list" buttons, the price or "Free" or "No price" on each test, the
  "cannot be ordered" line, and the "Lab services with a price but no test" card.
- Test editor: the unit list and the conversion note.
- Lab walk-in and the request form: the picker. Consultation: Most ordered, and prices.
- Roles page: the new row.

## Tests
- DB `lab-tests-uat.test.ts`:
  - no price is refused unless urgent (request or visit);
  - a free test has no bill line;
  - a walk-in is refused before the patient is created;
  - only Lab prices set a price;
  - `orderable` and `recent_orders`;
  - services with no test: listed, gone once linked, members only.
- Other DB tests that ordered unpriced tests now give them a free price (`makeLabTestFree`) or order them as urgent.
- Unit `lab-units.test.ts`: the conversions.
- e2e `lab-tests-uat.spec.ts`:
  - button names, Free and "cannot be ordered";
  - the blood count from the starter list, linked to its service;
  - unit conversion: same kind, glucose, and units that do not convert;
  - the picker: most ordered, no duplicates, ✕, total, a test with no price disabled.
- Lab e2e tests updated for the picker.
