import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

type R = { r: Record<string, unknown> & { row_version: number } };
const createDept = (user: string, org: string, facility: string, name: string) =>
  asUser<R>(user, "select public.create_department($1, $2, $3, $4) as r", [org, facility, name, key()])
    .then((res) => res.rows[0]!.r as { department_id: string; row_version: number });
const updateDept = (user: string, org: string, id: string, version: number, name: string, archived: boolean) =>
  asUser<R>(user, "select public.update_department($1, $2, $3, $4, $5, $6) as r", [org, id, version, name, archived, key()])
    .then((res) => res.rows[0]!.r);
const createSpec = (user: string, org: string, name: string) =>
  asUser<R>(user, "select public.create_specialty($1, $2, $3) as r", [org, name, key()])
    .then((res) => res.rows[0]!.r as { specialty_id: string; row_version: number });
const updateSpec = (user: string, org: string, id: string, version: number, name: string, archived: boolean) =>
  asUser<R>(user, "select public.update_specialty($1, $2, $3, $4, $5, $6) as r", [org, id, version, name, archived, key()])
    .then((res) => res.rows[0]!.r);
const setSpecs = (user: string, org: string, membership: string, ids: string[]) =>
  asUser(user, "select public.set_member_specialties($1, $2, $3::uuid[], $4)", [org, membership, ids, key()]);
const memberSpecs = async (membership: string) =>
  (await asSuperuser<{ name: string }>(
    `select s.name from membership_specialties ms join specialties s on s.id = ms.specialty_id
     where ms.membership_id = $1 order by s.name`, [membership])).rows.map((r) => r.name);
const auditActions = async (org: string) =>
  (await asSuperuser<{ action: string }>("select action from audit_events where organization_id = $1 order by seq", [org]))
    .rows.map((r) => r.action);

describe("departments (01.09)", () => {
  it("an owner adds, renames, archives and restores a department; all audited", async () => {
    const a = await createClinic("Dep-A");
    const d = await createDept(a.owner, a.org, a.facility, "  Consultation   générale ");
    const row = async () => (await asSuperuser<{ name: string; archived: boolean; row_version: number }>(
      "select name, archived_at is not null as archived, row_version from departments where id = $1", [d.department_id])).rows[0]!;
    expect(await row()).toMatchObject({ name: "Consultation générale", archived: false });
    await updateDept(a.owner, a.org, d.department_id, 1, "Consultations", false);
    await updateDept(a.owner, a.org, d.department_id, 2, "Consultations", true);
    expect(await row()).toMatchObject({ name: "Consultations", archived: true, row_version: 3 });
    await updateDept(a.owner, a.org, d.department_id, 3, "Consultations", false);
    expect((await row()).archived).toBe(false);
    expect((await auditActions(a.org)).filter((x) => x.startsWith("department."))).toEqual([
      "department.create", "department.update", "department.update", "department.update",
    ]);
  });

  it("names are unique among a site's active departments, ignoring case", async () => {
    const a = await createClinic("Dep-Name");
    const first = await createDept(a.owner, a.org, a.facility, "Laboratoire");
    await expect(createDept(a.owner, a.org, a.facility, "LABORATOIRE")).rejects.toThrow("NAME_TAKEN");
    // Once archived, the name is free again; restoring the old one then clashes.
    await updateDept(a.owner, a.org, first.department_id, 1, "Laboratoire", true);
    await createDept(a.owner, a.org, a.facility, "laboratoire");
    await expect(updateDept(a.owner, a.org, first.department_id, 2, "Laboratoire", false)).rejects.toThrow("NAME_TAKEN");
    await expect(createDept(a.owner, a.org, a.facility, "x")).rejects.toThrow("INVALID_NAME");
  });

  it("a clinic admin may manage departments; other roles and other clinics may not", async () => {
    const a = await createClinic("Dep-Perm");
    const b = await createClinic("Dep-Perm-B");
    const admin = await addStaff(a.owner, a.org, ["clinic_admin"]);
    const doctor = await addStaff(a.owner, a.org, ["doctor"]);
    const d = await createDept(admin.user, a.org, a.facility, "Pharmacie");
    await expect(createDept(doctor.user, a.org, a.facility, "Urgences")).rejects.toThrow("PERMISSION_DENIED");
    await expect(updateDept(doctor.user, a.org, d.department_id, 1, "Renamed", false)).rejects.toThrow("PERMISSION_DENIED");
    await expect(createDept(b.owner, a.org, a.facility, "Intrusion")).rejects.toThrow("PERMISSION_DENIED");
    // Clinic B's owner using their own clinic but clinic A's site or department.
    await expect(createDept(b.owner, b.org, a.facility, "Intrusion")).rejects.toThrow("NOT_FOUND");
    await expect(updateDept(b.owner, b.org, d.department_id, 1, "Intrusion", false)).rejects.toThrow("NOT_FOUND");
  });

  it("staff of the clinic can read departments; other clinics cannot; nobody writes directly", async () => {
    const a = await createClinic("Dep-Read");
    const b = await createClinic("Dep-Read-B");
    const nurse = await addStaff(a.owner, a.org, ["nurse"]);
    await createDept(a.owner, a.org, a.facility, "Soins");
    expect((await asUser(nurse.user, "select name from departments")).rows).toEqual([{ name: "Soins" }]);
    expect((await asUser(b.owner, "select name from departments where organization_id = $1", [a.org])).rows).toHaveLength(0);
    await expect(asUser(a.owner, "insert into departments (organization_id, facility_id, name) values ($1, $2, 'Direct')", [a.org, a.facility]))
      .rejects.toThrow();
    await expect(asUser(a.owner, "delete from departments where organization_id = $1", [a.org])).rejects.toThrow();
  });

  it("a stale version is refused", async () => {
    const a = await createClinic("Dep-Conflict");
    const d = await createDept(a.owner, a.org, a.facility, "Accueil");
    await updateDept(a.owner, a.org, d.department_id, 1, "Accueil et caisse", false);
    await expect(updateDept(a.owner, a.org, d.department_id, 1, "Accueil 2", false)).rejects.toThrow("CONFLICT");
  });

  it("the database refuses a department pointing to another clinic's site", async () => {
    const a = await createClinic("Dep-FK");
    const b = await createClinic("Dep-FK-B");
    await expect(asSuperuser("insert into departments (organization_id, facility_id, name) values ($1, $2, 'Cross')", [a.org, b.facility]))
      .rejects.toThrow(/foreign key/);
  });
});

