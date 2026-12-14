# Backlog 14 Dec 2026, task 21: Reports in three groups

## Goal
Reports are easier to read: three groups, a few headline figures with their change, one chart, then the detail.

## Design
- **Three groups** at the top of Reports, shown only when the person may read at least one report in them:
  - **Patients:** Patients (new), Attendance (as before).
  - **Money:** Money overview (new), Revenue, Expenses, Balances owed.
  - **Clinic:** Consultations, Laboratory, Stock.
- **Every report** has:
  - 3–4 tiles. Each tile shows its change against the period just before, of the same length (for example 1–14 Dec is compared with 17–30 Nov): "▲ 20 % vs previous period", "Same as previous period" or "Nothing in the previous period". The compared period is written above the tiles.
  - One chart: columns per day or month (Patients, Attendance, Money), or labelled bars by category (doctors, lab sections, revenue and expense categories, what patients owe, most used stock).
  - The detail tables underneath, as before.
- **Patients report** (`report_patients`, owner and clinic admin: `reports.operational.read` + `clinic.settings.manage`):
  - seen, new (first visit in the period), returning, lapsed;
  - **lapsed:** active patients whose last visit is more than N months before the end of the period. N is set per clinic (`organizations.lapsed_after_months`, 6 by default, 1–36), with a choice of 3–24 months on the report. Changing it uses `set_lapsed_after_months` (`clinic.settings.manage`, audited, safe to repeat);
  - new vs returning per day or month; by age, sex and town (the town as typed, grouped without case).
- **Money overview** (`finance.reports.read`): collected, expenses paid, net, owed by patients today; money in and out per day or month; collected by payment method; revenue by service. Built from the existing cash flow, expenses, revenue and receivables reports (no new SQL for it).
- **Attendance:** the per-day table full of zeros is replaced by a chart. The per-day figures stay in the Excel file.
- **Stock:** two more tiles (below minimum level, expiring within 30 days) and a table of the items below their minimum.
- **Exports:** Excel and Print/PDF work for every report, the two new ones included (`record_report_export` accepts `patients` and `money`).

## Data changes ⚠️
- `organizations.lapsed_after_months smallint not null default 6` (check 1–36).
- New: `report_patients`, `set_lapsed_after_months`. Replaced: `private.report_access` (adds `patients`, `money`), `record_report_export` (accepts them).

## Differences from the backlog
- **Balances owed** and **stock alerts** are "as of today", so they show no change.
- **Money overview → owed** is today's figure too.
- Lab turnaround tile: a lower figure is better, but the arrow only says up or down.

## Tests
- `tests/db/report-groups.test.ts`: new / returning / lapsed counts, the per-clinic setting, who may read and set it.
- `tests/db/report-exports.test.ts`: the two new reports are exported and audited.
- `tests/e2e/reports.spec.ts`: groups, tiles with change, the charts, the lapsed setting, the Money overview.
