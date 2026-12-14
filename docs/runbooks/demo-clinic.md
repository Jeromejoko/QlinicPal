# Creating a demo clinic

**Actions → Create demo clinic** builds a ready-to-show clinic: one account per role, a catalogue, stock, ten
synthetic patients and a clinic day in progress. Script: `scripts/demo-clinic/` (tested by `tests/db/demo-clinic.test.ts`).

## What it creates
- **Clinique Démo QlinicPal**, site *Douala – Akwa* (phone +237 233 00 01 11).
- Accounts, all with the password in the `DEMO_PASSWORD` secret (e-mail confirmed; demo.qlinicpal.com has no mailbox):

  | Role | E-mail |
  |---|---|
  | Owner | owner@demo.qlinicpal.com |
  | Clinic admin | admin@demo.qlinicpal.com |
  | Receptionist | reception@demo.qlinicpal.com |
  | Cashier | cashier@demo.qlinicpal.com |
  | Nurse | nurse@demo.qlinicpal.com |
  | Doctor | doctor@demo.qlinicpal.com |
  | Lab technician | lab@demo.qlinicpal.com |
  | Storekeeper | store@demo.qlinicpal.com |

  With a tag (e.g. `b`) the addresses become `owner.b@demo.qlinicpal.com` and so on.
- Services (consultations, nursing, three lab tests with prices), two lab tests with result forms, the doctor's
  schedule (every day 07:00–23:40, 20 minutes), four medicines received in the pharmacy (serum below its minimum).
- Ten patients (phones +237 699 00 00 10 to 19); five agree to WhatsApp reminders.
- Today, at the time of the run:
  1. Synthia Ngono: the whole journey done (vitals, paid, malaria consultation signed, thick smear validated positive,
     lab bill paid by MTN MoMo, follow-up in 14 days).
  2. Paul Mballa: with the doctor; a fasting glucose requested, the sample still to take; its bill is a draft.
  3. Marie Claire Eyenga: paid, waiting for the doctor.
  4. Brice Tamba (a child): waiting for the doctor, consultation billed but **not paid** (to take payment in the demo).
  5–6. Grace Nkemelu, Emmanuel Fomum: just arrived, waiting for the nurse.
- The cashier's register open with 20 000 FCFA; appointments later today and the next two days, with WhatsApp
  confirmations due in **Rendez-vous → Rappels à envoyer**; a 15 000 FCFA expense waiting for the owner's approval.

## Running it
1. Once: **Settings → Environments → production** (and `development`) → **Add environment secret** `DEMO_PASSWORD`,
   at least 10 characters. It is the password of every demo account; it never appears in the log.
2. **Actions → Create demo clinic → Run workflow**: branch `main`, target `production` (or `development`), tag empty
   the first time. Production waits for **Review deployments → Approve**.
3. The run's summary lists the e-mail addresses. Sign in at app.qlinicpal.com with any of them.

Run it the morning of a demo: "today" is the day of the run. Running it again with the same tag stops at the first
account ("already registered"): use another tag for a fresh clinic.

## Good to know
- It runs through the app's own server commands, signed in as each person: permissions, audit and idempotency apply
  as in the browser. The service key is used only to create the accounts, inside the GitHub job.
- A demo clinic stays: records are append-only by design and accounts are tied to the audit log (TD-209). On
  production it is just another clinic, isolated from real ones like any clinic.
- Synthetic people only. Never type real patient details into a demo clinic.
- If a run stops half-way, the part already created stays (the job summary says how far it got). Run again with a
  new tag. The first production run (14 Dec 2026, no tag) stopped at the appointments step, because of a bug fixed
  by migration `20270126000001` ("DELETE requires a WHERE clause"). Its accounts exist but the clinic is incomplete:
  use a tag such as `b` instead.
