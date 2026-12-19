import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bundleToRecord } from "../../supabase/functions/_shared/fhir/from-fhir";
import type { RecordSource } from "../../supabase/functions/_shared/fhir/source";
import { recordToBundle } from "../../supabase/functions/_shared/fhir/to-fhir";
import { Json, seedDemoClinic, type Driver } from "../../scripts/demo-clinic/seed";
import { fhirErrors } from "../fhir/validate";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";
import { call, DIAGNOSIS, MEDICINE, runClinicDay } from "./fixtures/clinic-day";

/* 11.13 FHIR alignment (docs/feature-specs/11.13-fhir-alignment.md): export rights and audit, lasting ids for note items,
   the read-only API's switch, rights and audit, and the demo clinic through the mapper and the R4 schema. */
afterAll(async () => {
  await pool.end();
});

type Day = Awaited<ReturnType<typeof runClinicDay>>;
let d: Day;
const BASE = "https://example.test/functions/v1/fhir";
const exportSql = "select public.export_patient_fhir($1, $2, $3) as r";
const readSql = "select public.fhir_read($1, $2, $3) as r";
const searchSql = "select public.fhir_search($1, $2, $3) as r";

async function giveRole(org: string, user: string, role: string) {
  await asSuperuser(`insert into membership_roles (organization_id, membership_id, role_id)
    select m.organization_id, m.id, r.id from memberships m, roles r
    where m.organization_id = $1 and m.user_id = $2 and r.key = $3 and r.organization_id is null`, [org, user, role]);
}

/** Exported → FHIR → schema check → back: the record must come back the same. */
function throughFhir(source: RecordSource) {
  const bundle = recordToBundle(source, `${BASE}/${source.organization.id}`);
  const errors = bundle.entry.flatMap((e) => fhirErrors(e.resource).map((x) => `${e.resource.resourceType}/${e.resource.id} ${x}`));
  const back = bundleToRecord(bundle);
  const same = structuredClone(source) as RecordSource & Record<string, unknown>;
  delete same.reason;
  delete same.exported_by;
  for (const r of same.lab_reports) for (const v of r.values) {
    if (v.range && Object.values(v.range).every((x) => x === null)) v.range = null;
  }
  return { bundle, errors: [...errors, ...fhirErrors(bundle)], back, same };
}

beforeAll(async () => {
  d = await runClinicDay("Fhir");
});

