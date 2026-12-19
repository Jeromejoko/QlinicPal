// 11.13: our data → HL7 FHIR R4 (4.0.1) resources. The mapping is documented in docs/fhir-mapping.md, and
// from-fhir.ts reads it back (tests prove the round trip loses nothing). Free of Deno, browser and Supabase imports.
import {
  ALLERGY_CLINICAL, BCP47, BP_DIASTOLIC, BP_PANEL, BP_SYSTOLIC, CONDITION_CATEGORY, CONDITION_VERIFICATION, cs, DATA_ABSENT, ext,
  ICD10, IDENTIFIER_V2, LOINC, OBSERVATION_CATEGORY, REQUEST_CATEGORY_SNOMED, ROUTE_SNOMED, sid, SNOMED, UCUM, V2_0074, V2_0203,
  V3_ACT_CODE, V3_INTERPRETATION, V3_PARTICIPATION, V3_PRIORITY, VITAL_CODES,
} from "./codes.ts";
import type {
  RecordSource, SourceAllergy, SourceCondition, SourceEncounter, SourceFacility, SourceInvoice, SourceLabReport, SourceMedication,
  SourceOrganization, SourcePatient, SourcePractitioner, SourceRequest, SourceVitals,
} from "./source.ts";

/** A FHIR resource as JSON. The mapper builds plain objects; the tests check them against the R4 JSON schema. */
export type Resource = { resourceType: string; id: string } & Record<string, unknown>;
export interface Bundle {
  resourceType: "Bundle"; id?: string; type: string; timestamp?: string; total?: number;
  meta?: Record<string, unknown>; link?: { relation: string; url: string }[];
  entry: { fullUrl: string; resource: Resource; search?: { mode: string } }[];
}
type Json = Record<string, unknown>;

const ref = (type: string, id: string, display?: string | null): Json => (display ? { reference: `${type}/${id}`, display } : { reference: `${type}/${id}` });

/** Drops empty values so that the output has no `null`, `""`, `[]` or `{}` (FHIR forbids them). */
export function clean<T>(value: T): T {
  if (Array.isArray(value)) {
    const items = value.map(clean).filter((v) => !isEmpty(v));
    return items as T;
  }
  if (value && typeof value === "object") {
    const out: Json = {};
    for (const [k, v] of Object.entries(value as Json)) {
      const c = clean(v);
      if (!isEmpty(c)) out[k] = c;
    }
    return out as T;
  }
  return value;
}
const isEmpty = (v: unknown) =>
  v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0)
  || (typeof v === "object" && v !== null && !Array.isArray(v) && Object.keys(v).length === 0);

const coding = (system: string, code: string | null | undefined, display?: string) => (code ? { system, code, display } : null);
const local = (name: string, code: string | null | undefined) => coding(cs(name), code);
const extension = (name: string, value: Json | null) => (value ? { url: ext(name), ...value } : null);

/** Integer minor units → the decimal amount FHIR wants, for the currency's number of decimals (XAF: none). */
export function currencyDigits(currency: string): number {
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}
export const money = (minor: number, currency: string) => ({ value: minor / 10 ** currencyDigits(currency), currency });

// ---------------------------------------------------------------------------
// Administrative resources
// ---------------------------------------------------------------------------
export function organizationResource(o: SourceOrganization): Resource {
  return clean({
    resourceType: "Organization", id: o.id, active: true, name: o.name,
    address: [{ country: o.country_code }],
    extension: [extension("currency", o.currency ? { valueCode: o.currency } : null)],
  });
}

export function locationResource(f: SourceFacility, organizationId: string): Resource {
  return clean({
    resourceType: "Location", id: f.id, status: "active", name: f.name, mode: "instance",
    identifier: [f.code ? { system: sid(organizationId, "site-code"), value: f.code } : null],
    telecom: [f.phone ? { system: "phone", value: f.phone } : null],
    address: f.address ? { text: f.address } : null,
    managingOrganization: ref("Organization", organizationId),
    extension: [extension("timezone", f.timezone ? { valueCode: f.timezone } : null)],
  });
}

