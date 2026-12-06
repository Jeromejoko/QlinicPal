import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Synthetic people only.
interface PatientInput {
  family?: string; given?: string; sex?: string; dob?: string | null; age?: number | null;
  phone?: string | null; phone2?: string | null; address?: string | null; city?: string | null;
  lang?: string | null; occupation?: string | null; ids?: { type: string; value: string }[];
}
const register = (user: string, org: string, facility: string, p: PatientInput = {}, idem = key()) =>
  asUser<{ r: { patient_id: string; patient_number: string } }>(user,
    "select public.register_patient($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) as r",
    [org, facility, p.family ?? "Testa", p.given ?? "Synthia", p.sex ?? "female", p.dob ?? null, p.age ?? null,
     p.phone ?? null, p.phone2 ?? null, p.address ?? null, p.city ?? null, p.lang ?? null, p.occupation ?? null,
     JSON.stringify(p.ids ?? []), idem]).then((r) => r.rows[0]!.r);

async function clinicWithReceptionist(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], `Reception ${label}`);
  const code = (await asSuperuser<{ code: string }>("select code from facilities where id = $1", [c.facility])).rows[0]!.code;
  return { ...c, reception: reception.user, code };
}

describe("registering patients (02.01, 02.02)", () => {
  it("a receptionist registers a patient; numbers follow the site code and count up", async () => {
    const c = await clinicWithReceptionist("Pat-A");
    const first = await register(c.reception, c.org, c.facility, {
      family: "  Ngo   Testa ", given: "Hélène Synthia", dob: "1990-05-14", phone: "+237699000001",
      city: "Douala", lang: "fr", ids: [{ type: "national_id", value: "cm-1234 567" }],
    });
    const second = await register(c.reception, c.org, c.facility, { family: "Testo", given: "Paul", sex: "male", age: 40 });
    expect(first.patient_number).toBe(`${c.code}-000001`);
    expect(second.patient_number).toBe(`${c.code}-000002`);
    const { rows } = await asUser<Record<string, unknown>>(c.reception,
      "select family_name, given_names, search_name, date_of_birth::text as dob, dob_is_estimated, city from patients order by patient_number");
    expect(rows[0]).toMatchObject({ family_name: "Ngo Testa", given_names: "Hélène Synthia", search_name: "ngo testa helene synthia",
      dob: "1990-05-14", dob_is_estimated: false, city: "Douala" });
    expect(rows[1]).toMatchObject({ dob_is_estimated: true });
    expect(new Date().getFullYear() - Number(String(rows[1]!.dob).slice(0, 4))).toBe(40);
  });

  it("the audit trail records the number, never the name, phone or document", async () => {
    const c = await clinicWithReceptionist("Pat-Audit");
    await register(c.reception, c.org, c.facility, { family: "Secretname", phone: "+237699000777", ids: [{ type: "passport", value: "PZ998877" }] });
    const { rows } = await asSuperuser<{ summary: unknown }>("select summary from audit_events where organization_id = $1 and action = 'patient.register'", [c.org]);
    const text = JSON.stringify(rows);
    expect(rows).toHaveLength(1);
    expect(text).toContain(`${c.code}-000001`);
    expect(text).not.toMatch(/Secretname|699000777|PZ998877/);
  });

  it("retrying the same request registers once", async () => {
    const c = await clinicWithReceptionist("Pat-Idem");
    const idem = key();
    const a = await register(c.reception, c.org, c.facility, {}, idem);
    const b = await register(c.reception, c.org, c.facility, {}, idem);
    expect(b).toEqual(a);
    expect((await asSuperuser("select 1 from patients where organization_id = $1", [c.org])).rowCount).toBe(1);
  });

  it("a failed registration does not use up a number", async () => {
    const c = await clinicWithReceptionist("Pat-Gap");
    await expect(register(c.reception, c.org, c.facility, { phone: "699000001" })).rejects.toThrow("INVALID_PHONE");
    expect((await register(c.reception, c.org, c.facility)).patient_number).toBe(`${c.code}-000001`);
  });

  it("refuses invalid details", async () => {
    const c = await clinicWithReceptionist("Pat-Bad");
    const r = (p: PatientInput) => register(c.reception, c.org, c.facility, p);
    await expect(r({ family: " " })).rejects.toThrow("INVALID_NAME");
    await expect(r({ sex: "x" })).rejects.toThrow("INVALID_SEX");
    await expect(r({ dob: "2999-01-01" })).rejects.toThrow("INVALID_DATE_OF_BIRTH");
    await expect(r({ age: 200 })).rejects.toThrow("INVALID_DATE_OF_BIRTH");
    await expect(r({ dob: "2000-01-01", age: 20 })).rejects.toThrow("DOB_OR_AGE");
    await expect(r({ lang: "de" })).rejects.toThrow("INVALID_LOCALE");
    await expect(r({ ids: [{ type: "driving_licence", value: "X1" }] })).rejects.toThrow("INVALID_IDENTIFIER_TYPE");
    await expect(r({ ids: [{ type: "passport", value: "X" }] })).rejects.toThrow("INVALID_IDENTIFIER");
  });

  it("a date of birth is optional unless the clinic requires it (D4)", async () => {
    const c = await clinicWithReceptionist("Pat-D4");
    await register(c.reception, c.org, c.facility, {});
    const v = (await asSuperuser<{ v: number }>("select row_version as v from organizations where id = $1", [c.org])).rows[0]!.v;
    await asUser(c.owner, "select public.update_patient_settings($1, $2, true, $3, $4)",
      [c.org, v, ["national_id", "passport"], key()]);
    await expect(register(c.reception, c.org, c.facility, {})).rejects.toThrow("DATE_OF_BIRTH_REQUIRED");
    await register(c.reception, c.org, c.facility, { age: 30 });
    // Identifier types the clinic switched off are refused (D5).
    await expect(register(c.reception, c.org, c.facility, { age: 30, ids: [{ type: "insurance_number", value: "INS-1" }] }))
      .rejects.toThrow("INVALID_IDENTIFIER_TYPE");
    const audit = await asSuperuser("select 1 from audit_events where organization_id = $1 and action = 'organization.patient_settings_update'", [c.org]);
    expect(audit.rowCount).toBe(1);
  });

  it("the same identity document cannot be registered for two patients of a clinic", async () => {
    const c = await clinicWithReceptionist("Pat-Ident");
    const other = await clinicWithReceptionist("Pat-Ident-B");
    await register(c.reception, c.org, c.facility, { ids: [{ type: "national_id", value: "AB 123-456" }] });
    await expect(register(c.reception, c.org, c.facility, { family: "Else", ids: [{ type: "national_id", value: "ab123456" }] }))
      .rejects.toThrow("IDENTIFIER_TAKEN");
    // Another clinic is a separate registry; "other" documents may repeat.
    await register(other.reception, other.org, other.facility, { ids: [{ type: "national_id", value: "AB123456" }] });
    await register(c.reception, c.org, c.facility, { ids: [{ type: "other", value: "Card 1" }] });
    await register(c.reception, c.org, c.facility, { ids: [{ type: "other", value: "Card 1" }] });
  });

  it("if a site code is reused, a number already taken is skipped, never given twice", async () => {
    const c = await clinicWithReceptionist("Pat-Reuse");
    const second = (await asSuperuser<{ id: string }>(
      "insert into facilities (organization_id, name, code) values ($1, 'Annexe', 'ANX') returning id", [c.org])).rows[0]!.id;
    await register(c.reception, c.org, c.facility); // <code>-000001
    // The main site takes a new code, and the annex takes the old one.
    await asSuperuser("update facilities set code = 'NEWC' where id = $1", [c.facility]);
    await asSuperuser("update facilities set code = $2 where id = $1", [second, c.code]);
    expect((await register(c.reception, c.org, second)).patient_number).toBe(`${c.code}-000002`);
  });
});

