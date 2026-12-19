# QlinicPal ↔ HL7 FHIR R4 mapping (11.13)

Version FHIR **R4 (4.0.1)**. Spec: `docs/feature-specs/11.13-fhir-alignment.md`. Code:
`supabase/functions/_shared/fhir/` (`to-fhir.ts` builds resources, `from-fhir.ts` reads them back, `codes.ts` holds
every system and code below). The database builds the mapper's input (`private.fhir_record_source`,
`private.fhir_patient_json`, `private.fhir_encounter_json` in `supabase/migrations/20270301000001_fhir_alignment.sql`).

**Proof that nothing is lost:** `tests/unit/fhir-mapping.test.ts` (synthetic record), `tests/db/fhir.test.ts` (a clinic
day and every demo patient) map to FHIR, validate against the official R4 JSON schema, map back and compare field by field.

## 1. Schema changes (listed first)

Only one change was needed for the mapping itself. Everything else maps from the tables as they are.

| Change | Why it was needed | What it does |
|---|---|---|
| **New table `clinical_note_items`** | Diagnoses, medicines and exam requests live inside the signed note's JSON (`clinical_note_versions.content`) and had **no identity of their own**. FHIR Condition, MedicationRequest and ServiceRequest each need a lasting `id`; without one, every export would give new ids (other systems would see duplicates), and an amended note could not say which item it replaced. | One row per item per signed version: `id`, `note_id`, `version`, `kind` (diagnosis, prescription, request), `position`, `match_key`. Filled by a trigger when a version is inserted (signing or amending); existing versions filled by the migration. An item unchanged in an amendment keeps its id (match: ICD-10 code and label; medicine, strength and form; category and exam). Append-only, RLS on, no direct access. **Signed note content is not touched.** |
| `organizations.fhir_api_enabled`, `fhir_api_enabled_at`, `fhir_api_enabled_by` | Configuration, not mapping: the spec asks for the API to be off per clinic by default. | Switched with `set_fhir_api` (owner only, audited `clinic.fhir_api`). |

Not changed, on purpose (kept as extensions instead, see §4): estimated birth dates, our visit types and outcomes, our
allergy severity, the free-text dose, the lab parameter catalogue, invoice paid and refunded amounts.

## 2. Resources

| Our data (table) | FHIR resource | `id` |
|---|---|---|
| Clinic (`organizations`) | Organization | organization UUID |
| Site (`facilities`) | Location | facility UUID |
| Staff member who acted (`memberships` + profile) | Practitioner | membership UUID |
| Patient (`patients`, `patient_identifiers`, `patient_emergency_contacts`) | Patient | patient UUID |
| Allergy (`patient_background_items`, kind allergy, active) | AllergyIntolerance | item UUID |
| Visit (`visits`) | Encounter | visit UUID |
| Vital-sign set (`vital_signs`) | Observation, one per measure; blood pressure is one panel | `<set uuid>-<measure>`, `<set uuid>-bp` |
| Diagnosis in a signed consultation (`clinical_note_versions` + `clinical_note_items`) | Condition | item UUID |
| Medicine in a signed consultation | MedicationRequest | item UUID |
| Exam asked for in a signed consultation (when no lab order was made from that note) | ServiceRequest (`request-source` = `note`) | item UUID |
| Test the lab received (`lab_order_items`) | ServiceRequest (`request-source` = `lab_order`) | lab order item UUID |
| Validated lab result (`lab_results`, latest validated version) | DiagnosticReport + Observation per parameter | item UUID; `<item uuid>-r<n>` |
| Bill (`invoices`, `invoice_items`) | Invoice | invoice UUID |

The export is a Bundle of type `collection`; each `fullUrl` is `<API address>/<Type>/<id>`. References are relative
(`Patient/<uuid>`), and every reference in an export resolves inside the Bundle (tested).

## 3. Fields

### Patient
| Ours | FHIR |
|---|---|
| `patient_number` | `identifier` (use `usual`, type v2-0203 `MR`, system `…/sid/<org>/patient-number`) |
| identity documents (`national_id`, `passport`, `insurance_number`, `birth_certificate`, `other`) | `identifier` with type v2-0203 `NI`, `PPN`, `MB`, `BCT` (and our code), system `…/sid/<org>/identifier/<type>` |
| `family_name`, `given_names` | `name[0].family`, `name[0].given` (split on spaces), `text` |
| `sex` (female, male, other, unknown) | `gender` (same codes) |
| `date_of_birth`, `dob_is_estimated` | `birthDate`; `_birthDate.extension` `birth-date-estimated` = true |
| `phone_primary`, `phone_secondary` | `telecom` (phone, rank 1 and 2) |
| `address_text`, `city` | `address[0].text`, `.city` |
| `preferred_language` | `communication[0].language` (BCP 47 `fr`/`en`), `preferred` |
| `occupation` | extension `occupation` |
| emergency contacts | `contact` (name, relationship text, phone) |
| `status` deceased | `deceasedBoolean` true |
| `status` merged, `merged_into_id` | `active` false, `link` type `replaced-by` → the record kept |
| `registered_facility_id` | extension `registered-site` → Location |
| `updated_at` | `meta.lastUpdated` |