export function practitionerResource(p: SourcePractitioner, organizationId: string): Resource {
  return clean({
    resourceType: "Practitioner", id: p.id, active: true,
    identifier: [p.reg_no ? { system: sid(organizationId, "professional-registration"), value: p.reg_no } : null],
    name: [p.name ? { text: p.name } : null],
    qualification: [p.job_title ? { code: { text: p.job_title } } : null],
  });
}

// ---------------------------------------------------------------------------
// Patient
// ---------------------------------------------------------------------------
export function patientResource(p: SourcePatient, organizationId: string): Resource {
  return clean({
    resourceType: "Patient", id: p.id,
    meta: { lastUpdated: p.updated_at },
    identifier: [
      { use: "usual", system: sid(organizationId, "patient-number"), value: p.patient_number,
        type: { coding: [{ system: V2_0203, code: "MR", display: "Medical record number" }] } },
      ...p.identifiers.map((i) => ({
        id: i.id, system: sid(organizationId, `identifier/${i.type}`), value: i.value,
        type: { coding: [coding(V2_0203, IDENTIFIER_V2[i.type]), local("identifier-type", i.type)], text: i.type },
      })),
    ],
    active: p.status !== "merged",
    name: [{ use: "official", family: p.family_name, given: p.given_names.split(/\s+/).filter(Boolean),
      text: `${p.given_names} ${p.family_name}` }],
    telecom: [
      p.phone_primary ? { system: "phone", value: p.phone_primary, rank: 1 } : null,
      p.phone_secondary ? { system: "phone", value: p.phone_secondary, rank: 2 } : null,
    ],
    gender: p.sex,
    birthDate: p.date_of_birth,
    _birthDate: p.date_of_birth && p.dob_is_estimated
      ? { extension: [{ url: ext("birth-date-estimated"), valueBoolean: true }] } : null,
    deceasedBoolean: p.status === "deceased" ? true : null,
    address: [p.address_text || p.city ? { text: p.address_text, city: p.city } : null],
    communication: [p.preferred_language
      ? { language: { coding: [{ system: BCP47, code: p.preferred_language }] }, preferred: true } : null],
    contact: p.contacts.map((c) => ({
      id: c.id, name: { text: c.full_name },
      relationship: [c.relationship ? { text: c.relationship } : null],
      telecom: [c.phone ? { system: "phone", value: c.phone } : null],
    })),
    managingOrganization: ref("Organization", organizationId),
    link: [p.status === "merged" && p.merged_into_id ? { other: ref("Patient", p.merged_into_id), type: "replaced-by" } : null],
    extension: [
      extension("occupation", p.occupation ? { valueString: p.occupation } : null),
      extension("registered-site", { valueReference: ref("Location", p.registered_facility_id) }),
    ],
  });
}

export function allergyResource(a: SourceAllergy, patientId: string): Resource {
  return clean({
    resourceType: "AllergyIntolerance", id: a.id,
    clinicalStatus: { coding: [{ system: ALLERGY_CLINICAL, code: "active" }] },
    type: "allergy",
    category: [a.allergy_type === "drug" ? "medication" : a.allergy_type === "food" ? "food" : null],
    criticality: a.severity === "severe" ? "high" : a.severity === "unknown" ? "unable-to-assess" : "low",
    code: { text: a.label },
    patient: ref("Patient", patientId),
    recordedDate: a.recorded_at,
    note: [a.detail ? { text: a.detail } : null],
    extension: [
      extension("allergy-type", { valueCode: a.allergy_type }),
      extension("allergy-severity", { valueCode: a.severity }),
    ],
  });
}

// ---------------------------------------------------------------------------
// Encounter (visit)
// ---------------------------------------------------------------------------
const ENCOUNTER_STATUS = { checked_in: "arrived", in_care: "in-progress", clinically_closed: "finished", cancelled: "cancelled" } as const;

