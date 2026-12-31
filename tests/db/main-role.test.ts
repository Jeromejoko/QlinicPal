import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// The main role of someone with several roles (docs/feature-specs/09.15-home.md): an order, never a permission. Synthetic data only.
type Clinic = Awaited<ReturnType<typeof createClinic>>;
let c: Clinic;
let other: Clinic;
let both: { user: string; membership: string };
let admin: { user: string; membership: string };

const set = (user: string, org: string, membership: string, role: string | null, k = key()) =>
  asUser(user, "select public.set_member_main_role($1, $2, $3, $4)", [org, membership, role, k]);
const read = (user: string, membership: string) =>
  asUser<{ main_role_key: string | null }>(user, "select main_role_key from memberships where id = $1", [membership]).then((r) => r.rows);
const audits = (membership: string) => asSuperuser("select summary as metadata from audit_events where action = 'membership.main_role_change' and entity_id = $1 order by seq",
  [membership]).then((r) => r.rows.map((x) => (x as { metadata: unknown }).metadata));

beforeAll(async () => {
  c = await createClinic("MainA");
  other = await createClinic("MainB");
  both = await addStaff(c.owner, c.org, ["receptionist", "cashier"], "Béa Deux");
  admin = await addStaff(c.owner, c.org, ["clinic_admin"], "Alma Admin");
}, 60_000);

describe("main role", () => {
  it("is empty at first, set by who manages the staff, and logged once for each change", async () => {
    expect(await read(both.user, both.membership)).toEqual([{ main_role_key: null }]);
    const k = key();
    await set(c.owner, c.org, both.membership, "cashier", k);
    await set(c.owner, c.org, both.membership, "cashier", k);
    await set(admin.user, c.org, both.membership, "cashier");
    expect(await read(both.user, both.membership)).toEqual([{ main_role_key: "cashier" }]);
    await set(admin.user, c.org, both.membership, null);
    expect(await read(both.user, both.membership)).toEqual([{ main_role_key: null }]);
    expect(await audits(both.membership)).toEqual([{ from: null, to: "cashier" }, { from: "cashier", to: null }]);
  });
  it("only one of the roles the person holds", async () => {
    for (const role of ["owner", "doctor", "no_such_role", ""]) await expect(set(c.owner, c.org, both.membership, role)).rejects.toThrow("UNKNOWN_ROLE");
  });
  it("not by someone who does not manage the staff, nor straight in the table", async () => {
    await expect(set(both.user, c.org, both.membership, "cashier")).rejects.toThrow("PERMISSION_DENIED");
    await expect(asUser(both.user, "update memberships set main_role_key = 'cashier' where id = $1", [both.membership])).rejects.toThrow("permission denied");
  });
  it("never across clinics", async () => {
    await expect(set(other.owner, other.org, both.membership, "cashier")).rejects.toThrow("NOT_FOUND");
    await expect(set(other.owner, c.org, both.membership, "cashier")).rejects.toThrow("PERMISSION_DENIED");
    expect(await read(other.owner, both.membership)).toEqual([]);
  });
  it("gives and takes no permission; editing the roles keeps it", async () => {
    const may = () => Promise.all(["visit.checkin", "payment.record", "staff.manage", "finance.reports.read"].map((p) =>
      asUser<{ ok: boolean }>(both.user, "select app.has_permission($1, $2) as ok", [c.org, p]).then((r) => r.rows[0]!.ok)));
    const before = await may();
    for (const role of ["cashier", "receptionist"]) {
      await set(c.owner, c.org, both.membership, role);
      expect(await may()).toEqual(before);
    }
    await asUser(c.owner, "select public.set_member_roles($1, $2, $3, $4)", [c.org, both.membership, ["receptionist", "cashier", "nurse"], key()]);
    expect(await read(both.user, both.membership)).toEqual([{ main_role_key: "receptionist" }]);
  });
  it("a person removed from the clinic is not found", async () => {
    const gone = await addStaff(c.owner, c.org, ["nurse", "cashier"], "Gil Parti");
    await asUser(c.owner, "select public.set_member_status($1, $2, 'removed', $3)", [c.org, gone.membership, key()]);
    await expect(set(c.owner, c.org, gone.membership, "nurse")).rejects.toThrow("NOT_FOUND");
  });
});
