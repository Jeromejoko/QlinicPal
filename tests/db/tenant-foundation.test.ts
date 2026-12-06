import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, createUser, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

const count = async (user: string | null, sql: string, params: unknown[] = []) =>
  Number((await asUser<{ n: string }>(user, `select count(*) as n from (${sql}) q`, params)).rows[0]!.n);

describe("clinic creation (01.02)", () => {
  it("makes the creator the active owner and writes an audit event", async () => {
    const a = await createClinic("Alpha");
    const roles = await asUser<{ key: string }>(
      a.owner,
      `select r.key from membership_roles mr join roles r on r.id = mr.role_id where mr.membership_id = $1`,
      [a.ownerMembership],
    );
    expect(roles.rows.map((r) => r.key)).toEqual(["owner"]);
    expect(await count(a.owner, "select 1 from audit_events where organization_id = $1", [a.org])).toBe(1);
  });

  it("returns the same clinic when the same request is repeated (no duplicate)", async () => {
    const user = await createUser("Repeat");
    const k = key();
    const args = ["Clinique Repeat", `repeat-${k.slice(-8)}`, "Repeat Centre", "REP", k];
    const first = await asUser<{ r: { organization_id: string } }>(
      user, "select public.create_organization($1,$2,$3,$4,$5) as r", args);
    const second = await asUser<{ r: { organization_id: string } }>(
      user, "select public.create_organization($1,$2,$3,$4,$5) as r", args);
    expect(second.rows[0]!.r.organization_id).toBe(first.rows[0]!.r.organization_id);
    expect(await count(user, "select 1 from organizations")).toBe(1);
  });

  it("refuses to reuse a request key for a different request", async () => {
    const user = await createUser("Reuse");
    const k = key();
    await asUser(user, "select public.create_organization($1,$2,$3,$4,$5)",
      ["Clinique One", `one-${k.slice(-8)}`, "One", "ONE", k]);
    await expect(asUser(user, "select public.create_organization($1,$2,$3,$4,$5)",
      ["Clinique Two", `two-${k.slice(-8)}`, "Two", "TWO", k])).rejects.toThrow("IDEMPOTENCY_KEY_REUSED");
  });

  it("rejects a taken clinic web name and a badly formed facility code", async () => {
    const a = await createClinic("Taken");
    const user = await createUser("Late");
    await expect(asUser(user, "select public.create_organization($1,$2,$3,$4,$5)",
      ["Other", a.slug, "Other", "OTH", key()])).rejects.toThrow("SLUG_TAKEN");
    await expect(asUser(user, "select public.create_organization($1,$2,$3,$4,$5)",
      ["Other", `bad-code-${key().slice(-6)}`, "Other", "a!", key()])).rejects.toThrow();
  });

  it("is refused for signed-out visitors", async () => {
    await expect(asUser(null, "select public.create_organization('X','xxx-anon','X','XX','anon-key-123')"))
      .rejects.toThrow(/permission denied/);
  });
});

describe("tenant isolation (01.04)", () => {
  it("a clinic sees only its own data", async () => {
    const a = await createClinic("Iso-A");
    const b = await createClinic("Iso-B");
    for (const [viewer, own, other] of [[a.owner, a.org, b.org], [b.owner, b.org, a.org]] as const) {
      expect(await count(viewer, "select 1 from organizations where id = $1", [own])).toBe(1);
      for (const table of ["facilities", "memberships", "membership_roles", "audit_events"]) {
        expect(await count(viewer, `select 1 from ${table} where organization_id = $1`, [other]), table).toBe(0);
      }
      expect(await count(viewer, "select 1 from organizations where id = $1", [other])).toBe(0);
    }
  });

  it("a person with no clinic sees no clinic data and no other people", async () => {
    await createClinic("Iso-C");
    const outsider = await createUser("Outsider");
    for (const table of ["organizations", "facilities", "memberships", "membership_roles", "audit_events"]) {
      expect(await count(outsider, `select 1 from ${table}`), table).toBe(0);
    }
    expect(await count(outsider, "select 1 from profiles")).toBe(1); // only their own profile
  });

  it("signed-out visitors cannot read anything", async () => {
    await expect(asUser(null, "select * from organizations")).rejects.toThrow(/permission denied/);
    await expect(asUser(null, "select * from profiles")).rejects.toThrow(/permission denied/);
  });

  it("nobody can write to tables directly, only through commands", async () => {
    const a = await createClinic("Direct");
    await expect(asUser(a.owner, "insert into organizations (name, slug) values ('Evil', 'evil-clinic')"))
      .rejects.toThrow(/permission denied/);
    await expect(asUser(a.owner, "update organizations set name = 'Renamed' where id = $1", [a.org]))
      .rejects.toThrow(/permission denied/);
    await expect(asUser(a.owner, "delete from memberships where id = $1", [a.ownerMembership]))
      .rejects.toThrow(/permission denied/);
    await expect(asUser(a.owner,
      "insert into audit_events (organization_id, action, entity_type, hash) values ($1, 'x', 'x', 'x')", [a.org]))
      .rejects.toThrow(/permission denied/);
  });

  it("an owner cannot manage staff of another clinic, even by mixing ids", async () => {
    const a = await createClinic("Cross-A");
    const b = await createClinic("Cross-B");
    await expect(asUser(a.owner, "select public.set_member_roles($1, $2, $3, $4)",
      [b.org, b.ownerMembership, ["receptionist"], key()])).rejects.toThrow("PERMISSION_DENIED");
    await expect(asUser(a.owner, "select public.set_member_roles($1, $2, $3, $4)",
      [a.org, b.ownerMembership, ["receptionist"], key()])).rejects.toThrow("NOT_FOUND");
    await expect(asUser(a.owner, "select public.set_member_status($1, $2, $3, $4)",
      [a.org, b.ownerMembership, "suspended", key()])).rejects.toThrow("NOT_FOUND");
  });

  it("the database refuses links between rows of different clinics", async () => {
    const a = await createClinic("Fk-A");
    const b = await createClinic("Fk-B");
    await expect(asSuperuser(
      "insert into membership_facilities (organization_id, membership_id, facility_id) values ($1, $2, $3)",
      [a.org, a.ownerMembership, b.facility])).rejects.toThrow(/foreign key/);
  });
});

