import { describe, expect, it } from "vitest";
import { handleFhir, type Deps } from "../../supabase/functions/fhir/handler";
import { fhirErrors } from "../fhir/validate";
import { IDS, sampleRecord } from "./fhir-fixture";

// 11.13: the read-only FHIR API handler, with the database replaced by a fake. Synthetic data only.
const BASE = "https://project.example.test/functions/v1/fhir";
const record = sampleRecord();

function fake(options: { user?: string | null; error?: string } = {}) {
  const calls: { name: string; params: Record<string, unknown> }[] = [];
  const deps: Deps = {
    callerUserId: async () => (options.user === undefined ? "user-1" : options.user),
    async callerRpc(name, params) {
      calls.push({ name, params });
      if (options.error) return { data: null, error: { message: options.error } };
      const items = params.p_resource === "Patient" ? [record.patient] : record.encounters;
      return { data: { organization: record.organization, items: name === "fhir_read" ? items.slice(0, 1) : items }, error: null };
    },
  };
  return { deps, calls };
}
const get = (path: string, deps: Deps, method = "GET") => handleFhir(method, new URL(`${BASE}/${path}`), BASE, deps);

describe("FHIR API (11.13)", () => {
  it("reads a Patient and an Encounter as valid FHIR R4, as the signed-in person", async () => {
    const f = fake();
    const patient = await get(`${IDS.ORG}/Patient/${IDS.PATIENT}`, f.deps);
    expect(patient.status).toBe(200);
    expect(patient.body).toMatchObject({ resourceType: "Patient", id: IDS.PATIENT });
    expect(fhirErrors(patient.body as never)).toEqual([]);
    const encounter = await get(`${IDS.ORG}/Encounter/${IDS.VISIT1}`, f.deps);
    expect(encounter.body).toMatchObject({ resourceType: "Encounter", status: "finished" });
    // The API sends no medical content: no diagnoses on the Encounter.
    expect(encounter.body).not.toHaveProperty("diagnosis");
    expect(f.calls).toEqual([
      { name: "fhir_read", params: { p_organization_id: IDS.ORG, p_resource: "Patient", p_id: IDS.PATIENT } },
      { name: "fhir_read", params: { p_organization_id: IDS.ORG, p_resource: "Encounter", p_id: IDS.VISIT1 } },
    ]);
  });

  it("searches and answers a searchset Bundle", async () => {
    const f = fake();
    const r = await get(`${IDS.ORG}/Encounter?patient=Patient/${IDS.PATIENT}&_count=5`, f.deps);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ resourceType: "Bundle", type: "searchset", total: 2 });
    expect(fhirErrors(r.body as never)).toEqual([]);
    expect(f.calls[0]).toEqual({ name: "fhir_search",
      params: { p_organization_id: IDS.ORG, p_resource: "Encounter", p_params: { patient: `Patient/${IDS.PATIENT}`, _count: "5" } } });
    const p = await get(`${IDS.ORG}/Patient?identifier=AKW-000123`, f.deps);
    expect((p.body.entry as unknown[]).length).toBe(1);
  });

  it("answers metadata with a valid CapabilityStatement", async () => {
    const r = await get(`${IDS.ORG}/metadata`, fake().deps);
    expect(r.body).toMatchObject({ resourceType: "CapabilityStatement", fhirVersion: "4.0.1" });
    expect(fhirErrors(r.body as never)).toEqual([]);
  });

  it("refuses: anonymous, writes, unknown addresses and search parameters", async () => {
    expect((await get(`${IDS.ORG}/Patient/${IDS.PATIENT}`, fake({ user: null }).deps)).status).toBe(401);
    expect((await get(`${IDS.ORG}/Patient`, fake().deps, "POST")).status).toBe(405);
    expect((await get(`not-a-clinic/Patient/${IDS.PATIENT}`, fake().deps)).status).toBe(404);
    expect((await get(`${IDS.ORG}/Observation/${IDS.PATIENT}`, fake().deps)).status).toBe(404);
    expect((await get(`${IDS.ORG}/Patient/not-an-id`, fake().deps)).status).toBe(404);
    const unknown = await get(`${IDS.ORG}/Patient?birthdate=1990`, fake().deps);
    expect(unknown).toMatchObject({ status: 400, body: { resourceType: "OperationOutcome" } });
    expect(fhirErrors(unknown.body as never)).toEqual([]);
  });

  it("turns the database's refusals into OperationOutcomes", async () => {
    const off = await get(`${IDS.ORG}/Patient/${IDS.PATIENT}`, fake({ error: "FHIR_API_OFF" }).deps);
    expect(off).toMatchObject({ status: 403, body: { issue: [{ code: "forbidden" }] } });
    expect((await get(`${IDS.ORG}/Patient/${IDS.PATIENT}`, fake({ error: "NOT_FOUND" }).deps)).status).toBe(404);
    expect((await get(`${IDS.ORG}/Patient?name=a`, fake({ error: "INVALID_REQUEST" }).deps)).status).toBe(400);
    expect((await get(`${IDS.ORG}/Patient/${IDS.PATIENT}`, fake({ error: "boom" }).deps)).status).toBe(500);
  });
});