describe("FHIR export (11.13)", () => {
  it("needs data.export, patient.record.export and clinical access, all three", async () => {
    // A doctor has clinical access and patient.record.export, but not data.export.
    await expect(asUser(d.doctor.user, exportSql, [d.org, d.patient, "transfer_of_care"])).rejects.toThrow(/PERMISSION_DENIED/);
    // The owner has data.export but no clinical access (ADR 0006).
    await expect(asUser(d.owner, exportSql, [d.org, d.patient, "transfer_of_care"])).rejects.toThrow(/PERMISSION_DENIED/);
    for (const who of [d.reception.user, d.cashier.user, d.nurse.user, d.lab.user]) {
      await expect(asUser(who, exportSql, [d.org, d.patient, "transfer_of_care"])).rejects.toThrow(/PERMISSION_DENIED/);
    }
    await expect(asUser(null, exportSql, [d.org, d.patient, "transfer_of_care"])).rejects.toThrow(/permission denied/);
  });

  it("gives an owner who also consults the whole record, with lasting ids, and audits counts only", async () => {
    await giveRole(d.org, d.owner, "doctor");
    await expect(asUser(d.owner, exportSql, [d.org, d.patient, "curiosity"])).rejects.toThrow(/INVALID_REQUEST/);
    const r = await call<RecordSource & { reason: string }>(d.owner, exportSql, [d.org, d.patient, "transfer_of_care"]);
    expect(r.patient.id).toBe(d.patient);
    expect(r.reason).toBe("transfer_of_care");
    expect(r.encounters.map((e) => e.id)).toContain(d.visitId);
    expect(r.conditions).toMatchObject([{ code: DIAGNOSIS.code, label: DIAGNOSIS.label, certainty: "confirmed", position: 1, note_id: d.note }]);
    expect(r.medications).toMatchObject([{ medicine: MEDICINE.medicine, dose: MEDICINE.dose, note_id: d.note }]);
    // The lab request of the note reached the lab: it is sent once, as the lab order item, with its validated report.
    expect(r.requests).toMatchObject([{ id: d.labItem, source: "lab_order", category: "lab", test: "Goutte épaisse", status: "validated" }]);
    expect(r.lab_reports).toMatchObject([{ id: d.labItem, flag: "abnormal" }]);
    expect(r.vitals.length).toBeGreaterThan(0);
    expect(r.invoices.length).toBeGreaterThan(0);
    expect(r.practitioners.map((p) => p.id)).toContain(d.doctor.membership);

    const events = await asSuperuser<{ summary: Record<string, unknown> }>(
      "select summary from audit_events where organization_id = $1 and action = 'patient.fhir_export' order by seq desc limit 1", [d.org]);
    const summary = events.rows[0]!.summary;
    expect(summary).toMatchObject({ section: "transfer_of_care", conditions: 1, medications: 1, requests: 1, lab_reports: 1 });
    expect(JSON.stringify(summary)).not.toMatch(/Paludisme|B54|Artéméther|Goutte/);
  });

  it("maps to valid FHIR R4 and comes back the same (round trip)", async () => {
    const r = await call<RecordSource>(d.owner, exportSql, [d.org, d.patient, "patient_request"]);
    const t = throughFhir(r);
    expect(t.errors).toEqual([]);
    expect(t.back).toEqual(t.same);
    expect(t.bundle.entry.some((e) => e.resource.resourceType === "DiagnosticReport")).toBe(true);
  });

  it("refuses another clinic's patient and a merged record", async () => {
    const other = await createClinic("Fhir-B");
    await giveRole(other.org, other.owner, "doctor");
    await expect(asUser(other.owner, exportSql, [other.org, d.patient, "patient_request"])).rejects.toThrow(/NOT_FOUND/);
    await expect(asUser(other.owner, exportSql, [d.org, d.patient, "patient_request"])).rejects.toThrow(/PERMISSION_DENIED/);
    const merged = await asSuperuser<{ id: string }>(`insert into patients (organization_id, registered_facility_id, patient_number,
      family_name, given_names, sex, status, merged_into_patient_id) values ($1, $2, 'FHIR-MERGED-1', 'DOUBLON', 'Fictif', 'male', 'merged', $3)
      returning id`, [d.org, d.facility, d.patient]);
    await expect(asUser(d.owner, exportSql, [d.org, merged.rows[0]!.id, "patient_request"])).rejects.toThrow(/PATIENT_MERGED/);
  });
});

describe("lasting ids for diagnoses, medicines and requests (11.13)", () => {
  it("an amendment keeps the id of an unchanged item and gives a new id to a changed one", async () => {
    const items = () => asSuperuser<{ version: number; kind: string; position: number; item_id: string }>(
      "select version, kind, position, item_id from clinical_note_items where note_id = $1 order by version, kind, position", [d.note]);
    const v1 = (await items()).rows;
    expect(v1.map((i) => [i.version, i.kind, i.position])).toEqual([[1, "diagnosis", 1], [1, "prescription", 1], [1, "request", 1]]);

    const note = await asSuperuser<{ row_version: number }>("select row_version from clinical_notes where id = $1", [d.note]);
    const amending = await call<{ row_version: number }>(d.doctor.user, "select public.start_amendment($1, $2, $3, $4, $5) as r",
      [d.org, d.note, note.rows[0]!.row_version, "Ajout d'un diagnostic", key()]);
    const content = await asSuperuser<{ content: Record<string, unknown> }>(
      "select content from clinical_note_versions where note_id = $1 and version = 1", [d.note]);
    const next = { ...content.rows[0]!.content,
      diagnoses: [{ code: "R50", label: "Fièvre", certainty: "provisional" }, { ...DIAGNOSIS }],
      prescriptions: [{ ...MEDICINE, medicine: "Paracétamol", strength: "500 mg" }] };
    await call(d.doctor.user, "select public.sign_note($1, $2, $3, $4, $5) as r", [d.org, d.note, amending.row_version, JSON.stringify(next), key()]);

    const v2 = (await items()).rows.filter((i) => i.version === 2);
    const id = (rows: typeof v1, kind: string, position: number) => rows.find((i) => i.kind === kind && i.position === position)!.item_id;
    // Paludisme moved from first to second place: same Condition.
    expect(id(v2, "diagnosis", 2)).toBe(id(v1, "diagnosis", 1));
    expect(id(v2, "diagnosis", 1)).not.toBe(id(v1, "diagnosis", 1));
    // Another medicine: a new MedicationRequest. The unchanged request keeps its id.
    expect(id(v2, "prescription", 1)).not.toBe(id(v1, "prescription", 1));
    expect(id(v2, "request", 1)).toBe(id(v1, "request", 1));

    // The rows are append-only, and nobody reads them directly.
    await expect(asSuperuser("update clinical_note_items set position = 9 where note_id = $1", [d.note])).rejects.toThrow();
    await expect(asUser(d.doctor.user, "select * from clinical_note_items", [])).rejects.toThrow(/permission denied/);

    const r = await call<RecordSource>(d.owner, exportSql, [d.org, d.patient, "patient_request"]);
    expect(r.conditions.map((c) => [c.label, c.position, c.id])).toEqual([["Fièvre", 1, id(v2, "diagnosis", 1)],
      ["Paludisme", 2, id(v1, "diagnosis", 1)]]);
    const t = throughFhir(r);
    expect(t.errors).toEqual([]);
    expect(t.back).toEqual(t.same);
  });
});

