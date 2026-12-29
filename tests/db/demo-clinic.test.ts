import { afterAll, describe, expect, it } from "vitest";
import { Json, seedDemoClinic, type Driver } from "../../scripts/demo-clinic/seed";
import { asSuperuser, asUser, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// The demo clinic (scripts/demo-clinic) runs through the real server commands; here against the test database.
const sqlOf = (fn: string, args: Record<string, unknown>) => {
  const names = Object.keys(args);
  const values = names.map((n) => (args[n] instanceof Json ? JSON.stringify((args[n] as Json).value) : args[n]));
  return { call: `public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(", ")})`, values };
};
const local: Driver = {
  async createUser(email, fullName) {
    const r = await asSuperuser<{ id: string }>(
      "insert into auth.users (id, email, raw_user_meta_data) values (gen_random_uuid(), $1, $2) returning id", [email, { full_name: fullName }]);
    return r.rows[0]!.id;
  },
  async call<T>(userId: string, fn: string, args: Record<string, unknown>) {
    const q = sqlOf(fn, args);
    return asUser<{ r: T }>(userId, `select ${q.call} as r`, q.values).then((r) => r.rows[0]!.r);
  },
  async rows<T>(userId: string, fn: string, args: Record<string, unknown>) {
    const q = sqlOf(fn, args);
    return asUser(userId, `select * from ${q.call}`, q.values).then((r) => r.rows as T[]);
  },
};

describe("the demo clinic (scripts/demo-clinic)", () => {
  it("creates a clinic with one account per role and a clinic day in progress", async () => {
    const demo = await seedDemoClinic(local, { tag: `t${Date.now().toString(36)}` });
    const org = demo.organizationId;
    expect(Object.keys(demo.users)).toEqual(["owner", "admin", "reception", "cashier", "nurse", "doctor", "lab", "store", "pharmacist"]);
    expect(demo.users.doctor.email).toMatch(/^doctor\.t[a-z0-9]+@demo\.qlinicpal\.com$/);

    const roles = await asSuperuser<{ key: string }>(`select r.key from memberships m join membership_roles mr on mr.membership_id = m.id
      join roles r on r.id = mr.role_id where m.organization_id = $1 order by r.key`, [org]);
    expect(roles.rows.map((r) => r.key)).toEqual(["cashier", "clinic_admin", "doctor", "inventory_officer", "lab_technician", "nurse",
      "owner", "pharmacist", "receptionist"]);

    // Backlog task 12: the four demo medicines are medicines with a selling price.
    const unpriced = await asSuperuser<{ n: number }>("select private.unpriced_medicines($1) as n", [org]);
    const medicines = await asSuperuser<{ n: string }>(`select count(*) as n from inventory_items i
      join stock_categories c on c.id = i.category_id and c.kind = 'medicine' where i.organization_id = $1`, [org]);
    expect([Number(medicines.rows[0]!.n), unpriced.rows[0]!.n]).toEqual([4, 0]);

    // Backlog task 14: lab items in a Laboratory location; GE and GLY say what they use; Synthia's GE result took one slide,
    // 2 mL of Giemsa and one lancet out of stock.
    const noReagents = await asSuperuser<{ n: number }>("select private.tests_without_reagents($1) as n", [org]);
    expect(noReagents.rows[0]!.n).toBe(0);
    const lab = await asSuperuser<{ name: string; q: string }>(`select i.name, sum(m.quantity) as q from stock_movements m
      join inventory_items i on i.id = m.item_id join stock_locations l on l.id = m.location_id and l.kind = 'laboratory'
      where m.organization_id = $1 group by i.name order by i.name`, [org]);
    expect(lab.rows.map((r) => [r.name, Number(r.q)])).toEqual([["Bandelettes glycémie", 100], ["Colorant Giemsa", 498],
      ["Lames porte-objet", 199], ["Lancettes stériles", 299]]);

    const visits = await asSuperuser<{ status: string; waiting_for: string | null }>(
      "select status, waiting_for from visits where organization_id = $1 order by checked_in_at", [org]);
    expect(visits.rows.map((v) => v.status)).toEqual(["clinically_closed", "in_care", "checked_in", "checked_in", "checked_in", "checked_in"]);
    expect(visits.rows.slice(2).map((v) => v.waiting_for)).toEqual(["doctor", "doctor", "triage", "triage"]);

    const money = await asSuperuser<{ status: string; n: string }>(
      "select status, count(*) as n from invoices where organization_id = $1 group by status order by status", [org]);
    expect(Object.fromEntries(money.rows.map((r) => [r.status, Number(r.n)]))).toEqual({ draft: 3, issued: 1, paid: 4 }); // 2 bills opened empty at arrival (queue flow)
    const labs = await asSuperuser<{ status: string }>(
      "select i.status from lab_order_items i where i.organization_id = $1 order by i.status", [org]);
    expect(labs.rows.length).toBe(2);
    expect((await asSuperuser("select 1 from cash_sessions where organization_id = $1 and status = 'open'", [org])).rowCount).toBe(1);
    expect((await asSuperuser("select 1 from expenses where organization_id = $1 and status = 'pending'", [org])).rowCount).toBe(1);
    // New check-ins bill the consultation (backlog task 8).
    expect((await asSuperuser("select visit_type from visit_type_services where organization_id = $1 order by 1", [org])).rows)
      .toEqual([{ visit_type: "consultation" }, { visit_type: "follow_up" }]);
    expect((await asSuperuser("select 1 from patients where organization_id = $1", [org])).rowCount).toBe(10);
    expect(demo.counts.appointments).toBeGreaterThanOrEqual(3);
    // Booking confirmations for patients who agreed are due at once: "Reminders to send" has something to show.
    const due = await asSuperuser("select 1 from notifications where organization_id = $1 and status = 'scheduled' and scheduled_at <= now()", [org]);
    expect(due.rowCount).toBeGreaterThanOrEqual(1);
  });
  it("still opens once its data is from before the payment gate (03.08d, as the backfill left older clinics)", async () => {
    const demo = await seedDemoClinic(local, { tag: `g${Date.now().toString(36)}` });
    const org = demo.organizationId;
    const facility = demo.facilityId;
    // Its own name: the check below counts by clinic, and the first demo clinic has a request waiting at To pay.
    const clinicName = `${demo.clinicName} (avant)`;
    await asSuperuser("update organizations set name = $2 where id = $1", [org, clinicName]);
    // What 20270319000001 did to rows made before the gate: outcome 'before_gate' (its decisions, append-only, stay).
    // The same flags as the migration's Part 7, in one transaction.
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('app.gate_migrating', 'on', true), set_config('app.gate_write', 'on', true)");
      await client.query("update visits set gate_outcome = 'before_gate', gate_at = coalesce(checked_in_at, now()) where organization_id = $1", [org]);
      await client.query("select set_config('app.lab_check_in_write', 'on', true)");
      await client.query("update lab_orders set gate_outcome = 'before_gate', gate_at = coalesce(gate_at, created_at), sent_to_payment_at = coalesce(sent_to_payment_at, created_at), checked_in_at = coalesce(checked_in_at, created_at) where organization_id = $1", [org]);
      await client.query("commit");
    } finally {
      client.release();
    }

    const call = <T>(user: string, fn: string, args: unknown[]) =>
      asUser<{ r: T }>(user, `select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(", ")}) as r`, args).then((r) => r.rows[0]!.r);
    const reception = demo.users.reception.userId;
    const cashier = demo.users.cashier.userId;
    const lab = demo.users.lab.userId;
    // The Queue page: the board and the three backlogs.
    const board = await call<{ visits: { visit_id: string; stage: string }[]; done: unknown[] }>(reception, "reception_board", [org, facility]);
    expect(board.visits.length + board.done.length).toBeGreaterThan(0);
    // Marked before the gate: none of these waits at Payment again.
    expect(board.visits.filter((v) => v.stage === "payment")).toEqual([]);
    for (const b of ["consultation", "follow_up"]) await call(reception, "list_backlog", [org, facility, b]);
    await call(lab, "list_backlog", [org, facility, "lab"]);
    // The Laboratory board.
    const work = await call<{ orders: { board_stage?: string }[] }>(lab, "list_lab_worklist", [org, facility]);
    expect(work.orders.filter((o) => o.board_stage === "requested")).toEqual([]);
    // Finance: every visit's bill page and the unpaid list.
    const visits = await asSuperuser<{ id: string }>("select id from visits where organization_id = $1", [org]);
    expect(visits.rows.length).toBeGreaterThan(0);
    for (const v of visits.rows) {
      const bill = await call<{ decisions: unknown[]; invoices: unknown[] }>(cashier, "get_visit_billing", [org, v.id]);
      expect(Array.isArray(bill.invoices)).toBe(true);
    }
    await asUser(cashier, "select * from public.list_unpaid_invoices($1)", [org]);
    // The read-only check to run after the release (scripts/gate-check.sql) runs and counts this clinic's tickets.
    const { readFileSync } = await import("node:fs");
    const check = await asSuperuser<{ clinic: string; kind: string; stage: string; gate: string; tickets: number }>(
      readFileSync("scripts/gate-check.sql", "utf8"));
    const ours = check.rows.filter((r) => r.clinic === clinicName);
    expect(ours.length).toBeGreaterThan(0);
    expect(ours.every((r) => r.stage !== "payment")).toBe(true);
  });
});
