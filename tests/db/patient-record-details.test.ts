import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Synthetic people only.
type Rec = Record<string, unknown> & { row_version: number };
const register = (user: string, org: string, facility: string, family = "Testa", ids: unknown[] = [{ type: "national_id", value: "CM-100" }]) =>
  asUser<{ r: { patient_id: string; patient_number: string } }>(user,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 40, '+237699000001', null, 'Akwa', 'Douala', 'fr', null, $4, $5) as r",
    [org, facility, family, JSON.stringify(ids), key()]).then((r) => r.rows[0]!.r);

interface Details { family?: string; given?: string; sex?: string; dob?: string | null; age?: number | null; phone?: string | null;
  phone2?: string | null; address?: string | null; city?: string | null; lang?: string | null; occupation?: string | null;
  ids?: { type: string; value: string }[] }
const base: Required<Details> = { family: "Testa", given: "Synthia", sex: "female", dob: null, age: 40, phone: "+237699000001",
  phone2: null, address: "Akwa", city: "Douala", lang: "fr", occupation: null, ids: [{ type: "national_id", value: "CM-100" }] };
const update = (user: string, org: string, patient: string, version: number, d: Details = {}, idem = key()) => {
  const v = { ...base, ...d };
  return asUser<{ r: { row_version: number; changed_fields: string[]; record: Rec } }>(user,
    "select public.update_patient($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) as r",
    [org, patient, version, v.family, v.given, v.sex, v.dob, v.age, v.phone, v.phone2, v.address, v.city, v.lang, v.occupation,
     JSON.stringify(v.ids), idem]).then((r) => r.rows[0]!.r);
};
const setContacts = (user: string, org: string, patient: string, version: number, contacts: unknown[], idem = key()) =>
  asUser<{ r: { row_version: number; record: Rec } }>(user, "select public.set_patient_emergency_contacts($1, $2, $3, $4, $5) as r",
    [org, patient, version, JSON.stringify(contacts), idem]).then((r) => r.rows[0]!.r);
const setInsurance = (user: string, org: string, patient: string, version: number, policies: unknown[], idem = key()) =>
  asUser<{ r: { row_version: number; record: Rec } }>(user, "select public.set_patient_insurance($1, $2, $3, $4, $5) as r",
    [org, patient, version, JSON.stringify(policies), idem]).then((r) => r.rows[0]!.r);
const audits = (org: string, patient: string) =>
  asSuperuser<{ summary: { section: string; fields: string[]; patient_number: string } }>(
    "select summary from audit_events where organization_id = $1 and entity_id = $2 and action = 'patient.update' order by seq",
    [org, patient]).then((r) => r.rows.map((x) => x.summary));
const revisions = (org: string, patient: string) =>
  asSuperuser<{ section: string; changed_fields: string[]; replaced_row_version: number; previous: Rec }>(
    "select section, changed_fields, replaced_row_version, previous from patient_revisions where organization_id = $1 and patient_id = $2 order by changed_at, replaced_row_version",
    [org, patient]).then((r) => r.rows);

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = (await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception")).user;
  const p = await register(reception, c.org, c.facility);
  return { ...c, reception, patient: p.patient_id, number: p.patient_number };
}

