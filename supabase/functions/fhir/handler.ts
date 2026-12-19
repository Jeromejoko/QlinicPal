// 11.13: the read-only FHIR R4 API (docs/feature-specs/11.13-fhir-alignment.md, docs/fhir-mapping.md).
//   GET /fhir/<clinic id>/metadata
//   GET /fhir/<clinic id>/Patient/<id>          GET /fhir/<clinic id>/Patient?identifier=…|name=…&_count=…
//   GET /fhir/<clinic id>/Encounter/<id>        GET /fhir/<clinic id>/Encounter?patient=…&_count=…
// Every call runs as the signed-in person (their token): the database checks that the clinic turned the API on, the
// person's rights and sites, and writes the audit event. Free of Deno and Supabase imports so it can be unit-tested.
// Never logs patient data.
import { encounterResource, patientResource, searchBundle, type Resource } from "../_shared/fhir/to-fhir.ts";
import type { SourceEncounter, SourceOrganization, SourcePatient } from "../_shared/fhir/source.ts";

export interface RpcResult { data: unknown; error: { message: string } | null }
export interface Deps {
  callerUserId(): Promise<string | null>;
  callerRpc(name: string, params: Record<string, unknown>): Promise<RpcResult>;
}
export interface Reply { status: number; body: Record<string, unknown> }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SEARCH_PARAMS: Record<string, string[]> = { Patient: ["identifier", "name", "_count"], Encounter: ["patient", "_count"] };
const KNOWN = ["FHIR_API_OFF", "PERMISSION_DENIED", "MFA_REQUIRED", "NOT_FOUND", "INVALID_REQUEST"];

/** An OperationOutcome, the FHIR way to answer an error. */
export function outcome(status: number, code: string, diagnostics: string): Reply {
  return { status, body: { resourceType: "OperationOutcome", issue: [{ severity: "error", code, diagnostics }] } };
}

function fromDatabase(message: string): Reply {
  const known = KNOWN.find((k) => message.includes(k));
  if (known === "FHIR_API_OFF") return outcome(403, "forbidden", "FHIR_API_OFF: this clinic has not turned on FHIR read access");
  if (known === "PERMISSION_DENIED" || known === "MFA_REQUIRED") return outcome(403, "forbidden", known);
  if (known === "NOT_FOUND") return outcome(404, "not-found", "NOT_FOUND");
  if (known === "INVALID_REQUEST") return outcome(400, "invalid", "INVALID_REQUEST");
  return outcome(500, "exception", "INTERNAL");
}

export function capabilityStatement(base: string): Record<string, unknown> {
  return {
    resourceType: "CapabilityStatement", status: "active", date: "2027-03-01", kind: "instance",
    software: { name: "QlinicPal" }, implementation: { description: "QlinicPal read-only FHIR API", url: base },
    fhirVersion: "4.0.1", format: ["json"],
    rest: [{
      mode: "server",
      security: { description: "Sign in with a QlinicPal staff account and send its token as 'Authorization: Bearer'. The clinic's owner turns this access on in Settings." },
      resource: [
        { type: "Patient", interaction: [{ code: "read" }, { code: "search-type" }],
          searchParam: [{ name: "identifier", type: "token" }, { name: "name", type: "string" }] },
        { type: "Encounter", interaction: [{ code: "read" }, { code: "search-type" }],
          searchParam: [{ name: "patient", type: "reference" }] },
      ],
    }],
  };
}

interface Answer { organization: SourceOrganization; items: unknown[] }

const toResource = (type: string, organizationId: string, item: unknown): Resource =>
  type === "Patient" ? patientResource(item as SourcePatient, organizationId) : encounterResource(item as SourceEncounter, organizationId);

/** `publicBase`: the function's public address (…/functions/v1/fhir). */
export async function handleFhir(method: string, url: URL, publicBase: string, deps: Deps): Promise<Reply> {
  if (method !== "GET") return outcome(405, "not-supported", "Only GET: this API is read-only");
  if (!(await deps.callerUserId())) return outcome(401, "login", "Sign in first");

  // The path after ".../fhir/".
  const parts = url.pathname.split("/").filter(Boolean);
  const at = parts.lastIndexOf("fhir");
  const [organizationId, type, id, ...rest] = at >= 0 ? parts.slice(at + 1) : [];
  if (!organizationId || !UUID.test(organizationId) || rest.length > 0) return outcome(404, "not-found", "Unknown address");
  const base = `${publicBase}/${organizationId}`;
  if (type === "metadata" && !id) return { status: 200, body: capabilityStatement(base) };
  if (type !== "Patient" && type !== "Encounter") return outcome(404, "not-supported", "Only Patient and Encounter");

  if (id) {
    if (!UUID.test(id) || [...url.searchParams.keys()].length > 0) return outcome(404, "not-found", "NOT_FOUND");
    const r = await deps.callerRpc("fhir_read", { p_organization_id: organizationId, p_resource: type, p_id: id });
    if (r.error) return fromDatabase(r.error.message);
    const answer = r.data as Answer;
    return { status: 200, body: toResource(type, organizationId, answer.items[0]) };
  }

  const params: Record<string, string> = {};
  for (const [key, value] of url.searchParams) {
    if (!SEARCH_PARAMS[type]!.includes(key) || key in params) return outcome(400, "not-supported", `Search parameter not supported: ${key}`);
    params[key] = value;
  }
  const r = await deps.callerRpc("fhir_search", { p_organization_id: organizationId, p_resource: type, p_params: params });
  if (r.error) return fromDatabase(r.error.message);
  const answer = r.data as Answer;
  const self = `${base}/${type}${url.search}`;
  return { status: 200, body: searchBundle(base, self, answer.items.map((item) => toResource(type, organizationId, item))) as unknown as Record<string, unknown> };
}
