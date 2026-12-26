# TD-201 — Error texts out of the first visit

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md.

| Field | Content |
|---|---|
| Feature ID | TD-201 (tech debt from 10.07) |
| Actor(s) | Everyone: the first visit on a slow connection |
| User story | As a clinic on a slow connection, I want the sign-in screen to load fast, so that the team can start work |
| Dependencies | 10.07 (size budget), TD-299 |

## Scope
In scope: the 187 texts of the database's error codes (`error.*`), the largest group left in the main language
files, move to a new `errors` area that downloads in the background as soon as the language is ready.

Out of scope: the error texts already in a screen's area (billing, queue, imports, dhis2) stay there.

## Business rules
1. The first visit no longer includes the error texts. Right after the language arrives, the app downloads them in
   the person's language (and again after a change of language). If the connection is lost, it tries again when it
   is back.
2. An error shown before they arrive reads as the generic message ("Une erreur est survenue. Veuillez réessayer."),
   then, once they arrive, the screen shows the code's own text. Nothing is blocked: only the wording waits.
3. `errorMessageKey` returns `error.<CODE>` for every known code, without checking that its text is loaded; a unit
   test checks that every known code has a text in some file. A code whose screen area is not loaded also reads as
   the generic message (as before).

## Permissions
None changed.

## Data changes
None.

## UI states
As rule 2. No new strings.

## Acceptance criteria
- `npm run size`: first visit 202.0 kB of 210 (was 207.1); French 28.8 kB of 40.
- With the error texts held back, a refusal (`LAST_OWNER`) shows the generic message, then its own text once they
  arrive (`tests/e2e/onboarding-and-staff.spec.ts`).
- Every known code has a text, and the main files have no `error.*` key (`tests/unit/errors.test.ts`).
