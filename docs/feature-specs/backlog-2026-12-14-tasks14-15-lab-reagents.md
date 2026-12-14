# Backlog 14 Dec 2026, tasks 14 and 15: lab reagents

## Task 14: demo lab stock, and proof that a result takes stock out
- Demo clinic (`scripts/demo-clinic/seed.ts`): a **Laboratoire** stock location; four lab items added and received by
  the lab technician (task 13 rights): Bandelettes glycémie, Lames porte-objet, Colorant Giemsa (lab reagents) and
  Lancettes stériles (consumable).
- Reagent lists: **Goutte épaisse (GE)** uses 1 slide, 2 mL Giemsa, 1 lancet. **Glycémie à jeun (GLY)** uses 1 strip,
  1 lancet. Before, neither had any.
- Checked: the demo's GE result (Synthia) takes 1 slide, 2 mL Giemsa and 1 lancet out of the Laboratory location
  (`tests/db/demo-clinic.test.ts`). The mechanism (08.09) was already there; it only lacked data.

## Task 15
### "Reagents" step in the setup checklist
- `setup_progress` gains `reagents` (done when every active lab test lists at least one stock item; done when the clinic
  has no lab tests) and `tests_without_reagents` (how many are missing).
- The step links to Stock → Reagents, where tests without reagents show a red **No reagents** badge and a count.

### Extra use for a rerun or a failed test
- `record_lab_extra_use(org, lab order item, 'rerun' | 'failed', note, key)`, needs `lab.result.enter` at the site.
  Allowed once the sample is taken. Refused with `NO_REAGENTS` when the test lists none.
- Takes the test's reagents again from the site's laboratory location (oldest expiry first), like the first run;
  missing quantities become shortfalls, never a block. Movements: reason `lab_test`, source `lab_rerun`, note
  "Reprise" or "Test raté" plus the note. Audit `lab.extra_use`.
- The source `lab_rerun` keeps the automatic first-run use working whatever the order (a rerun noted before the first
  result does not stop it).
- Screen: "Record extra use" inside each test's card on the lab order page.

## Migration
`20270201000001_lab_reagents.sql`: `private.tests_without_reagents`, `setup_progress` (replaced), the `lab_rerun`
source on `stock_movements` and `stock_shortfalls` (check constraints replaced), `record_lab_extra_use`.

## Texts
New texts live in a new language area, `ops` (`src/lib/i18n/ops.*.ts`), because the main French file is at 39.1 of
40 kB. Tasks 16-23 will add their texts there too.