describe("staff and roles (01.07, 01.08)", () => {
  it("added staff see their clinic and colleagues, not other clinics' people", async () => {
    const a = await createClinic("Staff-A");
    const b = await createClinic("Staff-B");
    const recep = await addStaff(a.owner, a.org, ["receptionist"], "Reception A");
    expect(await count(recep.user, "select 1 from organizations where id = $1", [a.org])).toBe(1);
    expect(await count(recep.user, "select 1 from profiles where id = $1", [a.owner])).toBe(1);
    expect(await count(recep.user, "select 1 from profiles where id = $1", [b.owner])).toBe(0);
  });

  it("staff without the staff permission cannot add or change staff", async () => {
    const a = await createClinic("NoPerm");
    const recep = await addStaff(a.owner, a.org, ["receptionist"]);
    const someone = await createUser("Someone");
    await expect(asUser(recep.user, "select public.add_staff_member($1, $2, $3, $4)",
      [a.org, someone, ["receptionist"], key()])).rejects.toThrow("PERMISSION_DENIED");
    await expect(asUser(recep.user, "select public.set_member_roles($1, $2, $3, $4)",
      [a.org, recep.membership, ["owner"], key()])).rejects.toThrow("PERMISSION_DENIED");
  });

  it("a clinic admin can staff clinical roles but cannot create owners or admins", async () => {
    const a = await createClinic("Admin");
    const admin = await addStaff(a.owner, a.org, ["clinic_admin"], "Admin");
    const doctor = await addStaff(admin.user, a.org, ["doctor"], "Doctor");
    expect(doctor.membership).toBeTruthy();
    const someone = await createUser("Someone");
    await expect(asUser(admin.user, "select public.add_staff_member($1, $2, $3, $4)",
      [a.org, someone, ["owner"], key()])).rejects.toThrow("OWNER_ONLY");
    await expect(asUser(admin.user, "select public.set_member_roles($1, $2, $3, $4)",
      [a.org, doctor.membership, ["doctor", "clinic_admin"], key()])).rejects.toThrow("OWNER_ONLY");
  });

  it("a clinic admin cannot change their own roles or touch an owner", async () => {
    const a = await createClinic("AdminSelf");
    const admin = await addStaff(a.owner, a.org, ["clinic_admin"], "Admin");
    await expect(asUser(admin.user, "select public.set_member_roles($1, $2, $3, $4)",
      [a.org, admin.membership, ["clinic_admin", "doctor"], key()])).rejects.toThrow("CANNOT_CHANGE_OWN_ROLES");
    await expect(asUser(admin.user, "select public.set_member_status($1, $2, $3, $4)",
      [a.org, a.ownerMembership, "suspended", key()])).rejects.toThrow("OWNER_ONLY");
    await expect(asUser(admin.user, "select public.set_member_roles($1, $2, $3, $4)",
      [a.org, a.ownerMembership, ["receptionist"], key()])).rejects.toThrow("OWNER_ONLY");
  });

  it("an owner who also consults can give themselves the doctor role", async () => {
    const a = await createClinic("OwnerDoc");
    await asUser(a.owner, "select public.set_member_roles($1, $2, $3, $4)",
      [a.org, a.ownerMembership, ["owner", "doctor"], key()]);
    const { rows } = await asUser<{ ok: boolean }>(a.owner, "select app.has_permission($1, 'clinical.sign') as ok", [a.org]);
    expect(rows[0]!.ok).toBe(true);
  });

  it("the owner role does not include reading clinical notes", async () => {
    const a = await createClinic("OwnerNoClin");
    const { rows } = await asUser<{ ok: boolean }>(a.owner, "select app.has_permission($1, 'clinical.read') as ok", [a.org]);
    expect(rows[0]!.ok).toBe(false);
  });

  it("the last owner cannot be demoted or suspended", async () => {
    const a = await createClinic("LastOwner");
    await expect(asUser(a.owner, "select public.set_member_roles($1, $2, $3, $4)",
      [a.org, a.ownerMembership, ["doctor"], key()])).rejects.toThrow("LAST_OWNER");
    const second = await addStaff(a.owner, a.org, ["owner"], "Second owner");
    await expect(asUser(second.user, "select public.set_member_status($1, $2, $3, $4)",
      [a.org, a.ownerMembership, "suspended", key()])).resolves.toBeTruthy();
    await expect(asUser(a.owner, "select public.set_member_status($1, $2, $3, $4)",
      [a.org, second.membership, "suspended", key()])).rejects.toThrow("PERMISSION_DENIED");
  });

  it("suspension takes effect on the very next request", async () => {
    const a = await createClinic("Suspend");
    const recep = await addStaff(a.owner, a.org, ["receptionist"]);
    expect(await count(recep.user, "select 1 from organizations")).toBe(1);
    await asUser(a.owner, "select public.set_member_status($1, $2, $3, $4)",
      [a.org, recep.membership, "suspended", key()]);
    expect(await count(recep.user, "select 1 from organizations")).toBe(0);
    expect(await count(recep.user, "select 1 from facilities")).toBe(0);
    // They still see their own membership record (status suspended), and no one else's.
    const { rows } = await asUser<{ id: string; status: string }>(recep.user, "select id, status from memberships");
    expect(rows).toEqual([{ id: recep.membership, status: "suspended" }]);
  });

  it("rejects unknown roles", async () => {
    const a = await createClinic("Unknown");
    const someone = await createUser("Someone");
    await expect(asUser(a.owner, "select public.add_staff_member($1, $2, $3, $4)",
      [a.org, someone, ["superuser"], key()])).rejects.toThrow("UNKNOWN_ROLE");
  });
});