describe("who can see and register patients", () => {
  it("roles follow the permission table; lab sees no full records", async () => {
    const c = await clinicWithReceptionist("Pat-Roles");
    await register(c.reception, c.org, c.facility);
    const can = async (roles: string[]) => {
      const s = await addStaff(c.owner, c.org, roles, roles.join("+"));
      const read = (await asUser(s.user, "select 1 from patients")).rowCount;
      const ids = (await asUser(s.user, "select 1 from patient_identifiers")).rowCount;
      const create = await register(s.user, c.org, c.facility, { family: roles[0] }).then(() => true, () => false);
      return { read: read! > 0, ids: ids === 0 ? "none-or-empty" : "rows", create };
    };
    expect(await can(["nurse"])).toMatchObject({ read: true, create: true });
    expect(await can(["doctor"])).toMatchObject({ read: true, create: true });
    expect(await can(["cashier"])).toMatchObject({ read: true, create: false });
    expect(await can(["lab_technician"])).toMatchObject({ read: false, create: false });
    expect(await can(["inventory_officer"])).toMatchObject({ read: false, create: false });
    expect(await can(["clinic_admin"])).toMatchObject({ read: false, create: false });
    // The owner sees demographics but does not register patients.
    expect((await asUser(c.owner, "select 1 from patients")).rowCount).toBeGreaterThan(0);
    await expect(register(c.owner, c.org, c.facility)).rejects.toThrow("PERMISSION_DENIED");
  });

  it("other clinics see nothing and cannot register into, or with, another clinic's site", async () => {
    const a = await clinicWithReceptionist("Pat-Iso-A");
    const b = await clinicWithReceptionist("Pat-Iso-B");
    await register(a.reception, a.org, a.facility, { family: "Onlyina", ids: [{ type: "passport", value: "ISO123" }] });
    expect((await asUser(b.reception, "select 1 from patients where organization_id = $1", [a.org])).rowCount).toBe(0);
    expect((await asUser(b.reception, "select 1 from patient_identifiers where organization_id = $1", [a.org])).rowCount).toBe(0);
    await expect(register(b.reception, a.org, a.facility)).rejects.toThrow("PERMISSION_DENIED");
    await expect(register(b.reception, b.org, a.facility)).rejects.toThrow("NOT_FOUND");
    await expect(asUser(b.reception, "select * from public.find_similar_patients($1, 'Onlyina', 'Synthia', null, null)", [a.org]))
      .rejects.toThrow("PERMISSION_DENIED");
  });

  it("nobody writes patients directly; suspended staff lose access at once", async () => {
    const c = await clinicWithReceptionist("Pat-Direct");
    const p = await register(c.reception, c.org, c.facility);
    await expect(asUser(c.reception, "update patients set family_name = 'Changed' where id = $1", [p.patient_id])).rejects.toThrow();
    await expect(asUser(c.reception, "delete from patients where id = $1", [p.patient_id])).rejects.toThrow();
    await expect(asUser(c.reception, `insert into patients (organization_id, registered_facility_id, patient_number, family_name, given_names, sex)
      values ($1, $2, 'X-1', 'A', 'B', 'male')`, [c.org, c.facility])).rejects.toThrow();
    const m = (await asSuperuser<{ id: string }>("select id from memberships where user_id = $1", [c.reception])).rows[0]!.id;
    await asUser(c.owner, "select public.set_member_status($1, $2, 'suspended', $3)", [c.org, m, key()]);
    expect((await asUser(c.reception, "select 1 from patients")).rowCount).toBe(0);
    await expect(register(c.reception, c.org, c.facility)).rejects.toThrow("PERMISSION_DENIED");
  });

  it("the database refuses a patient or document that points into another clinic", async () => {
    const a = await clinicWithReceptionist("Pat-FK-A");
    const b = await clinicWithReceptionist("Pat-FK-B");
    const p = await register(a.reception, a.org, a.facility);
    await expect(asSuperuser(`insert into patients (organization_id, registered_facility_id, patient_number, family_name, given_names, sex)
      values ($1, $2, 'X-1', 'A', 'B', 'male')`, [a.org, b.facility])).rejects.toThrow(/foreign key/);
    await expect(asSuperuser("insert into patient_identifiers (organization_id, patient_id, type, value) values ($1, $2, 'passport', 'ZZ11')",
      [b.org, p.patient_id])).rejects.toThrow(/foreign key/);
  });
});

