# "+ New patient" everywhere a patient is chosen, and the appointment search

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Part D of the patient-flow request of
18 Dec 2026 (A: queue-board-buttons.md, B: queue-services.md, C: finish-visit.md).

| Field | Content |
|---|---|
| Feature ID | 02.01 / 02.03 (registration, search), 03.03 / 03.04 (booking, changes), 03.05 (check-in) |
| Actor(s) | Reception (receptionist, clinic admin); nurse at check-in |
| User story | As a receptionist, I want to register a new caller in a few fields from where I book or check in, and to find a caller's next appointment by their phone, so that I can confirm, move or cancel it while they are on the line |
| Dependencies | reception-booking (quick register, phone check), appointment-access.md (upcoming appointments), appointments v2 |

## Scope
In scope:
- **"+ New patient"** button next to the patient search in Book an appointment and in the queue's Check-in (walk-in)
  dialog. It opens the quick-register form at once, without searching first. Fields: full name, sex, phone, **age or
  date of birth** (one field: "34", "1985" or "12/05/1985").
- **Duplicate guard while typing**: as soon as the phone is valid, or the name has two words, the clinic's records are
  checked. A match shows "Possible match: NGO TESTA Hélène, ESP-000001 – use this patient?" with **Use this patient**.
  Saving still checks the phone, as before.
- After saving (or choosing the match), the patient is chosen and the booking or check-in continues.
- **Appointment search** at the top of Appointments:
  - Phone first: "699 00 00 01", "+237 6 99 00 00 01" and "00237 699000001" all find the same patient. Then name or
    patient number.
  - Each patient found shows their upcoming appointments: "Sat 19 Dec 07:00 · Dr Tchoua · Booked" (or "Confirmed"),
    with **Confirm** · **Reschedule** · **Cancel** inline (the same Move and Cancel as the calendar).
  - Nothing upcoming: "No upcoming appointment" with **Book now** (for that patient when one was found) and
    **+ New patient** (opens the booking page with the quick-register form filled from the search).
- **Confirm** records that the patient confirmed by phone (who, when). A moved appointment is no longer confirmed.

Out of scope (TD-232): showing "Confirmed" on the calendar grid and the queue's Booked cards; a full date-of-birth
picker in the quick form (the patient's record has it); searching appointments of other sites than those the person
works at.

## Workflow
1. Reception presses **+ New patient**, types name and phone. A possible match appears while typing; they choose it or
   go on. **Register and choose** saves the patient (with an estimated age, or the date of birth) and chooses them.
2. Reception types a phone in the appointment search and presses Search. The appointments to come are listed under the
   patient. **Confirm** → "Confirmed" badge. **Reschedule** opens the day and free times; **Cancel** asks the reason.

## Business rules
1. Age or date of birth: a number 0–130 is an age in years (estimated date of birth); a 4-digit year between
   today − 130 years and this year is a year of birth (estimated); a date dd/mm/yyyy, not in the future, is the date of
   birth. Anything else: "Enter an age, a year or a date like 12/05/1985." Required only when the clinic requires the
   date of birth (as before).
2. The live check waits 400 ms after typing stops and uses find_similar_patients (phone, or exact name). It never blocks
   saving.
3. Search text: at least 2 characters, at most 100. A text that looks like a phone is written in the clinic's format
   (+237…) before searching. At most 10 patients, at most 5 appointments each, soonest first; only booked
   appointments from today on, at the sites the person may see.
4. confirm_appointment: booked appointments from today on (else APPOINTMENT_CLOSED); row version checked (CONFLICT);
   idempotency key; an appointment event "confirmed" and an audit event `appointment.confirm`. Confirming again the same
   time changes nothing. The confirmation belongs to the time: after Reschedule, the appointment shows "Booked" again.

## Permissions
- search_upcoming_appointments: those who see appointments (appointment.manage or visit.assign) and read patients;
  others: PERMISSION_DENIED. Other clinics' patients are never found.
- confirm_appointment: appointment.manage (same as Move and Cancel). Others: PERMISSION_DENIED.
- + New patient: patient.create (as the quick register before).

## Data changes
Migration 20270224000001_new_patient_search.sql:
- appointments: `confirmed_at`, `confirmed_by` (profile), `confirmed_starts_at` (the time that was confirmed); both or
  neither.
- appointment_events: event "confirmed" allowed.
- appointment_json: `confirmed_at` (only while the appointment is still at the confirmed time).
- New RPCs confirm_appointment, search_upcoming_appointments.

## UI states
- Search: empty box (nothing shown), loading, error, results, "No upcoming appointment" with the two buttons.
- Strings in the "ops" area, EN and FR: `find.*`, `quick.newPatient`, `quick.match`, `quick.useMatch`, `quick.born*`.

## Acceptance criteria
- Given Check-in or Book an appointment, when reception presses + New patient, then the quick form opens without a
  search; after saving, the patient is chosen.
- Given a phone already used, when it is typed in the quick form, then "Possible match: …" appears; Use this patient
  chooses that patient and nothing is registered.
- Given "34" in Age or date of birth, the patient is registered with an estimated age of 34; "12/05/1985" registers
  that date of birth.
- Given a booked appointment next week, when reception types the phone as "00237 6…" and searches, then the
  appointment is listed with Confirm, Reschedule and Cancel; Confirm shows "Confirmed"; Reschedule moves it in place.
- Given a phone with no patient, then "No upcoming appointment" with Book now and + New patient.
- A cashier cannot confirm; another clinic's appointment cannot be confirmed or found.
