// 11.13: checks FHIR resources against the official HL7 FHIR R4 (4.0.1) JSON schema (tests only). See README.md here.
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import Ajv, { type ValidateFunction } from "ajv";
import draft06 from "ajv/dist/refs/json-schema-draft-06.json" with { type: "json" };

const SCHEMA_ID = "http://hl7.org/fhir/json-schema/4.0";
let ajv: Ajv | null = null;
const compiled = new Map<string, ValidateFunction>();

function instance(): Ajv {
  if (ajv) return ajv;
  const schema = JSON.parse(gunzipSync(readFileSync(new URL("./fhir.r4.schema.json.gz", import.meta.url))).toString("utf8"));
  // The schema is draft-06 with "id" (not "$id") at its root and an OpenAPI "discriminator": not strict.
  // Ajv 8 reads "$id" only: the draft-04 style "id" is moved so that "#/definitions/..." references resolve.
  schema.$id = schema.id;
  delete schema.id;
  ajv = new Ajv({ strict: false, allErrors: true, validateSchema: false });
  ajv.addMetaSchema(draft06);
  ajv.addSchema(schema);
  return ajv;
}

/** The errors of `resource` as a FHIR R4 `type` (default: its resourceType); empty when valid. */
export function fhirErrors(resource: { resourceType: string }, type = resource.resourceType): string[] {
  let validate = compiled.get(type);
  if (!validate) {
    const found = instance().getSchema(`${SCHEMA_ID}#/definitions/${type}`);
    if (!found) throw new Error(`No FHIR R4 definition for ${type}`);
    validate = found;
    compiled.set(type, validate);
  }
  if (validate(resource)) return [];
  return (validate.errors ?? []).map((e) => `${e.instancePath || "/"} ${e.message ?? ""} ${JSON.stringify(e.params)}`);
}