/** `diagnoses`: the visit's diagnoses in order (export only; the API sends no medical content). */
export function encounterResource(e: SourceEncounter, organizationId: string, diagnoses: SourceCondition[] = []): Resource {
  return clean({
    resourceType: "Encounter", id: e.id,
    identifier: [{ system: sid(organizationId, "ticket"), value: e.ticket, period: { start: e.ticket_date } }],
    status: ENCOUNTER_STATUS[e.status],
    class: e.visit_type === "emergency"
      ? { system: V3_ACT_CODE, code: "EMER", display: "emergency" } : { system: V3_ACT_CODE, code: "AMB", display: "ambulatory" },
    type: [{ coding: [local("visit-type", e.visit_type)], text: e.visit_type }],
    serviceType: e.service ? { coding: [local("service", e.service)] } : null,
    priority: { coding: [{ system: V3_PRIORITY, code: e.priority === "urgent" ? "UR" : "R" }] },
    subject: ref("Patient", e.patient_id),
    participant: [e.assigned_id ? {
      type: [{ coding: [{ system: V3_PARTICIPATION, code: "ATND", display: "attender" }] }],
      individual: ref("Practitioner", e.assigned_id, e.assigned_name),
    } : null],
    period: { start: e.checked_in_at, end: e.status === "cancelled" ? e.cancelled_at : e.closed_at },
    diagnosis: diagnoses.map((d) => ({ condition: ref("Condition", d.id), rank: d.position })),
    hospitalization: e.outcome ? { dischargeDisposition: { coding: [local("visit-outcome", e.outcome)], text: e.outcome } } : null,
    location: [{ location: ref("Location", e.facility_id, e.facility_name) }],
    serviceProvider: ref("Organization", organizationId),
    extension: [extension("cancel-reason", e.cancel_reason ? { valueCode: e.cancel_reason } : null)],
  });
}

