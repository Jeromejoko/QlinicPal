# Backlog 14 Dec 2026, task 16: appointment calendar grid

## Goal
Replace the column-of-cards calendar with a real grid on tablets and computers. Phones keep the list.

## Design
- **Day view:** one column per doctor or nurse who works that day, time down the left side.
- **Week view:** one column per day (Monday to Sunday) for one person, chosen in "Doctor or nurse".
- **Month view:** 6 weeks of days with the number of appointments (and cancelled ones). Clicking a day opens its day view.
- **Colours by status** (legend above the grid): booked (blue), arrived (green), done (grey, the visit is clinically
  closed), no-show (red), cancelled (dashed, crossed out, narrower so it does not hide a new booking at that time).
- **Outside working hours** is shaded; working blocks are white.
- **Click an empty slot to book**: opens the existing booking form with that time and person.
- **Drag to move**: a booked appointment can be dropped on a free slot (any person, in day view; any day, in week view).
  A pop-up asks "Move this appointment?" with patient, old and new time; "Move" calls the existing
  `reschedule_appointment` (same checks, idempotency and audit as the "Move" button), "Keep" closes it.
- Only people with `appointment.manage` see free slots and can drag. Others see the grid read-only.
- **Phones** (below the `md` breakpoint) keep the existing list of columns, unchanged.
- The view and person are in the address (`?span=week&who=…`), so the back button and reloads keep them.

## Server
- New read-only `public.list_calendar_range(org, facility, from, to, membership)` ⚠️ migration
  `20270202000001_calendar_range.sql`: appointments of one site between two dates (at most 42 days), cancelled ones
  included, with the visit status. Same rights as the day calendar (`appointment.manage` or `visit.assign`, site member).
- Free slots for the week view are worked out in the browser from the working hours, the appointments and the current
  time. The server still checks every booking and move.

## Not done
- Time off is shown in day view (column has no working hours) but not marked in week view.
- Dragging is mouse only; on touch screens use the "Move" button in the appointment panel (as before).

## Tests
- DB: `tests/db/appointments.test.ts` — range, cancelled included, rights, 42-day limit.
- Browser: `tests/e2e/appointments.spec.ts` "calendar grid" — colours and labels, outside hours, click to book,
  drag + keep + move, week and month views, read-only grid. The older list tests now run at phone width.