describe("the read-only FHIR API (11.13)", () => {
  it("is off by default, and only the owner turns it on", async () => {
    await expect(asUser(d.reception.user, readSql, [d.org, "Patient", d.patient])).rejects.toThrow(/FHIR_API_OFF/);
    const admin = await addStaff(d.owner, d.org, ["clinic_admin"], "Admin Fictif");
    await expect(asUser(admin.user, "select public.set_fhir_api($1, true, $2) as r", [d.org, key()])).rejects.toThrow(/PERMISSION_DENIED/);
    await expect(asUser(d.reception.user, "select public.set_fhir_api($1, true, $2) as r", [d.org, key()])).rejects.toThrow(/PERMISSION_DENIED/);
    const on = await call<{ enabled: boolean; enabled_at: string; enabled_by: string }>(d.owner,
      "select public.set_fhir_api($1, true, $2) as r", [d.org, key()]);
    expect(on).toMatchObject({ enabled: true, enabled_by: expect.any(String), enabled_at: expect.any(String) });
    expect(await call(admin.user, "select public.get_fhir_api($1) as r", [d.org])).toMatchObject({ enabled: true });
    const audit = await asSuperuser("select 1 from audit_events where organization_id = $1 and action = 'clinic.fhir_api'", [d.org]);
    expect(audit.rowCount).toBe(1);
  });

  it("reads and searches patients and encounters, audited without content", async () => {
    const p = await call<{ items: RecordSource["patient"][] }>(d.reception.user, readSql, [d.org, "Patient", d.patient]);
    expect(p.items).toMatchObject([{ id: d.patient }]);
    const number = p.items[0]!.patient_number;
    const byNumber = await call<{ items: { id: string }[] }>(d.reception.user, searchSql, [d.org, "Patient", { identifier: `x|${number}` }]);
    expect(byNumber.items.map((i) => i.id)).toEqual([d.patient]);
    const encounters = await call<{ items: Record<string, unknown>[] }>(d.nurse.user, searchSql,
      [d.org, "Encounter", { patient: `Patient/${d.patient}`, _count: "5" }]);
    expect(encounters.items.map((e) => e.id)).toContain(d.visitId);
    // No medical content in an encounter.
    expect(Object.keys(encounters.items[0]!)).not.toContain("diagnoses");
    const e = await call<{ items: { id: string }[] }>(d.nurse.user, readSql, [d.org, "Encounter", d.visitId]);
    expect(e.items[0]!.id).toBe(d.visitId);

    const events = await asSuperuser<{ summary: Record<string, unknown> }>(
      "select summary from audit_events where organization_id = $1 and action = 'fhir.read' order by seq", [d.org]);
    expect(events.rows.map((r) => r.summary)).toEqual([
      { resource: "Patient", interaction: "read", results: 1 },
      { resource: "Patient", interaction: "search", results: 1 },
      { resource: "Encounter", interaction: "search", results: encounters.items.length },
      { resource: "Encounter", interaction: "read", results: 1 },
    ]);
  });

  it("refuses bad searches, people without patient.read, other clinics, and stops when turned off", async () => {
    await expect(asUser(d.reception.user, searchSql, [d.org, "Patient", {}])).rejects.toThrow(/INVALID_REQUEST/);
    await expect(asUser(d.reception.user, searchSql, [d.org, "Patient", { name: "a" }])).rejects.toThrow(/INVALID_REQUEST/);
    await expect(asUser(d.reception.user, searchSql, [d.org, "Patient", { name: "zz", _count: "500" }])).rejects.toThrow(/INVALID_REQUEST/);
    await expect(asUser(d.reception.user, searchSql, [d.org, "Encounter", { patient: "nope" }])).rejects.toThrow(/INVALID_REQUEST/);
    await expect(asUser(d.reception.user, readSql, [d.org, "Observation", d.patient])).rejects.toThrow(/INVALID_REQUEST/);
    await expect(asUser(d.store.user, readSql, [d.org, "Patient", d.patient])).rejects.toThrow(/PERMISSION_DENIED/);

    const other = await createClinic("Fhir-C");
    await call(other.owner, "select public.set_fhir_api($1, true, $2) as r", [other.org, key()]);
    await expect(asUser(other.owner, readSql, [other.org, "Patient", d.patient])).rejects.toThrow(/NOT_FOUND/);
    await expect(asUser(other.owner, readSql, [other.org, "Encounter", d.visitId])).rejects.toThrow(/NOT_FOUND/);
    await expect(asUser(other.owner, readSql, [d.org, "Patient", d.patient])).rejects.toThrow(/PERMISSION_DENIED/);
    const none = await call<{ items: unknown[] }>(other.owner, searchSql, [other.org, "Encounter", { patient: d.patient }]);
    expect(none.items).toEqual([]);

    await call(d.owner, "select public.set_fhir_api($1, false, $2) as r", [d.org, key()]);
    await expect(asUser(d.reception.user, readSql, [d.org, "Patient", d.patient])).rejects.toThrow(/FHIR_API_OFF/);
  });

  it("an encounter at a site the person cannot access is not found", async () => {
    await call(d.owner, "select public.set_fhir_api($1, true, $2) as r", [d.org, key()]);
    const site = await asSuperuser<{ id: string }>(
      "insert into facilities (organization_id, name, code, timezone) values ($1, 'Site Fictif B', 'SFB', 'Africa/Douala') returning id", [d.org]);
    const nurseB = await addStaff(d.owner, d.org, ["nurse"], "Infirmier Site B");
    await asSuperuser(`update memberships set all_facilities = false where organization_id = $1 and user_id = $2`, [d.org, nurseB.user]);
    await asSuperuser(`insert into membership_facilities (organization_id, membership_id, facility_id) values ($1, $2, $3)`,
      [d.org, nurseB.membership, site.rows[0]!.id]);
    await expect(asUser(nurseB.user, readSql, [d.org, "Encounter", d.visitId])).rejects.toThrow(/NOT_FOUND/);
    const found = await call<{ items: unknown[] }>(nurseB.user, searchSql, [d.org, "Encounter", { patient: d.patient }]);
    expect(found.items).toEqual([]);
  });
});

