# TD-299 — Room in the first page load

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md.

| Field | Content |
|---|---|
| Feature ID | TD-299 (tech debt from TD-294) |
| Actor(s) | Everyone: the first visit on a slow connection |
| User story | As a clinic on a slow connection, I want the sign-in screen to load fast, so that the team can start work |
| Dependencies | 10.07 (size budget), TD-201 (area files) |

## Scope
In scope: move texts that only some screens use out of the main language files, so the first load
(entry + styles + one language, budget 210 kB) has room for the next features.
- The 77 expense and supplier texts (`expense.*`, `supplier.*` used only by Finance → Expenses, Expense categories,
  Suppliers and Finance reports) go to a new `finance` area; those four screens wait for it (`AreaTexts`).
- The 103 pharmacy and counter texts used only by the Stock and Pharmacy screens go to the existing `stock` area,
  which those screens already wait for.

Out of scope: splitting `error.*` (TD-201). Texts also used elsewhere (menu labels, statuses shown in reports and
exports, shared buttons such as Archive or Choose) stay in the main files.

## Business rules
1. A text moves only if every screen that shows it waits for the area holding it. Checked by a scan of every key:
   all its uses, including keys built from a prefix, are in those screens.
2. Every key exists in English and French, in exactly one file (`tests/unit/i18n.test.ts`).

## Permissions
None changed.

## Data changes
None.

## UI states
Unchanged, except that the four finance screens show "Loading…" for a moment the first time one is opened, like the
other screens with area texts; if the texts cannot be downloaded, they say so with "Try again".

## Acceptance criteria
- `npm run size`: the first visit is 207.1 kB of 210 kB (was 209.4), French 33.9 kB of 40.
- The finance, stock and pharmacy browser tests pass unchanged.