describe("possible duplicates (02.10, light)", () => {
  it("finds the same name and birth year, the same phone, or the same document", async () => {
    const c = await clinicWithReceptionist("Pat-Dup");
    await register(c.reception, c.org, c.facility, { family: "Mballa", given: "Jean-Éric", dob: "1985-03-02" });
    await register(c.reception, c.org, c.facility, { family: "Other", given: "Person", phone: "+237677000002" });
    await register(c.reception, c.org, c.facility, { family: "Third", given: "Person", ids: [{ type: "passport", value: "PA-777" }] });
    const find = (family: string, given: string, dob: string | null, phone: string | null, ids: unknown[] = []) =>
      asUser<{ reason: string; family_name: string }>(c.reception,
        "select reason, family_name from public.find_similar_patients($1, $2, $3, $4, $5, $6)",
        [c.org, family, given, dob, phone, JSON.stringify(ids)]).then((r) => r.rows);
    expect(await find("MBALLA", "jean eric", "1985-11-30", null)).toEqual([{ reason: "name", family_name: "Mballa" }]);
    expect(await find("Mballa", "Jean-Eric", "1999-01-01", null)).toEqual([]);
    expect(await find("Somebody", "New", null, "+237677000002")).toEqual([{ reason: "phone", family_name: "Other" }]);
    expect(await find("Somebody", "New", null, null, [{ type: "passport", value: "pa777" }])).toEqual([{ reason: "identifier", family_name: "Third" }]);
    expect(await find("Nobody", "Here", null, null)).toEqual([]);
  });
});