// The demo clinic (scripts/demo-clinic): every patient through the export, the mapper, the R4 schema and back.
const sqlOf = (fn: string, args: Record<string, unknown>) => {
  const names = Object.keys(args);
  const values = names.map((n) => (args[n] instanceof Json ? JSON.stringify((args[n] as Json).value) : args[n]));
  return { call: `public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(", ")})`, values };
};
const local: Driver = {
  async createUser(email, fullName) {
    const r = await asSuperuser<{ id: string }>(
      "insert into auth.users (id, email, raw_user_meta_data) values (gen_random_uuid(), $1, $2) returning id", [email, { full_name: fullName }]);
    return r.rows[0]!.id;
  },
  async call<T>(userId: string, fn: string, args: Record<string, unknown>) {
    const q = sqlOf(fn, args);
    return asUser<{ r: T }>(userId, `select ${q.call} as r`, q.values).then((r) => r.rows[0]!.r);
  },
  async rows<T>(userId: string, fn: string, args: Record<string, unknown>) {
    const q = sqlOf(fn, args);
    return asUser(userId, `select * from ${q.call}`, q.values).then((r) => r.rows as T[]);
  },
};

describe("the demo clinic as FHIR (11.13)", () => {
  it("exports every patient as valid FHIR R4 that comes back the same", async () => {
    const demo = await seedDemoClinic(local, { tag: `f${Date.now().toString(36)}` });
    const owner = demo.users.owner.userId;
    await giveRole(demo.organizationId, owner, "doctor");
    const patients = await asSuperuser<{ id: string }>("select id from patients where organization_id = $1 order by patient_number",
      [demo.organizationId]);
    expect(patients.rows.length).toBe(10);
    let resources = 0;
    for (const p of patients.rows) {
      const r = await call<RecordSource>(owner, exportSql, [demo.organizationId, p.id, "other"]);
      const t = throughFhir(r);
      expect({ patient: p.id, errors: t.errors }).toEqual({ patient: p.id, errors: [] });
      expect(t.back).toEqual(t.same);
      resources += t.bundle.entry.length;
    }
    expect(resources).toBeGreaterThan(60);
  });
});
