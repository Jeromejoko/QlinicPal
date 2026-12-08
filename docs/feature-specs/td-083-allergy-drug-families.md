# TD-083 — Allergy warning by drug family

Follows the feature delivery contract in docs/01-Product-Features-and-Epics.md. Closes TD-083. Also closes TD-043,
which was already done by 04 (billing): see "TD-043" below.

| Field | Content |
|---|---|
| Feature ID | TD-083 (05.09 prescriptions) |
| Actor(s) | Doctor (prescriber) |
| User story | As a doctor, when I prescribe a medicine of the same family as one of the patient's allergies, I want to be warned, so that an allergy to "Pénicilline" also warns me for "Amoxicilline" |
| Dependencies | 05.07-05.09 (prescriptions and the allergy warning), 05.03 (allergies) |

## Scope
In scope:
- A starter list of drug families in the browser (`src/features/clinical/drug-families.ts`): penicillins,
  cephalosporins, carbapenems, sulfonamides, NSAIDs, quinolones, macrolides, tetracyclines, aminoglycosides, opioids.
  Each has the words that name the family ("pénicillines", "bêta-lactamines", "sulfamides", "AINS", "NSAID") and its
  common medicines (generic names, and brands common in Cameroon such as Augmentin, Bactrim, Fansidar, Voltarène).
- The existing warning (`allergyMatches`) also shows an allergy when the medicine is of the same family, or of a
  family with known cross-reactions (penicillins, cephalosporins and carbapenems warn for one another).

Out of scope:
- Coded allergies and medicines (TD-072). The list does not replace a drug database.
- A server-side check: the warning stays a help shown while prescribing, and the signed note keeps the existing
  "I checked the allergies" confirmation.

## Workflow
Unchanged: the doctor types a medicine; if it matches an allergy, the line is shown in red with "Allergy on record: …";
signing asks to tick "I checked".

## Business rules
1. Words are compared without accents or case. A family's stem matches the start of a word ("amoxicillin" matches
   "amoxicilline"); very short words ("AINS", "sulfa") must be the whole word.
2. A salt is not a family: "Sulfate ferreux" and "Morphine sulfate" are not sulfonamides.
3. The allergy points to a family by the family's name or by one of its medicines (an allergy to "Ibuprofène" warns
   for "Diclofénac").
4. Name matching (same name, shared word of 4+ letters) stays as before.
5. A help, not a block, as before. The list must be reviewed by a pharmacist or doctor before go-live (TD-180).

## Permissions
No change: the warning is shown to whoever can prescribe.

## Data changes
None. No migration.

## UI states
No new strings: the existing warning "Allergy on record: {labels}" / "Allergie connue : {labels}" is reused.

## Acceptance criteria
- Given an allergy "Pénicilline", when the doctor adds "Amoxicilline 500 mg", then the line shows
  "Allergie connue : Pénicilline" and signing asks to confirm (unit and browser tests).
- Given an allergy "AINS", when the doctor adds "Ibuprofène 400 mg", then the warning shows.
- Given an allergy "Pénicilline", when the doctor adds "Paracétamol" or "Azithromycine", then no warning.
- "Sulfate ferreux" never warns for a sulfonamide allergy.

## TD-043 (payment before the doctor)
Already enforced on the server since 04.03: `private.payment_required` holds a visit waiting for the doctor when the
clinic takes payment before the doctor, billing is in use and the visit is not paid; calling it raises
`PAYMENT_REQUIRED`. Urgent patients are never held. Tested in `tests/db/invoices-payments.test.ts` ("a doctor cannot
call a normal patient who has not paid" and "urgent patients are never held"). The row is removed from `docs/tech-debt.md`.
