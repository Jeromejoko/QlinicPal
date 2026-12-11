# Tech debt and open items

Everything we knowingly left out, postponed or noticed along the way, so nothing gets lost.
Feature work from the roadmap (docs/01) is **not** listed here, only gaps in what is already built
and things the roadmap does not cover.

**Priority:** 🔴 before the Kintsugi pilot · 🟠 before selling to a second clinic · 🟡 during the pilot, once real use shows how much it matters · 🟢 when convenient

**How to use it**
- Anyone (person or AI agent) who skips, simplifies or notices something adds a row, with the next ID.
- A pull request that fixes an item removes its row and says "Fixes TD-0xx" in its description.
- Review this list at the end of each epic and pick the 🔴 items into the next work.
- Next free ID: **TD-204** (IDs are never reused).

## Product gaps in built features

| ID | Item | Why it matters | Where | Priority |
|---|---|---|---|---|
| TD-001 | Resend an invitation email | If the email is lost, the admin must cancel and invite again | 01.07, `invite-staff` | 🟠 |
| TD-002 | Invitations never expire | An old, forgotten invitation can still be accepted months later | 01.07 migration | 🟠 |
| TD-003 | Choose which sites each staff member can access | All staff see all sites today (`membership_facilities` is not used by the screens) | 01.07, Staff page | 🟠 (needed with a 2nd site) |
| TD-004 | Choose between several clinics | A person in two clinics always lands in the first one | `ClinicProvider` | 🟢 |
| TD-005 | Confirmations use the browser's `confirm()` box | Looks foreign, not translated by us, weak on phones. Replace with a design-system dialog | Staff, Invitations, Settings, Visit billing pages, clinical card | 🟢 |
| TD-006 | Language choice is saved only in the browser | A person switching phone or computer gets French again | `I18nProvider`, `profiles` | 🟢 |
| TD-008 | Department and specialty suggestions follow the screen language | A bilingual team may end up with a mix of French and English names (they can rename) | `DepartmentsPage` | 🟢 |
| TD-009 | Date fields follow the device's language, not the app's | On a phone set to English, dates show as month/day even in the French app | `type="date"` inputs | 🟢 |
| TD-036 | Age groups in the patient search use today's date on the server (UTC), not the clinic's timezone | Around midnight a patient's birthday can count one day early or late in the age filter | `search_patients` | 🟢 |
| TD-038 | Every record opening takes the clinic's audit lock for a moment | With many staff opening records at once, openings wait in line briefly; fine for one clinic, to measure before larger clinics | `private.write_audit` | 🟢 |
| TD-039 | No page yet to browse the whole activity log | Owners see openings per patient only; a full log with filters belongs to 01.11 audit logging | 01.11 | 🟠 |
| TD-040 | Previous values of a patient record are kept but there is no screen to see them | Owners see who changed which fields, not the old values; reading `patient_revisions` needs a page | 02.06 | 🟢 |
| TD-041 | No way yet to mark a patient as deceased | The status exists in the database; a controlled command (who, date, reason) is needed | 02.06 follow-up | 🟠 |
| TD-042 | The waiting room refreshes every 15 seconds instead of updating instantly | A colleague's action can take up to 15 s to appear; realtime updates would remove the delay | `QueuePage` | 🟢 |
| TD-045 | A file whose upload finished but was never recorded stays in storage | If the connection drops between sending the file and recording it, the file stays private and unused; nobody can delete patient files from the browser, so a server clean-up job is needed | `add_patient_document`, scheduled job | 🟢 |
| TD-046 | A merge cannot be undone in the app | Everything needed to undo it is kept (`patient_merges`: the closed record as it was and what moved), but there is no command or screen; a mistaken merge needs a developer | 02.10 follow-up | 🟠 |
| TD-047 | Possible duplicates are found by comparing every pair of records on request | Fine for one clinic (a few thousand records); for large clinics it should run as a nightly job or use an index | `list_possible_duplicates` | 🟢 |
| TD-048 | Files moved by a merge keep the old patient's id in their storage path | Harmless (access is checked by document, not by path), but confusing for anyone browsing storage | `merge_patients` | 🟢 |
| TD-050 | A new price applies at once; it cannot be scheduled for a later date | Clinics announcing new prices from 1 January must change them that day | `set_service_price` (the table already has `valid_from`) | 🟢 |
| TD-051 | One price per service for the whole clinic | A clinic whose sites charge differently, or with insured/uninsured price lists, cannot express it yet | `service_prices` | 🟠 (ask Kintsugi) |
| TD-052 | One receipt pays one invoice | A patient with two unpaid invoices pays twice at the counter and gets two receipts | `record_payment` (the `payment_allocations` table already allows several) | 🟢 |
| TD-054 | Mobile money is recorded by hand; nothing checks the reference with MTN or Orange | A mistyped or invented reference is only caught by reconciling later | `record_payment` | 🟠 |
| TD-056 | The receipt shows the clinic name but not its logo | A printed receipt looks less official than the clinic's paper ones | `ReceiptPage` | 🟢 |
| TD-057 | A discount applies to the whole invoice, not to one line | A clinic that discounts only the consultation, not the lab test, must work out the amount by hand | `apply_discount` | 🟢 |
| TD-058 | A refund by mobile money is sent outside QlinicPal and only recorded here | The refund reference is typed by hand and not checked with MTN or Orange | `decide_adjustment` (refunds) | 🟠 |
| TD-059 | Requests waiting for approval show only inside the app (the count in the owner's bell on Today); no SMS, e-mail or push | An owner who does not open QlinicPal does not see them, and a pending request blocks that invoice until decided (notifications, Epic 10) | Today bell, `dashboard_summary` | 🟢 |
| TD-061 | The calendar shows one day as lists, not a week view or a time grid | Reception planning a week ahead clicks day by day | `AppointmentsPage` | 🟢 |
| TD-062 | Owners can see the calendar but cannot set working hours or book (they have no `appointment.manage`) | An owner who runs the front desk on busy days needs the Receptionist role too | docs/04 matrix | 🟠 (ask Kintsugi) |
| TD-063 | No squeezing an extra patient into a taken time (overbooking) | A doctor who agrees to see one more patient must be booked at a free time or seen as a walk-in | `check_booking` | 🟠 (ask Kintsugi) |
| TD-064 | Days off are whole days; working hours cannot be planned ahead (a new week applies at once) | A half-day off, or new hours from next month, must be entered on the day | `clinician_time_off`, `clinician_schedules` | 🟢 |
| TD-065 | A new patient must be registered before booking (no quick registration from the booking form) | A first-time caller is registered with only a name and phone, then booked | `BookForm` | 🟢 |
| TD-066 | The calendar does not refresh by itself (the waiting room does, every 15 seconds) | Two receptionists see each other's bookings only after changing day or booking (a taken time is refused with a clear message) | `AppointmentsPage` | 🟢 |
| TD-068 | A visit left open shows "Since {date}" only in the waiting room; there is no daily report or automatic closing | Visits forgotten for several days stay until someone closes them | `QueuePage` | 🟢 |
| TD-069 | A reopened visit forgets its first outcome (kept only in queue events and the audit log) | The visit history shows the final outcome only | `reopen_visit` | 🟢 |
| TD-070 | A follow-up asked for "with" a person who later leaves the site keeps that name | Reception books someone else; the list still shows the old name | `follow_ups.membership_id` | 🟢 |
| TD-071 | High/low marks on vital signs use adult ranges only, and are not shown for children; the ranges are not yet approved by a clinician | A child's fast pulse is not marked; a Kintsugi clinician must approve the adult ranges before the pilot | `src/features/clinical/ranges.ts` | 🟠 (ask Kintsugi) |
| TD-072 | Allergies and medicines are free text, not chosen from a list | The allergy warning on prescriptions compares words and a starter list of drug families (TD-180), not coded allergies and medicines | `patient_background_items` | 🟠 |
| TD-073 | The waiting room does not show allergies; the doctor sees them only on the record | A severe allergy is not visible at a glance in the queue | `list_queue` | 🟢 |
| TD-074 | Changes to allergies, medicines and history keep only the latest text (the audit log says who changed what kind of item, not the old value) | An earlier wording cannot be seen again | `update_background_item` | 🟢 |
| TD-076 | A draft note cannot be discarded; it stays as an unsigned draft that only its author sees | A note started by mistake stays in the author's list for that visit | `clinical_notes` | 🟢 |
| TD-077 | No autosave: text typed but not saved is lost if the page is closed | A doctor who closes the tab loses unsaved text | `ConsultationPage` | 🟠 |
| TD-078 | No note templates per specialty; the five parts are free text | Doctors type the same headings each time | `ConsultationPage` | 🟢 |
| TD-079 | Unsigned drafts: each doctor sees the count of their own on Today, but nobody else (owner, medical lead) sees a list of consultations left unsigned | A visit can end with a consultation never signed, and only its author is reminded | `clinical_notes` (report with 05.13) | 🟠 |
| TD-080 | Note limits and the five parts were chosen without clinician input; the French headings need a clinician's review | Wording may not match how Kintsugi doctors write | `notes.*` translations | 🟠 (ask Kintsugi) |
| TD-081 | Only a starter list of about 60 ICD-10 codes, with our own short labels; the full list waits for the ICD-10 version and licence decision (docs/02 §9) | Rarer diagnoses are typed without a code, so reports by code miss them | `src/features/clinical/icd10-starter.ts` | 🟠 (decision) |
| TD-082 | Medicines are free text: no catalogue, no stock check, no dose calculation, no drug interaction check | Spelling varies; the pharmacy (11.01) and stock (Epic 08) cannot link to prescriptions yet | `prescription_item` | 🟠 |
| TD-084 | The allergy confirmation ticked before signing is not stored with the note | Nobody can later see that the doctor confirmed a warning | `ConsultationPage` | 🟢 |
| TD-086 | "Review in N days" does not prefill the follow-up when the visit is ended (03.11) | The doctor enters the follow-up date twice | `close_visit` dialog | 🟢 |
| TD-087 | The printed prescription has no QR code or check number to prove it is genuine | A pharmacy cannot verify a paper prescription | `PrescriptionPage` | 🟢 |
| TD-089 | The exam starter list is short and in our own wording; no prices | Requests are worded differently; the clinic's test catalogue with prices comes with 06.01-06.02 | `exam-starter.ts` | 🟢 |
| TD-090 | Referrals have no directory of hospitals and specialists, and no tracking of the reply | The doctor types the name each time; nobody sees whether the patient went | `referral` in note content | 🟢 |
| TD-091 | Certificates are not numbered or listed, and their wording has not been reviewed for Cameroon | A false copy is hard to spot; the wording may need a clinician's or lawyer's review | `doc.cert.*` translations | 🟠 (ask Kintsugi) |
| TD-092 | Notes signed before groups 8-9 lack the newer empty fields, so amending one can be signed without a real change | Only affects notes signed before this release (none in the pilot) | `sign_note` | 🟢 |
| TD-093 | Only the latest signed version of a consultation can be printed | An earlier version is read on screen, not printed | `get_note_document` | 🟢 |
| TD-094 | The suggested targets (140/90 for high blood pressure, 7.0 mmol/L fasting blood sugar, review every 30 days) and the allowed ranges have not been approved by a clinician | A doctor may keep a suggestion that does not fit the patient | `SUGGESTED` in `ChronicSection.tsx`, `private.chronic_targets` | 🟡 |
| TD-095 | Patients are not enrolled automatically from a diagnosis (for example I10 or E11), and there are no SMS reminders | A doctor must remember to enrol; the clinic calls patients by hand (Epic 11) | `enrol_chronic` | 🟢 |
| TD-096 | The charts show vital signs only; HbA1c, CD4, viral load and other lab results are recorded (Epic 06) but not charted | Diabetes and HIV follow-up rely on lab results read one report at a time | `TrendCharts.tsx` | 🟢 |
| TD-097 | The chronic follow-up list counts any visit as the follow-up visit, even one for another reason | A patient seen for a wound counts as reviewed for their diabetes | `private.chronic_json` | 🟢 |
| TD-098 | A follow-up belongs to the site where it was started; the due list of another site does not show it | A patient who moves between sites is only called back by the first site | `list_chronic_due` | 🟢 |
| TD-099 | The starter list's normal values are usual adult textbook values, not checked by a laboratory for its own methods and reagents | A wrong normal value would mark results wrongly once results are entered (06.10) | `lab-starter.ts` | 🟡 |
| TD-100 | Normal-value ranges of one result may overlap (e.g. two ranges for the same sex and age); nothing warns | Flagging (06.10) will use the first matching range, which may not be the one meant | `private.lab_range` | 🟢 |
| TD-101 | Ages of normal-value ranges are typed in years (one decimal); newborn ranges in days or weeks cannot be set exactly | Neonatal values are approximate | `LabTestPage.tsx` | 🟢 |
| TD-102 | No panels made of other tests (e.g. a liver panel = ALT + AST + …) and no reagents per test | Each panel is defined as one test with several results; reagent use comes with 08.09 | `lab_tests` | 🟢 |
| TD-103 | A test cancelled after its invoice was issued stays on the bill; nothing creates the refund or credit, the cashier must notice the "still on the bill" badge | The patient may pay for a test not done | `cancel_lab_item`, 04.10/04.11 | 🟡 |
| TD-104 | The lab is not told to wait for payment; the worklist only shows "not paid" (by design for urgent care, but there is no "hold until paid" option for routine tests) | Tests may be done before payment | `list_lab_worklist` | 🟢 |
| TD-105 | When an amended note changes only the note or urgency of a test already sent, the order does not change | The lab may miss a changed instruction | `private.lab_orders_from_note` | 🟢 |
| TD-106 | The printed exam request still lists every test, including those sent to the clinic's own lab | Paper and screen can both be used for the same test | exam request print page | 🟢 |
| TD-107 | A late note signed after the visit was closed still creates a lab order on that closed visit | An order may appear for a patient who has left | `private.lab_orders_from_note` | 🟢 |
| TD-108 | Sample labels have no barcode and are laid out for an A4 printer, not a label printer | Labels are cut by hand; numbers are read, not scanned | `LabOrderPage.tsx` (labels) | 🟢 |
| TD-109 | A critical result is not sent to the doctor: the lab sees "tell the doctor now" and the doctor sees "Critical" only when they open the consultation | A dangerous value depends on a phone call | 06.10, notifications | 🟡 |
| TD-110 | Normal values are chosen with the recorded birth date even when it is estimated, and "other"/"unknown" sex only matches ranges for any sex | A borderline child or adult range may be the wrong one | `private.lab_pick_range` | 🟢 |
| TD-111 | Results are checked against the test definition at the time of entry; changing a test's results in the catalogue while samples wait changes the form | A result form may differ from what was ordered | `enter_lab_result` | 🟢 |
| TD-112 | The lab report has no clinic logo, no stamp or signature box, and no QR code to check it is genuine | A printed report is easy to copy or alter | `LabReportPage.tsx` | 🟢 |
| TD-113 | Lab revenue uses the price on the bill before discounts and ignores refunds; it is not reconciled with the cash register | The owner may see more than was actually kept | `lab_revenue`, Epic 07 | 🟡 |
| TD-114 | Results are not given to the patient other than on paper (no SMS, e-mail or patient portal) | The patient must come back for the report | 06.12 | 🟢 |
| TD-115 | Cash can still be taken when the cashier has no register open; it is only listed under "cash taken without an open register" | A clinic that wants to forbid it cannot yet | `record_payment`, 07.08 | 🟡 |
| TD-116 | Only its cashier can close a register; one left open (cashier absent) stays open and is listed after 24 hours | The owner cannot close it for them | `close_cash_session` | 🟡 |
| TD-117 | When a receipt paid partly in cash and partly otherwise is reversed, the reversed amount is taken from the cash first | The expected cash may be a little low in that rare case | `private.cash_figures` | 🟢 |
| TD-118 | Cash handed to the bank or to a safe is not recorded | It shows as a shortfall on the register; the owner explains it in the check note | `cash_sessions`, later feature | 🟡 |
| TD-120 | A clinic whose only owner is also its cashier cannot get that owner's registers checked | Needs a second owner, or a decision to allow it | `reconcile_cash_session` | 🟢 |
| TD-121 | No photo or scan of the paper receipt can be attached to an expense | The approver relies on the description alone | `expenses` | 🟡 |
| TD-122 | The journal is on a cash basis: revenue counts when paid and expenses when paid. Receivables and payables are worked out from bills, not posted to the journal; there is no balance sheet | Enough for a small clinic; an accountant doing accrual accounts rebuilds them from the export | `journal_lines`, 07.12 | 🟡 |
| TD-123 | An expense cannot be corrected once saved, nor cancelled once approved | A mistake needs a new expense and a rejection of the wrong one (before approval) | `expenses` | 🟢 |
| TD-124 | The transaction register shows the latest 1 000 movements of a period (totals cover all); receivables list the oldest 1 000 bills | The CSV export (07.14) has every line | `transaction_register`, `accounts_receivable` | 🟢 |
| TD-125 | A supplier bill cannot be corrected once saved, nor a supplier payment reversed; no credit notes from suppliers | A mistake needs the bill rejected (before approval) and a new one | `supplier_bills`, `supplier_payments` | 🟡 |
| TD-126 | Exported amounts are whole minor units; right for XAF (no decimals), wrong for a currency with cents | Convert to the major unit before a clinic uses another currency | `export_finance`, `toCsv` | 🟢 |
| TD-128 | Export codes (type, account, method, status) are turned into words in the browser; the database returns codes | A future server-side export (scheduled e-mail) needs its own labels | `ReportsPage` | 🟢 |
| TD-133 | The minimum level is per item for the whole clinic, not per site or location | A clinic with two sites may want different levels; low-stock alerts compare each site with the same level | `inventory_items.min_level` | 🟢 |
| TD-134 | The stock movements list shows the latest 1 000 movements of a period | Busy periods need a shorter range or a filter | `list_stock_movements` | 🟢 |
| TD-135 | Transfers only between locations of the same site | Moving stock to another site means a stock out and a stock in | `transfer_stock` | 🟢 |
| TD-136 | A batch found during a count that was never received cannot be added by the count | It is received as stock in first | `start_stock_count` | 🟢 |
| TD-137 | Lab reagents are used once per test, on its first result: repeated samples, controls and calibration are not counted | Lab stock drifts; corrected by adjustments or counts | `private.consume_lab_reagents` | 🟡 |
| TD-138 | The count is blind on screen only: the server still sends the quantity on record while a count is open | Someone reading the network could see it | `private.stock_count_json` | 🟢 |
| TD-139 | Some shared error messages are worded for other screens (`REASON_REQUIRED` speaks of merging records, `INVALID_QUANTITY` of 1 to 100) | Stock screens check first, so the wording rarely shows | `src/lib/errors.ts` | 🟢 |
| TD-140 | Purchase orders have no approval step or spending limit | The storekeeper places any order; the owner sees them all in Commandes | `place_purchase_order` | 🟡 |
| TD-141 | A goods receipt does not create the supplier bill | The bill is entered again in Finance; the receipt number is on the movements to match them | `receive_purchase_order`, `create_supplier_bill` | 🟡 |
| TD-142 | Valuation uses each batch's average receipt cost: no transport or other landed costs, and batches received without a cost are not valued | The value can be below what was really paid | `stock_valuation` | 🟢 |
| TD-143 | Alerts show only inside the app (no SMS, e-mail or badge in the menu) | Someone must open Stock → Alertes to see them | `stock_alerts` | 🟢 |
| TD-144 | Returns to the supplier are not linked to a goods receipt or an order | A return is a stock out with the reason "returned to the supplier" | `issue_stock` | 🟢 |
| TD-145 | Reports have no charts, trends or comparison with an earlier period (Today compares with yesterday only) | Reports (09.06-09.13) give any period as tables; compare two periods by hand | `dashboard_summary`, `report_*` | 🟡 |
| TD-146 | The Today page cannot be arranged per person: each role gets a fixed layout | A person who wants other figures first cannot change them | `TodayPage`, `role.ts` | 🟢 |
| TD-147 | Today's figures do not refresh by themselves | Reload the page to update | `TodayPage` | 🟢 |
| TD-148 | With "All sites", the money tiles use the first site's date for "today" | Choose a site to read its own day | `TodayPage` | 🟢 |
| TD-149 | Balances owed can only be read as of today, not at a past date | Finance → Rapports and Rapports → Soldes dus show today's balances | `accounts_receivable`, `accounts_payable` | 🟢 |
| TD-150 | Diagnoses without an ICD-10 code are grouped by their exact wording, so spelling differences count separately | Encourage codes; the starter list fills them | `report_consultations` | 🟢 |
| TD-151 | The revenue report shows what was billed; refunds and cancelled receipts are not taken off per service | Money received, refunds and reversals are in Finance → Rapports (statement) | `report_revenue` | 🟡 |
| TD-152 | The stock report gives quantities and the value received, not the value at the start and end of the period | Stock → Valeur gives today's value | `report_inventory` | 🟢 |
| TD-153 | The wait in the consultations report runs from check-in to the doctor's call, without the time spent at triage | Read it as the total wait before the consultation | `report_consultations` | 🟢 |
| TD-154 | Only the owner can export reports (`data.export`); an accountant or admin who should export has no role for it | The owner exports and sends the file; decision D11 (accountant role) | `record_report_export` | 🟡 |
| TD-155 | "PDF" is the browser's print window: the person chooses "Save as PDF", and margins or page breaks vary a little by browser | ADR 0001; a server-made PDF can replace it if needed | `ReportsPage` | 🟢 |
| TD-156 | The audit records that a report was printed when the print window opens, even if the person then cancels it | Counts as an export attempt | `record_report_export` | 🟢 |
| TD-157 | The Today page cannot be exported; only the reports can | Use Rapports for figures to share | `TodayPage` | 🟢 |
| TD-179 | The whole-record printout (TD-171 done) leaves out billing (invoices, payments) | A patient's access request also covers billing data; today the cashier prints receipts one by one from the patient's billing page | `export_patient_record`, `RecordPrintPage` | 🟢 |
| TD-180 | The drug-family list for the allergy warning (TD-083 done) is a starter list written by the developers, not yet reviewed by a pharmacist or doctor; brands and families beyond it (e.g. anticonvulsants, iodinated contrast) are not known | A medicine of an unlisted family or brand gets no family warning; a listed cross-reaction may warn more than a clinician would | `src/features/clinical/drug-families.ts` | 🟠 (review before go-live) |
| TD-185 | A hidden setup checklist cannot be shown again, and its tasks are fixed (no "skip this one" per task) | An owner who hid it by mistake loses the guide; a clinic with no appointments still sees "working hours" open | `organizations.setup_checklist_dismissed_at`, `SETUP_TASKS` | 🟢 |
| TD-186 | Direction B (ADR 0005) is applied through the shared components and the common card, field and button styles; some one-off controls (choice chips, time slots, date picks) still have 1px borders | Small visual differences between screens | `RegisterPatientPage`, `Pickers`, `EndVisitForm`, `AppointmentsPage` | 🟢 |
| TD-189 | Today's activity feed shows arrivals, calls and lab requests only; payments and validated results are missing, and "Done" visits show only to people who see billing | The lists Today already loads carry no time for payments or validations, and closed visits leave the queue | `today-model.ts` `recentActivity`, `todaysPatients` | 🟢 |
| TD-191 | The pharmacy picks the stock item for each prescribed medicine by hand (prescriptions are free text, TD-082), does not see the patient's allergies, and prints no dispensing label | A wrong item can be chosen; the allergy check relies on the doctor's warning at signing | `DispenseForm`, `rx_dispensing_json` | 🟠 |
| TD-192 | A return on an issued bill only shows the refund due: the cashier asks for the refund by hand; and stock reports count dispensed medicine as used even when it comes back | The refund may be forgotten; "used" in Stock → Consommation and Rapports → Stock is a little high when medicine is brought back | `return_dispensed`, `stock_consumption`, `report_inventory` | 🟢 |
| TD-193 | Dispensing follows the latest signed version and matches lines by their position: if an amendment reorders or replaces medicines, what was given stays on the old position | After an amendment, a line may show "Given" for a medicine that changed | `private.rx_line_state` | 🟢 |
| TD-194 | No "prescription only" rule for counter sales (decision S4): any priced medicine can be sold without a prescription; the pharmacy keeper decides | A prescription-only medicine (e.g. an antibiotic) can be sold over the counter; a flag on items could block or warn | `create_counter_sale`, `inventory_items` | 🟡 |
| TD-195 | A counter bill is issued at once, so no discount can be given on it (discounts apply to drafts only); a refund after medicine is brought back is asked for by the cashier by hand | A buyer cannot be given a reduction; the refund due shown at the pharmacy may be forgotten | `create_counter_sale`, `return_counter_sale` | 🟢 |
| TD-196 | Counter-sale stock is not reserved between the sale and the hand-over, and a payment reversed after hand-over does not bring the stock back | Stock may be short at hand-over (nothing moves; the cashier refunds); a reversed payment leaves medicine handed over unpaid | `hand_over_counter_sale`, `decide_adjustment` | 🟢 |
| TD-197 | Medicine sold at the counter leaves the stock as "used for care", the same reason as prescriptions, and hand-over always takes the batch that expires first (no batch choice) | Stock → Consommation and Rapports → Stock do not separate sales from care | `hand_over_counter_sale`, `stock_consumption`, `report_inventory` | 🟢 |
| TD-198 | At registration the patient is saved first and the message consent in a second step: if that step fails, the patient is registered without it | The confirmation says so and the receptionist sets it on the patient file | `RegistrationForm`, `set_patient_message_consent` | 🟢 |
| TD-199 | Own WhatsApp senders are set by hand with the service key (runbook), not by Meta Embedded Signup | A clinic cannot set up its own number by itself: it writes to hello@qlinicpal.com from Settings | `set_message_sender`, `docs/runbooks/own-whatsapp-sender.md` | 🟢 |
| TD-200 | Reminders are sent by hand only (Appointments → Reminders to send); one not sent in time stays "planned" in the table and only reads as "expired" | Reception must open the tab during the day; automatic sending comes with 11.03 part 4 | `notifications`, `RemindersToSendView` | 🟡 |
| TD-201 | The main French language file is at 38.7 of its 40 kB budget. Area files now exist (`messages`, loaded with their screens), but only the patient-message texts use them | Move more screens' texts (e.g. stock, finance) to area files before adding large features | `src/lib/i18n/` | 🟡 |
| TD-202 | Some database tests (stock, expenses, reports) fail when run between 00:00 and 01:00 in Douala (23:00–00:00 UTC): they mix the UTC date and the clinic date | Run the database tests outside that hour, or fix those tests to use the clinic date | `tests/db/stock*.test.ts`, `expenses-journal`, `payables-statements`, `reports`, `lab-validation` | 🟢 |
| TD-203 | "Send on WhatsApp" marks the reminder sent when clicked: QlinicPal cannot know whether the person really pressed Send in WhatsApp | If WhatsApp was closed without sending, the person must press Undo (same day) | `RemindersToSendView`, `mark_message_sent` | 🟢 |

## Security and reliability

| ID | Item | Why it matters | Where | Priority |
|---|---|---|---|---|
| TD-011 | No limit on how many invitations an admin sends | A compromised admin account could send many emails | `invite-staff` | 🟠 |
| TD-012 | Server function accepts calls from any website (CORS `*`) | Safe because every call needs the person's token, but tighter is better | `invite-staff/index.ts` | 🟢 |
| TD-013 | Nothing checks the audit chain regularly | Tampering would only be found if someone runs `verify_audit_chain` | scheduled job | 🟠 |
| TD-014 | Old idempotency keys are never cleaned up | The table grows forever | `private.idempotency_keys` | 🟢 |
| TD-015 | Outbox events have no worker yet | Events are recorded but nothing sends them (needed once notifications/sync start) | `private.outbox_events` | 🟠 |
| TD-017 | Production project QlinicPal-Prod exists and is updated by hand with approval (`production-deploy.md`), but: no staging project; no tested way to undo a bad migration (fixes go forward as new migrations); the Vercel Production variables and QlinicPal-Prod's sign-in settings must be set before the pilot | A bad migration reaches real data with only a backup to fall back on; if Vercel Production still points at development, real patients would be entered there | deploy workflow, runbooks, Vercel settings | 🟠 |
| TD-018 | Error message matching is loose | Codes are matched by text, so `USER_NOT_FOUND` shows the "no longer exists" message | `src/lib/errors.ts` | 🟢 |
| TD-019 | Changing a password does not ask for the current one, nor sign out other devices | A stolen, unlocked phone could change the password; an old session elsewhere stays open | Supabase "Secure password change", `ResetPasswordPage` | 🟠 |
| TD-027 | Backup and recovery (feature 01.12): the restore is tested (10.10) and the runbook written, but no backup is scheduled on the live project yet | Until the plan is chosen (TD-033), only Supabase's plan defaults protect the data | Supabase plan, scheduled job, `docs/runbooks/backup-restore.md` | 🔴 |
| TD-049 | Uploaded files are not scanned and their type is taken from what the browser declares | A renamed or harmful file could be stored; it is only ever served back as a download/view to signed-in staff, with the declared type | storage, `add_patient_document` | 🟠 |
| TD-173 | No recovery codes for the second sign-in factor, and no screen to reset it: a lost phone is reset by whoever runs the Supabase project, in its dashboard (`docs/runbooks/supabase-setup.md`) | The owner cannot do sensitive work until reset; the reset is not in the clinic's audit trail | Supabase dashboard; later a reset command for `staff.manage` | 🟠 |
| TD-174 | The inactivity delay is fixed at 15 minutes for everyone, and only the browser enforces it | A clinic may want a different delay; an open session stays valid on the server until its token expires | `IdleSignOut`; Supabase session time-box (paid plan) | 🟢 |
| TD-175 | No alert when the app or the database is down, slow, or a backup fails (docs/02 §12). Errors are counted daily (TD-016 done), but an outage is only seen in the Supabase and Vercel dashboards | The clinic may notice an outage before we do | uptime check, backup-success check | 🟠 |
| TD-176 | Errors before sign-in (sign-in, password and invitation pages) are not recorded | The database accepts reports only from signed-in people, so the internet cannot fill the error log | `report_client_error` | 🟢 |
| TD-177 | The files copy is weekly, and `verify`/`restore` read a whole copy into memory | Files uploaded since the last Sunday are only in Supabase; a copy of several GB needs a computer with that much memory (streaming later) | `scripts/storage-backup.mjs`, `files-backup.yml` | 🟢 |
| TD-182 | The scheduled jobs on production use the service key (full access to that project) from the `production-jobs` environment, which has no approval step; it can only be used by workflows on `main` | Anyone who can change a workflow on `main` could read it; a narrower database role for the error count, and a read-only Storage key for the files copy, would limit that | `.github/workflows/error-check.yml`, `files-backup.yml` | 🟢 |

## Testing and code health

| ID | Item | Why it matters | Where | Priority |
|---|---|---|---|---|
| TD-020 | Browser tests use a simulated Supabase | Screens are tested, but not against real sign-in and real database rules together | `tests/e2e` | 🟠 |
| TD-021 | Server function not tested against real Supabase sign-in | Its logic is unit-tested; the Supabase calls themselves are not | `invite-staff` | 🟠 |
| TD-022 | No generated database types | Mistyped column or command names are only caught by tests, not by the editor | `src/`, `supabase gen types` | 🟢 |
| TD-025 | A replaced logo file may stay in storage if its deletion fails | Harmless (private, unused) but wastes space | `src/features/settings/api.ts` | 🟢 |
| TD-026 | The logo link expires after one hour | A page left open all day shows a broken logo until reloaded | `useLogoUrl` | 🟢 |
| TD-158 | The automated clinic day runs on the test database, not on live Supabase with real sign-in | It proves the commands, rules and figures; the pilot test script (`docs/testing/uat-scripts.md`) covers the live system and screens | `tests/db/clinic-day.test.ts` | 🟠 |
| TD-159 | Test records made on the pilot clinic cannot be removed (posted payments are permanent by design) | Test figures would mix with real ones; run the script in a separate test clinic, or on the pilot before go-live | `docs/testing/uat-scripts.md` | 🟠 |
| TD-160 | Six clinical commands (notes, amendments, lab line cancel, closing a visit) answer a stranger "not allowed" for a real record id and "not found" for a made-up one | Tells a stranger that a record exists, but only if they already hold the clinic id and a random record id; nothing is shown or changed. Check the permission before looking up the record | `sign_note`, `save_note_draft`, `start_amendment`, `cancel_amendment`, `cancel_lab_item`, `close_visit` | 🟢 |
| TD-161 | 12 of 66 clinic tables hold no records in the sweep's clinic day (merges, uploads, receipt reversals, goods receipts, supplier payments…) | Those tables are swept only by their own feature tests, not by the all-command sweep | `tests/db/access-sweep.test.ts` | 🟢 |
| TD-162 | The Supabase client includes its live-update (realtime) part, unused today, in the first download | Roughly 15 kB more on the first visit; drop it if the client allows when live updates are still not needed | `src/lib/supabase.ts`, `scripts/check-size.mjs` | 🟢 |
| TD-163 | Phone and tablet checks run in a desktop browser at phone size, with mostly empty screens | Real devices (touch, on-screen keyboard, small Android phones) and screens full of records are checked only in the UAT | `tests/e2e/mobile.spec.ts`, `docs/testing/uat-scripts.md` | 🟢 |
| TD-164 | The slow-3G test uses a simulated connection and a mock server; the busy-clinic test runs on the test database, not Supabase | Real timings on the pilot's connection and hosting are to be measured during the pilot | `tests/e2e/performance.spec.ts`, `tests/db/volume.test.ts` | 🟢 |
| TD-165 | No data entry while offline (ADR 0002): during an outage the clinic works on paper and enters it afterwards | Double entry after an outage. Revisit with a device assessment and the encrypted queue of docs/02 §8 if outages are frequent in the pilot | `docs/runbooks/downtime.md` | 🟢 |
| TD-169 | The sign-in token is kept in the browser's local storage (Supabase's default) | The security policy blocks the usual ways to steal it; a shared computer is covered by sign-out after 15 minutes without activity (01.05) | `src/lib/supabase.ts` | 🟢 |
| TD-187 | QlinicPal-Dev has no custom SMTP, and Supabase allows template changes only with custom SMTP: **Apply database migrations** skips the template step there with a notice | Development sign-in emails use Supabase's default English text, so the bilingual templates are first seen on production | `scripts/email-templates.mjs`, `deploy-database.yml`; custom SMTP on QlinicPal-Dev | 🟢 |