describe("specialties (01.09)", () => {
  it("an owner builds the list and gives specialties to a doctor", async () => {
    const a = await createClinic("Spec-A");
    const doctor = await addStaff(a.owner, a.org, ["doctor"]);
    const peds = await createSpec(a.owner, a.org, "Pédiatrie");
    const gyn = await createSpec(a.owner, a.org, "Gynécologie");
    await setSpecs(a.owner, a.org, doctor.membership, [peds.specialty_id, gyn.specialty_id, peds.specialty_id]);
    expect(await memberSpecs(doctor.membership)).toEqual(["Gynécologie", "Pédiatrie"]);
    await setSpecs(a.owner, a.org, doctor.membership, [gyn.specialty_id]);
    expect(await memberSpecs(doctor.membership)).toEqual(["Gynécologie"]);
    const actions = await auditActions(a.org);
    expect(actions.filter((x) => x === "membership.specialties_change")).toHaveLength(2);
    // The doctor (and any colleague) can read their specialties.
    const seen = await asUser(doctor.user, `select s.name from membership_specialties ms join specialties s on s.id = ms.specialty_id`);
    expect(seen.rows).toEqual([{ name: "Gynécologie" }]);
  });

  it("an archived specialty stays with people who have it but cannot be newly given", async () => {
    const a = await createClinic("Spec-Arch");
    const d1 = await addStaff(a.owner, a.org, ["doctor"], "Doctor One");
    const d2 = await addStaff(a.owner, a.org, ["doctor"], "Doctor Two");
    const s = await createSpec(a.owner, a.org, "Dermatologie");
    const other = await createSpec(a.owner, a.org, "Cardiologie");
    await setSpecs(a.owner, a.org, d1.membership, [s.specialty_id]);
    await updateSpec(a.owner, a.org, s.specialty_id, 1, "Dermatologie", true);
    await setSpecs(a.owner, a.org, d1.membership, [s.specialty_id, other.specialty_id]);
    expect(await memberSpecs(d1.membership)).toEqual(["Cardiologie", "Dermatologie"]);
    await expect(setSpecs(a.owner, a.org, d2.membership, [s.specialty_id])).rejects.toThrow("UNKNOWN_SPECIALTY");
  });

  it("assigning needs staff.manage; specialties of another clinic are refused", async () => {
    const a = await createClinic("Spec-Perm");
    const b = await createClinic("Spec-Perm-B");
    const doctor = await addStaff(a.owner, a.org, ["doctor"]);
    const nurse = await addStaff(a.owner, a.org, ["nurse"]);
    const mine = await createSpec(a.owner, a.org, "Médecine générale");
    const theirs = await createSpec(b.owner, b.org, "Ophtalmologie");
    await expect(setSpecs(nurse.user, a.org, doctor.membership, [mine.specialty_id])).rejects.toThrow("PERMISSION_DENIED");
    await expect(createSpec(doctor.user, a.org, "Neurologie")).rejects.toThrow("PERMISSION_DENIED");
    await expect(setSpecs(a.owner, a.org, doctor.membership, [theirs.specialty_id])).rejects.toThrow("UNKNOWN_SPECIALTY");
    await expect(setSpecs(b.owner, b.org, doctor.membership, [theirs.specialty_id])).rejects.toThrow("NOT_FOUND");
    expect((await asUser(b.owner, "select 1 from specialties where organization_id = $1", [a.org])).rows).toHaveLength(0);
  });

  it("specialty names are unique among active ones; stale versions are refused", async () => {
    const a = await createClinic("Spec-Name");
    const s = await createSpec(a.owner, a.org, "ORL");
    await expect(createSpec(a.owner, a.org, "orl")).rejects.toThrow("NAME_TAKEN");
    await updateSpec(a.owner, a.org, s.specialty_id, 1, "ORL (oto-rhino-laryngologie)", false);
    await expect(updateSpec(a.owner, a.org, s.specialty_id, 1, "Other", false)).rejects.toThrow("CONFLICT");
  });
});