### AllergyIntolerance
`label` → `code.text`; `allergy_type` drug/food/other → `category` medication/food (other: none) and extension
`allergy-type`; `severity` → `criticality` (severe → high, unknown → unable-to-assess, else low) and extension
`allergy-severity` (keeps mild vs moderate); `detail` → `note`; `clinicalStatus` active; `recordedDate`.

### Encounter (visit)
| Ours | FHIR |
|---|---|
| ticket (`C-004`) and its date | `identifier` (system `…/sid/<org>/ticket`, `period.start` = ticket date) |
| `status` checked_in, in_care, clinically_closed, cancelled | `status` arrived, in-progress, finished, cancelled |
| `visit_type` | `class` (`EMER` for emergency, else `AMB`) and `type` (our code system `visit-type`) |
| service (consultation, lab, pharmacy, imaging) | `serviceType` (our code system `service`) |
| `priority` normal/urgent | `priority` v3 `R`/`UR` |
| doctor assigned | `participant` type `ATND` → Practitioner |
| `checked_in_at`, `closed_at` / `cancelled_at` | `period.start`, `period.end` |
| `outcome` (home, referred, transferred, other, left_open) | `hospitalization.dischargeDisposition` (our code system `visit-outcome`) |
| `cancel_reason` | extension `cancel-reason` |
| site | `location` → Location; `serviceProvider` → Organization |
| diagnoses (export only) | `diagnosis[].condition` with `rank` |

Encounters read through the **API** carry no medical content (no `diagnosis`).

### Observation: vital signs (category `vital-signs`, LOINC + UCUM)
| Measure | LOINC | UCUM |
|---|---|---|
| temperature | 8310-5 | Cel |
| pulse | 8867-4 | /min |
| respiratory_rate | 9279-1 | /min |
| spo2 | 59408-5 | % |
| weight | 29463-7 | kg |
| height | 8302-2 | cm |
| glucose | 15074-8 | mmol/L |
| pain (0–10) | 72514-3 | {score} |
| blood pressure | panel 85354-9 with components 8480-6 (systolic) and 8462-4 (diastolic) | mm[Hg] |

A struck-out set → `status` `entered-in-error` and extension `entered-in-error-reason`; `note`, `performer`,
`effectiveDateTime`, `encounter`.

### Condition (diagnosis)
`code` → ICD-10 (`http://hl7.org/fhir/sid/icd-10`) when coded, `code.text` = label; `certainty` provisional/confirmed →
`verificationStatus`; `category` `encounter-diagnosis`; `recordedDate` = signing time; `recorder`; `encounter`;
extensions `consultation-note` (note id) and `item-position`.

### MedicationRequest (prescription line)
`medicine` → `medicationCodeableConcept.text`; `strength`, `form`, `quantity` → extensions `medicine-strength`,
`medicine-form`, `dispense-quantity`; `dose`, `frequency`, `duration_days` → `dosageInstruction.text`, extension
`dose-text`, `timing.code.text`, `dispenseRequest.expectedSupplyDuration` (days); `route` → SNOMED CT route (oral
26643006, IV 47625008, IM 78421000, …) plus our code; `instructions` → `patientInstruction`; the note → `groupIdentifier`
(all lines of one prescription share it); `status` **unknown** (we do not record when treatment ends), `intent` order.

### ServiceRequest (exam request or lab test)
`category` → SNOMED 108252007 (laboratory) or 363679005 (imaging) plus our code; `test` → `code.text`, catalogue code in
our `lab-test` system; `urgent` → `priority`; `note`; `requisition` = lab order number; `status`: note requests
`unknown`, lab tests `active` until validated (`completed`) or cancelled (`revoked`), our status kept in extension
`local-status`; extension `request-source` (note or lab_order).

### DiagnosticReport + Observation (validated lab result)
`DiagnosticReport.basedOn` → the ServiceRequest with the same id; `category` v2-0074 `LAB`; `code` = the test;
`issued` = validation time; `effectiveDateTime` = collection time; `identifier` = specimen number; `conclusion` =
comment; `conclusionCode` and each Observation's `interpretation` = v3 N/A/AA (normal, abnormal, critical); extension
`result-version`. Each parameter → Observation (category `laboratory`, code in our `lab-parameter` system): number →
`valueQuantity`, other kinds → `valueString` (unit in extension `unit`), empty → `dataAbsentReason`; normal range →
`referenceRange`; critical limits → extensions `critical-low`, `critical-high`; extension `result-kind`.

