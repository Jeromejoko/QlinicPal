# Appointments v2: one doctor picker, opening hours in Settings, walk-ins on the calendar

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Builds on 03.01–03.03 (appointments,
docs/feature-specs/03-appointments.md), backlog task 16 (calendar grid) and 11.03 (reminders).

| Field | Content |
|---|---|
| Feature ID | 03.01–03.03 follow-up ("Fix the Appointments area") |
| Actor(s) | Receptionist, clinic admin, owner, doctor, nurse |
| User story | As reception, I want one calendar that shows every doctor, walk-ins included, and hours set in one place, so that what I book matches what really happens at the clinic. |
| Dependencies | 03.01, 03.02, 11.03, 01.03 (settings), 01.05 (staff) |

## Scope
In scope:
1. One "Doctor or nurse" picker above the calendar, shared by Day, Week and Month ("All doctors" or one person).
2. Working hours move out of Appointments: clinic **opening hours per site** in Settings; each person's weekly hours,
   appointment length and days off on a new **Staff → person** page. Same storage (`clinician_schedules`,
   `clinician_time_off`); staff hours must fall inside the site's opening hours.
3. People who can be booked (doctor or nurse at the site) but have no hours: greyed out in the picker with "Not bookable:
   set hours", linking to their Staff page; the same badge on the Staff list.
4. The "Day" tab is renamed "Calendar".
5. Walk-ins (visits that did not come from an appointment) shown on the calendar at their check-in time and counted in Month.
6. A booking made less than 24 h ahead plans the confirmation only (no day-before / hour-before also due at once).
7. The arrow buttons say previous/next day, week or month to match the view.

Out of scope: breaks inside opening hours (one opening block per day), per-person colours outside Week view, moving a
walk-in on the calendar (it is a visit, managed from the queue).

## Workflow
- **Calendar** (`/appointments`): Calendar · Follow-ups to book · Reminders to send. `?view=hours` (old links) goes to
  the Staff page.
  - Picker value `all` or a membership id; kept in the URL (`who`) and in local storage (`appt-who:<org>`) so it stays when
    switching Day/Week/Month and when coming back. Default the first time: a doctor or nurse who can be booked sees their
    own schedule; everyone else "All doctors".
  - **Day**: All → one column per person who works that day or has appointments, side by side, plus a "Walk-ins" column
    for walk-ins not assigned to anyone. One person → that column only. Phones (below 768 px): one person at a time,
    full-width columns you swipe between (scroll snap).
  - **Week**: All → seven day columns; each appointment and walk-in carries its person's colour (left bar) and short
    name, with a legend of the people shown. Booking and dragging happen in Day view or one-person Week view.
    One person → as before (free slots, drag to move).
  - **Month**: per-day totals of appointments plus walk-ins (cancelled shown apart), for everybody or the chosen person.
  - Visible hours come from the site's opening hours (earliest opening to latest closing, widened to fit anything booked
    outside); days the site is closed are shaded and say "Closed".
- **Settings → Clinic** (`/settings`): one "Opening hours" section per site: for each weekday, open or closed, from/to.
- **Staff** (`/staff`): each doctor/nurse with no hours at any site has the "Not bookable: set hours" badge; the name
  links to **Staff → person** (`/staff/:membershipId`): roles, then per site the weekly hours form and the days-off form
  (moved unchanged from the old Working hours tab).

## Business rules
1. Opening hours: at most one block per weekday (Monday = 1 … Sunday = 7), `HH:MM` on 5-minute steps, end after start,
   end may be `24:00`. A missing day is closed. Not set (null) = no limit, calendar shows 07:00–19:00 as before.
2. A person's working hours at a site must fall inside that site's opening hours (same day, start ≥ opening, end ≤
   closing). Enforced by a trigger on `clinician_schedules`, so every writer is checked: `HOURS_OUTSIDE_OPENING`.
3. Opening hours cannot be changed so that someone's existing hours fall outside: `STAFF_OUTSIDE_OPENING` (change the
   person's hours first).
4. Data migration: each existing site whose staff have hours gets opening hours = per weekday, earliest start and latest
   end of its staff blocks. Staff hours and days off are not changed or moved; no data is lost.
