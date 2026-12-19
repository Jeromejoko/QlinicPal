// 11.13: FHIR R4 → our data, the reverse of to-fhir.ts. Used to prove that the mapping loses nothing (round-trip tests)
// and as the starting point for importing records from other systems later (docs/fhir-mapping.md, "What is left").
// It reads only what to-fhir.ts writes; it is not yet a general importer.
import { cs, ext, ICD10, V3_INTERPRETATION, VITAL_CODES } from "./codes.ts";
import { currencyDigits, type Bundle, type Resource } from "./to-fhir.ts";
import {
  MEASURES, type RecordSource, type SourceAllergy, type SourceCondition, type SourceEncounter, type SourceFacility, type SourceInvoice,
  type SourceLabReport, type SourceLabValue, type SourceMedication, type SourceOrganization, type SourcePatient,
  type SourcePractitioner, type SourceRequest, type SourceVitals, type IdentifierType,
} from "./source.ts";

// deno-lint-ignore no-explicit-any
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped FHIR JSON read back field by field
type J = any;

const extOf = (r: J, name: string): J => (r?.extension as J[] | undefined)?.find((e) => e.url === ext(name));
const extValue = (r: J, name: string, key: string) => extOf(r, name)?.[key] ?? null;
const idOf = (reference: J): string | null => (reference?.reference ? String(reference.reference).split("/").pop() ?? null : null);
const localCode = (concept: J, name: string): string | null =>
  (concept?.coding as J[] | undefined)?.find((c) => c.system === cs(name))?.code ?? null;
const minor = (m: J, currency: string) => (m ? Math.round(Number(m.value) * 10 ** currencyDigits(currency)) : 0);
const or = <T>(v: T | undefined): T | null => (v === undefined ? null : v);

export function readOrganization(r: J): SourceOrganization {
  return { id: r.id, name: r.name, country_code: or(r.address?.[0]?.country), currency: extValue(r, "currency", "valueCode") };
}

export function readLocation(r: J): SourceFacility {
  return {
    id: r.id, name: r.name, code: or(r.identifier?.[0]?.value), address: or(r.address?.text),
    phone: or(r.telecom?.[0]?.value), timezone: extValue(r, "timezone", "valueCode"),
  };
}

export function readPractitioner(r: J): SourcePractitioner {
  return { id: r.id, name: r.name?.[0]?.text ?? "", job_title: or(r.qualification?.[0]?.code?.text), reg_no: or(r.identifier?.[0]?.value) };
}

export function readPatient(r: J): SourcePatient {
  const phones = (r.telecom ?? []) as J[];
  const name = r.name?.[0] ?? {};
  const numberId = (r.identifier as J[]).find((i) => String(i.system).endsWith("/patient-number"));
  return {
    id: r.id,
    patient_number: numberId?.value ?? "",
    family_name: name.family ?? "",
    given_names: ((name.given ?? []) as string[]).join(" "),
    sex: r.gender,
    date_of_birth: or(r.birthDate),
    dob_is_estimated: !!r._birthDate?.extension?.find((e: J) => e.url === ext("birth-date-estimated"))?.valueBoolean,
    phone_primary: or(phones.find((t) => t.rank === 1)?.value),
    phone_secondary: or(phones.find((t) => t.rank === 2)?.value),
    address_text: or(r.address?.[0]?.text),
    city: or(r.address?.[0]?.city),
    preferred_language: or(r.communication?.[0]?.language?.coding?.[0]?.code),
    occupation: extValue(r, "occupation", "valueString"),
    status: r.active === false ? "merged" : r.deceasedBoolean ? "deceased" : "active",
    merged_into_id: idOf(r.link?.[0]?.other),
    registered_facility_id: idOf(extValue(r, "registered-site", "valueReference")) ?? "",
    updated_at: r.meta?.lastUpdated ?? "",
    identifiers: (r.identifier as J[]).filter((i) => i !== numberId).map((i) => ({
      id: i.id, type: (localCode(i.type, "identifier-type") ?? "other") as IdentifierType, value: i.value,
    })),
    contacts: ((r.contact ?? []) as J[]).map((c) => ({
      id: c.id, full_name: c.name?.text ?? "", relationship: or(c.relationship?.[0]?.text), phone: or(c.telecom?.[0]?.value),
    })),
  };
}

export function readAllergy(r: J): SourceAllergy {
  return {
    id: r.id, label: r.code?.text ?? "", allergy_type: extValue(r, "allergy-type", "valueCode"),
    severity: extValue(r, "allergy-severity", "valueCode"), detail: or(r.note?.[0]?.text), recorded_at: r.recordedDate,
  };
}

const ENCOUNTER_STATUS: Record<string, SourceEncounter["status"]> = {
  arrived: "checked_in", "in-progress": "in_care", finished: "clinically_closed", cancelled: "cancelled",
};