### Invoice
| Ours | FHIR |
|---|---|
| `invoice_number` | `identifier` |
| `status` draft, issued, partially_paid, paid, void | `status` draft, issued, issued, balanced, cancelled, and extension `local-status` |
| `void_reason` | `cancelledReason` |
| lines | `lineItem` (`chargeItemCodeableConcept.text`, `priceComponent` base with `factor` = quantity, `amount` = line total; extension `unit-price`) |
| discount | `totalPriceComponent` discount |
| gross, `total_minor` | `totalGross`, `totalNet` |
| paid, refunded | extensions `amount-paid`, `amount-refunded` |
| `created_at`, `issued_at` | `date` (issued, else created); extensions `created-at`, `issued-at` |
| visit, site | extensions `encounter`, `site` |

**Money:** integer minor units → `value` in major units for the currency's decimals (XAF has none: 15000 → 15000).
Read back exactly (tested).

### Organization, Location, Practitioner
Organization: name, country, extension `currency`. Location: name, site code (`identifier`), phone, address, extension
`timezone`, `managingOrganization`. Practitioner: name, professional registration number (`identifier`), job title
(`qualification.code.text`). Practitioners are only those the record refers to.

## 4. Our namespace

Base `https://qlinicpal.app/fhir`:
- Extensions `…/StructureDefinition/<name>`: birth-date-estimated, occupation, registered-site, currency, timezone,
  allergy-type, allergy-severity, cancel-reason, entered-in-error-reason, consultation-note, item-position,
  medicine-strength, medicine-form, dispense-quantity, dose-text, request-source, local-status, result-kind, unit,
  critical-low, critical-high, result-version, unit-price, amount-paid, amount-refunded, created-at, issued-at,
  encounter, site.
- Code systems `…/CodeSystem/<name>`: identifier-type, visit-type, service, visit-outcome, route, request-category,
  lab-test, lab-parameter, export.
- Identifier systems `…/sid/<organization id>/<name>`: patient-number, identifier/<type>, ticket, site-code,
  professional-registration, consultation, lab-order, specimen-number, invoice-number. Per clinic, because numbers are
  unique only within one clinic.

These are not yet published as StructureDefinition/CodeSystem resources (TD-253).

## 5. The read-only API

Edge Function `fhir`, address `<Supabase URL>/functions/v1/fhir/<clinic id>`, `GET` only, `Authorization: Bearer
<staff sign-in token>`, `application/fhir+json`.

| Request | Answer |
|---|---|
| `metadata` | CapabilityStatement (no sign-in needed) |
| `Patient/<id>` | Patient |
| `Patient?identifier=<patient number or document number>` (a `system\|` prefix is ignored) | searchset Bundle |
| `Patient?name=<at least 2 letters>` | searchset Bundle |
| `Encounter/<id>` | Encounter, no medical content |
| `Encounter?patient=<id>` or `Patient/<id>` | searchset Bundle |

`_count` 1–50 (default 20). Errors are an OperationOutcome: 401 not signed in, 403 API off / no right / second factor,
404 unknown id, type or clinic, 400 bad or repeated parameter, 405 not GET. Every answer is audited (`fhir.read`, with
the type, read or search, number of results).

## 6. What is left

**Import from other systems** (not built; no FHIR data is read into QlinicPal):
- A FHIR importer: `from-fhir.ts` reads back only **our own** resources (our extensions and code systems). Importing
  from another EMR needs matching on identifiers and names (02.12 duplicate checks), mapping foreign codes, a review
  screen as for register import, and a decision on what to do with resources we have no table for.
- Resources we do not map yet: Coverage (insurance: `patient_insurance`), Procedure, Immunization, DocumentReference
  (uploaded files), Composition (a signed note as a document), Appointment, chronic-care programmes (CarePlan),
  dispensing (MedicationDispense), payments (PaymentReconciliation).
- Standard codes for our catalogues: LOINC for lab tests and parameters (today our own codes), ATC or RxNorm/a local
  formulary for medicines (today text only), SNOMED CT for exam requests. Without them another system receives text.
- Signed note text (complaint, history, examination, plan) is not in the Bundle; it is in the printed record (TD-171).
- API: SMART on FHIR / OAuth client registration, system accounts that are not staff sign-ins, `_include`,
  paging beyond 50, other search parameters, more resource types, writes.
- Profiles: we validate against base R4; no national or IPS profile is targeted yet.

**DHIS2 reporting (11.12):** DHIS2 takes aggregate counts (data values per org unit, data element, category option and
period), not FHIR resources. What is needed:
- The Ministry's data set and data elements for private clinics (outpatient visits by age band and sex, top diagnoses
  by ICD-10, malaria tests and positives, etc.) and a mapping to our data. The FHIR mapping helps: diagnoses are now
  lasting items with ICD-10 codes (`clinical_note_items`), so counts can be computed from them.
- Org unit ids for each site, a reporting period rule (month, facility timezone), and a review/approve step before
  sending, with an audit event.
- Sending: the DHIS2 Web API (`/api/dataValueSets`) from a server function with a server-held credential; or a
  file for manual upload until the clinic has an account.
- Coding gaps above (lab LOINC, malaria test codes) matter for DHIS2 indicators too.