describe("editing a patient's details (02.06)", () => {
  it("saves the changes, keeps the previous values and logs field names only", async () => {
    const c = await clinic("Edit-Basic");
    const r = await update(c.reception, c.org, c.patient, 1, {
      family: " Ngo  Testa ", phone: "+237677000009", address: "Bonapriso", occupation: "Teacher",
      ids: [{ type: "national_id", value: "CM-100" }, { type: "passport", value: "P-55" }],
    });
    expect(r.row_version).toBe(2);
    expect(r.changed_fields).toEqual(["family_name", "phone_primary", "address_text", "occupation", "identifiers"]);
    expect(r.record).toMatchObject({ family_name: "Ngo Testa", phone_primary: "+237677000009", address_text: "Bonapriso",
      occupation: "Teacher", updated_by: "Aline Reception", row_version: 2 });
    expect((r.record.identifiers as { value: string }[]).map((i) => i.value)).toEqual(["CM-100", "P-55"]);
    const search = await asSuperuser<{ search_name: string }>("select search_name from patients where id = $1", [c.patient]);
    expect(search.rows[0]!.search_name).toBe("ngo testa synthia");

    const [rev] = await revisions(c.org, c.patient);
    expect(rev).toMatchObject({ section: "details", replaced_row_version: 1 });
    expect(rev!.previous).toMatchObject({ family_name: "Testa", phone_primary: "+237699000001", address_text: "Akwa", occupation: null });
    const [audit] = await audits(c.org, c.patient);
    expect(audit).toEqual({ patient_number: c.number, section: "details",
      fields: ["family_name", "phone_primary", "address_text", "occupation", "identifiers"] });
    expect(JSON.stringify(audit)).not.toMatch(/Testa|Bonapriso|677/);
  });

  it("saving with nothing changed writes nothing; the same age keeps the stored birth date", async () => {
    const c = await clinic("Edit-Same");
    const before = (await asSuperuser<{ dob: string }>("select date_of_birth::text as dob from patients where id = $1", [c.patient])).rows[0]!.dob;
    const r = await update(c.reception, c.org, c.patient, 1);
    expect(r).toMatchObject({ row_version: 1, changed_fields: [] });
    expect(await revisions(c.org, c.patient)).toHaveLength(0);
    expect(await audits(c.org, c.patient)).toHaveLength(0);
    expect(r.record.date_of_birth).toBe(before);
    // Switching to a known birth date clears the "estimated" flag.
    const known = await update(c.reception, c.org, c.patient, 1, { age: null, dob: "1986-02-03" });
    expect(known.record).toMatchObject({ date_of_birth: "1986-02-03", dob_is_estimated: false });
    expect(known.changed_fields).toEqual(["date_of_birth", "dob_is_estimated"]);
  });

  it("two people editing at once: the second is refused instead of overwriting", async () => {
    const c = await clinic("Edit-Conflict");
    const nurse = (await addStaff(c.owner, c.org, ["nurse"], "Nurse")).user;
    await update(c.reception, c.org, c.patient, 1, { city: "Yaoundé" });
    await expect(update(nurse, c.org, c.patient, 1, { city: "Kribi" })).rejects.toThrow("CONFLICT");
    await expect(setContacts(nurse, c.org, c.patient, 1, [])).rejects.toThrow("CONFLICT");
    const { rows } = await asSuperuser<{ city: string }>("select city from patients where id = $1", [c.patient]);
    expect(rows[0]!.city).toBe("Yaoundé");
  });

  it("a retry with the same key saves once", async () => {
    const c = await clinic("Edit-Idem");
    const idem = key();
    const first = await update(c.reception, c.org, c.patient, 1, { city: "Buea" }, idem);
    const again = await update(c.reception, c.org, c.patient, 1, { city: "Buea" }, idem);
    expect(again.row_version).toBe(first.row_version);
    expect(await revisions(c.org, c.patient)).toHaveLength(1);
  });

  it("checks the details like registration does", async () => {
    const c = await clinic("Edit-Checks");
    const other = await register(c.reception, c.org, c.facility, "Other", [{ type: "passport", value: "TAKEN-1" }]);
    expect(other.patient_number).toBeTruthy();
    const cases: [Details, string][] = [
      [{ family: " " }, "INVALID_NAME"], [{ sex: "x" }, "INVALID_SEX"], [{ dob: "1990-01-01" }, "DOB_OR_AGE"],
      [{ age: null, dob: "2999-01-01" }, "INVALID_DATE_OF_BIRTH"], [{ phone: "699" }, "INVALID_PHONE"], [{ lang: "de" }, "INVALID_LOCALE"],
      [{ ids: [{ type: "passport", value: "taken 1" }] }, "IDENTIFIER_TAKEN"],
      [{ ids: [{ type: "national_id", value: "X" }] }, "INVALID_IDENTIFIER"],
    ];
    for (const [d, code] of cases) await expect(update(c.reception, c.org, c.patient, 1, d)).rejects.toThrow(code);
    await asSuperuser("update organizations set require_date_of_birth = true, patient_identifier_types = '{passport}' where id = $1", [c.org]);
    await expect(update(c.reception, c.org, c.patient, 1, { age: null })).rejects.toThrow("DATE_OF_BIRTH_REQUIRED");
    // A document of a type no longer offered may stay, but none can be added.
    await expect(update(c.reception, c.org, c.patient, 1, { city: "Limbe" })).resolves.toMatchObject({ row_version: 2 });
    await expect(update(c.reception, c.org, c.patient, 2, { ids: [...base.ids, { type: "national_id", value: "CM-200" }] }))
      .rejects.toThrow("INVALID_IDENTIFIER_TYPE");
    // Removing a document frees its number.
    await update(c.reception, c.org, c.patient, 2, { ids: [] });
    await expect(register(c.reception, c.org, c.facility, "New", [{ type: "passport", value: "P-1" }])).resolves.toBeTruthy();
  });

  it("merged records cannot be changed", async () => {
    const c = await clinic("Edit-Merged");
    const kept = await register(c.reception, c.org, c.facility, "Kept", []);
    await asSuperuser("update patients set status = 'merged', merged_into_patient_id = $2 where id = $1", [c.patient, kept.patient_id]);
    await expect(update(c.reception, c.org, c.patient, 1, { city: "Edea" })).rejects.toThrow("PATIENT_MERGED");
    await expect(setInsurance(c.reception, c.org, c.patient, 1, [])).rejects.toThrow("PATIENT_MERGED");
  });
});

