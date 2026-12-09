# Sign-in emails: templates and sender (TD-007, TD-010)

For whoever runs QlinicPal. The emails Supabase sends for sign-in are written in English, then French below a divider,
with a subject in both languages. The source is in `supabase/templates/` (one file per email, and `subjects.json`);
a change goes through a pull request first, then is pasted into Supabase.

## Sender
Production (QlinicPal-Prod) sends through **Resend** from `noreply@qlinicpal.com`:
**Authentication → Emails → SMTP Settings** (custom SMTP on). The domain `qlinicpal.com` must stay verified in Resend
(its SPF and DKIM records in the domain's DNS), or emails land in spam or are refused.

With custom SMTP, Supabase still limits how many sign-in emails it sends per hour: **Authentication → Rate Limits →
Rate limit for sending emails**. Raise it if a clinic invites its whole team at once (for example to 100 per hour).

## The templates
In Supabase: **Authentication → Emails → Templates**. For each one below: open it, put the subject in **Subject
heading**, open the file on GitHub (**Raw**), copy everything, paste it into **Message body** (replacing what is there),
then **Save changes**.

| Supabase template | File | Subject |
|---|---|---|
| **Invite user** | `invite.html` | Invitation to QlinicPal / Invitation à QlinicPal |
| **Reset password** | `recovery.html` | Reset your QlinicPal password / Réinitialisez votre mot de passe QlinicPal |
| **Confirm sign up** | `confirmation.html` | Confirm your QlinicPal account / Confirmez votre compte QlinicPal |
| **Change email address** | `email_change.html` | Confirm your new email address / Confirmez votre nouvelle adresse e-mail |
| **Magic link** | `magic_link.html` | Your QlinicPal sign-in link / Votre lien de connexion QlinicPal |
| **Reauthentication** | `reauthentication.html` | Your QlinicPal confirmation code / Votre code de confirmation QlinicPal |

Do it in QlinicPal-Prod, and in the development project too so tests look the same.

## How the links work
- Every link is Supabase's own `{{ .ConfirmationURL }}`. It checks the link, then opens the app at the address the app
  asked for: `/welcome` for an invitation (the person chooses a password), `/reset-password` for a reset, the home page
  after confirming a sign-up. These addresses must be in **Authentication → URL Configuration → Redirect URLs**.
- **Reauthentication** sends a 6-digit code (`{{ .Token }}`) instead of a link. The app does not ask for it yet
  (TD-019); the template is ready for when it does.
- **Magic link** and **Change email address** are not offered in the app today; Supabase can still send them (for
  example an email change made by an administrator in the dashboard), so they are worded too.
- The invitation greets the person by name when the clinic gave one (`{{ .Data.full_name }}`), otherwise "Hello,".
- No image, no tracking, and no link other than Supabase's: images are often blocked, and extra links look like phishing.

## Check after pasting
1. Invite a test person (synthetic name, your own second email address) from **Staff**: the email arrives from
   `noreply@qlinicpal.com`, with both languages, and the button opens the app's welcome page.
2. **Forgot password** on the sign-in page: the email arrives, and the button opens the new-password form.
3. If an email does not arrive: Resend → **Emails** shows whether it was sent, bounced or blocked; Supabase →
   **Logs → Auth** shows the attempt.

Some company mail filters open links to check them, which can use up a one-time link before the person clicks. If
someone says the link "has expired" straight away, send a new one and ask them to open it on their phone.
