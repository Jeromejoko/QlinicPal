import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Synthetic people only.
const DOCUMENTS = [{ type: "national_id", value: "CM-77" }, { type: "other", value: "Card 9" }];
const register = (user: string, org: string, facility: string, family = "Testa", ids = DOCUMENTS) =>
  asUser<{ r: { patient_id: string; patient_number: string } }>(user,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', '1990-05-14', null, '+237699000001', '+237677000002', 'Rue des Tests', 'Douala', 'fr', 'Teacher', $4, $5) as r",
    [org, facility, family, JSON.stringify(ids), key()])
    .then((r) => r.rows[0]!.r);
const open = (user: string, org: string, patient: string) =>
  asUser<{ r: Record<string, unknown> }>(user, "select public.open_patient_record($1, $2) as r", [org, patient]).then((r) => r.rows[0]!.r);
const openings = (org: string, patient: string) =>
  asSuperuser<{ actor_user_id: string; facility_id: string; summary: Record<string, unknown> }>(
    "select actor_user_id, facility_id, summary from audit_events where organization_id = $1 and entity_id = $2 and action = 'patient.open' order by seq",
    [org, patient]).then((r) => r.rows);

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = (await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception")).user;
  const patient = await register(reception, c.org, c.facility);
  return { ...c, reception, patient };
}

describe("patient profile (02.05) and logged openings (D7)", () => {
  it("opening a record returns every detail and logs who opened it, with the number only", async () => {
    const c = await clinic("Prof-Open");
    const r = await open(c.reception, c.org, c.patient.patient_id);
    expect(r).toMatchObject({
      patient_number: c.patient.patient_number, family_name: "Testa", given_names: "Synthia", sex: "female",
      date_of_birth: "1990-05-14", dob_is_estimated: false, phone_primary: "+237699000001", phone_secondary: "+237677000002",
      address_text: "Rue des Tests", city: "Douala", preferred_language: "fr", occupation: "Teacher", status: "active",
      registered_by: "Aline Reception", merged_into_number: null, row_version: 1,
    });
    expect(r.registered_site).toMatchObject({ id: c.facility, timezone: "Africa/Douala" });
    expect((r.identifiers as { type: string; value: string }[]).map((i) => [i.type, i.value]))
      .toEqual([["national_id", "CM-77"], ["other", "Card 9"]]);
    const log = await openings(c.org, c.patient.patient_id);
    expect(log).toEqual([{ actor_user_id: c.reception, facility_id: c.facility, summary: { patient_number: c.patient.patient_number } }]);
    await open(c.owner, c.org, c.patient.patient_id);
    expect((await openings(c.org, c.patient.patient_id)).map((e) => e.actor_user_id)).toEqual([c.reception, c.owner]);
  });

  it("the audit chain stays intact after openings", async () => {
    const c = await clinic("Prof-Chain");
    await open(c.reception, c.org, c.patient.patient_id);
    await open(c.reception, c.org, c.patient.patient_id);
    const { rows } = await asSuperuser<{ ok: boolean }>("select private.verify_audit_chain($1) as ok", [c.org]);
    expect(rows[0]!.ok).toBe(true);
  });

  it("the tables can no longer be read directly, so an opening cannot skip the log", async () => {
    const c = await clinic("Prof-Direct");
    await expect(asUser(c.reception, "select * from patients")).rejects.toThrow(/permission denied/);
    await expect(asUser(c.reception, "select * from patient_identifiers")).rejects.toThrow(/permission denied/);
  });

  it("only roles with patient.read can open; other clinics and unknown ids get nothing, and nothing is logged", async () => {
    const c = await clinic("Prof-Perm");
    const other = await clinic("Prof-Other");
    for (const role of ["cashier", "nurse", "doctor"]) {
      const user = (await addStaff(c.owner, c.org, [role], role)).user;
      await expect(open(user, c.org, c.patient.patient_id)).resolves.toMatchObject({ family_name: "Testa" });
    }
    for (const role of ["lab_technician", "clinic_admin", "inventory_officer"]) {
      const user = (await addStaff(c.owner, c.org, [role], role)).user;
      await expect(open(user, c.org, c.patient.patient_id)).rejects.toThrow("PERMISSION_DENIED");
    }
    await expect(open(other.reception, c.org, c.patient.patient_id)).rejects.toThrow("PERMISSION_DENIED");
    // Asking for clinic A's patient through clinic B's id.
    await expect(open(other.reception, other.org, c.patient.patient_id)).rejects.toThrow("NOT_FOUND");
    await expect(open(c.reception, c.org, "00000000-0000-0000-0000-000000000000")).rejects.toThrow("NOT_FOUND");
    await expect(asUser(null, "select public.open_patient_record($1, $2)", [c.org, c.patient.patient_id])).rejects.toThrow(/permission denied/);
    expect(await openings(c.org, c.patient.patient_id)).toHaveLength(3);
    expect(await openings(other.org, c.patient.patient_id)).toHaveLength(0);
  });

  it("owners see who opened a record; staff without audit access do not", async () => {
    const c = await clinic("Prof-Access");
    await open(c.reception, c.org, c.patient.patient_id);
    const { rows } = await asUser<{ actor_name: string; action: string }>(c.owner,
      "select * from public.list_patient_access($1, $2)", [c.org, c.patient.patient_id]);
    expect(rows.map((r) => [r.action, r.actor_name])).toEqual([["patient.open", "Aline Reception"], ["patient.register", "Aline Reception"]]);
    const admin = (await addStaff(c.owner, c.org, ["clinic_admin"], "Admin")).user;
    expect((await asUser(admin, "select * from public.list_patient_access($1, $2)", [c.org, c.patient.patient_id])).rowCount).toBe(2);
    await expect(asUser(c.reception, "select * from public.list_patient_access($1, $2)", [c.org, c.patient.patient_id]))
      .rejects.toThrow("PERMISSION_DENIED");
    const other = await createClinic("Prof-Access-B");
    await expect(asUser(other.owner, "select * from public.list_patient_access($1, $2)", [c.org, c.patient.patient_id]))
      .rejects.toThrow("PERMISSION_DENIED");
    expect((await asUser(other.owner, "select * from public.list_patient_access($1, $2)", [other.org, c.patient.patient_id])).rowCount).toBe(0);
  });

  it("a merged record still opens and says where it went", async () => {
    const c = await clinic("Prof-Merged");
    const kept = await register(c.reception, c.org, c.facility, "Kept", []);
    await asSuperuser("update patients set status = 'merged', merged_into_patient_id = $2 where id = $1", [c.patient.patient_id, kept.patient_id]);
    expect(await open(c.reception, c.org, c.patient.patient_id)).toMatchObject({ status: "merged", merged_into_number: kept.patient_number });
  });
});
