import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, asUserWithoutSecondFactor, createClinic, createUser, key, pool } from "./helpers";

/*
 * 01.05: sensitive permissions count only in a sign-in confirmed with a second factor ("aal2"), when the clinic requires
 * it or the person turned the authenticator app on (ADR 0004, docs/feature-specs/01.05-optional-second-factor.md).
 * Synthetic data only.
 */
afterAll(async () => {
  await pool.end();
});

const SENSITIVE = ["audit.read", "cash_session.reconcile", "clinic.settings.manage", "data.export", "discount.approve",
  "expense.approve", "invoice.void", "price.manage", "refund.issue", "staff.manage", "stock.adjust.approve"];
const PRIVILEGED_ROLES = ["clinic_admin", "discount_approver", "owner", "refund_approver"];

let c: Awaited<ReturnType<typeof createClinic>>;
let cashier: string;

beforeAll(async () => {
  c = await createClinic("SecondFactor");
  cashier = (await addStaff(c.owner, c.org, ["cashier"], "Caisse Code")).user;
  // The tests of the rule itself run in a clinic that requires the app.
  await asSuperuser("update organizations set require_second_factor = true where id = $1", [c.org]);
});

describe("second sign-in factor, in a clinic that requires it (01.05)", () => {
  it("the sensitive permissions are the agreed list, and exactly the privileged roles hold them", async () => {
    const flagged = await asSuperuser<{ key: string }>("select key from permissions where requires_second_factor order by key");
    expect(flagged.rows.map((r) => r.key)).toEqual(SENSITIVE);
    const roles = await asSuperuser<{ key: string }>(`select distinct r.key from roles r
      join role_permissions rp on rp.role_id = r.id join permissions p on p.key = rp.permission_key
      where p.requires_second_factor and r.organization_id is null order by 1`);
    // If a role gains a sensitive permission, it must be added to app.has_role's list (and to the screens' rule).
    expect(roles.rows.map((r) => r.key)).toEqual(PRIVILEGED_ROLES);
  });

  it("without the second factor, the owner keeps every ordinary permission but none of the sensitive ones", async () => {
    const all = (await asSuperuser<{ key: string }>(`select rp.permission_key as key from role_permissions rp
      join roles r on r.id = rp.role_id where r.key = 'owner' and r.organization_id is null order by 1`)).rows.map((r) => r.key);
    expect(all.length).toBeGreaterThan(SENSITIVE.length);
    const check = (as: typeof asUserWithoutSecondFactor) => as<{ k: string; ok: boolean }>(c.owner,
      "select k, app.has_permission($1, k) as ok from unnest($2::text[]) k", [c.org, all]);
    const password = (await check(asUserWithoutSecondFactor)).rows;
    expect(password.filter((r) => r.ok).map((r) => r.k)).toEqual(all.filter((k) => !SENSITIVE.includes(k)));
    const confirmed = (await check(asUser)).rows;
    expect(confirmed.every((r) => r.ok)).toBe(true);
    // The owner role itself only counts once confirmed.
    expect((await asUserWithoutSecondFactor<{ ok: boolean }>(c.owner, "select app.has_role($1, 'owner') as ok", [c.org])).rows[0]!.ok).toBe(false);
    expect((await asUser<{ ok: boolean }>(c.owner, "select app.has_role($1, 'owner') as ok", [c.org])).rows[0]!.ok).toBe(true);
  });

  it("sensitive commands are refused without the second factor and work with it", async () => {
    const newcomer = await createUser("Nouvelle Recrue");
    const addStaffSql = "select public.add_staff_member($1, $2, $3, $4) as r";
    await expect(asUserWithoutSecondFactor(c.owner, addStaffSql, [c.org, newcomer, ["nurse"], key()])).rejects.toThrow(/PERMISSION_DENIED|OWNER_ONLY/);
    await asUser(c.owner, addStaffSql, [c.org, newcomer, ["nurse"], key()]);

    const version = (await asSuperuser<{ v: number }>("select row_version as v from organizations where id = $1", [c.org])).rows[0]!.v;
    const profile = "select public.update_clinic_profile($1, $2, 'Clinique Code', 'fr-CM', 'XAF', $3) as r";
    await expect(asUserWithoutSecondFactor(c.owner, profile, [c.org, version, key()])).rejects.toThrow(/PERMISSION_DENIED/);
    await asUser(c.owner, profile, [c.org, version, key()]);

    const audit = "select count(*) from audit_events where organization_id = $1";
    expect((await asUserWithoutSecondFactor<{ count: string }>(c.owner, audit, [c.org])).rows[0]!.count).toBe("0");
    expect(Number((await asUser<{ count: string }>(c.owner, audit, [c.org])).rows[0]!.count)).toBeGreaterThan(0);
  });

  it("staff without sensitive permissions work as before with a password only", async () => {
    const session = await asUserWithoutSecondFactor<{ r: { status: string } }>(cashier,
      "select public.open_cash_session($1, $2, 5000, null, $3) as r", [c.org, c.facility, key()]);
    expect(session.rows[0]!.r.status).toBe("open");
  });
});

