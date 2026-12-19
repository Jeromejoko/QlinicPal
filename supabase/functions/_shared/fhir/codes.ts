// 11.13: code systems, identifier systems and extensions the mapping uses (docs/fhir-mapping.md).

/** Our own namespace, for identifier systems, code systems and extensions that FHIR R4 has no standard for. */
export const NS = "https://qlinicpal.app/fhir";
export const ext = (name: string) => `${NS}/StructureDefinition/${name}`;
export const cs = (name: string) => `${NS}/CodeSystem/${name}`;
/** Identifier systems are per clinic: patient numbers, tickets and invoice numbers are unique within one clinic. */
export const sid = (organizationId: string, name: string) => `${NS}/sid/${organizationId}/${name}`;

export const LOINC = "http://loinc.org";
export const UCUM = "http://unitsofmeasure.org";
export const SNOMED = "http://snomed.info/sct";
export const ICD10 = "http://hl7.org/fhir/sid/icd-10";
export const BCP47 = "urn:ietf:bcp:47";
export const V2_0203 = "http://terminology.hl7.org/CodeSystem/v2-0203";
export const V2_0074 = "http://terminology.hl7.org/CodeSystem/v2-0074";
export const V3_ACT_CODE = "http://terminology.hl7.org/CodeSystem/v3-ActCode";
export const V3_PRIORITY = "http://terminology.hl7.org/CodeSystem/v3-ActPriority";
export const V3_PARTICIPATION = "http://terminology.hl7.org/CodeSystem/v3-ParticipationType";
export const V3_INTERPRETATION = "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation";
export const OBSERVATION_CATEGORY = "http://terminology.hl7.org/CodeSystem/observation-category";
export const CONDITION_CATEGORY = "http://terminology.hl7.org/CodeSystem/condition-category";
export const CONDITION_VERIFICATION = "http://terminology.hl7.org/CodeSystem/condition-ver-status";
export const ALLERGY_CLINICAL = "http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical";
export const DATA_ABSENT = "http://terminology.hl7.org/CodeSystem/data-absent-reason";
export const FHIR_TIMEZONE_EXT = "http://hl7.org/fhir/StructureDefinition/timezone";

/** HL7 v2 table 0203 identifier types for our identity documents. */
export const IDENTIFIER_V2: Record<string, string | undefined> = {
  national_id: "NI", passport: "PPN", insurance_number: "MB", birth_certificate: "BCT",
};

/** Vital signs: LOINC code, display, UCUM unit (FHIR vital signs profile). Blood pressure is one panel with two parts. */
export const VITAL_CODES = {
  temperature: { code: "8310-5", display: "Body temperature", unit: "Cel", label: "°C" },
  pulse: { code: "8867-4", display: "Heart rate", unit: "/min", label: "/min" },
  respiratory_rate: { code: "9279-1", display: "Respiratory rate", unit: "/min", label: "/min" },
  spo2: { code: "59408-5", display: "Oxygen saturation in Arterial blood by Pulse oximetry", unit: "%", label: "%" },
  weight: { code: "29463-7", display: "Body weight", unit: "kg", label: "kg" },
  height: { code: "8302-2", display: "Body height", unit: "cm", label: "cm" },
  glucose: { code: "15074-8", display: "Glucose [Moles/volume] in Blood", unit: "mmol/L", label: "mmol/L" },
  pain: { code: "72514-3", display: "Pain severity - 0-10 verbal numeric rating [Score] - Reported", unit: "{score}", label: "/10" },
} as const;
export const BP_PANEL = { code: "85354-9", display: "Blood pressure panel with all children optional" };
export const BP_SYSTOLIC = { code: "8480-6", display: "Systolic blood pressure" };
export const BP_DIASTOLIC = { code: "8462-4", display: "Diastolic blood pressure" };

/** SNOMED CT routes for our route list; "other" has no standard code. */
export const ROUTE_SNOMED: Record<string, { code: string; display: string } | undefined> = {
  oral: { code: "26643006", display: "Oral route" },
  iv: { code: "47625008", display: "Intravenous route" },
  im: { code: "78421000", display: "Intramuscular route" },
  sc: { code: "34206005", display: "Subcutaneous route" },
  topical: { code: "6064005", display: "Topical route" },
  rectal: { code: "37161004", display: "Rectal route" },
  vaginal: { code: "16857009", display: "Vaginal route" },
  inhaled: { code: "447694001", display: "Respiratory tract route" },
  eye: { code: "54485002", display: "Ophthalmic route" },
  ear: { code: "10547007", display: "Otic route" },
  nasal: { code: "46713006", display: "Nasal route" },
  sublingual: { code: "37839007", display: "Sublingual route" },
};

export const REQUEST_CATEGORY_SNOMED = {
  lab: { code: "108252007", display: "Laboratory procedure" },
  imaging: { code: "363679005", display: "Imaging" },
} as const;
