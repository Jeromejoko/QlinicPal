/**
 * 11.13 FHIR R4 alignment (docs/feature-specs/11.13-fhir-alignment.md): texts of the FHIR export, the referral
 * summary and Settings → FHIR read access. A separate file per language, downloaded only with those screens (10.07,
 * TD-201). Same rules as en.ts: French must exist for every key (tests/unit/i18n.test.ts).
 */
export const fhirEn = {
  "fhir.title": "FHIR export",
  "fhir.intro": "The patient's whole record in the international HL7 FHIR R4 format, to send to a hospital, a laboratory or another system, and a summary to print for a referral. It holds what you may see: visits, vital signs, allergies, diagnoses, medicines, requests, validated lab results and bills.",
  "fhir.reasonQuestion": "Why is the record being exported?",
  "fhir.logged": "The export is written to the record's access log, with the reason.",
  "fhir.prepare": "Prepare the export",
  "fhir.ready": "Ready: {count} FHIR resources.",
  "fhir.download": "Download the FHIR file (.json)",
  "fhir.printSummary": "Print the referral summary",
  "fhir.backToExport": "← Back to the export",

  "fhir.sum.title": "Referral summary",
  "fhir.sum.preparedBy": "Prepared by {name} on {date}",
  "fhir.sum.born": "Born {date}",
  "fhir.sum.estimated": "(estimated)",
  "fhir.sum.allergies": "Allergies",
  "fhir.sum.diagnoses": "Diagnoses",
  "fhir.sum.medicines": "Medicines prescribed",
  "fhir.sum.vitals": "Latest vital signs",
  "fhir.sum.lab": "Validated lab results",
  "fhir.sum.visits": "Recent visits",
  "fhir.sum.none": "None recorded.",
  "fhir.sum.provisional": "provisional",
  "fhir.sum.confirmed": "confirmed",
  "fhir.sum.recent": "The 10 most recent are shown; the FHIR file holds them all.",
  "fhir.sum.signature": "Signature and stamp",

  "fhir.api.title": "FHIR read access",
  "fhir.api.intro": "Lets another system (a hospital, a laboratory, a national system) read this clinic's patients and visits in the HL7 FHIR R4 format. It can only read, it signs in with a staff account of this clinic and sees what that account may see, and every reading is written to the log. Visits are sent without medical content.",
  "fhir.api.off": "Off. Nothing can be read from outside.",
  "fhir.api.on": "On since {date}, turned on by {name}.",
  "fhir.api.turnOn": "Turn on",
  "fhir.api.turnOff": "Turn off",
  "fhir.api.address": "Address to give to the other system",
  "fhir.api.ownerOnly": "Only the owner can turn it on or off.",
} as const;

export type FhirKey = keyof typeof fhirEn;
