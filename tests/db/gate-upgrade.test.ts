// The payment gate's release on a clinic with lab requests already under way (screen standard, phase 1). Seen on
// 28 December 2026: the app was updated before the database, so requests with results showed at Requested and the
// Backlog failed. Here a database stops just before 20270319000001, gets requests at every step through that version's
// own commands, and is then updated: every request is at its correct step, the backlogs open, no payment is invented.
// Synthetic data only.
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const DB = "qlinicpal_upgrade";
const GATE = "20270319000001";
const STANDARD = "20270323000001";
const DIR = "supabase/migrations";
const admin = new URL(process.env.TEST_DATABASE_ADMIN_URL ?? "postgres://postgres@127.0.0.1:54329/postgres");
const target = new URL(admin);
target.pathname = `/${DB}`;
const files = readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();

let db: pg.Client;
const key = () => `upgrade-${randomUUID()}`;

async function onServer(sql: string[]) {
  const client = new pg.Client({ connectionString: admin.toString() });
  await client.connect();
  for (const s of sql) await client.query(s);
  await client.end();
}
async function migrate(list: string[]) {
  for (const f of list) {
    await db.query("begin");
    await db.query(readFileSync(join(DIR, f), "utf8"));
    await db.query("commit");
  }
}
/** A server command as a signed-in person, by position. */
async function call<T>(user: string, fn: string, args: unknown[]): Promise<T> {
  await db.query("begin");
  try {
    await db.query("set local role authenticated");
    await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: user, role: "authenticated", aal: "aal2" })]);
    const r = await db.query<{ r: T }>(`select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(", ")}) as r`, args);
    await db.query("commit");
    return r.rows[0]!.r;
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}
async function person(name: string) {
  const id = randomUUID();
  await db.query("insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)", [id, `${id}@example.test`, { full_name: name }]);
  return id;
}

type Order = { id: string; board_stage?: string; gate_outcome?: string | null; items: { id: string; row_version: number; result_flag: string | null }[] };
const money = async () => (await db.query(`select (select count(*)::int from payments) as payments,
  (select count(*)::int from receipts) as receipts, (select coalesce(sum(paid_minor), 0)::int from invoices) as paid`)).rows[0];

beforeAll(async () => {
  await onServer([`drop database if exists ${DB} with (force)`, `create database ${DB}`]);
  db = new pg.Client({ connectionString: target.toString() });
  await db.connect();
  await db.query(readFileSync("tests/db/supabase-stub.sql", "utf8"));
  await migrate(files.filter((f) => f < GATE));
}, 120_000);
afterAll(async () => {
  await db?.end();
  await onServer([`drop database if exists ${DB} with (force)`]);
});

