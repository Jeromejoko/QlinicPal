# Backlog 14 Dec 2026, task 17: messaging provider layer + Twilio (SMS and WhatsApp)

## Goal
One way for every part of QlinicPal to send SMS and WhatsApp messages, through a provider that can change later
(e.g. a local SMS route paid by mobile money). First provider: Twilio. Each clinic sets its sender name, WhatsApp
number and monthly budget. Every message is logged: patient, channel, template, status, cost.

## Decisions (approved by the product owner)
- Twilio, with the provider switchable (`MESSAGING_PROVIDER`).
- Built and tested with **fake sends**; the owner adds the Twilio keys (runbook `docs/runbooks/messaging-twilio.md`).
- Database changes approved (⚠️ migration below).

## Design
- **Provider interface** (`supabase/functions/_shared/messaging/provider.ts`): `sendSms`, `sendWhatsApp`, `parseStatus`
  (delivery report webhook). Implementations: `twilio.ts` (REST API, WhatsApp templates, signature check) and
  `fake.ts` (sends nothing; numbers ending 0000 fail). `providerFromEnv` picks one; default fake.
- **Server functions:** `send-test-message` (as the signed-in person: the database checks permission and budget and
  logs the message before anything is sent) and `message-status` (Twilio's delivery reports; signature checked).
- **Per-clinic settings** (`messaging_settings`): SMS sender name (3–11 letters/digits; needs ~3 weeks of
  registration with MTN/Orange, handled outside the code), WhatsApp number, monthly budget in FCFA (empty: no limit).
- **Prices** (`private.message_prices`, set by QlinicPal with the service key): estimated cost per SMS and per
  WhatsApp message, counted against the budget. Over budget: the message is logged as failed (`BUDGET_EXCEEDED`)
  and not sent. A failed send costs nothing.
- **Message log** (`message_log`): clinic, site, patient, reminder, channel, template, number with its middle hidden,
  provider, provider id, status (queued → sent → delivered → read; failed, undelivered), error code, cost, who sent it.
  Never the text or the full number. Never deleted. Delivery reports never move a status backwards; a report for a
  reminder also updates the reminder (`notifications`).

## Server (⚠️ migration `20270203000001_messaging_provider.sql`)
- Tables `messaging_settings`, `message_log` (RLS on, no direct access), `private.message_prices`.
- `get_messaging`, `save_messaging_settings` (audited `clinic.messaging_settings`), `list_message_log` (names only for
  people with `patient.read`), `begin_test_message` (audited `message.test`): `clinic.settings.manage`.
- Service key only: `finish_message`, `record_message_status`, `set_message_price`. Internal: `private.begin_message`
  (used by task 18 for reminders).

## Screens
- **Settings → Messages** (owner, clinic admin): this month's spending, budget left, prices; the sending form; "Send a
  test message" (WhatsApp or SMS); the message log with date range and channel filters and totals.

## Not done (tech debt)
- Costs are estimates; the provider's real price per message is not read back (TD-212).
- The clinic's own WhatsApp number must be connected in Twilio by QlinicPal first; the old Meta-based own-sender
  setting (11.03 part 1) stays for display only (TD-212).

## Tests
- DB `tests/db/messaging-provider.test.ts`: settings rights and validation, test message, provider answer, delivery
  reports (never backwards), budget, failed sends cost nothing, names only with `patient.read`.
- Unit `tests/unit/messaging-provider.test.ts`: provider choice, Twilio request fields, error codes, signature check,
  both server functions.
- Browser `tests/e2e/messaging-settings.spec.ts`: settings, test message and log, budget stop, no tab without rights.