export function readEncounter(r: J): SourceEncounter {
  const status = ENCOUNTER_STATUS[r.status] ?? "checked_in";
  const participant = r.participant?.[0]?.individual;
  return {
    id: r.id, patient_id: idOf(r.subject) ?? "", facility_id: idOf(r.location?.[0]?.location) ?? "",
    facility_name: or(r.location?.[0]?.location?.display),
    visit_type: localCode(r.type?.[0], "visit-type") as SourceEncounter["visit_type"],
    service: localCode(r.serviceType, "service") as SourceEncounter["service"],
    priority: r.priority?.coding?.[0]?.code === "UR" ? "urgent" : "normal",
    status, outcome: localCode(r.hospitalization?.dischargeDisposition, "visit-outcome") as SourceEncounter["outcome"],
    ticket: r.identifier?.[0]?.value ?? "", ticket_date: r.identifier?.[0]?.period?.start ?? "",
    checked_in_at: r.period?.start ?? "",
    closed_at: status === "cancelled" ? null : or(r.period?.end),
    cancelled_at: status === "cancelled" ? or(r.period?.end) : null,
    cancel_reason: extValue(r, "cancel-reason", "valueCode"),
    assigned_id: idOf(participant), assigned_name: or(participant?.display),
  };
}

/** Vital-sign Observations back into sets, by the set id at the start of each Observation id. */
export function readVitals(observations: J[]): SourceVitals[] {
  const sets = new Map<string, SourceVitals>();
  const byLoinc = new Map<string, string>(Object.entries(VITAL_CODES).map(([m, c]) => [c.code, m]));
  for (const o of observations) {
    const setId = String(o.id).slice(0, 36);
    let set = sets.get(setId);
    if (!set) {
      set = {
        id: setId, visit_id: idOf(o.encounter) ?? "", recorded_at: o.effectiveDateTime, performer_id: idOf(o.performer?.[0]),
        note: or(o.note?.[0]?.text), struck: o.status === "entered-in-error",
        struck_reason: extValue(o, "entered-in-error-reason", "valueString"),
        ...(Object.fromEntries(MEASURES.map((m) => [m, null])) as Record<(typeof MEASURES)[number], null>),
      };
      sets.set(setId, set);
    }
    if (o.component) {
      set.systolic = o.component[0].valueQuantity.value;
      set.diastolic = o.component[1].valueQuantity.value;
    } else {
      const measure = byLoinc.get(o.code?.coding?.[0]?.code) as keyof typeof VITAL_CODES | undefined;
      if (measure) set[measure] = o.valueQuantity.value;
    }
  }
  return [...sets.values()];
}

const notePosition = (r: J) => ({ note_id: extValue(r, "consultation-note", "valueString"), position: extValue(r, "item-position", "valueInteger") });

export function readCondition(r: J): SourceCondition {
  const p = notePosition(r);
  return {
    id: r.id, note_id: p.note_id ?? "", visit_id: idOf(r.encounter) ?? "", position: p.position ?? 1, recorded_at: r.recordedDate,
    recorder_id: idOf(r.recorder),
    code: or((r.code?.coding as J[] | undefined)?.find((c) => c.system === ICD10)?.code),
    label: r.code?.text ?? "", certainty: r.verificationStatus?.coding?.[0]?.code,
  };
}

export function readMedication(r: J): SourceMedication {
  const d = r.dosageInstruction?.[0] ?? {};
  return {
    id: r.id, note_id: r.groupIdentifier?.value ?? "", visit_id: idOf(r.encounter) ?? "",
    position: extValue(r, "item-position", "valueInteger") ?? 1, authored_at: r.authoredOn, requester_id: idOf(r.requester),
    medicine: r.medicationCodeableConcept?.text ?? "", strength: extValue(r, "medicine-strength", "valueString"),
    form: extValue(r, "medicine-form", "valueCode"), dose: extValue(d, "dose-text", "valueString") ?? "",
    route: localCode(d.route, "route"), frequency: d.timing?.code?.text ?? "",
    duration_days: or(r.dispenseRequest?.expectedSupplyDuration?.value), quantity: extValue(r, "dispense-quantity", "valueString"),
    instructions: or(d.patientInstruction),
  };
}

export function readServiceRequest(r: J): SourceRequest {
  const p = notePosition(r);
  return {
    id: r.id, source: extValue(r, "request-source", "valueCode"), note_id: p.note_id, visit_id: idOf(r.encounter) ?? "",
    position: p.position, category: localCode(r.category?.[0], "request-category") as SourceRequest["category"],
    test: r.code?.text ?? "", test_code: localCode(r.code, "lab-test"), urgent: r.priority === "urgent",
    note: or(r.note?.[0]?.text), status: extValue(r, "local-status", "valueCode"), requisition: or(r.requisition?.value),
    authored_at: r.authoredOn, requester_id: idOf(r.requester),
  };
}

