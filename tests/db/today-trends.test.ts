import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Today layout: today's figures with yesterday's up to the same local time. Counts and sums only. Synthetic data only.
type Pair = { today: number; yesterday: number };
type Trends = Record<string, Pair | string>;

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const trends = (user: string, org: string, facility: string | null = null) =>
  call<Trends>(user, "select public.today_trends($1, $2) as r", [org, facility]);
const patient = (user: string, org: string, facility: string, given: string) =>
  call<{ patient_id: string }>(user,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $4) as r",
    [org, facility, given, key()]).then((r) => r.patient_id);
const checkIn = (user: string, org: string, facility: string, p: string) =>
  call<{ id: string }>(user, "select public.check_in_patient($1, $2, $3, 'consultation', 'normal', 'doctor', null, null, $4) as r",
    [org, facility, p, key()]).then((v) => v.id);
// Moves a record back by one day, a minute before (counted) or after (not counted) the same time of day.
const back = (table: string, column: string, id: string, minutes: number) =>
  asSuperuser(`update public.${table} set ${column} = now() - interval '1 day' + make_interval(mins => $2) where id = $1`, [id, minutes]);
// Receipts are append-only, so a past one is written with its time (null: now).
const receipt = (org: string, facility: string, p: string, by: string, minor: number, minutes: number | null = null) => asSuperuser(
  `insert into public.receipts (organization_id, facility_id, patient_id, receipt_number, currency, total_minor, received_by, received_at)
   values ($1, $2, $3, $4, 'XAF', $5, $6,
           case when $7::int is null then now() else now() - interval '1 day' + make_interval(mins => $7::int) end)`,
  [org, facility, p, `T-${randomUUID().slice(0, 8)}`, minor, by, minutes]);

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carine Caisse");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nadia Infirmière");
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  return { ...c, reception, cashier, nurse, lab };
}

describe("today trends", () => {
  it("compares today with yesterday up to the same time, and gives each role only its figures", async () => {
    const c = await clinic("Trend-Roles");
    const pa = await patient(c.reception.user, c.org, c.facility, "Alpha");
    const pb = await patient(c.reception.user, c.org, c.facility, "Bravo");
    const pc = await patient(c.reception.user, c.org, c.facility, "Charlie");
    await checkIn(c.reception.user, c.org, c.facility, pa);
    await back("visits", "checked_in_at", await checkIn(c.reception.user, c.org, c.facility, pb), -1);
    await back("visits", "checked_in_at", await checkIn(c.reception.user, c.org, c.facility, pc), 1);
    await back("patients", "created_at", pb, -1);

    const r = await trends(c.reception.user, c.org);
    expect(Object.keys(r).sort()).toEqual(["appointments", "new_patients", "no_shows", "visits"]);
    expect(r.visits).toEqual({ today: 1, yesterday: 1 });
    expect(r.new_patients).toEqual({ today: 2, yesterday: 1 });

    const n = await trends(c.nurse.user, c.org);
    expect(n).toHaveProperty("vitals");
    expect(n).toHaveProperty("visits");
    expect(n).not.toHaveProperty("received");

    const l = await trends(c.lab.user, c.org);
    expect(Object.keys(l).sort()).toEqual(["lab_tests", "lab_validated"]);

    const o = await trends(c.owner, c.org);
    expect(o).toMatchObject({ visits: { today: 1, yesterday: 1 }, lab_tests: { today: 0, yesterday: 0 }, money_scope: "site" });
    expect(o).not.toHaveProperty("vitals");
  });

  it("shows the whole site's money only to finance readers; a cashier sees what they received", async () => {
    const c = await clinic("Trend-Money");
    const p = await patient(c.reception.user, c.org, c.facility, "Delta");
    await receipt(c.org, c.facility, p, c.cashier.user, 5000);
    await receipt(c.org, c.facility, p, c.owner, 3000);
    await receipt(c.org, c.facility, p, c.cashier.user, 2000, -1);
    await receipt(c.org, c.facility, p, c.cashier.user, 9000, 1);

    expect(await trends(c.cashier.user, c.org)).toMatchObject({ money_scope: "mine", currency: "XAF",
      received: { today: 5000, yesterday: 2000 }, payments: { today: 1, yesterday: 1 } });
    expect(await trends(c.owner, c.org)).toMatchObject({ money_scope: "site",
      received: { today: 8000, yesterday: 2000 }, payments: { today: 2, yesterday: 1 } });
    expect(await trends(c.reception.user, c.org)).not.toHaveProperty("received");
    expect(await trends(c.lab.user, c.org)).not.toHaveProperty("received");
  });

  it("keeps clinics apart and checks the site filter", async () => {
    const c = await clinic("Trend-Iso");
    const other = await clinic("Trend-Other");
    await checkIn(other.reception.user, other.org, other.facility, await patient(other.reception.user, other.org, other.facility, "Echo"));
    expect((await trends(c.reception.user, c.org)).visits).toEqual({ today: 0, yesterday: 0 });
    expect((await trends(c.reception.user, c.org, c.facility)).visits).toEqual({ today: 0, yesterday: 0 });
    await expect(trends(c.reception.user, other.org)).rejects.toThrow("PERMISSION_DENIED");
    await expect(trends(c.reception.user, c.org, other.facility)).rejects.toThrow("NOT_FOUND");
    await expect(trends(c.reception.user, c.org, randomUUID())).rejects.toThrow("NOT_FOUND");
    await expect(asUser(null, "select public.today_trends($1, null)", [c.org])).rejects.toThrow();
  });
});
