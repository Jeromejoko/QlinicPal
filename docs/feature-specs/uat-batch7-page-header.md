# UAT batch 7: one page header (UAT-38, UAT-39)

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Source: the UAT tab of the backlog
sheet (rows 39 and 40). It changes the look only; there are no data changes.

| Field | Content |
|---|---|
| Feature ID | UX restructure (shell), 03.02 calendar |
| Actor(s) | Everyone who uses the menu |
| User story | As clinic staff, I want the main button in the same place on every page, so that I find it without looking. |
| Dependencies | The pages of the menu: Today, Appointments, Queue, Patients, Laboratory, Pharmacy, Stock, Finance, Reports, Staff, Settings |

## Scope
In scope:
- **UAT-38: one shared header** (`src/components/ui/PageHeader.tsx`) on every page of the menu.
  - Line 1: the title on the left and the one main button on the right, always on the same line; a long title wraps
    instead.
  - Line 2: filters and controls (site, tabs, secondary links and buttons).
  - The main buttons are:

    | Page | Main button |
    |---|---|
    | Today | Check in |
    | Appointments | + New |
    | Queue | Check in |
    | Patients | Register a patient |
    | Laboratory | + New request |
    | Staff | Add a member |
    | Reports | The Excel and PDF export (two small buttons; there is no main action) |

  - Pharmacy, Stock, Finance and Settings have no main button: the title, then their tabs.
  - Moved to line 2:
    - Today: Register a patient, Book an appointment and the site;
    - Queue: the intro and the site;
    - Staff: the link to the roles grid;
    - Reports: the intro and the government reports link.
- **UAT-39: Appointments header.**
  - Line 1: the date (which opens the month picker), search and + New. + New is the shared primary button, and it
    stays on the date's line at every width.
  - Line 2: the arrows with Today, Day / Week / Month (from tablet width, as before), whose calendar, the site, and one
    tag "Not bookable: 2".
  - A click on the tag lists who cannot be booked and why (no working hours yet). Each name opens that person's Staff
    page.
  - The view tabs (Calendar, Follow-ups, Reminders) stay under the header.

Out of scope:
- Pages outside the menu (a patient record, a bill, a lab request), which keep their own headers.
- Moving Pharmacy's "Add a medicine" from its Stock tab up to the header (TD-295).

## Business rules
None: no data, permission or wording changes, except two new texts in the ops area (`cal.notBookableCount`,
`cal.notBookableWhy`). Who sees each button is unchanged.

## Data changes
None.

## Tests
- e2e `page-header-uat.spec.ts`:
  - all eleven menu pages at 1280 px and at 375 px: the title on the left, the action on the same line to its right
    and inside the screen, and the controls under it;
  - the main buttons from the sheet's test notes are on the title's line, and Patients has only one button there;
  - Appointments at 1280 and 900 px: date, search and + New on one line; arrows, the view switch and the doctor picker
    on line 2; one tag for two people, with the list and links on a click; + New still on line 1 at 375 px.
- Updated e2e: `appointments.spec.ts` (the tag replaces one badge per person).