const FLAG: Record<string, SourceLabValue["flag"]> = { N: "normal", A: "abnormal", AA: "critical" };
const flagOf = (concepts: J) =>
  (concepts as J[] | undefined)?.flatMap((c: J) => c.coding ?? []).find((c: J) => c.system === V3_INTERPRETATION)?.code;

export function readLabReport(report: J, byId: Map<string, J>): SourceLabReport {
  const values: SourceLabValue[] = ((report.result ?? []) as J[]).map((ref) => {
    const o = byId.get(`Observation/${idOf(ref)}`);
    const rr = o.referenceRange?.[0];
    const criticalLow = extValue(o, "critical-low", "valueDecimal");
    const criticalHigh = extValue(o, "critical-high", "valueDecimal");
    const hasRange = !!rr || criticalLow !== null || criticalHigh !== null;
    return {
      key: o.code.coding[0].code, name: o.code.text, kind: extValue(o, "result-kind", "valueCode"),
      unit: o.valueQuantity?.unit ?? rr?.low?.unit ?? rr?.high?.unit ?? extValue(o, "unit", "valueString"),
      value: o.valueQuantity ? o.valueQuantity.value : or(o.valueString),
      flag: FLAG[flagOf(o.interpretation)] ?? null,
      range: hasRange ? { low: or(rr?.low?.value), high: or(rr?.high?.value), critical_low: criticalLow, critical_high: criticalHigh } : null,
    };
  });
  return {
    id: report.id, visit_id: idOf(report.encounter) ?? "", test: report.code?.text ?? "", test_code: localCode(report.code, "lab-test"),
    validated_at: report.issued, performer_id: idOf(report.performer?.[0]), flag: FLAG[flagOf(report.conclusionCode)] ?? null,
    comment: or(report.conclusion), version: extValue(report, "result-version", "valueInteger") ?? 1,
    collected_at: or(report.effectiveDateTime), specimen_number: or(report.identifier?.[0]?.value), values,
  };
}

export function readInvoice(r: J): SourceInvoice {
  const currency = r.totalNet?.currency ?? "XAF";
  return {
    id: r.id, visit_id: idOf(extValue(r, "encounter", "valueReference")),
    facility_id: idOf(extValue(r, "site", "valueReference")) ?? "", invoice_number: or(r.identifier?.[0]?.value),
    status: extValue(r, "local-status", "valueCode"), currency,
    total_minor: minor(r.totalNet, currency), paid_minor: minor(extValue(r, "amount-paid", "valueMoney"), currency),
    discount_minor: minor((r.totalPriceComponent as J[] | undefined)?.find((c) => c.type === "discount")?.amount, currency),
    refunded_minor: minor(extValue(r, "amount-refunded", "valueMoney"), currency),
    issued_at: extValue(r, "issued-at", "valueDateTime"), created_at: extValue(r, "created-at", "valueDateTime") ?? r.date,
    void_reason: or(r.cancelledReason),
    lines: ((r.lineItem ?? []) as J[]).map((l) => ({
      id: l.id, description: l.chargeItemCodeableConcept?.text ?? "",
      unit_price_minor: minor(extValue(l, "unit-price", "valueMoney"), currency),
      quantity: l.priceComponent?.[0]?.factor ?? 1, line_total_minor: minor(l.priceComponent?.[0]?.amount, currency),
    })),
  };
}

/** A patient record Bundle (made by recordToBundle) back into our record. */
export function bundleToRecord(bundle: Bundle): RecordSource {
  const resources = bundle.entry.map((e) => e.resource as Resource);
  const byId = new Map<string, J>(resources.map((r) => [`${r.resourceType}/${r.id}`, r]));
  const of = (type: string) => resources.filter((r) => r.resourceType === type) as J[];
  const observations = of("Observation");
  const vitals = observations.filter((o) => o.category?.[0]?.coding?.[0]?.code === "vital-signs");
  const patient = readPatient(of("Patient")[0]);
  return {
    generated_at: bundle.timestamp ?? "",
    organization: readOrganization(of("Organization")[0]),
    facilities: of("Location").map(readLocation),
    practitioners: of("Practitioner").map(readPractitioner),
    patient,
    allergies: of("AllergyIntolerance").map(readAllergy),
    encounters: of("Encounter").map(readEncounter),
    vitals: readVitals(vitals),
    conditions: of("Condition").map(readCondition),
    medications: of("MedicationRequest").map(readMedication),
    requests: of("ServiceRequest").map(readServiceRequest),
    lab_reports: of("DiagnosticReport").map((r) => readLabReport(r, byId)),
    invoices: of("Invoice").map(readInvoice),
  };
}