describe("audit log (01.11)", () => {
  it("records role changes and can only be read with the audit permission", async () => {
    const a = await createClinic("Audit");
    const recep = await addStaff(a.owner, a.org, ["receptionist"]);
    await asUser(a.owner, "select public.set_member_roles($1, $2, $3, $4)",
      [a.org, recep.membership, ["receptionist", "cashier"], key()]);
    const { rows } = await asUser<{ action: string }>(a.owner,
      "select action from audit_events where organization_id = $1 order by seq", [a.org]);
    expect(rows.map((r) => r.action)).toEqual(["organization.create", "membership.create", "membership.roles_change"]);
    expect(await count(recep.user, "select 1 from audit_events")).toBe(0);
  });

  it("cannot be changed or deleted, even by the database owner", async () => {
    const a = await createClinic("AuditLock");
    await expect(asSuperuser("update audit_events set action = 'x' where organization_id = $1", [a.org]))
      .rejects.toThrow("AUDIT_EVENTS_ARE_APPEND_ONLY");
    await expect(asSuperuser("delete from audit_events where organization_id = $1", [a.org]))
      .rejects.toThrow("AUDIT_EVENTS_ARE_APPEND_ONLY");
  });

  it("has an intact hash chain", async () => {
    const a = await createClinic("Chain");
    await addStaff(a.owner, a.org, ["nurse"]);
    await addStaff(a.owner, a.org, ["doctor"]);
    const { rows } = await asSuperuser<{ ok: boolean }>("select private.verify_audit_chain($1) as ok", [a.org]);
    expect(rows[0]!.ok).toBe(true);
  });
});

describe("readable number sequences", () => {
  it("are gapless: a rolled-back number is reused", async () => {
    const a = await createClinic("Numbers");
    const next = async () =>
      Number((await asSuperuser<{ n: string }>(
        "select private.next_number($1, $2, 'receipt', '2027') as n", [a.org, a.facility])).rows[0]!.n);
    expect(await next()).toBe(1);
    expect(await next()).toBe(2);
    const client = await pool.connect();
    await client.query("begin");
    await client.query("select private.next_number($1, $2, 'receipt', '2027')", [a.org, a.facility]);
    await client.query("rollback");
    client.release();
    expect(await next()).toBe(3);
  });

  it("are not callable by app users", async () => {
    const a = await createClinic("NumbersPriv");
    await expect(asUser(a.owner, "select private.next_number($1, $2, 'receipt', '2027')", [a.org, a.facility]))
      .rejects.toThrow(/permission denied/);
  });
});