describe("emergency contacts (02.07)", () => {
  const mother = { full_name: " Marie  Testa ", relationship: "parent", phone: "+237699111222" };
  const friend = { full_name: "Paul Ami", relationship: "friend", phone: "+237677333444" };

  it("saves up to 3 contacts in order; the list replaces the previous one", async () => {
    const c = await clinic("Contacts-Set");
    const r = await setContacts(c.reception, c.org, c.patient, 1, [mother, friend]);
    expect(r.row_version).toBe(2);
    expect((r.record.emergency_contacts as unknown[]).map((x) => (x as { full_name: string }).full_name)).toEqual(["Marie Testa", "Paul Ami"]);
    const r2 = await setContacts(c.reception, c.org, c.patient, 2, [friend]);
    expect(r2.record.emergency_contacts).toMatchObject([{ full_name: "Paul Ami", relationship: "friend", phone: "+237677333444" }]);
    const revs = await revisions(c.org, c.patient);
    expect(revs.map((x) => x.section)).toEqual(["emergency_contacts", "emergency_contacts"]);
    expect(revs[1]!.previous.emergency_contacts).toHaveLength(2);
    expect(await audits(c.org, c.patient)).toEqual([
      { patient_number: c.number, section: "emergency_contacts", fields: ["emergency_contacts"] },
      { patient_number: c.number, section: "emergency_contacts", fields: ["emergency_contacts"] },
    ]);
    // Same list again: nothing written.
    expect((await setContacts(c.reception, c.org, c.patient, 3, [friend])).row_version).toBe(3);
  });

  it("refuses incomplete or too many contacts", async () => {
    const c = await clinic("Contacts-Checks");
    for (const [list, code] of [
      [[{ ...mother, full_name: "M" }], "INVALID_NAME"], [[{ ...mother, relationship: "boss" }], "INVALID_RELATIONSHIP"],
      [[{ ...mother, phone: "699" }], "INVALID_PHONE"], [[{ ...mother, phone: null }], "INVALID_PHONE"],
      [[mother, friend, mother, friend], "INVALID_REQUEST"],
    ] as [unknown[], string][]) {
      await expect(setContacts(c.reception, c.org, c.patient, 1, list)).rejects.toThrow(code);
    }
  });
});

describe("insurance (02.08)", () => {
  const policy = { insurer_name: "Assurance Test SA", policy_number: "POL-001", policy_holder: "Employeur Test", coverage_percent: 80, valid_until: "2027-12-31" };

  it("saves policies in order, with optional holder, coverage and end date", async () => {
    const c = await clinic("Ins-Set");
    const r = await setInsurance(c.reception, c.org, c.patient, 1,
      [policy, { insurer_name: "Mutuelle Test", policy_number: "M-9", policy_holder: "", coverage_percent: null, valid_until: null }]);
    expect(r.record.insurance).toMatchObject([
      { insurer_name: "Assurance Test SA", policy_number: "POL-001", policy_holder: "Employeur Test", coverage_percent: 80, valid_until: "2027-12-31" },
      { insurer_name: "Mutuelle Test", policy_number: "M-9", policy_holder: null, coverage_percent: null, valid_until: null },
    ]);
    const r2 = await setInsurance(c.reception, c.org, c.patient, 2, []);
    expect(r2.record.insurance).toEqual([]);
    expect((await revisions(c.org, c.patient)).map((x) => x.section)).toEqual(["insurance", "insurance"]);
  });

  it("refuses invalid policies", async () => {
    const c = await clinic("Ins-Checks");
    for (const [p, code] of [
      [{ ...policy, insurer_name: "A" }, "INVALID_INSURER"], [{ ...policy, policy_number: " " }, "INVALID_POLICY_NUMBER"],
      [{ ...policy, coverage_percent: 101 }, "INVALID_COVERAGE"], [{ ...policy, coverage_percent: 50.5 }, "INVALID_COVERAGE"],
      [{ ...policy, coverage_percent: "80" }, "INVALID_COVERAGE"], [{ ...policy, valid_until: "2027-02-30" }, "INVALID_DATE"],
      [{ ...policy, valid_until: "soon" }, "INVALID_DATE"],
    ] as [unknown, string][]) {
      await expect(setInsurance(c.reception, c.org, c.patient, 1, [p])).rejects.toThrow(code);
    }
    await expect(setInsurance(c.reception, c.org, c.patient, 1, [policy, policy, policy, policy])).rejects.toThrow("INVALID_REQUEST");
  });
});

