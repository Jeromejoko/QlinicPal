import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asUser, createClinic, key, passLabGate, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Group 21: role dashboards (09.01-09.05). Counts only. Synthetic data only.
type Summary = Record<string, Record<string, unknown> | number>;
interface Item { id: string; test_name: string; row_version: number }
interface Detail { id: string; items: Item[] }

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const summary = (user: string, org: string, facility: string | null = null) =>
  call<Summary>(user, "select public.dashboard_summary($1, $2) as r", [org, facility]);
const patient = (user: string, org: string, facility: string, given: string) =>
  call<{ patient_id: string }>(user,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $4) as r",
    [org, facility, given, key()]).then((r) => r.patient_id);
const checkIn = (user: string, org: string, facility: string, p: string, kind: string, priority: string, waiting: string) =>
  call<{ id: string }>(user, "select public.check_in_patient($1, $2, $3, $4, $5, $6, null, null, $7) as r",
    [org, facility, p, kind, priority, waiting, key()]).then((v) => v.id);

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carine Caisse");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Dr Daniel");
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  return { ...c, reception, cashier, doctor, lab };
}

describe("role dashboards (09.01-09.05)", () => {
  it("gives each role only its sections, with counts of today's work at its site", async () => {
    const c = await clinic("Dash-Roles");
    const a = await checkIn(c.reception.user, c.org, c.facility, await patient(c.reception.user, c.org, c.facility, "Alpha"),
      "consultation", "urgent", "triage");
    await checkIn(c.reception.user, c.org, c.facility, await patient(c.reception.user, c.org, c.facility, "Bravo"),
      "consultation", "normal", "doctor");
    const inCare = await checkIn(c.reception.user, c.org, c.facility, await patient(c.reception.user, c.org, c.facility, "Charlie"),
      "consultation", "normal", "doctor");
    await call(c.doctor.user, "select public.move_visit($1, $2, 1, 'call', null, $3) as r", [c.org, inCare, key()]);
    expect(a).toBeTruthy();

    const r = await summary(c.reception.user, c.org);
    expect(Object.keys(r).sort()).toEqual(["approvals", "reception", "sites"]);
    expect(r.reception).toMatchObject({ waiting_triage: 1, waiting_doctor: 1, in_care: 1, done: 0, cancelled: 0,
      urgent_waiting: 1, new_patients: 3, appointments: { to_come: 0, late: 0, arrived: 0, no_show: 0, cancelled: 0 } });
    expect(r.approvals).toEqual({});
    expect(r.sites).toBe(1);

    const d = await summary(c.doctor.user, c.org);
    // Doctors and nurses may check patients in (docs/04), so they see the reception figures too.
    expect(Object.keys(d).sort()).toEqual(["approvals", "clinical", "reception", "sites"]);
    expect(d).not.toHaveProperty("lab");
    expect(d).not.toHaveProperty("management");
    expect(d.clinical).toMatchObject({ my_in_care: 1, waiting_doctor: 1, my_unsigned_notes: 0, my_lab_open: 0, my_lab_ready: 0 });

    const l = await summary(c.lab.user, c.org);
    expect(Object.keys(l).sort()).toEqual(["approvals", "lab", "sites"]);

    const o = await summary(c.owner, c.org);
    expect(o).toHaveProperty("reception"); // ADR 0006: owners also run the front desk
    expect(o).not.toHaveProperty("clinical");
    expect(o.management).toMatchObject({ visits_today: 3, visits_month: 3, patients_today: 3, patients_month: 3,
      lab_tests_today: 0, no_shows_month: 0, stock: { low: 0, expiring: 0 } });
    expect(o.approvals).toMatchObject({ billing: 0, expenses: 0, supplier_bills: 0, stock_adjustments: 0, stock_counts: 0,
      cash_sessions: 0 });

    const cash = await summary(c.cashier.user, c.org);
    expect(cash).not.toHaveProperty("management");
    expect(cash.approvals).not.toHaveProperty("expenses");
  });

  it("counts the lab worklist by step", async () => {
    const c = await clinic("Dash-Lab");
    const test = async (name: string) => (await call<{ id: string }>(c.lab.user, "select public.create_lab_test($1, $2, $3) as r",
      [c.org, JSON.stringify({ name, section: "other", sample_type: "urine", parameters: [{ key: "x", name: "X", kind: "text" }] }),
        key()])).id;
    const tests = [await test("Test A"), await test("Test B"), await test("Test C")];
    const visit = await checkIn(c.reception.user, c.org, c.facility, await patient(c.reception.user, c.org, c.facility, "Delta"),
      "lab_only", "normal", "doctor");
    const order = await call<{ id: string }>(c.lab.user, "select public.create_lab_order($1, $2, 'walk_in', null, null, true, $3, $4) as r",
      [c.org, visit, tests, key()]);
    let d = await call<Detail>(c.lab.user, "select public.get_lab_order($1, $2) as r", [c.org, order.id]);
    expect((await summary(c.lab.user, c.org)).lab).toMatchObject({ waiting_sample: 3, waiting_result: 0, urgent_open: 3 });
    await passLabGate(d.id);
    d = await call<Detail>(c.lab.user, "select public.collect_lab_samples($1, $2, $3, $4) as r",
      [c.org, d.id, d.items.slice(0, 2).map((i) => i.id), key()]);
    const first = d.items.find((i) => i.test_name === "Test A")!;
    await call(c.lab.user, "select public.enter_lab_result($1, $2, $3, $4, null, null, $5) as r",
      [c.org, first.id, first.row_version, JSON.stringify({ x: "Normal" }), key()]);
    expect((await summary(c.lab.user, c.org)).lab).toMatchObject({ waiting_sample: 1, waiting_result: 1, waiting_validation: 1,
      urgent_open: 3, validated_today: 0, turnaround_minutes: null });
    expect((await summary(c.owner, c.org)).management).toMatchObject({ lab_tests_today: 3, lab_tests_month: 3 });
  });

  it("lists what waits for a decision, never the person's own requests", async () => {
    const c = await clinic("Dash-Approvals");
    const [category] = await call<{ id: string }[]>(c.owner, "select public.list_expense_categories($1) as r", [c.org]);
    const expense = (user: string) => call(user,
      "select public.create_expense($1, $2, $3, 'Carburant du groupe électrogène', 5000, current_date, null, $4) as r",
      [c.org, c.facility, category!.id, key()]);
    await expense(c.cashier.user);
    await expense(c.owner);
    expect((await summary(c.owner, c.org)).approvals).toMatchObject({ expenses: 1 });
    expect((await summary(c.cashier.user, c.org)).approvals).toEqual({});
  });

  it("keeps clinics apart and checks the site filter", async () => {
    const c = await clinic("Dash-Iso");
    const other = await clinic("Dash-Other");
    await checkIn(other.reception.user, other.org, other.facility, await patient(other.reception.user, other.org, other.facility, "Echo"),
      "consultation", "normal", "doctor");
    expect((await summary(c.reception.user, c.org)).reception).toMatchObject({ waiting_doctor: 0, new_patients: 0 });
    expect((await summary(c.reception.user, c.org, c.facility)).sites).toBe(1);
    await expect(summary(c.reception.user, other.org)).rejects.toThrow("PERMISSION_DENIED");
    await expect(summary(c.reception.user, c.org, other.facility)).rejects.toThrow("NOT_FOUND");
    await expect(summary(c.reception.user, c.org, randomUUID())).rejects.toThrow("NOT_FOUND");
    await expect(asUser(null, "select public.dashboard_summary($1, null)", [c.org])).rejects.toThrow();
  });
});
