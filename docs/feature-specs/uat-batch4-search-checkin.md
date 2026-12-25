# UAT batch 4: search and check-in (UAT-01 to UAT-11, UAT-52)

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Source: the UAT tab of the backlog
sheet (rows 2 to 12 and 53). Changes 02.03 (patient search), 03.05 (check-in) and every search in the app. No
database change.

| Field | Content |
|---|---|
| Feature ID | 03.05b (UAT-01 to UAT-11), 02.03b (UAT-52) |
| Actor(s) | Receptionist, nurse, doctor, lab technician, pharmacist, cashier, owner |
| User story | As anyone at the clinic, I want every search to show results while I type, and the check-in dialog to lead me to the right patient, so that I find people quickly and never register a duplicate by mistake. |
| Dependencies | 02.03 search_patients, 03.05 check-in, the queue board's "Check a patient in" dialog |

## Scope
In scope:
- **One shared search** (`src/components/ui/Search.tsx`, `use-live-search.ts`). Every search uses it:
  - the full-width field with the search icon inside, and no Search button;
  - results while typing, 300 ms after the last key, from 2 characters;
  - Enter with nothing highlighted searches at once;
  - nothing is picked by itself: click a row, or move with the arrows and press Enter;
  - a "No match" line when nothing fits;
  - on a slow connection, an older answer never replaces a newer one.
- **Where:**
  - top bar: the matches drop down; Enter with nothing highlighted opens the patient list, as before;
  - check-in, and the booking form's patient (`PatientPicker`);
  - Patients;
  - Appointments: the search popover;
  - merging records;
  - Laboratory: walk-in patient, test picker, history, test list;
  - consultation: diagnosis, exams;
  - Pharmacy and Stock;
  - Admin: Services.

  Finance has no search box.
- **The check-in dialog (UAT-01 to UAT-10):**
  - UAT-01: the search field takes the full width of the dialog, with the icon inside.
  - UAT-02: matches come while typing. Each shows name, sex, age, phone and patient number.
  - UAT-03: before any search, one quiet full-width row: "+ New patient".
  - UAT-04: matches first, "+ New patient" last, in the same list. All rows have the same width and height.
  - UAT-05: nobody found:
    - the message "No patient found";
    - one main button, "Register 'zzqx' as new patient";
    - "Add from register" as a text link under it;
    - the plain "+ New patient" row is hidden.
  - UAT-06: Cancel sits in a footer, bottom right, under a line, in the same place in every state.
  - UAT-07: the 4 services in equal widths on one row (2 × 2 on a phone).
  - UAT-08, UAT-09: at 375 px and in French nothing is cut off and nothing scrolls sideways. Every button and row is
    at least 44 px tall.
  - UAT-10: the cursor starts in the search field. The arrows move through the rows, Enter picks one, Esc closes.
- **UAT-11: one rule for a field with its own buttons.** `TextField` takes an `action`:
  - the buttons sit on the field's own line, centred on it;
  - the hint or error goes under the whole line;
  - on a phone the buttons fold under the field.

  Applied where a button stood level with a hint or an error:
  - Services → new price;
  - removing a background item;
  - ending a chronic follow-up;
  - a register-import match reason;
  - DHIS2 org-unit codes.

  The two searches that had a Search button lost it.

Out of scope:
- "One main button per dialog" was checked on the check-in dialog only (TD-286).
- The town filter of Patients → Segments still applies on Enter; Segments become filters in batch 5 (UAT-31).

## Business rules
1. A search starts from 2 characters. Fewer clears the results.
2. Nothing is chosen without a click or Enter on a highlighted row. New results clear the highlight.
3. Only the answer to the latest text is shown.
4. A lab test without a price is shown but cannot be chosen (UAT-50), and the arrows skip it.
5. The batch 3 lab test picker no longer adds the first match on Enter (UAT-52 replaces that UAT-51 detail).
6. Who may search, and what each search returns, are unchanged: same server calls, same permissions.

## Data changes
None.

## Tests
- e2e `checkin-search.spec.ts`:
  - UAT-01, 03, 06, 07 (layout, measured);
  - UAT-02, 04, 10 (matches, order, arrows, Enter, Esc);
  - UAT-05;
  - UAT-08 and 09 at 375 px in French, and in English;
  - UAT-52: a slow older answer is ignored;
  - UAT-11: the button is centred on its field.
- e2e `navigation.spec.ts`: the top bar shows matches; nothing opens by itself; arrows then Enter open the record;
  "No match".
- The existing searches' tests now pick results from the list (role `option`) instead of buttons.