describe("who may change records", () => {
  it("receptionists, nurses, doctors and owners may; others and other clinics may not", async () => {
    const c = await clinic("Edit-Perm");
    const other = await clinic("Edit-Perm-B");
    let version = 1;
    for (const role of ["nurse", "doctor"]) {
      const user = (await addStaff(c.owner, c.org, [role], role)).user;
      version = (await update(user, c.org, c.patient, version, { city: role })).row_version;
    }
    version = (await update(c.owner, c.org, c.patient, version, { city: "owner" })).row_version; // ADR 0006
    for (const role of ["cashier", "lab_technician", "clinic_admin", "inventory_officer"]) {
      const user = (await addStaff(c.owner, c.org, [role], role)).user;
      await expect(update(user, c.org, c.patient, version, { city: "No" })).rejects.toThrow("PERMISSION_DENIED");
      await expect(setContacts(user, c.org, c.patient, version, [])).rejects.toThrow("PERMISSION_DENIED");
      await expect(setInsurance(user, c.org, c.patient, version, [])).rejects.toThrow("PERMISSION_DENIED");
    }
    await expect(update(other.reception, c.org, c.patient, version)).rejects.toThrow("PERMISSION_DENIED");
    await expect(update(other.reception, other.org, c.patient, version)).rejects.toThrow("NOT_FOUND");
    await expect(setContacts(other.reception, other.org, c.patient, version, [])).rejects.toThrow("NOT_FOUND");
    await expect(asUser(null, "select public.set_patient_insurance($1, $2, 1, '[]', 'k')", [c.org, c.patient])).rejects.toThrow(/permission denied/);
  });

  it("the new tables cannot be read or written directly, and history cannot be altered", async () => {
    const c = await clinic("Edit-Direct");
    await update(c.reception, c.org, c.patient, 1, { city: "Garoua" });
    for (const table of ["patient_emergency_contacts", "patient_insurance", "patient_revisions"]) {
      await expect(asUser(c.reception, `select * from ${table}`)).rejects.toThrow(/permission denied/);
      await expect(asUser(c.owner, `select * from ${table}`)).rejects.toThrow(/permission denied/);
    }
    await expect(asSuperuser("update patient_revisions set changed_fields = '{}' where patient_id = $1", [c.patient])).rejects.toThrow("APPEND_ONLY");
    await expect(asSuperuser("delete from patient_revisions where patient_id = $1", [c.patient])).rejects.toThrow("APPEND_ONLY");
  });

  it("opening a record shows contacts and insurance; the access list names the changed fields", async () => {
    const c = await clinic("Edit-Open");
    const v = (await setContacts(c.reception, c.org, c.patient, 1, [{ full_name: "Marie Testa", relationship: "parent", phone: "+237699111222" }])).row_version;
    await setInsurance(c.reception, c.org, c.patient, v, [{ insurer_name: "Assurance Test", policy_number: "P-1" }]);
    const { rows } = await asUser<{ r: Rec }>(c.reception, "select public.open_patient_record($1, $2) as r", [c.org, c.patient]);
    expect(rows[0]!.r).toMatchObject({ row_version: 3, emergency_contacts: [{ full_name: "Marie Testa" }], insurance: [{ policy_number: "P-1" }] });
    const access = await asUser<{ action: string; section: string | null; fields: string[] }>(c.owner,
      "select action, section, fields from public.list_patient_access($1, $2)", [c.org, c.patient]);
    expect(access.rows.slice(0, 3)).toEqual([
      { action: "patient.open", section: null, fields: [] },
      { action: "patient.update", section: "insurance", fields: ["insurance"] },
      { action: "patient.update", section: "emergency_contacts", fields: ["emergency_contacts"] },
    ]);
    const chain = await asSuperuser<{ ok: boolean }>("select private.verify_audit_chain($1) as ok", [c.org]);
    expect(chain.rows[0]!.ok).toBe(true);
  });
});
