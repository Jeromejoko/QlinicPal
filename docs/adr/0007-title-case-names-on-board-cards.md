# 0007 — Title Case names on the queue board's cards

- **Status:** accepted (requested in the queue fixes task, 18 December 2026)
- **Context:** across the app a patient's name is written with the family name in capitals first ("NGO TESTA
  Hélène", `patientName` in src/features/patients/format.ts), as on Cameroonian documents. On the redesigned queue board
  (docs/feature-specs/03.08-queue-fixes.md) every card has a fixed height and a single line for the name. Capitals take
  more room and read as shouting at a glance; the product owner asked for "John Peter", not "JOHN Peter", on the cards.
- **Decision:**
  - The board cards (Checked in, Waiting, With doctor, After consultation, Done) write the name in Title Case, in the
    same order (family name, then given names): `titleCaseName`. Each word gets one capital; hyphens and apostrophes
    start a new capital ("Ngo-Testa").
  - Everywhere else (patient record, receipts, lab reports, prescriptions, lists) keeps the capitals convention.
  - An unknown age is left out of the card's second line instead of showing "—" (`knownAge`).
- **Consequences:**
  - A patient's name looks different on the board and on their record. The patient number and the ticket remain the
    identifiers staff call out, so this does not change who is who.
  - Particles ("de", "d'") get a capital too ("D'Almeida"); acceptable for a short label.