// ---------------------------------------------------------------------------
// Observation: vital signs (one per measure; blood pressure is one panel)
// ---------------------------------------------------------------------------
export function vitalResources(v: SourceVitals, patientId: string): Resource[] {
  const base = (measure: string, code: Json) => ({
    resourceType: "Observation", id: `${v.id}-${measure.replace(/_/g, "-")}`,
    status: v.struck ? "entered-in-error" : "final",
    category: [{ coding: [{ system: OBSERVATION_CATEGORY, code: "vital-signs", display: "Vital Signs" }] }],
    code,
    subject: ref("Patient", patientId),
    encounter: ref("Encounter", v.visit_id),
    effectiveDateTime: v.recorded_at,
    performer: [v.performer_id ? ref("Practitioner", v.performer_id) : null],
    note: [v.note ? { text: v.note } : null],
    extension: [extension("entered-in-error-reason", v.struck_reason ? { valueString: v.struck_reason } : null)],
  });
  const out: Resource[] = [];
  for (const [measure, c] of Object.entries(VITAL_CODES)) {
    const value = v[measure as keyof typeof VITAL_CODES];
    if (value === null || value === undefined) continue;
    out.push(clean({
      ...base(measure, { coding: [{ system: LOINC, code: c.code, display: c.display }], text: c.display }),
      valueQuantity: { value: Number(value), unit: c.label, system: UCUM, code: c.unit },
    }) as Resource);
  }
  if (v.systolic !== null && v.diastolic !== null) {
    const part = (p: { code: string; display: string }, value: number) => ({
      code: { coding: [{ system: LOINC, code: p.code, display: p.display }] },
      valueQuantity: { value, unit: "mmHg", system: UCUM, code: "mm[Hg]" },
    });
    out.push(clean({
      ...base("bp", { coding: [{ system: LOINC, code: BP_PANEL.code, display: BP_PANEL.display }], text: "Blood pressure" }),
      component: [part(BP_SYSTOLIC, Number(v.systolic)), part(BP_DIASTOLIC, Number(v.diastolic))],
    }) as Resource);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Condition (diagnosis of a signed consultation)
// ---------------------------------------------------------------------------
const noteExtensions = (noteId: string | null, position: number | null) => [
  extension("consultation-note", noteId ? { valueString: noteId } : null),
  extension("item-position", position ? { valueInteger: position } : null),
];

export function conditionResource(c: SourceCondition, patientId: string): Resource {
  return clean({
    resourceType: "Condition", id: c.id,
    verificationStatus: { coding: [{ system: CONDITION_VERIFICATION, code: c.certainty }] },
    category: [{ coding: [{ system: CONDITION_CATEGORY, code: "encounter-diagnosis", display: "Encounter Diagnosis" }] }],
    code: { coding: [coding(ICD10, c.code, c.label)], text: c.label },
    subject: ref("Patient", patientId),
    encounter: ref("Encounter", c.visit_id),
    recordedDate: c.recorded_at,
    recorder: c.recorder_id ? ref("Practitioner", c.recorder_id) : null,
    extension: noteExtensions(c.note_id, c.position),
  });
}

// ---------------------------------------------------------------------------
// MedicationRequest (a medicine of a signed consultation)
// ---------------------------------------------------------------------------
export function medicationResource(m: SourceMedication, patientId: string, organizationId: string): Resource {
  const route = m.route ? ROUTE_SNOMED[m.route] : undefined;
  return clean({
    resourceType: "MedicationRequest", id: m.id,
    // We do not record when a prescription ends or is taken: "unknown" rather than a guess.
    status: "unknown",
    intent: "order",
    medicationCodeableConcept: { text: m.medicine },
    subject: ref("Patient", patientId),
    encounter: ref("Encounter", m.visit_id),
    authoredOn: m.authored_at,
    requester: m.requester_id ? ref("Practitioner", m.requester_id) : null,
    groupIdentifier: { system: sid(organizationId, "consultation"), value: m.note_id },
    dosageInstruction: [{
      text: [m.dose, m.frequency, m.duration_days ? `${m.duration_days} d` : null].filter(Boolean).join(", "),
      patientInstruction: m.instructions,
      timing: { code: { text: m.frequency } },
      route: m.route ? { coding: [route ? { system: SNOMED, ...route } : null, local("route", m.route)], text: m.route } : null,
      extension: [extension("dose-text", { valueString: m.dose })],
    }],
    dispenseRequest: m.duration_days
      ? { expectedSupplyDuration: { value: m.duration_days, unit: "days", system: UCUM, code: "d" } } : null,
    extension: [
      extension("medicine-strength", m.strength ? { valueString: m.strength } : null),
      extension("medicine-form", m.form ? { valueCode: m.form } : null),
      extension("dispense-quantity", m.quantity ? { valueString: m.quantity } : null),
      ...noteExtensions(null, m.position),
    ],
  });
}

// ---------------------------------------------------------------------------
// ServiceRequest (an exam asked for in a consultation, or a test the clinic's lab received)
// ---------------------------------------------------------------------------
function requestStatus(r: SourceRequest): string {
  if (r.source === "note") return "unknown";
  if (r.status === "validated") return "completed";
  if (r.status === "cancelled") return "revoked";
  return "active";
}

export function serviceRequestResource(r: SourceRequest, patientId: string, organizationId: string): Resource {
  const category = REQUEST_CATEGORY_SNOMED[r.category];
  return clean({
    resourceType: "ServiceRequest", id: r.id,
    status: requestStatus(r),
    intent: "order",
    category: [{ coding: [{ system: SNOMED, ...category }, local("request-category", r.category)] }],
    priority: r.urgent ? "urgent" : "routine",
    code: { coding: [local("lab-test", r.test_code)], text: r.test },
    subject: ref("Patient", patientId),
    encounter: ref("Encounter", r.visit_id),
    authoredOn: r.authored_at,
    requester: r.requester_id ? ref("Practitioner", r.requester_id) : null,
    requisition: r.requisition ? { system: sid(organizationId, "lab-order"), value: r.requisition } : null,
    note: [r.note ? { text: r.note } : null],
    extension: [
      extension("request-source", { valueCode: r.source }),
      extension("local-status", r.status ? { valueCode: r.status } : null),
      ...noteExtensions(r.note_id, r.position),
    ],
  });
}

// ---------------------------------------------------------------------------
// DiagnosticReport and its Observations (a validated lab test)
// ---------------------------------------------------------------------------
const INTERPRETATION = { normal: "N", abnormal: "A", critical: "AA" } as const;
const interpretation = (flag: string | null) =>
  flag && flag in INTERPRETATION ? [{ coding: [{ system: V3_INTERPRETATION, code: INTERPRETATION[flag as keyof typeof INTERPRETATION] }] }] : null;

export function labResources(r: SourceLabReport, patientId: string, organizationId: string): Resource[] {
  const observations: Resource[] = r.values.map((v, i) => {
    const numeric = v.kind === "number" && typeof v.value === "number";
    const range = v.range;
    return clean({
      resourceType: "Observation", id: `${r.id}-r${i + 1}`,
      status: "final",
      category: [{ coding: [{ system: OBSERVATION_CATEGORY, code: "laboratory", display: "Laboratory" }] }],
      code: { coding: [{ system: cs("lab-parameter"), code: v.key, display: v.name }], text: v.name },
      subject: ref("Patient", patientId),
      encounter: ref("Encounter", r.visit_id),
      effectiveDateTime: r.collected_at ?? r.validated_at,
      issued: r.validated_at,
      performer: [r.performer_id ? ref("Practitioner", r.performer_id) : null],
      valueQuantity: numeric ? { value: v.value, unit: v.unit } : null,
      valueString: !numeric && v.value !== null && v.value !== "" ? String(v.value) : null,
      dataAbsentReason: v.value === null || v.value === "" ? { coding: [{ system: DATA_ABSENT, code: "unknown" }] } : null,
      interpretation: interpretation(v.flag),
      referenceRange: [range && (range.low !== null || range.high !== null) ? {
        low: range.low !== null ? { value: range.low, unit: v.unit } : null,
        high: range.high !== null ? { value: range.high, unit: v.unit } : null,
      } : null],
      extension: [
        extension("result-kind", { valueCode: v.kind }),
        extension("unit", !numeric && v.unit ? { valueString: v.unit } : null),
        extension("critical-low", range && range.critical_low !== null ? { valueDecimal: range.critical_low } : null),
        extension("critical-high", range && range.critical_high !== null ? { valueDecimal: range.critical_high } : null),
      ],
    }) as Resource;
  });
  const report = clean({
    resourceType: "DiagnosticReport", id: r.id,
    identifier: [r.specimen_number ? { system: sid(organizationId, "specimen-number"), value: r.specimen_number } : null],
    basedOn: [ref("ServiceRequest", r.id)],
    status: "final",
    category: [{ coding: [{ system: V2_0074, code: "LAB", display: "Laboratory" }] }],
    code: { coding: [local("lab-test", r.test_code)], text: r.test },
    subject: ref("Patient", patientId),
    encounter: ref("Encounter", r.visit_id),
    effectiveDateTime: r.collected_at,
    issued: r.validated_at,
    performer: [r.performer_id ? ref("Practitioner", r.performer_id) : null],
    result: observations.map((o) => ref("Observation", o.id)),
    conclusion: r.comment,
    conclusionCode: interpretation(r.flag),
    extension: [extension("result-version", { valueInteger: r.version })],
  }) as Resource;
  return [report, ...observations];
}

// ---------------------------------------------------------------------------
// Invoice
// ---------------------------------------------------------------------------
const INVOICE_STATUS = { draft: "draft", issued: "issued", partially_paid: "issued", paid: "balanced", void: "cancelled" } as const;

export function invoiceResource(i: SourceInvoice, patientId: string, organizationId: string): Resource {
  const m = (minor: number) => money(minor, i.currency);
  return clean({
    resourceType: "Invoice", id: i.id,
    identifier: [i.invoice_number ? { system: sid(organizationId, "invoice-number"), value: i.invoice_number } : null],
    status: INVOICE_STATUS[i.status],
    cancelledReason: i.void_reason,
    subject: ref("Patient", patientId),
    issuer: ref("Organization", organizationId),
    date: i.issued_at ?? i.created_at,
    lineItem: i.lines.map((l, n) => ({
      id: l.id, sequence: n + 1,
      chargeItemCodeableConcept: { text: l.description },
      priceComponent: [{ type: "base", factor: l.quantity, amount: m(l.line_total_minor) }],
      extension: [extension("unit-price", { valueMoney: m(l.unit_price_minor) })],
    })),
    totalPriceComponent: [i.discount_minor ? { type: "discount", amount: m(i.discount_minor) } : null],
    totalGross: m(i.lines.reduce((sum, l) => sum + l.line_total_minor, 0)),
    totalNet: m(i.total_minor),
    extension: [
      extension("local-status", { valueCode: i.status }),
      extension("amount-paid", { valueMoney: m(i.paid_minor) }),
      extension("amount-refunded", { valueMoney: m(i.refunded_minor) }),
      extension("created-at", { valueDateTime: i.created_at }),
      extension("issued-at", i.issued_at ? { valueDateTime: i.issued_at } : null),
      extension("encounter", i.visit_id ? { valueReference: ref("Encounter", i.visit_id) } : null),
      extension("site", { valueReference: ref("Location", i.facility_id) }),
    ],
  });
}

// ---------------------------------------------------------------------------
// Bundles
// ---------------------------------------------------------------------------
/** `base`: where these resources can be read (the API's address), used for each entry's fullUrl. */
const entry = (base: string, resource: Resource) => ({ fullUrl: `${base}/${resource.resourceType}/${resource.id}`, resource });

/** One patient's whole record as a Bundle of type "collection" (the FHIR file of the export). */
export function recordToBundle(s: RecordSource, base: string): Bundle {
  const org = s.organization.id;
  const pid = s.patient.id;
  const resources: Resource[] = [
    patientResource(s.patient, org),
    organizationResource(s.organization),
    ...s.facilities.map((f) => locationResource(f, org)),
    ...s.practitioners.map((p) => practitionerResource(p, org)),
    ...s.allergies.map((a) => allergyResource(a, pid)),
    ...s.encounters.map((e) => encounterResource(e, org, s.conditions.filter((c) => c.visit_id === e.id))),
    ...s.vitals.flatMap((v) => vitalResources(v, pid)),
    ...s.conditions.map((c) => conditionResource(c, pid)),
    ...s.medications.map((m) => medicationResource(m, pid, org)),
    ...s.requests.map((r) => serviceRequestResource(r, pid, org)),
    ...s.lab_reports.flatMap((r) => labResources(r, pid, org)),
    ...s.invoices.map((i) => invoiceResource(i, pid, org)),
  ];
  return {
    resourceType: "Bundle", id: crypto.randomUUID(), type: "collection", timestamp: s.generated_at,
    meta: { tag: [{ system: cs("export"), code: "patient-record" }] },
    entry: resources.map((r) => entry(base, r)),
  };
}

/** A search answer (API). */
export function searchBundle(base: string, selfUrl: string, resources: Resource[]): Bundle {
  return {
    resourceType: "Bundle", id: crypto.randomUUID(), type: "searchset", total: resources.length,
    link: [{ relation: "self", url: selfUrl }],
    entry: resources.map((r) => ({ ...entry(base, r), search: { mode: "match" } })),
  };
}
