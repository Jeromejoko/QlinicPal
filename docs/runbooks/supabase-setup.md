# Connecting Supabase, GitHub and Vercel (development)

This is the development project: synthetic data only, never real patients.
Production has its own Supabase project (QlinicPal-Prod) with separate credentials: see `production-deploy.md`.

## How it fits together
- **GitHub** holds the code. When a change is merged into `main` and the checks pass, the workflow
  `.github/workflows/deploy-database.yml` applies any new database migrations to the development project.
  Production is updated only by hand, with approval (`production-deploy.md`).
- **Supabase** holds the database and sign-in accounts.
- **Vercel** shows the app. It needs the Supabase web address and the *public* key.

No password or secret key is ever written in the code or pasted into a chat.

## 1. GitHub: let the workflow reach Supabase
In GitHub: **QlinicPal → Settings → Environments → New environment** named `development`.
Inside it, add:

| Kind | Name | Where to find the value |
|---|---|---|
| Secret | `SUPABASE_ACCESS_TOKEN` | supabase.com → your avatar → **Account preferences → Access tokens → Generate new token** |
| Secret | `SUPABASE_DB_PASSWORD` | The database password chosen when the project was created. If lost: **Project Settings → Database → Reset database password** |
| Variable | `SUPABASE_PROJECT_REF` | The project's ID: the part after `/project/` in the Supabase dashboard address (about 20 letters) |

Then run it once: **Actions → Apply database migrations → Run workflow** (project: `development`). It should finish green and
list the migrations as applied, then deploy the server functions (`invite-staff`).

## 2. Supabase: sign-in settings
**Authentication → URL Configuration**
- **Site URL:** your Vercel production address, e.g. `https://qlinicpal.vercel.app`
- **Redirect URLs:** add `https://*.vercel.app/**` (preview links) and `http://localhost:5173/**` (local)

**Authentication → Sign In / Providers → Email**: leave email sign-in on, with **Confirm email** on.

**Second sign-in factor** (feature 01.05): in **Authentication → Multi-Factor**, make sure **TOTP (App
Authenticator)** is enabled (it is on by default). The app is optional (ADR 0004): each person can turn it on in **My
account**, and the owner can require it for sensitive roles in **Settings → Sign-in security**.

**Lost phone** (TD-173): in **Authentication → Users**, open the person, find their authenticator factor and delete it.
At their next sign-in they set up the app again. Check the person's identity first (in person or by a call back to the
number the clinic holds), and note who asked and when in the feedback log.

**Optional, paid plans:** **Authentication → Sessions** can also end sessions on the server after a period without
activity. The app already signs people out after 15 minutes (TD-174).

**Emails** (invitations, password resets, confirmations): production sends them through Resend from
`noreply@qlinicpal.com` (custom SMTP, TD-010). The wording, in English then French, is in `supabase/templates/`: paste
it as described in `email-templates.md` (TD-007). Development can keep Supabase's built-in sender (a few emails per
hour, for testing), but should get the same templates.

## 3. Vercel: point the app at Supabase
In Vercel: **QlinicPal project → Settings → Environment Variables**, for Production and Preview:

| Name | Value (Supabase → **Project Settings → API keys** / **Data API**) |
|---|---|
| `VITE_SUPABASE_URL` | Project URL, e.g. `https://abcd1234.supabase.co` |
| `VITE_SUPABASE_ANON_KEY` | The **publishable** key (`sb_publishable_…`) or the legacy **anon public** key |

Never use the **secret** / **service_role** key here: it bypasses all security rules.
Redeploy after adding variables (Deployments → ⋯ → Redeploy).

## 4. Check
- Supabase → **Table Editor** shows `organizations`, `facilities`, `memberships`, `roles` (8 rows),
  `permissions` (53 rows).
- Supabase → **Database → Policies**: every table shows RLS enabled.
- Supabase → **Edge Functions** lists `invite-staff`.
- Supabase → **Storage** shows a private bucket `clinic-files` (clinic logos; later patient documents).
