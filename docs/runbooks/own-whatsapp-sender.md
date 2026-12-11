# A clinic's own WhatsApp sender (premium, 11.03)

For QlinicPal staff. By default every clinic's patient messages come from the QlinicPal WhatsApp number and start with
"QlinicPal for <clinic>". With the premium option, a clinic's messages come from its own WhatsApp number and name.
Until the Meta Embedded Signup flow is built (TD-199), the setting is made by hand, as below.
Spec: `docs/feature-specs/11.03-patient-message-consent.md`.

## What is stored
- `private.message_senders`, one row per clinic with its own sender: Meta's **phone number ID**, the **WhatsApp
  Business account ID**, the **display name** approved by Meta, a **status** (`pending`, `active`, `suspended`), and,
  if the clinic has its own access key, the **id of a Supabase Vault secret** that holds it. Never the key itself.
- No row (or kind `platform`): the clinic uses the QlinicPal number.
- Only an `active` row is used. `pending` and `suspended` fall back to the QlinicPal number, so messages never stop.
- Nobody signed in to the app can read or change this table, whatever their role. Clinic staff see only the name.

## 1. Before you start
- The clinic's number is registered in Meta (WhatsApp Manager), its display name is approved, and the message
  templates (own-brand version, names ending `_own_v1`) are approved in the clinic's WhatsApp Business account.
- You have the clinic's id: Supabase → Table editor → `organizations` → the clinic's row → `id`.
- Never paste a key, the clinic's id with its name, or a phone number into chat, an issue or a pull request.

## 2. Store the clinic's key (only if it has its own)
In Supabase → SQL editor (production project):
```sql
select vault.create_secret('<the access key>', 'whatsapp-key-<clinic slug>', 'WhatsApp access key, own sender');
```
Note the id it returns. Clear the editor afterwards. If the clinic's number is shared with QlinicPal's business
(Tech Provider), there is no separate key: leave the id empty (`null`).

## 3. Record the sender, first as "pending"
```sql
select public.set_message_sender('<clinic id>', 'own', '<phone number id>', '<WhatsApp account id>',
  '<display name>', 'pending', '<vault secret id or null>');
```
The clinic's Settings now show "Your own number … is being set up". Messages still use the QlinicPal number.

## 4. Switch it on
After a test message to a staff phone (part 4 of 11.03), run the same command with `'active'`. From then on, new consent
texts at registration name the clinic only, and messages go out from the clinic's number.

## 5. Pause, or go back to the QlinicPal number
- Pause (for example the clinic's number is blocked at Meta): the same command with `'suspended'`. Messages use the
  QlinicPal number meanwhile.
- Back to the QlinicPal number for good: `select public.set_message_sender('<clinic id>', 'platform', null, null, null, 'active', null);`
  Then delete the Vault secret: `delete from vault.secrets where id = '<vault secret id>';`

Every change is written to the clinic's audit log (`clinic.message_sender`: kind, status and display name only).