## Waiting on decisions or outside work (not code)

| ID | Item | Why it matters | Who | Priority |
|---|---|---|---|---|
| TD-030 | Runbook steps 2–3: Supabase sign-in addresses and Vercel settings, then test live: sign-up, invitation, password reset (also for an invited person who never chose a password) | Sign-up, invitations and password reset have only been tested on development | Product owner | 🔴 |
| TD-031 | Ask Kintsugi about decisions D3 and D11 | Some screens follow a default until Kintsugi answers (docs/01 decisions) | Product owner | 🔴 |
| TD-032 | Legal advice on D6 (data protection) and where data may be hosted | Patient data must not be hosted or processed against Cameroon law | Product owner + counsel | 🔴 |
| TD-033 | Decide the backup plan and its cost (for TD-027): Supabase paid daily backups, point-in-time restore, an extra encrypted copy outside Supabase (the files copy is built and waits for a store: `docs/runbooks/backup-restore.md` §2b), how long copies are kept, who can restore, and how often restores are tested | Backups on the live project cannot be switched on until the plan is chosen | Product owner + Claude, to discuss | 🔴 |
| TD-170 | Patient information notice and the record of processing (one-page register) not written | Law 2024/017: patients must be told who holds their data, why, how long and their rights (`docs/compliance/cameroon-review.md`) | Product owner + counsel | 🔴 |
| TD-172 | Data-processing terms with Supabase and Vercel not reviewed and accepted for the clinic | They process patient data on the clinic's behalf | Product owner + counsel | 🔴 |
| TD-178 | The weekly files backup is built but not switched on: no store chosen, no key pair made, no GitHub settings added | Until then uploaded patient files and logos exist only in Supabase. Steps: choose an S3-compatible store and its location (with counsel, TD-032), make the key pair and keep the private key on two USB keys, add the settings, run the workflow once and `verify` the copy (`docs/runbooks/backup-restore.md` §2b) | Product owner | 🔴 |
| TD-184 | The authenticator app is optional by default (ADR 0004): unless the clinic requires it, an owner's or administrator's password alone opens staff, money approvals and exports | A stolen or shared password gives that access until it is changed; decide per clinic before go-live (Settings → Sign-in security) | Clinic owner (Settings → Sign-in security) | 🟠 (owner decision) |
