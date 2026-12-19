# FHIR R4 JSON schema (tests only)

`fhir.r4.schema.json.gz` is the HL7 FHIR R4 (4.0.1) JSON schema, used by `validate.ts` to check what the mapper in
`supabase/functions/_shared/fhir/` produces (11.13, `docs/fhir-mapping.md`). It is never shipped to the browser.

Where it comes from:
- Taken from `@medplum/definitions` 5.3.1 (`dist/fhir/r4/fhir.schema.json`, sha256
  `a24620120a2bed8d63bee5a565891ddcd227e5d2a9e1b010c358297ec095c0d4`). That file is HL7's published R4 schema
  (`id: http://hl7.org/fhir/json-schema/4.0`) to which Medplum added its own resource types (Project, Bot, User, ...).
- We removed those 57 additions and their parts, leaving exactly the 146 R4 resource types. Nothing else was changed.
  Result (uncompressed) sha256 `9820a44713f7eca8f2e7628cd65d9832af8ec868be402ec6e0bf468ca8a92b18`.
- The FHIR specification is published by HL7 under CC0 ("No Rights Reserved").

To replace it with HL7's own download (`https://hl7.org/fhir/R4/fhir.schema.json.zip`), unzip it, gzip
`fhir.schema.json` to this name and run `npm test`; the tests do not depend on anything Medplum-specific (TD-251).