describe("second sign-in factor is optional by default (ADR 0004)", () => {
  let d: Awaited<ReturnType<typeof createClinic>>;
  beforeAll(async () => {
    d = await createClinic("OptionalFactor");
  });
  const may = async (as: typeof asUserWithoutSecondFactor, user: string, org: string) =>
    (await as<{ ok: boolean }>(user, "select app.has_permission($1, 'staff.manage') and app.has_role($1, 'owner') as ok", [org])).rows[0]!.ok;

  it("a new clinic does not require the app: the owner works with a password only", async () => {
    expect((await asSuperuser<{ r: boolean }>("select require_second_factor as r from organizations where id = $1", [d.org])).rows[0]!.r)
      .toBe(false);
    expect(await may(asUserWithoutSecondFactor, d.owner, d.org)).toBe(true);
    const newcomer = await createUser("Recrue Sans Code");
    await asUserWithoutSecondFactor(d.owner, "select public.add_staff_member($1, $2, $3, $4)", [d.org, newcomer, ["nurse"], key()]);
  });

  it("someone who turned the app on needs the code for sensitive actions, in every clinic", async () => {
    const e = await createClinic("OwnFactor");
    await asSuperuser("insert into auth.mfa_factors (user_id, status) values ($1, 'unverified')", [e.owner]);
    expect(await may(asUserWithoutSecondFactor, e.owner, e.org)).toBe(true); // a set-up not finished does not count
    await asSuperuser("update auth.mfa_factors set status = 'verified' where user_id = $1", [e.owner]);
    expect(await may(asUserWithoutSecondFactor, e.owner, e.org)).toBe(false);
    expect(await may(asUser, e.owner, e.org)).toBe(true);
    // Ordinary work goes on with a password only.
    expect((await asUserWithoutSecondFactor<{ ok: boolean }>(e.owner, "select app.has_permission($1, 'patient.read') as ok", [e.org]))
      .rows[0]!.ok).toBe(true);
  });

  it("the owner can require the app for the clinic; it is audited, and only the settings permission may change it", async () => {
    const version = async () => (await asSuperuser<{ v: number }>("select row_version as v from organizations where id = $1", [d.org])).rows[0]!.v;
    const set = (user: string, on: boolean, v: number, as: typeof asUserWithoutSecondFactor = asUser) =>
      as<{ r: { require_second_factor: boolean } }>(user, "select public.update_security_settings($1, $2, $3, $4) as r", [d.org, v, on, key()]);
    const nurse = (await addStaff(d.owner, d.org, ["nurse"], "Infirmier Reglage")).user;
    await expect(set(nurse, true, await version())).rejects.toThrow(/PERMISSION_DENIED/);
    expect((await set(d.owner, true, await version(), asUserWithoutSecondFactor)).rows[0]!.r.require_second_factor).toBe(true);
    // From now on the owner needs the code, including to switch it off again.
    expect(await may(asUserWithoutSecondFactor, d.owner, d.org)).toBe(false);
    await expect(set(d.owner, false, await version(), asUserWithoutSecondFactor)).rejects.toThrow(/PERMISSION_DENIED/);
    await expect(set(d.owner, false, 1)).rejects.toThrow(/CONFLICT/);
    expect((await set(d.owner, false, await version())).rows[0]!.r.require_second_factor).toBe(false);
    const audit = await asSuperuser<{ details: { require_second_factor: boolean } }>(`select summary as details from audit_events
      where organization_id = $1 and action = 'clinic.security_settings' order by occurred_at`, [d.org]);
    expect(audit.rows.map((r) => r.details.require_second_factor)).toEqual([true, false]);
  });
});
