# Runbook: SMS and WhatsApp through Twilio (backlog task 17)

QlinicPal sends patient messages through a **provider**. The first one is **Twilio** (one account for SMS and
WhatsApp). Until the Twilio keys are added, every message is a **fake send**: it is logged as sent, nothing leaves.

The keys are secrets: they go **only** in Supabase (step 3), never in the code, the repository, a chat or an email.

## 1. Create the Twilio account (once)
1. Sign up at twilio.com with the company email. Upgrade from trial (a trial only sends to verified numbers).
2. In the Console home, note the **Account SID** (starts with `AC`) and the **Auth Token** (click "show").
   Keep them in the password manager.

## 2. Senders
- **SMS:** in Cameroon the networks (MTN, Orange) require a registered **sender name** (alphanumeric sender ID).
  In Twilio: Messaging → Regulatory compliance / Sender ID registration, country Cameroon. It takes about **3 weeks**.
  Until it is approved, use a Twilio phone number as the SMS sender.
- **WhatsApp:** Messaging → Senders → WhatsApp senders → register QlinicPal's WhatsApp Business number.
  Messages that start a conversation need **approved templates** (Content Template Builder). Reminders use them from
  task 18 on; a test message is plain text and only arrives if the number wrote to the sender in the last 24 hours.

## 3. Put the keys in Supabase (development first, then production)
Supabase dashboard → the project → **Edge Functions → Secrets** → add:

| Name | Value |
|---|---|
| `MESSAGING_PROVIDER` | `twilio` (or `fake` to stop real sends) |
| `TWILIO_ACCOUNT_SID` | the Account SID |
| `TWILIO_AUTH_TOKEN` | the Auth Token |
| `TWILIO_SMS_FROM` | QlinicPal's SMS sender (registered name, or a Twilio number like `+1…`) |
| `TWILIO_WHATSAPP_FROM` | QlinicPal's WhatsApp number, e.g. `+237…` (no `whatsapp:` prefix) |

Optional: `MESSAGE_STATUS_URL` if the delivery-report address is not `https://<project>.supabase.co/functions/v1/message-status`.

Without `MESSAGING_PROVIDER=twilio`, nothing is sent (fake sends). With it but a key missing, "Send a test message"
says sending is not set up.

## 4. Delivery reports
Nothing to set in Twilio: each message asks Twilio to report to `…/functions/v1/message-status`. That function checks
Twilio's signature with the Auth Token and refuses anything else. If you change the Auth Token, update the secret the
same day, or reports are refused.

## 5. Check it works
1. Sign in as the clinic owner → **Settings → Messages**.
2. **Send a test message** to your own phone, by SMS and by WhatsApp.
3. The **Message log** shows it: Sent, then Delivered (and Read for WhatsApp) within a minute.
   "Failed" shows Twilio's error code: look it up at twilio.com/docs/api/errors.

## 6. Prices
Each message is logged with an **estimated** cost (SMS 100 FCFA, WhatsApp 20 FCFA to start) that counts against the
clinic's monthly budget. Check Twilio's price list for Cameroon and update, with the service key:

```sql
select public.set_message_price('sms', 100);       -- FCFA per SMS
select public.set_message_price('whatsapp', 20);   -- FCFA per WhatsApp message
```

