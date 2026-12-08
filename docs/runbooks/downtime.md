# Downtime procedure: working on paper when QlinicPal cannot be reached

For the clinic manager and every shift (10.06, ADR 0002). Staff are trained on it in 10.12; a French one-page version
is handed out then. Patients are always seen: **emergency care never waits for the software.**

## 1. When to switch to paper
- The red banner "Pas de connexion Internet / No internet connection" stays for more than 5 minutes, or
- QlinicPal does not open or keeps saying the connection was lost, while other websites work (then call the
  administrator, section 5).

The shift lead (or the most senior person present) decides and tells every desk. Note the **time paper started**.

## 2. Keep ready at every desk (checked each Monday)
| Desk | Paper |
|---|---|
| Reception | Registration sheets, arrival list with a ticket number per patient |
| Nurses | Vital signs and triage sheets |
| Doctors | Consultation sheets, prescription pad, lab and referral request forms |
| Laboratory | Result sheets per test, sample list |
| Cash desk | **Numbered receipt book with carbon copies**, cash count sheet |
| Store / pharmacy | Stock issue and receipt sheet |

Every sheet carries the date, time, the patient's full name, phone number and, if known, the patient number.

## 3. During the outage
1. Keep serving patients in the usual order; emergencies first.
2. Do not leave a half-filled form in the app hoping it will save: if a save failed, write it on paper.
3. Cash: give a receipt from the numbered book for every payment. Keep this cash apart in an envelope marked with
   the date and the time paper started.
4. Lab: hand results on the paper sheet, signed by the person who validated them.
5. Note on each paper sheet who wrote it.

## 4. When the connection is back
1. The shift lead says when to go back to the app and notes the **time paper ended**.
2. First check what the app already holds: an action sent just before the cut may have been saved (the app says
   "may not have been saved"). Look the patient up before entering anything. Pressing a form's save button again is
   safe: the app never records the same form twice.
3. Enter the paper records **the same day**, in this order: registrations and arrivals, vital signs, consultations
   (signed by the doctor who saw the patient), lab results (validated by the person who signed the paper), payments,
   stock movements. In each note or payment reference, write "paper, entered after outage" and the receipt book
   number.
4. Cash: record each paper receipt as a payment; then close and count the register as usual. A difference is
   explained in the cash count note.
5. Keep the paper sheets with the day's records for the clinic's retention period.

## 5. Who to call
- Internet down at the clinic: the internet provider; try the backup connection (mobile data on the clinic phone)
  if the clinic has one.
- QlinicPal down while the internet works: the administrator, who checks the Supabase and Vercel status pages and the
  error log (`docs/runbooks/error-monitoring.md`), and tells the clinic how long it is expected to last.
- Data lost or wrong after the outage: the administrator; see `docs/runbooks/backup-restore.md`.

## 6. After each outage
The manager notes in the incident log: start and end times, cause if known, how many records were entered after, and
anything that went wrong. Frequent outages are a reason to revisit offline entry (ADR 0002, TD-165).
