# UAT batch 5: the patient list (UAT-24 to UAT-31)

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Source: the UAT tab of the backlog
sheet (rows 25 to 32). Changes 02.03/02.04 (patient directory), 02.10 (duplicates), 02.12 (register import),
05.15 (chronic follow-up list) and backlog task 22 (segments).

| Field | Content |
|---|---|
| Feature ID | 02.03c |
| Actor(s) | Receptionist, nurse, doctor, owner, clinic admin, lab technician |
| User story | As anyone at the clinic, I want one patient list with one button and its filters on one line, so that I find people quickly; as the owner, I want the segments and the follow-up to be filters of that list, and duplicates to be flagged where I see the names. |
| Dependencies | search_patients, list_chronic_due, find_similar_patients, segment filters (task 22), merge (02.10) |

## Scope
In scope:
- **UAT-24:** "Register a patient" is the only button, top right beside the title. There are no tabs. The other
  buttons moved:
  - Possible duplicates → a tag on the name (UAT-26);
  - Import in bulk → Admin → Settings (UAT-28);
  - Add from register → inside Register a patient (UAT-29).
- **UAT-25:** the search, then small filters on the same line, with no box around them:
  - Sex, Age and Order;
  - "Registered at" when the clinic has several sites;
  - "Follow-up due" for nurses and doctors;
  - "More filters" for the owner and clinic admin.

  Each filter has a fixed width, so long French choices never push the line. On a phone they fold under the search.
- **UAT-26: a "Possible duplicate" tag** on the names in the list. It uses the same rules as the duplicates list:
  - the same name and birth year;
  - the same phone;
  - the same register number.

  The tag is shown only to staff who may merge. Clicking it opens the two records side by side (the merge page).
  There, "Not the same person" removes the pair and goes back to the list.
- **UAT-27: before saving a new patient, the existing record is shown**, with "Use this patient" and "Register
  anyway" (families share phones). It shows name, sex, age, phone, number and the reason. It is the same box in three
  places:
  - Patients → Register a patient: name, phone or document;
  - check-in: the same phone;
  - the lab walk-in: the server's check on name and phone.

  "Use this patient" opens that record, picks them at check-in, or chooses them at the lab.
- **UAT-28: bulk import is in Admin → Settings** only. Staff with only the "Register import" role now reach it
  there: it is their Settings page. Reception has no Settings and no import.
- **UAT-29: "From the paper register" is an option of Register a patient** (`/patients/new?from=register`). It
  works as before. The old address leads there.
- **UAT-30: "Follow-up due"** is a filter with these choices: overdue, 7, 14, 30 or 60 days. It lists each patient
  with their programme, due date, last visit and phone, plus the register diagnoses to confirm. The search text, Sex
  and Age narrow that list. The old Chronic follow-up tab and `/chronic` lead here (`?followup=14`).
- **UAT-31: "More filters"** applies the segment filters to the main list: visits (with a period), service, town and
  last visit. They combine with the search text, Sex and Age.
  - A filter can be saved, opened again or removed.
  - The table then shows town and last visit.
  - "Send a News message to these patients" opens the News page with that filter. The page is the old Segments
    page, without its tab.
  - Report links ("See the patients") open the list.
  - The old `/patients/segments` address keeps its filters and leads to the list.

Out of scope:
- The News page still shows its own filter form and patient table (TD-288).
- The duplicates page (`/patients/duplicates`) stays reachable, but nothing links to it from Patients any more.

## Business rules
1. Who may do what is unchanged:
   - the segment filters need the segments rights (owner and clinic admin), checked in `search_patients`;
   - the duplicate tag needs `patient.merge`;
   - the follow-up needs clinical read and write;
   - bulk import needs `patient.import_bulk`.
2. The tag never merges anything. Only the merge page does, as before.
3. A warning about a possible duplicate never blocks registering: "Register anyway" always stays.

## Data changes
Migration `20270316000001_patients_list_uat.sql`:
- `search_patients` gets `p_segment jsonb default null` and returns `last_visit` (only with a segment). The old
  9-argument version is dropped; calls by name are unchanged.
- New `possible_duplicate_patients(org, ids[])`: which of up to 100 patients have a possible duplicate, and with whom.
  It needs `patient.merge` and ignores pairs marked "different people".

## Tests
- DB `patients-list-uat.test.ts`:
  - the segment filters with text, town, last visit and visits;
  - refusals: no segments rights, a bad filter, another clinic;
  - the tag for both patients until they are marked different;
  - merge right, clinic and the 100 limit.
- The access matrix gains `possible_duplicate_patients` (owner and doctor, as `list_possible_duplicates`).
- e2e `patients-list-uat.spec.ts`:
  - UAT-24 one button;
  - UAT-25 one line, no box, folded at 375 px;
  - UAT-26 no tag for reception, and a tag on a phone;
  - UAT-27 "Use this patient" opens the record;
  - UAT-28 and 29 rights;
  - English.
- Updated e2e:
  - `documents-merge` (tag, then Not the same person, then merge);
  - `chronic` (Follow-up due filter);
  - `segments` (More filters, save, News);
  - `register-import` and `register-import-bulk` (new places);
  - `patients`, `reception-booking` and `lab-redesign` (the shared warning);
  - `navigation`.
