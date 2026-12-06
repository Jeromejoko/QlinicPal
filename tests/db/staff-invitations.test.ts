import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asServiceRole, asSuperuser, asUser, createClinic, createUser, invite, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

const count = async (user: string, sql: string, params: unknown[] = []) =>
  Number((await asUser<{ n: string }>(user, `select count(*) as n from (${sql}) q`, params)).rows[0]!.n);

const respond = (user: string, membership: string, accept: boolean) =>
  asUser(user, "select public.respond_to_invitation($1, $2, $3)", [membership, accept, key()]);

describe("inviting staff (01.07)", () => {
  it("an invited person has no access until they accept", async () => {
    const a = await createClinic("Inv-A");
    const inv = await invite(a.owner, a.org, ["receptionist"]);
    const { rows } = await asUser<{ ok: boolean }>(inv.user, "select app.has_permission($1, 'patient.read') as ok", [a.org]);
    expect(rows[0]!.ok).toBe(false);
    expect(await count(inv.user, "select 1 from facilities")).toBe(0);
    expect(await count(inv.user, "select 1 from memberships where organization_id = $1 and user_id <> $2", [a.org, inv.user])).toBe(0);
  });

  it("the invited person sees their invitation, the clinic's name and the roles offered", async () => {
    const a = await createClinic("Inv-See");
    const inv = await invite(a.owner, a.org, ["nurse", "receptionist"]);
    const { rows } = await asUser<{ status: string; name: string; roles: string[] }>(inv.user, `
      select m.status, o.name, array(select r.key from membership_roles mr join roles r on r.id = mr.role_id
                                     where mr.membership_id = m.id order by r.key) as roles
      from memberships m join organizations o on o.id = m.organization_id where m.user_id = auth.uid()`);
    expect(rows).toEqual([{ status: "invited", name: "Clinique Inv-See", roles: ["nurse", "receptionist"] }]);
  });

  it("accepting makes the person an active member with the offered roles", async () => {
    const a = await createClinic("Inv-Accept");
    const inv = await invite(a.owner, a.org, ["receptionist"]);
    await respond(inv.user, inv.membership, true);
    const { rows } = await asUser<{ ok: boolean }>(inv.user, "select app.has_permission($1, 'patient.read') as ok", [a.org]);
    expect(rows[0]!.ok).toBe(true);
    expect(await count(inv.user, "select 1 from facilities where organization_id = $1", [a.org])).toBe(1);
    const audit = await asUser<{ action: string }>(a.owner,
      "select action from audit_events where organization_id = $1 and entity_id = $2 order by seq", [a.org, inv.membership]);
    expect(audit.rows.map((r) => r.action)).toEqual(["membership.invite", "membership.invitation_accept"]);
  });

  it("declining removes the invitation, and a second answer is refused", async () => {
    const a = await createClinic("Inv-Decline");
    const inv = await invite(a.owner, a.org, ["cashier"]);
    await respond(inv.user, inv.membership, false);
    await expect(respond(inv.user, inv.membership, true)).rejects.toThrow("NO_PENDING_INVITATION");
    const { rows } = await asSuperuser<{ status: string }>("select status from memberships where id = $1", [inv.membership]);
    expect(rows[0]!.status).toBe("removed");
  });

  it("nobody can answer someone else's invitation", async () => {
    const a = await createClinic("Inv-Other");
    const inv = await invite(a.owner, a.org, ["cashier"]);
    const stranger = await createUser("Stranger");
    await expect(respond(stranger, inv.membership, true)).rejects.toThrow("NOT_FOUND");
    await expect(respond(a.owner, inv.membership, true)).rejects.toThrow("NOT_FOUND");
  });

  it("an admin cannot activate an invitation on the person's behalf, only cancel it", async () => {
    const a = await createClinic("Inv-Admin");
    const inv = await invite(a.owner, a.org, ["doctor"]);
    await expect(asUser(a.owner, "select public.set_member_status($1, $2, 'active', $3)", [a.org, inv.membership, key()]))
      .rejects.toThrow("INVITATION_PENDING");
    await asUser(a.owner, "select public.set_member_status($1, $2, 'removed', $3)", [a.org, inv.membership, key()]);
    await expect(respond(inv.user, inv.membership, true)).rejects.toThrow("NO_PENDING_INVITATION");
  });

  it("follows the same role rules as adding staff", async () => {
    const a = await createClinic("Inv-Rules");
    const admin = await addStaff(a.owner, a.org, ["clinic_admin"], "Admin");
    const recep = await addStaff(a.owner, a.org, ["receptionist"], "Recep");
    const someone = await createUser("Someone");
    await expect(asUser(admin.user, "select public.invite_staff_member($1, $2, $3, $4)", [a.org, someone, ["owner"], key()]))
      .rejects.toThrow("OWNER_ONLY");
    await expect(asUser(recep.user, "select public.invite_staff_member($1, $2, $3, $4)", [a.org, someone, ["nurse"], key()]))
      .rejects.toThrow("PERMISSION_DENIED");
    await expect(asUser(recep.user, "select public.can_invite_staff($1, $2)", [a.org, ["nurse"]]))
      .rejects.toThrow("PERMISSION_DENIED");
    await expect(asUser(admin.user, "select public.can_invite_staff($1, $2)", [a.org, ["clinic_admin"]]))
      .rejects.toThrow("OWNER_ONLY");
    const ok = await asUser<{ ok: boolean }>(admin.user, "select public.can_invite_staff($1, $2) as ok", [a.org, ["nurse"]]);
    expect(ok.rows[0]!.ok).toBe(true);
  });

  it("refuses to invite someone twice or an existing member, and re-invites a former member", async () => {
    const a = await createClinic("Inv-Twice");
    const inv = await invite(a.owner, a.org, ["nurse"]);
    await expect(asUser(a.owner, "select public.invite_staff_member($1, $2, $3, $4)", [a.org, inv.user, ["nurse"], key()]))
      .rejects.toThrow("ALREADY_INVITED");
    await respond(inv.user, inv.membership, true);
    await expect(asUser(a.owner, "select public.invite_staff_member($1, $2, $3, $4)", [a.org, inv.user, ["nurse"], key()]))
      .rejects.toThrow("ALREADY_A_MEMBER");
    await asUser(a.owner, "select public.set_member_status($1, $2, 'removed', $3)", [a.org, inv.membership, key()]);
    const again = await asUser<{ r: { membership_id: string } }>(a.owner,
      "select public.invite_staff_member($1, $2, $3, $4) as r", [a.org, inv.user, ["cashier"], key()]);
    expect(again.rows[0]!.r.membership_id).toBe(inv.membership);
    const { rows } = await asSuperuser<{ status: string; roles: string[] }>(`
      select m.status, array(select r.key from membership_roles mr join roles r on r.id = mr.role_id where mr.membership_id = m.id) as roles
      from memberships m where m.id = $1`, [inv.membership]);
    expect(rows[0]).toEqual({ status: "invited", roles: ["cashier"] });
  });

  it("invitations stay inside their clinic", async () => {
    const a = await createClinic("Inv-Iso-A");
    const b = await createClinic("Inv-Iso-B");
    const inv = await invite(a.owner, a.org, ["nurse"]);
    expect(await count(b.owner, "select 1 from memberships where id = $1", [inv.membership])).toBe(0);
    await expect(asUser(b.owner, "select public.set_member_status($1, $2, 'removed', $3)", [b.org, inv.membership, key()]))
      .rejects.toThrow("NOT_FOUND");
    expect(await count(inv.user, "select 1 from organizations where id = $1", [b.org])).toBe(0);
  });

  it("looking up an account by email is reserved for the server function", async () => {
    const a = await createClinic("Inv-Lookup");
    const { rows: users } = await asSuperuser<{ email: string }>("select email from auth.users where id = $1", [a.owner]);
    const email = users[0]!.email;
    await expect(asUser(a.owner, "select public.lookup_user_id_by_email($1)", [email])).rejects.toThrow(/permission denied/);
    const { rows } = await asServiceRole<{ id: string }>("select public.lookup_user_id_by_email($1) as id", [email.toUpperCase()]);
    expect(rows[0]!.id).toBe(a.owner);
  });
});
