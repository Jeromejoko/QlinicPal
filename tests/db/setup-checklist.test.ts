import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

/*
 * 01.02 setup checklist: the dashboard's "Set up your clinic" list (docs/feature-specs/01.02-setup-checklist.md).
 * Synthetic data only.
 */
afterAll(async () => {
  await pool.end();
});

type Progress = { dismissed_at: string | null; tasks: Record<string, boolean> };
const TASKS = ["clinic_details", "departments", "prices", "medicine_prices", "reagents", "team", "opening_hours", "first_patient", "first_visit"];

let c: Awaited<ReturnType<typeof createClinic>>;
let other: Awaited<ReturnType<typeof createClinic>>;
let cashier: string;
let admin: string;

const progress = async (user: string, org = c.org) =>
  (await asUser<{ r: Progress }>(user, "select public.setup_progress($1) as r", [org])).rows[0]!.r;

beforeAll(async () => {
  c = await createClinic("Checklist");
  other = await createClinic("ChecklistOther");
});

describe("setup checklist (01.02)", () => {
  it("a new clinic has every task open and the list shown", async () => {
    const p = await progress(c.owner);
    expect(p.dismissed_at).toBeNull();
    expect(Object.keys(p.tasks).sort()).toEqual([...TASKS].sort());
    // Nothing to price or link yet: no medicines (task 11) and no lab tests (task 15), so those steps are done.
    const { medicine_prices, reagents, ...rest } = p.tasks;
    expect([medicine_prices, reagents]).toEqual([true, true]);
    expect(Object.values(rest).every((v) => v === false)).toBe(true);
  });

  it("ticks each task from the clinic's own data, and archived rows do not count", async () => {
    cashier = (await addStaff(c.owner, c.org, ["cashier"], "Caisse Liste")).user;
    admin = (await addStaff(c.owner, c.org, ["clinic_admin"], "Admin Liste")).user;
    await asSuperuser("update facilities set phone = '+237 600 000 000' where id = $1", [c.facility]);
    await asSuperuser("insert into departments (organization_id, facility_id, name, archived_at) values ($1, $2, 'Ancien', now())",
      [c.org, c.facility]);
    let p = await progress(c.owner);
    expect(p.tasks).toMatchObject({ team: true, clinic_details: true, departments: false });

    await asSuperuser("insert into departments (organization_id, facility_id, name) values ($1, $2, 'Médecine générale')", [c.org, c.facility]);
    const service = (await asSuperuser<{ id: string }>(
      "insert into services (organization_id, name, category) values ($1, 'Consultation', 'consultation') returning id", [c.org])).rows[0]!.id;
    p = await progress(c.owner);
    expect(p.tasks.departments).toBe(true);
    expect(p.tasks.prices).toBe(false);
    await asSuperuser("insert into service_prices (organization_id, service_id, amount_minor, currency) values ($1, $2, 5000, 'XAF')",
      [c.org, service]);
    expect((await progress(c.owner)).tasks.prices).toBe(true);

    // Empty working hours do not count; a day with hours does.
    await asSuperuser("insert into clinician_schedules (organization_id, facility_id, membership_id) values ($1, $2, $3)",
      [c.org, c.facility, c.ownerMembership]);
    expect((await progress(c.owner)).tasks.opening_hours).toBe(false);
    await asSuperuser(`update clinician_schedules set blocks = '[{"weekday":1,"start":"08:00","end":"12:00"}]' where organization_id = $1`, [c.org]);
    expect((await progress(c.owner)).tasks.opening_hours).toBe(true);

    const reception = (await addStaff(c.owner, c.org, ["receptionist"], "Aline Liste")).user;
    const patient = (await asUser<{ r: { patient_id: string } }>(reception,
      "select public.register_patient($1, $2, 'Liste', 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $3) as r",
      [c.org, c.facility, key()])).rows[0]!.r.patient_id;
    p = await progress(c.owner);
    expect(p.tasks).toMatchObject({ first_patient: true, first_visit: false });
    await asUser(reception, "select public.check_in_patient($1, $2, $3, 'consultation', 'normal', 'triage', null, null, $4)",
      [c.org, c.facility, patient, key()]);
    expect(Object.values((await progress(c.owner)).tasks).every((v) => v === true)).toBe(true);

    // Another clinic's data never ticks this clinic's list.
    await asSuperuser("insert into departments (organization_id, facility_id, name) values ($1, $2, 'Pédiatrie')", [other.org, other.facility]);
    expect((await progress(other.owner, other.org)).tasks).toMatchObject({ departments: true, prices: false, team: false });
  });

  it("answers yes/no only", async () => {
    const p = await progress(c.owner);
    expect(Object.values(p.tasks).every((v) => typeof v === "boolean")).toBe(true);
  });

  it("a clinic admin may read it; other roles and other clinics may not", async () => {
    await progress(admin);
    await expect(progress(cashier)).rejects.toThrow(/PERMISSION_DENIED/);
    await expect(progress(other.owner, c.org)).rejects.toThrow(/PERMISSION_DENIED/);
    await expect(asUser(other.owner, "select public.dismiss_setup_checklist($1, $2)", [c.org, key()])).rejects.toThrow(/PERMISSION_DENIED/);
    await expect(asUser(cashier, "select public.dismiss_setup_checklist($1, $2)", [c.org, key()])).rejects.toThrow(/PERMISSION_DENIED/);
  });

  it("hiding is kept, audited once, keeps the first date and leaves row_version alone", async () => {
    const version = async () => (await asSuperuser<{ v: number }>("select row_version as v from organizations where id = $1", [c.org])).rows[0]!.v;
    const before = await version();
    const k = key();
    const first = (await asUser<{ r: { dismissed_at: string } }>(c.owner, "select public.dismiss_setup_checklist($1, $2) as r", [c.org, k])).rows[0]!.r;
    expect(first.dismissed_at).toBeTruthy();
    const replay = (await asUser<{ r: { dismissed_at: string } }>(c.owner, "select public.dismiss_setup_checklist($1, $2) as r", [c.org, k])).rows[0]!.r;
    expect(replay).toEqual(first);
    const again = (await asUser<{ r: { dismissed_at: string } }>(admin, "select public.dismiss_setup_checklist($1, $2) as r", [c.org, key()])).rows[0]!.r;
    expect(again.dismissed_at).toBe(first.dismissed_at);
    expect((await progress(c.owner)).dismissed_at).toBe(first.dismissed_at);
    expect(await version()).toBe(before);
    const audit = await asSuperuser<{ count: string }>(
      "select count(*) from audit_events where organization_id = $1 and action = 'clinic.setup_checklist_dismissed'", [c.org]);
    expect(audit.rows[0]!.count).toBe("1");
    // The other clinic's list is still shown.
    expect((await progress(other.owner, other.org)).dismissed_at).toBeNull();
  });
});