5. Short notice: `appointments.booked_at` is stamped when an appointment is booked or moved. If a WhatsApp confirmation
   is planned and `starts_at − booked_at < 24 h`, the confirmation is the only message planned. The rule reads the
   booking moment, not "now", so later re-plans give the same answer. Appointments from before this change have no
   `booked_at` and keep their reminders (existing duplicates are left alone). Patients reached by phone call (no
   confirmation) keep their single day-before call; clinics with confirmations switched off keep their reminders.
6. Walk-ins: visits at the site with no `appointment_id`, not cancelled, by `checked_in_at`. They belong to the assigned
   person, else the person seeing the patient. Status shown: waiting (checked in), with the doctor (in care), done
   (clinically closed). Listed with the same rights as the calendar.
7. Doctor colours (Week, All): fixed order by the people's order in the list (chart-1 … chart-6), never cycled; from the
   seventh person on, a neutral "Other" colour. The name is always written on the block and in the legend, so colour is
   never the only cue (palette validated with the dataviz validator; contrast relief = visible labels).

## Permissions
- Calendar, walk-ins and opening hours on the calendar: `appointment.manage` or `visit.assign` (unchanged,
  `private.require_appointment_view`) and a member of the site.
- `set_opening_hours`: `clinic.settings.manage`. Other clinics and other roles are refused (`PERMISSION_DENIED`).
- Staff → person page: `staff.manage` to open from Staff; the hours and days-off forms need `appointment.manage` (as
  before) and are read-only otherwise.

## Data changes
Migration `20270212000001_appointments_v2.sql`:
- `facilities.opening_hours jsonb` (null = not set); `private.clean_opening_hours`, `private.blocks_within_opening`,
  trigger `clinician_schedules_within_opening`, `private.opening_hours_from_staff` + one-off update of existing sites.
- `public.set_opening_hours(org, facility, row_version, hours, idempotency_key)`: idempotent, checks the facility row
  version, audit `facility.opening_hours`.
- `appointments.booked_at timestamptz` + trigger `appointments_booked_at`; `private.appointment_message_plan` gets a
  9-argument version (the 8-argument one is unchanged); `private.sync_appointment_messages` passes `booked_at`.
- `public.list_calendar_range` also returns `opening_hours` and `walk_ins`.

## UI states
- Picker: "All doctors" first; people without hours disabled with "(Not bookable: set hours)"; under the picker a line
  "Not bookable: set hours" links each such person to their Staff page (when the viewer may manage staff).
- No hours anywhere: the old "No working hours" alert now links to Staff.
- Settings opening hours: loading / saved ("Opening hours saved.") / errors (`INVALID_OPENING_HOURS`,
  `STAFF_OUTSIDE_OPENING`, `CONFLICT`).
- Staff person: not found → "This person is not on the staff list."; hours error `HOURS_OUTSIDE_OPENING`.
- Arrows: aria-label and tooltip "Previous day/week/month", "Next day/week/month".
English and French strings in `ops.en.ts` / `ops.fr.ts` (calendar area) and `en.ts` / `fr.ts` (errors, Staff, Settings).

## Acceptance criteria
- Given reception opens Day view and picks Dr Daniel, when they switch to Week and Month and leave and come back, then
  Dr Daniel is still chosen (URL and local storage).
- Given a doctor signs in for the first time, the calendar shows their own schedule; reception sees "All doctors".
- Given two doctors with appointments and a walk-in, Month with "All doctors" shows the day's total of all three.
- Given a person with no hours, the picker shows them disabled with "Not bookable: set hours" and the Staff list shows
  the badge.
- Given opening hours Mon–Fri 08:00–16:00, saving staff hours 07:30–12:00 is refused; shrinking the opening hours under
  existing staff hours is refused.
- Given a WhatsApp patient booked 6 hours ahead, only the confirmation is planned; booked 2 days ahead, confirmation,
  evening-before and hour-before as before.
- The calendar at 375 px shows one person per screen in Day view.
- The Appointments tabs are Calendar · Follow-ups to book · Reminders to send; no Working hours tab.
