import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// TD-242: the Register import add-on role (docs/feature-specs/02.12-import-reviewer-role.md). Synthetic people only.
const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);

const rightsOf = (role: string) =>
  asSuperuser<{ permission_key: string }>(
    "select rp.permission_key from public.role_permissions rp join public.roles r on r.id = rp.role_id " +
    "where r.organization_id is null and r.key = $1 order by 1", [role]).then((r) => r.rows.map((x) => x.permission_key));

describe("the Register import add-on", () => {
  it("holds only the import keys, and nurses and doctors may review imports", async () => {
    expect(await rightsOf("register_import"))
      .toEqual(["patient.create", "patient.import_bulk", "patient.import_review", "patient.read"]);
    expect(await rightsOf("nurse")).toContain("patient.import_review");
    expect(await rightsOf("doctor")).toContain("patient.import_review");
    for (const role of ["owner", "clinic_admin", "receptionist", "cashier"]) {
      expect(await rightsOf(role)).not.toContain("patient.import_review");
    }
  });

  it("only owners give or take it away", async () => {
    const c = await createClinic("ImpRole-Owner");
    const admin = await addStaff(c.owner, c.org, ["clinic_admin"], "Adèle Admin");
    const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nadia Infirmière");
    const setRoles = (user: string, membership: string, roles: string[]) =>
      asUser(user, "select public.set_member_roles($1, $2, $3, $4)", [c.org, membership, roles, key()]);
    await expect(addStaff(admin.user, c.org, ["register_import"], "Non")).rejects.toThrow("OWNER_ONLY");
    await expect(setRoles(admin.user, nurse.membership, ["nurse", "register_import"])).rejects.toThrow("OWNER_ONLY");
    await setRoles(c.owner, nurse.membership, ["nurse", "register_import"]);
    await expect(setRoles(admin.user, nurse.membership, ["nurse"])).rejects.toThrow("OWNER_ONLY");
  });

  it("lets one person import and check register photos, without patient files or notes", async () => {
    const c = await createClinic("ImpRole-Photos");
    const other = await createClinic("ImpRole-Other");
    const clerk = await addStaff(c.owner, c.org, ["register_import"], "Claire Registres");
    const admin = await addStaff(c.owner, c.org, ["clinic_admin"], "Adèle Admin");

    const list = await call<{ can_review: boolean }>(clerk.user, "select public.list_import_batches($1) as r", [c.org]);
    expect(list.can_review).toBe(true);
    const adminList = await call<{ can_review: boolean }>(admin.user, "select public.list_import_batches($1) as r", [c.org]);
    expect(adminList.can_review).toBe(false);

    const b = await call<{ id: string }>(clerk.user, "select public.create_import_batch($1, $2, 'photos', null, $3) as r",
      [c.org, c.facility, key()]);
    const pageId = randomUUID();
    const path = `org/${c.org}/imports/${b.id}/${pageId}.jpg`;
    await asUser(clerk.user, "insert into storage.objects (bucket_id, name, owner, metadata) values ('clinic-files', $1, auth.uid(), $2)",
      [path, JSON.stringify({ mimetype: "image/jpeg", size: 4096 })]);
    await call(clerk.user, "select public.add_import_page($1, $2, $3, 'Registre 2', '4', $4) as r", [c.org, b.id, pageId, key()]);

    // The page opens (logged), then the photo can be read; a clinic admin alone may do neither.
    const readable = (user: string) => asUser(user, "select name from storage.objects where name = $1", [path]).then((x) => x.rows.length);
    expect(await readable(clerk.user)).toBe(0);
    await call(clerk.user, "select public.open_import_page($1, $2) as r", [c.org, pageId]);
    expect(await readable(clerk.user)).toBe(1);
    const opened = await asSuperuser("select 1 from audit_events where entity_id = $1 and action = 'import.page_open'", [pageId]);
    expect(opened.rows).toHaveLength(1);
    await expect(call(admin.user, "select public.open_import_page($1, $2) as r", [c.org, pageId])).rejects.toThrow("PERMISSION_DENIED");

    // Typing and checking rows, then importing.
    await call(clerk.user, "select public.add_page_row($1, $2, $3, $4) as r", [c.org, pageId, JSON.stringify({
      family_name: "Mbarga", given_names: "Tapée", sex: "female", estimated_age_years: 52, legacy_register_number: "R2-4",
      key_diagnoses: ["hypertension"], history_summary: "Suivi tension depuis 2019 (synthétique).",
    }), key()]);
    const batch = await call<{ with_rows: boolean; rows: { record?: object }[] }>(clerk.user,
      "select public.get_import_batch($1, $2) as r", [c.org, b.id]);
    expect(batch.with_rows).toBe(true);
    expect(batch.rows[0]).toHaveProperty("record");
    expect(await call(clerk.user, "select public.confirm_import_batch($1, $2, null, $3) as r", [c.org, b.id, key()]))
      .toMatchObject({ imported: 1 });

    // The patient's file: the page became a document the clerk may not open, and the history stays hidden.
    const doc = await asSuperuser<{ id: string; patient_id: string }>(
      "select id, patient_id from patient_documents where organization_id = $1", [c.org]).then((r) => r.rows[0]!);
    await expect(call(clerk.user, "select public.open_patient_document($1, $2) as r", [c.org, doc.id]))
      .rejects.toThrow("PERMISSION_DENIED");
    const info = await call<{ imports: { key_diagnoses?: unknown }[] }>(clerk.user,
      "select public.get_register_info($1, $2) as r", [c.org, doc.patient_id]);
    expect(JSON.stringify(info)).not.toContain("Suivi tension");

    // Another clinic: nothing.
    await expect(call(clerk.user, "select public.list_import_batches($1) as r", [other.org])).rejects.toThrow("PERMISSION_DENIED");
    await expect(call(clerk.user, "select public.open_import_page($1, $2) as r", [other.org, pageId])).rejects.toThrow();
  });
});
