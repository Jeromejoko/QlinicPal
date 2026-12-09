# TD-183 — The invitation names the clinic; email templates set by the deployment

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Closes TD-183.

| Field | Content |
|---|---|
| Feature ID | TD-183 (01.07 staff invitations; operations) |
| Actor(s) | Invited staff member; product owner (deployments) |
| User story | As a person invited to a clinic, I want the email to say which clinic invited me, so that I trust it and know where I am going. As the product owner, I want the emails Supabase sends to always be the reviewed ones, without pasting them by hand |
| Dependencies | 01.07, TD-007 (templates), TD-017 (deploy workflow) |

## Scope
In scope:
- `invite-staff` reads the clinic's name as the inviting person (row security applies) and puts it, with the invited
  person's name, in the new account's metadata: `full_name`, `clinic_name`. The invitation email shows
  "invited to join the team of **<clinic>**" / "invité(e) à rejoindre l'équipe de **<clinic>**"; without a name it
  keeps "your clinic" / "votre clinique".
- Both names are made plain text first: no markup or template characters (`< > " \` { } \`), no control characters, no
  web addresses, at most 100 characters. Apostrophes and "&" stay.
- `scripts/email-templates.mjs push` sets the six subjects and bodies through the Supabase Management API
  (`PATCH /v1/projects/{ref}/config/auth`, fields `mailer_subjects_<key>` and `mailer_templates_<key>_content`), only
  when one differs. The **Apply database migrations** workflow runs it after the server functions, for development
  and, with approval, production. `check` only compares.

Out of scope: naming the clinic in the other emails (a person can belong to several clinics; those emails are about
the account, not a clinic); a clinic logo in emails.

## Business rules
1. The clinic name is read only after `can_invite_staff` allowed the invitation; if it cannot be read, the email
   falls back to "your clinic". It never blocks the invitation.
2. People already holding an account are added without an email, as before.
3. The templates in `supabase/templates/` are the reference; edits made in the dashboard are replaced at the next run.
4. The script prints template names only, never content or the token.

## Permissions
No change. The clinic's name is read with the inviting person's own access.

## Data changes
None in the database. New key `clinic_name` in the invited account's user metadata.

## UI states
Email only (English, then French).

## Acceptance criteria
- Given a clinic "Clinique Test d'Akwa", when a new person is invited, then the account metadata holds that name and
  the invitation names it (`tests/unit/invite-staff.test.ts`).
- Given a name with markup or a web address, then the email gets plain text only.
- Given a project whose invite subject differs, `check` lists `invite` and changes nothing; `push` sends the twelve
  fields once; on a matching project `push` sends nothing (`tests/unit/email-templates.test.ts`).
