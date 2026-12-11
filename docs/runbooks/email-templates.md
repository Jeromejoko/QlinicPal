# Sign-in emails: templates and sender (TD-007, TD-010)

For whoever runs QlinicPal. The emails Supabase sends for sign-in are written in English, then French below a divider,
with a subject in both languages. The source is in `supabase/templates/` (one file per email, and `subjects.json`).
Every run of **Apply database migrations** puts them into the project it updates (TD-183): a change goes through a pull
request, and reaches development after the merge and production at its next approved run. **Do not edit them in the
Supabase dashboard**: the next run puts the reviewed version back.

## Sender
Production (QlinicPal-Prod) sends through **Resend** from `noreply@qlinicpal.com`:
**Authentication → Emails → SMTP Settings** (custom SMTP on). The domain `qlinicpal.com` must stay verified in Resend
(its SPF and DKIM records in the domain's DNS), or emails land in spam or are refused.

With custom SMTP, Supabase still limits how many sign-in emails it sends per hour: **Authentication → Rate Limits →
Rate limit for sending emails**. Raise it if a clinic invites its whole team at once (for example to 100 per hour).

## The templates
The workflow step **Update sign-in email templates** (`scripts/email-templates.mjs push`) sets these through the
Supabase Management API, and names the ones it changed. To compare a project with the files without changing anything:
```bash
SUPABASE_ACCESS_TOKEN=… SUPABASE_PROJECT_REF=… node scripts/email-templates.mjs check
```
**Projects without custom SMTP** (today QlinicPal-Dev): Supabase refuses template changes there, so the step skips the
update and shows the notice *Sign-in email templates skipped* on the run's summary instead of failing. That project's
emails keep Supabase's default English text (TD-187). Turning custom SMTP on for it makes the next run update them.

If the step ever fails, the emails can still be pasted by hand: **Authentication → Emails → Templates**, the subject in
**Subject heading**, the whole file in **Message body**, **Save changes**.

| Supabase template | File | Subject |
|---|---|---|
| **Invite user** | `invite.html` | Invitation to QlinicPal / Invitation à QlinicPal |
| **Reset password** | `recovery.html` | Reset your QlinicPal password / Réinitialisez votre mot de passe QlinicPal |
| **Confirm sign up** | `confirmation.html` | Confirm your QlinicPal account / Confirmez votre compte QlinicPal |
| **Change email address** | `email_change.html` | Confirm your new email address / Confirmez votre nouvelle adresse e-mail |
| **Magic link** | `magic_link.html` | Your QlinicPal sign-in link / Votre lien de connexion QlinicPal |
| **Reauthentication** | `reauthentication.html` | Your QlinicPal confirmation code / Votre code de confirmation QlinicPal |


## How the links work
- Every link is Supabase's own `{{ .ConfirmationURL }}`. It checks the link, then opens the app at the address the app
  asked for: `/welcome` for an invitation (the person chooses a password), `/reset-password` for a reset, the home page
  after confirming a sign-up. These addresses must be in **Authentication → URL Configuration → Redirect URLs**.
- **Reauthentication** sends a 6-digit code (`{{ .Token }}`) instead of a link. The app does not ask for it yet
  (TD-019); the template is ready for when it does.
- **Magic link** and **Change email address** are not offered in the app today; Supabase can still send them (for
  example an email change made by an administrator in the dashboard), so they are worded too.
- The invitation greets the person by name (`{{ .Data.full_name }}`) and names the clinic (`{{ .Data.clinic_name }}`),
  both set by the `invite-staff` server function as plain text (no markup or web addresses). Without them it says
  "Hello," and "your clinic". Other emails stay the same for every clinic: a person can belong to several.
- No image, no tracking, and no link other than Supabase's: images are often blocked, and extra links look like phishing.

## Check after a change
1. Invite a test person (synthetic name, your own second email address) from **Staff**: the email arrives from
   `noreply@qlinicpal.com`, names the clinic, has both languages, and the button opens the app's welcome page.
2. **Forgot password** on the sign-in page: the email arrives, and the button opens the new-password form.
3. If an email does not arrive: Resend → **Emails** shows whether it was sent, bounced or blocked; Supabase →
   **Logs → Auth** shows the attempt.

Some company mail filters open links to check them, which can use up a one-time link before the person clicks. If
someone says the link "has expired" straight away, send a new one and ask them to open it on their phone.