describe("updating a clinic whose lab requests are already under way", () => {
  it("puts each request at its correct step, opens the backlogs and invents no payment", async () => {
    const owner = await person("Olive Owner");
    const c = await call<{ organization_id: string; facility_id: string }>(owner, "create_organization",
      ["Clinique Mise à jour", `upgrade-${randomUUID().slice(0, 8)}`, "Centre", "MAJ", key()]);
    const org = c.organization_id;
    const site = c.facility_id;
    const staff = async (role: string, name: string) => {
      const id = await person(name);
      await call(owner, "add_staff_member", [org, id, [role], key()]);
      return id;
    };
    const lab = await staff("lab_technician", "Luc Labo");
    const doctor = await staff("doctor", "Dora Docteur");
    const reception = await staff("receptionist", "Aline Reception");
    const service = await call<{ id: string }>(owner, "create_service", [org, "Glycémie", null, "laboratory", 2500, key()]);
    const test = await call<{ id: string }>(lab, "create_lab_test", [org, JSON.stringify({ name: "Glycémie", section: "biochemistry",
      sample_type: "blood", service_id: service.id, parameters: [{ key: "glu", name: "Glucose", kind: "number", unit: "g/L", decimals: 2,
        ranges: [{ sex: "any", low: 0.7, high: 1.1, critical_low: 0.4, critical_high: 3 }] }] }), key()]);

    let n = 0;
    const request = (urgent: boolean) => call<Order>(lab, "create_walk_in_lab_request", [org, site, null,
      JSON.stringify({ family_name: `Fictif${++n}`, given_names: "Test", sex: "female", estimated_age_years: 30 + n, phone: `+23769910020${n}` }),
      [test.id], null, urgent, false, key()]);
    const collect = (o: Order) => call<Order>(lab, "collect_lab_samples", [org, o.id, o.items.map((i) => i.id), key()]);
    const enter = (o: Order, glu: number) => call<Order>(lab, "enter_lab_result",
      [org, o.items[0]!.id, o.items[0]!.row_version, JSON.stringify({ glu }), null, null, key()]);
    // Urgent requests were not held for payment then; none of these is paid.
    const unpaid = await request(false);
    const sampled = await collect(await request(true));
    const critical = await enter(await collect(await request(true)), 5);
    expect(critical.items[0]!.result_flag).toBe("critical");
    const entered = await enter(await collect(await request(true)), 1.5);
    const checked = await call<Order>(doctor, "validate_lab_result", [org, entered.items[0]!.id, entered.items[0]!.row_version, key()]);

    const before = await money();
    // The clinic had every check-in service on; pharmacy and imaging go off with the update, the rest is not touched.
    const services = () => db.query<{ s: { service: string; enabled: boolean }[] }>("select queue_services as s from organizations where id = $1", [org])
      .then((r) => r.rows[0]!.s.filter((s) => s.enabled).map((s) => s.service));
    expect(await services()).toEqual(["consultation", "lab", "pharmacy", "imaging"]);
    await migrate(files.filter((f) => f >= GATE && f < STANDARD));

    // Two requests made while "Requested" existed: one waiting there, one whose bill was cancelled, so nothing is due.
    const waiting = await request(false);
    const old = await request(false);
    expect((await db.query("select board_stage from lab_orders where id = any ($1)", [[waiting.id, old.id]])).rows)
      .toEqual([{ board_stage: "requested" }, { board_stage: "requested" }]);
    await db.query("update invoices set status = 'void', invoice_number = 'TEST-VOID-1', issued_at = now(), void_reason = 'Test fictif', voided_at = now() where visit_id = (select visit_id from lab_orders where id = $1)", [old.id]);
    const beforeStandard = await money();
    const orders = (await db.query<{ n: number }>("select count(*)::int as n from lab_orders")).rows[0]!.n;
    await migrate(files.filter((f) => f >= STANDARD));
    expect(await money()).toEqual(beforeStandard);
    expect((await db.query<{ n: number }>("select count(*)::int as n from lab_orders")).rows[0]!.n).toBe(orders);
    expect((await db.query("select 1 from lab_orders where board_stage = 'requested'")).rowCount).toBe(0);
    expect(await services()).toEqual(["consultation", "lab"]);
    expect(await money()).toEqual(before);

    const list = await call<{ orders: Order[] }>(lab, "list_lab_worklist", [org, site]);
    const at = Object.fromEntries(list.orders.map((o) => [o.id, [o.board_stage, o.gate_outcome]]));
    expect(at).toEqual({
      [unpaid.id]: ["payment", null],
      [waiting.id]: ["payment", null],
      [old.id]: ["take_sample", "covered"],
      [sampled.id]: ["enter_result", "before_gate"],
      [critical.id]: ["check_result", "before_gate"],
      [checked.id]: ["give_result", "before_gate"],
    });
    expect((await call<{ lab_open: number }>(reception, "reception_board", [org, site])).lab_open).toBe(6);
    for (const board of ["consultation", "follow_up"]) {
      expect(await call(reception, "list_backlog", [org, site, board])).toMatchObject({ board, items: [], count: 0 });
    }
    expect(await call(lab, "list_backlog", [org, site, "lab"])).toMatchObject({ board: "lab", count: 0 });
  }, 60_000);
});
