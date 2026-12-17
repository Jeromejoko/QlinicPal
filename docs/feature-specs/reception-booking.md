# Reception flow A — Booking: one slot length, quick register, Incomplete records

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. First of three pull requests for
"simplify reception flow" (A booking, B the four-column queue, C the Appointments page). Builds on 03.01–03.03 and
appointments v2 (`docs/feature-specs/appointments-v2.md`).

| Field | Content |
|---|---|
| Feature ID | 03.01–03.03 follow-up (reception flow A) |
| Actor(s) | Receptionist, clinic admin, owner |
| User story | As reception, I want to book a new caller in one place, with slots that match the clinic's day, so that booking does not send me to another page. |
| Dependencies | 03.01, 03.02, 02.01 (registration), appointments v2 (opening hours) |

## Scope
In scope:
1. **One slot length for the clinic**, `organizations.appointment_slot_minutes`: 15, 20, 30, 45 or 60 minutes, default
   30. It replaces the length per person (Staff → person no longer has it; it shows the clinic's length).
2. **Settings → Appointments** (new tab, `/settings/appointments`): the slot length, then the opening hours per site and
   weekday (moved unchanged from Settings → Clinic).
3. Slots (unchanged rules, now with the clinic's length): only inside the person's working hours, which must lie inside
   the site's opening hours; past times of today and times already booked for that person are not offered.
4. **Patient not found** on the booking page: "+ Register '<query>' as new patient" opens an inline form: full name
   (required), phone (required), sex, year of birth. The query fills the name, or the phone when it looks like one.
5. **Same phone:** before saving, a patient with that phone number is looked up: "A patient with this number already
   exists: <name>. Use them?" with *Use them* and *Register anyway*.
6. After saving, the new patient is chosen and the booking form stays open.
7. **Incomplete:** a patient with no address is "Incomplete". The chosen patient on the booking form and the patient
   record show the badge with a link to complete the record. (The prompt at payment and check-in comes with PR B.)

Out of scope: a length per appointment type; breaks inside opening hours; insurance as a reason for "Incomplete"
(asked only when billing an insurer, PR B).

## Business rules
1. Slot length is one of 15/20/30/45/60 (`INVALID_SLOT_LENGTH`). Every person's schedule takes the clinic's length (a
   trigger on `clinician_schedules` sets it, whatever the caller sends), so the calendar, free times and booking checks
   all use one value.
2. Changing the length is refused if someone's working block is shorter than the new length
   (`SLOT_LONGER_THAN_HOURS`). Booked appointments keep their times; those that no longer match a slot are counted in
   the answer (`outside_count`) and keep the existing "does not fit the hours" warning.
3. Data migration: each clinic gets the length most used by its staff today when it is 15/20/30/45/60, else 30. Clinics
   with no staff hours get 30. No appointment is moved.
4. Quick register uses the existing `register_patient` command (validation, idempotency, audit unchanged). Full name:
   the first word is the family name, the rest the given names; one word only is refused on the form ("Enter the family
   name and at least one first name"). Phone is normalised like the registration form (Cameroon by default). Year of
   birth only is saved as an estimated date of birth (age from the year), marked "estimated". If the clinic requires a
   date of birth, the year is required. Sex not chosen = "unknown".
5. The phone check uses the existing `find_similar_patients`; only matches on the phone are offered.

## Permissions
- Slot length: `clinic.settings.manage` (owner, clinic admin). Reception and others get `PERMISSION_DENIED`; another
  clinic's owner cannot change it.
- Settings → Appointments tab: shown with `clinic.settings.manage`.
- Quick register: shown only with `patient.create` (booking itself needs `appointment.manage`). Without it the old
  message stays: "No patient found. Register them first from Patients."

## Data changes
- `organizations.appointment_slot_minutes smallint not null default 30` with a check on the five values.
- Trigger `clinician_schedules_slot` (before insert or update): sets `slot_minutes` from the clinic and refuses blocks
  shorter than it (`INVALID_SCHEDULE`).
- Command `set_appointment_slot_minutes(org, minutes, idempotency_key)` → `{slot_minutes, outside_count}`; audit
  `appointment.slot_length`.
- No change to patients (Incomplete is computed: `address_text` empty).

## UI states
- Settings → Appointments: saving, saved ("Saved."), error (translated code). Opening hours as before.
- Booking: no result → the register button (or the old message without `patient.create`); the inline form with
  errors under fields; the same-phone question; success selects the patient.
- Incomplete badge (amber) with "Complete the record".

## Acceptance criteria
1. Given the clinic length 30 and a doctor working 08:00–10:00, the free times are 08:00, 08:30, 09:00, 09:30 (past
   and booked ones hidden).
2. Given reception, when they try to change the length, then `PERMISSION_DENIED`; the owner can.
3. Given a 45-minute block somewhere, when the owner picks 60, then `SLOT_LONGER_THAN_HOURS`.
4. Given a search "Fouda" with no result, when reception clicks "+ Register 'Fouda' as new patient", fills the phone and
   saves, then the patient is chosen on the booking form.
5. Given an existing patient with phone +237 6xx, when the same phone is typed, then "A patient with this number already
   exists: <name>. Use them?" and *Use them* chooses that patient without registering.
6. A patient with no address shows "Incomplete" on the booking form and the record.
7. All new strings exist in English and French.