## 7. Automatic reminders (backlog task 18)
1. Each clinic turns them on in **Settings → Messages → Automatic reminders** (off by default).
2. The database calls the `send-reminders` function every 10 minutes (Supabase Cron job `send-reminders`, since
   migration `20270310000001`), once the project has its two Vault secrets (`production-deploy.md` §"Jobs run by the
   database"). A booking confirmation goes out within about 10 minutes. The workflow **Send patient reminders**
   (`.github/workflows/send-reminders.yml`) still sends once by hand, with the GitHub settings `SUPABASE_PROJECT_REF`
   and `SUPABASE_SERVICE_ROLE_KEY` in the environments `development` and `production-jobs`.
3. While `MESSAGING_PROVIDER` is not `twilio`, the function sends **nothing** and leaves every reminder on the manual
   list (Appointments → Reminders to send). On a development project only, `ALLOW_FAKE_REMINDERS=true` lets it run
   with fake sends (the reminders are then marked as sent although nothing left).
4. **WhatsApp templates:** WhatsApp only lets a business write first with an approved template. In Twilio's Content
   Template Builder, create one template per reminder and language, with the numbered values
   `{{1}}` clinic, `{{2}}` first name, `{{3}}` date, `{{4}}` time, `{{5}}` "call +237 …" (same words as
   `supabase/functions/_shared/messaging/texts.ts`). Once approved, add the secret `TWILIO_CONTENT_SIDS`, e.g.
   `{"appointment_confirmation:fr":"HX…","appointment_confirmation:en":"HX…","appointment_day_before:fr":"HX…", …}`.
   Without a template, WhatsApp usually refuses the message and the reminder goes by SMS instead.
5. **Doctors' morning summary (task 19):** the same job sends it, from 07:00 at each site, to doctors and nurses who
   switched it on in My account, on days they have appointments, once a day, by WhatsApp only (no SMS fallback: the
   same day is in the app's bell). Counts and times only, never a patient name. It needs automatic sending on
   (Settings → Messages) and counts against the monthly budget. Template key `doctor_day_summary:fr` / `:en`, values
   `{{1}}` doctor's name, `{{2}}` clinic, `{{3}}` number of appointments, `{{4}}` first time, `{{5}}` last time.

## 8. STOP replies (backlog task 20)
1. In Twilio, on the WhatsApp sender (and on any SMS number that can receive replies), set **"A message comes in"**
   to `POST https://<project-ref>.supabase.co/functions/v1/message-inbound`. If the public address differs, set the
   secret `MESSAGE_INBOUND_URL` to it: the signature check needs the exact address Twilio calls.
2. A reply that is only STOP (or ARRÊT, DÉSABONNER, UNSUBSCRIBE…) turns **News and campaigns** off for every patient
   with that number in the clinics that send from that number, and also turns **appointment reminders** off (the
   reminder consent text read to patients says replying STOP stops messages). The reception can record a new answer
   on the patient file. Other replies are ignored and never stored: tell patients to call the clinic.
3. SMS sent with a sender **name** (e.g. ESPOIR) cannot receive replies; only WhatsApp and SMS number replies arrive.
   Twilio's own opt-out for SMS numbers also blocks further SMS to that number and still forwards the STOP here.
4. With fake sends (`MESSAGING_PROVIDER` not `twilio`), replies are refused: nothing unsigned can change a consent.

## 9. News messages (backlog task 22)
1. The owner or clinic admin sends them from **Patients → Segments**, after seeing the number of recipients and the
   estimated cost. Only patients who agreed to News receive them; the consent is checked again just before each message.
2. They go out with the same job as the reminders (Supabase Cron `send-reminders`, every 10 minutes), 50 per run per kind.
   They do not need automatic reminders switched on. With fake sends (no Twilio keys yet) they stay "waiting".
3. WhatsApp: WhatsApp needs an approved **marketing** template. Create one per language with `{{1}}` clinic and
   `{{2}}` the clinic's text, ending with "Répondez STOP pour vous désabonner." / "Reply STOP to unsubscribe.", and add
   it to `TWILIO_CONTENT_SIDS` as `news:fr` / `news:en`. Without it, WhatsApp usually refuses the message. Patients
   without WhatsApp get an SMS, which always carries the clinic's name and the STOP line.
4. A send is refused when its estimated cost is more than what is left of the month's budget (Settings → Messages).

## Switching provider later
The code talks to `supabase/functions/_shared/messaging/provider.ts`. A local SMS route (e.g. Camoo, paid by mobile
money) is a new file next to `twilio.ts` with the same three functions (`sendSms`, `sendWhatsApp`, `parseStatus`), a
new value for `MESSAGING_PROVIDER`, and that value added to the database checks (`message_log.provider`).
