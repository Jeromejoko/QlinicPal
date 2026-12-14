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

## Switching provider later
The code talks to `supabase/functions/_shared/messaging/provider.ts`. A local SMS route (e.g. Camoo, paid by mobile
money) is a new file next to `twilio.ts` with the same three functions (`sendSms`, `sendWhatsApp`, `parseStatus`), a
new value for `MESSAGING_PROVIDER`, and that value added to the database checks (`message_log.provider`).
