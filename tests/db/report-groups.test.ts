import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Backlog task 21: the Patients report (new, returning, lapsed; age, sex, town) and the new report rights. Synthetic data.
interface Patients {
  grain: string; lapsed_after_months: number;
  totals: { seen: number; new: number; returning: number; lapsed: number };
  rows: { period: string; new: number; returning: number }[];
  by_sex: { key: string; patients: number }[]; by_town: { key: string | null; patients: number }[];
  by_age: { key: string; patients: number }[];
}
const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const day = (n: number) => asSuperuser<{ d: string }>(
  "select to_char((now() at time zone 'Africa/Douala')::date + $1::int, 'YYYY-MM-DD') as d", [n]).then((r) => r.rows[0]!.d);

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const register = async (given: string, city: string | null) => {
    const id = await call<{ patient_id: string }>(reception.user,
      "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $4) as r",
      [c.org, c.facility, given, key()]).then((r) => r.patient_id);
    await asSuperuser("update patients set city = $2 where id = $1", [id, city]);
    return id;
  };
  /** A visit, closed and moved to `daysAgo` days back (0: today, left open). */
  const visit = async (patient: string, daysAgo: number) => {
    const v = await call<{ id: string }>(reception.user,
      "select public.check_in_patient($1, $2, $3, 'consultation', 'normal', 'doctor', null, null, $4) as r",
      [c.org, c.facility, patient, key()]);
    if (daysAgo > 0) {
      await asSuperuser(`update visits set status = 'clinically_closed', outcome = 'home', ticket_date = $2::date,
        checked_in_at = $2::date + time '09:00' where id = $1`, [v.id, await day(-daysAgo)]);
    }
  };
  return { ...c, reception, register, visit };
}

describe("Patients report (backlog task 21)", () => {
  it("splits the patients seen into new and returning, counts the lapsed, and groups by town", async () => {
    const c = await clinic("Rep-Pat-A");
    const back = await c.register("Alpha", "Douala");
    await c.visit(back, 400);
    await c.visit(back, 0); // returning
    const fresh = await c.register("Bravo", " douala ");
    await c.visit(fresh, 0); // new
    const gone = await c.register("Charlie", "Yaoundé");
    await c.visit(gone, 300); // lapsed after 6 months
    const recent = await c.register("Delta", null);
    await c.visit(recent, 30); // not lapsed, not seen

    const today = await day(0);
    const r = await call<Patients>(c.owner, "select public.report_patients($1, null, $2, $2) as r", [c.org, today]);
    expect(r.totals).toEqual({ seen: 2, new: 1, returning: 1, lapsed: 1 });
    expect(r.lapsed_after_months).toBe(6);
    expect(r.rows).toEqual([{ period: today, new: 1, returning: 1 }]);
    // "Douala" and " douala " are one town.
    expect(r.by_town).toHaveLength(1);
    expect(r.by_town[0]!.key?.trim().toLowerCase()).toBe("douala");
    expect(r.by_town[0]!.patients).toBe(2);
    expect(r.by_sex).toEqual([{ key: "female", patients: 2 }]);

    // A longer period: the 30-day patient is seen and new; the 300-day one (outside) is still lapsed.
    const month = await call<Patients>(c.owner, "select public.report_patients($1, $2, $3, $4) as r", [c.org, c.facility, await day(-60), today]);
    expect(month.totals).toMatchObject({ seen: 3, new: 2, returning: 1, lapsed: 1 });

    // The owner sets "lapsed after" to 12 months: 300 days is no longer lapsed.
    await expect(asUser(c.reception.user, "select public.set_lapsed_after_months($1, 12, $2)", [c.org, key()])).rejects.toThrow(/PERMISSION_DENIED/);
    await expect(asUser(c.owner, "select public.set_lapsed_after_months($1, 40, $2)", [c.org, key()])).rejects.toThrow(/INVALID_REQUEST/);
    await asUser(c.owner, "select public.set_lapsed_after_months($1, 12, $2)", [c.org, key()]);
    const later = await call<Patients>(c.owner, "select public.report_patients($1, null, $2, $2) as r", [c.org, today]);
    expect(later.totals.lapsed).toBe(0);
    expect(later.lapsed_after_months).toBe(12);
    const audit = await asSuperuser("select 1 from audit_events where organization_id = $1 and action = 'clinic.lapsed_after_months'", [c.org]);
    expect(audit.rowCount).toBe(1);
  });

  it("is for the owner and clinic admin; other clinics and reception are refused; exports are audited", async () => {
    const c = await clinic("Rep-Pat-B");
    const other = await clinic("Rep-Pat-B2");
    const today = await day(0);
    await expect(asUser(c.reception.user, "select public.report_patients($1, null, $2, $2)", [c.org, today])).rejects.toThrow(/PERMISSION_DENIED/);
    await expect(asUser(other.owner, "select public.report_patients($1, null, $2, $2)", [c.org, today])).rejects.toThrow(/PERMISSION_DENIED/);
    await expect(asUser(c.owner, "select public.report_patients($1, null, $2, $3)", [c.org, today, await day(-1)])).rejects.toThrow(/INVALID_DATES/);
    // Task 23: reception has no reports at all now.
    await expect(asUser(c.reception.user, "select public.report_patient_volume($1, null, $2, $2)", [c.org, today])).rejects.toThrow(/PERMISSION_DENIED/);

    for (const report of ["patients", "money"]) {
      await asUser(c.owner, "select public.record_report_export($1, null, $2, $3, $3, 'xlsx', 4)", [c.org, report, today]);
    }
    await expect(asUser(c.reception.user, "select public.record_report_export($1, null, 'patients', $2, $2, 'xlsx', 4)", [c.org, today]))
      .rejects.toThrow(/PERMISSION_DENIED/);
    const audit = await asSuperuser<{ report: string }>(
      "select summary->>'report' as report from audit_events where organization_id = $1 and action = 'report.export'", [c.org]);
    expect(audit.rows.map((r) => r.report).sort()).toEqual(["money", "patients"]);
  });
});
