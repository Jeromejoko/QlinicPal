import { describe, expect, it } from "vitest";
import { bundleToRecord } from "../../supabase/functions/_shared/fhir/from-fhir";
import { encounterResource, money, patientResource, recordToBundle, type Bundle, type Resource } from "../../supabase/functions/_shared/fhir/to-fhir";
import type { RecordSource } from "../../supabase/functions/_shared/fhir/source";
import { fhirErrors } from "../fhir/validate";
import { IDS, sampleRecord } from "./fhir-fixture";

// 11.13 (docs/fhir-mapping.md): the mapping makes valid FHIR R4 and loses nothing. Synthetic data only.
const BASE = "https://example.test/functions/v1/fhir/clinic";

/** Every "reference" in a resource, at any depth. */
function references(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((v) => references(v, out));
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (k === "reference" && typeof v === "string") out.push(v);
      else references(v, out);
    }
  }
  return out;
}

/** An empty reference range is the same as none (the lab stores both). */
function normalized(s: RecordSource): RecordSource {
  const copy = structuredClone(s);
  for (const r of copy.lab_reports) {
    for (const v of r.values) {
      if (v.range && Object.values(v.range).every((x) => x === null)) v.range = null;
    }
  }
  return copy;
}

describe("FHIR R4 mapping (11.13)", () => {
  const record = sampleRecord();
  const bundle = recordToBundle(record, BASE);

  it("makes a Bundle that is valid FHIR R4, and each resource is valid on its own", () => {
    for (const e of bundle.entry) expect({ id: e.resource.id, errors: fhirErrors(e.resource) }).toEqual({ id: e.resource.id, errors: [] });
    expect(fhirErrors(bundle)).toEqual([]);
    expect(new Set(bundle.entry.map((e) => e.resource.resourceType))).toEqual(new Set(["Patient", "Organization", "Location",
      "Practitioner", "AllergyIntolerance", "Encounter", "Observation", "Condition", "MedicationRequest", "ServiceRequest",
      "DiagnosticReport", "Invoice"]));
  });

  it("the schema check is real: a wrong code, a badly written date or an unknown element is refused", () => {
    const patient = patientResource(record.patient, IDS.ORG);
    expect(fhirErrors({ ...patient, gender: "woman" } as Resource)).not.toEqual([]);
    expect(fhirErrors({ ...patient, birthDate: "01/06/1990" } as Resource)).not.toEqual([]);
    expect(fhirErrors({ ...encounterResource(record.encounters[0]!, IDS.ORG), ticket: "C-004" } as Resource)).not.toEqual([]);
    expect(fhirErrors({ ...bundle, type: "folder" } as Bundle)).not.toEqual([]);
  });

  it("round trip: FHIR back to our data gives the same record", () => {
    expect(bundleToRecord(bundle)).toEqual(normalized(record));
  });

  it("round trip of a merged patient, and a record with nothing but the patient", () => {
    const small: RecordSource = { ...sampleRecord(), allergies: [], encounters: [], vitals: [], conditions: [], medications: [],
      requests: [], lab_reports: [], invoices: [], practitioners: [] };
    small.patient = { ...small.patient, status: "merged", merged_into_id: IDS.VISIT2, identifiers: [], contacts: [], date_of_birth: null,
      dob_is_estimated: false, phone_primary: null, phone_secondary: null, address_text: null, city: null, occupation: null,
      preferred_language: null };
    const b = recordToBundle(small, BASE);
    expect(fhirErrors(b)).toEqual([]);
    expect(bundleToRecord(b)).toEqual(small);
    const p = b.entry[0]!.resource;
    expect(p).toMatchObject({ active: false, link: [{ type: "replaced-by", other: { reference: `Patient/${IDS.VISIT2}` } }] });
  });

  it("every reference points to a resource in the Bundle", () => {
    const present = new Set(bundle.entry.map((e) => `${e.resource.resourceType}/${e.resource.id}`));
    const all = bundle.entry.flatMap((e) => references(e.resource));
    expect(all.length).toBeGreaterThan(50);
    expect(all.filter((r) => !present.has(r))).toEqual([]);
    for (const e of bundle.entry) expect(e.fullUrl).toBe(`${BASE}/${e.resource.resourceType}/${e.resource.id}`);
  });

  it("writes no empty values, which FHIR forbids", () => {
    const text = JSON.stringify(bundle);
    expect(text).not.toMatch(/:null|:""|:\[\]|:\{\}/);
  });

  it("uses the standard codes: LOINC vital signs, ICD-10, UCUM, and money in major units", () => {
    const of = (type: string) => bundle.entry.map((e) => e.resource).filter((r) => r.resourceType === type);
    const vitals = of("Observation").filter((o) => JSON.stringify(o).includes("vital-signs"));
    // Set 1: 9 measures (blood pressure is one panel); set 2 (struck): temperature only.
    expect(vitals.length).toBe(10);
    expect(vitals.find((o) => o.id.endsWith("-bp"))).toMatchObject({
      code: { coding: [{ system: "http://loinc.org", code: "85354-9" }] },
      component: [{ valueQuantity: { value: 128, code: "mm[Hg]" } }, { valueQuantity: { value: 82 } }],
    });
    expect(vitals.find((o) => o.id === `${record.vitals[1]!.id}-temperature`)).toMatchObject({ status: "entered-in-error" });
    expect(of("Condition")[0]).toMatchObject({ code: { coding: [{ system: "http://hl7.org/fhir/sid/icd-10", code: "B54" }] } });
    expect(of("Encounter")[0]).toMatchObject({ diagnosis: [{ rank: 1 }, { rank: 2 }], status: "finished" });
    expect(of("Invoice")[0]).toMatchObject({ totalNet: { value: 13500, currency: "XAF" }, status: "issued" });
    expect(money(12345, "EUR")).toEqual({ value: 123.45, currency: "EUR" });
    expect(money(13500, "XAF")).toEqual({ value: 13500, currency: "XAF" });
  });

  it("a lab request the lab received is one ServiceRequest, and its validated result is the DiagnosticReport", () => {
    const report = bundle.entry.find((e) => e.resource.resourceType === "DiagnosticReport")!.resource;
    expect(report).toMatchObject({ basedOn: [{ reference: `ServiceRequest/${report.id}` }], status: "final",
      conclusionCode: [{ coding: [{ code: "A" }] }] });
    expect((report.result as unknown[]).length).toBe(4);
  });
});
