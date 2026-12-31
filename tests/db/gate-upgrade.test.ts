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
const CHECK_IN = "20270328000001";
const TODAY = "20270329000001";
const HOME = "20270330000001";
const MAIN_ROLE = "20270331000001";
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
    await migrate(files.filter((f) => f >= STANDARD && f < CHECK_IN));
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

    // ── ADR 0018: payment is no longer a step ─────────────────────────────────────────────────────────────────────
    // Two more requests at To pay: one that will be checked in unpaid after the update, one left alone. One is paid before it.
    const cash = await staff("owner", "Olga Caisse");
    const later = await request(false);
    const settled = await request(false);
    await call(cash, "record_payment_decision", [org, null, settled.id, "paid", 2500, "mobile_money", "mtn", "MM-TEST-1", null, null, null,
      null, null, key()]);
    // Everything recorded, line by line: no update or rollback may change or remove one of these.
    const RECORDS: Record<string, string> = {
      payments: "payments", receipts: "receipts", invoices: "invoices", invoice_items: "invoice_items", decisions: "payment_decisions",
      results: "lab_results", specimens: "lab_specimens", items: "lab_order_items", audit: "audit_events", deliveries: "lab_deliveries",
    };
    const records = async () => {
      const all: Record<string, string[]> = {};
      for (const [name, table] of Object.entries(RECORDS)) {
        const r = await db.query<{ x: Record<string, unknown> }>(`select to_jsonb(t) - 'reason_code' as x from ${table} t`);
        all[name] = r.rows.map((row) => JSON.stringify(row.x)).sort();
      }
      return all;
    };
    const kept = async (from: Record<string, string[]>) => {
      const now = await records();
      for (const name of Object.keys(RECORDS)) expect(now[name], name).toEqual(expect.arrayContaining(from[name]!));
    };
    const stages = async () => Object.fromEntries((await db.query<{ id: string; board_stage: string }>("select id, board_stage from lab_orders"))
      .rows.map((r) => [r.id, r.board_stage]));
    const versions = async () => (await db.query("select id, row_version from lab_orders order by id")).rows;
    const wasRecords = await records();
    const wasStages = await stages();
    const wasVersions = await versions();
    expect(wasStages).toMatchObject({ [unpaid.id]: "payment", [waiting.id]: "payment", [later.id]: "payment", [settled.id]: "take_sample" });
    await migrate(files.filter((f) => f >= CHECK_IN && f < TODAY));
    expect(await records()).toEqual(wasRecords);
    expect(await versions()).toEqual(wasVersions);
    // To pay is now Requested, still unpaid; every other request is where it was.
    expect(await stages()).toEqual(Object.fromEntries(Object.entries(wasStages).map(([id, s]) => [id, s === "payment" ? "requested" : s])));
    type Listed = Order & { row_version: number; unpaid_minor: number };
    const listed = async () => Object.fromEntries((await call<{ orders: Listed[] }>(lab, "list_lab_worklist", [org, site])).orders.map((o) => [o.id, o]));
    let now = await listed();
    expect(now[unpaid.id]).toMatchObject({ board_stage: "requested", unpaid_minor: 2500 });
    expect(now[settled.id]).toMatchObject({ board_stage: "take_sample", unpaid_minor: 0 });
    // The bills of the urgent requests let through before stay owed, and show it.
    expect(now[critical.id]).toMatchObject({ board_stage: "check_result", unpaid_minor: 2500 });

    // Used, then taken back with the script: what was recorded meanwhile stays.
    await call(lab, "check_in_lab_order", [org, later.id, now[later.id]!.row_version, null, "pay_later", null, key()]);
    const checkIns = (await db.query("select * from lab_check_ins")).rows;
    expect(checkIns).toMatchObject([{ order_id: later.id, reason_code: "pay_later", unpaid_minor: "2500" }]);
    const used = await records();
    const ROLLBACK = readFileSync("supabase/rollbacks/20270328000001_lab_check_in_rollback.sql", "utf8");
    await db.query(ROLLBACK);
    await kept(used);
    expect(await stages()).toEqual({ ...wasStages, [later.id]: "take_sample" });
    expect((await db.query("select * from lab_check_ins")).rows).toEqual(checkIns);
    // The old commands work as before.
    await expect(call(lab, "collect_lab_samples", [org, unpaid.id, unpaid.items.map((i) => i.id), key()])).rejects.toThrow("PAYMENT_REQUIRED");
    await call(lab, "record_payment_decision", [org, null, waiting.id, "pay_later", null, null, null, null, "Urgence vitale", null, null, null,
      null, key()]);
    expect((await stages())[waiting.id]).toBe("take_sample");
    await call(lab, "list_lab_worklist", [org, site]);

    // And forward again.
    const beforeAgain = await records();
    await migrate(files.filter((f) => f >= CHECK_IN && f < TODAY));
    expect(await records()).toEqual(beforeAgain);
    now = await listed();
    expect(now[unpaid.id]).toMatchObject({ board_stage: "requested" });
    expect(now[waiting.id]).toMatchObject({ board_stage: "take_sample", unpaid_minor: 2500 });
    expect(now[later.id]).toMatchObject({ board_stage: "take_sample" });

    // ── ADR 0019: Today has no To pay either ──────────────────────────────────────────────────────────────────────
    const fee = await call<{ id: string }>(owner, "create_service", [org, "Consultation", null, "consultation", 5000, key()]);
    await call(owner, "set_visit_type_service", [org, "consultation", fee.id, key()]);
    type Visit = { id: string; row_version: number; stage: string };
    const card = async () => {
      const p = await call<{ patient_id: string }>(reception, "register_patient", [org, site, `Visite${++n}`, "Test", "female", null, 30 + n,
        null, null, null, null, null, null, "[]", key()]);
      return (await call<{ walk_in_id: string }>(reception, "add_walk_in_card", [org, site, p.patient_id, key()])).walk_in_id;
    };
    const arrive = async (settle: string, reason: string | null = null) => call<Visit>(reception, "arrive_visit", [org, site, null, null, await card(),
      false, settle, null, null, null, null, null, null, key(), reason, null]);
    const owing = await arrive("none");
    const owing2 = await arrive("none");
    const going = await arrive("emergency", "Douleur thoracique");
    const visitStages = async () => Object.fromEntries((await db.query<{ id: string; s: string }>(
      "select v.id, private.visit_stage(v) as s from visits v where v.id = any ($1)", [[owing.id, owing2.id, going.id]])).rows.map((r) => [r.id, r.s]));
    const visitRows = async () => (await db.query("select to_jsonb(v) as v from visits v order by id")).rows;
    expect(await visitStages()).toEqual({ [owing.id]: "payment", [owing2.id]: "payment", [going.id]: "waiting" });
    const wasVisits = await visitRows();
    const beforeToday = await records();
    await migrate(files.filter((f) => f >= TODAY));
    // In Waiting, still unpaid; no visit, payment, bill or audit record changed.
    expect(await records()).toEqual(beforeToday);
    expect(await visitRows()).toEqual(wasVisits);
    expect(await visitStages()).toEqual({ [owing.id]: "waiting", [owing2.id]: "waiting", [going.id]: "waiting" });
    type Board = { check_in?: boolean; visits: { visit_id: string; unpaid_minor?: number }[] };
    const board = await call<Board>(reception, "reception_board", [org, site]);
    expect(board.check_in).toBe(true);
    for (const v of [owing, owing2, going]) expect(board.visits.find((x) => x.visit_id === v.id)).toMatchObject({ unpaid_minor: 5000 });
    // Used, then taken back.
    await call(cash, "pay_visit", [org, owing.id, JSON.stringify({ amount_minor: 5000, method: "mobile_money", provider: "mtn", reference: "MM-TEST-2" }), key()]);
    await call(reception, "check_in_visit", [org, site, JSON.stringify({ walk_in_id: await card() }), false,
      JSON.stringify({ how: "unpaid", reason_code: "insurance" }), key()]);
    const log = async () => (await db.query("select * from visit_check_ins order by id")).rows;
    const wasLog = await log();
    expect(wasLog).toMatchObject([{ how: "unpaid", reason_code: "insurance", unpaid_minor: "5000" }]);
    const usedToday = await records();
    await db.query(readFileSync("supabase/rollbacks/20270329000001_today_check_in_rollback.sql", "utf8"));
    await kept(usedToday);
    expect(await log()).toEqual(wasLog);
    expect(await visitStages()).toEqual({ [owing.id]: "waiting", [owing2.id]: "payment", [going.id]: "waiting" });
    expect((await call<Board>(reception, "reception_board", [org, site])).check_in).toBeUndefined();
    expect((await arrive("none")).stage).toBe("payment");
    // And forward again.
    const againToday = await records();
    await migrate(files.filter((f) => f >= TODAY));
    expect(await records()).toEqual(againToday);
    expect(await log()).toEqual(wasLog);
    expect(await visitStages()).toEqual({ [owing.id]: "waiting", [owing2.id]: "waiting", [going.id]: "waiting" });

    // ── Home, part 2: Record expense ──────────────────────────────────────────────────────────────────────────────
    const category = (await call<{ id: string }[]>(cash, "list_expense_categories", [org]))[0]!.id;
    const short = await call<{ id: string }>(cash, "record_expense", [org, site, category, "Carburant du groupe", 15000, "mobile_money", key()]);
    const expenses = async () => (await db.query("select to_jsonb(e) as e from expenses e order by id")).rows;
    const wasExpenses = await expenses();
    expect(wasExpenses).toMatchObject([{ e: { id: short.id, paid_from: "mobile_money", status: "pending" } }]);
    await db.query(readFileSync("supabase/rollbacks/20270330000001_home_record_expense_rollback.sql", "utf8"));
    expect(await expenses()).toEqual(wasExpenses);
    await expect(call(cash, "record_expense", [org, site, category, "Carburant du groupe", 15000, "cash", key()])).rejects.toThrow("does not exist");
    await expect(call(cash, "my_clinical_day", [org, site])).rejects.toThrow("does not exist");
    // The long form works as before, and what was asked is still protected.
    const long = await call<{ status: string; paid_from?: string }>(cash, "create_expense", [org, site, category, "Loyer du mois", 90000, new Date().toISOString().slice(0, 10), null, key()]);
    expect(long.status).toBe("pending");
    expect("paid_from" in long).toBe(false);
    await expect(db.query("update expenses set paid_from = 'cash' where id = $1", [short.id])).rejects.toThrow("IMMUTABLE_RECORD");
    // And forward again.
    const beforeHome = await expenses();
    await migrate(files.filter((f) => f >= HOME));
    expect(await expenses()).toEqual(beforeHome);
    await call(cash, "record_expense", [org, site, category, "Transport du matériel", 2000, "cash", key()]);

    // ── Home, part 3: the main role ───────────────────────────────────────────────────────────────────────────────
    const members = async () => (await db.query("select to_jsonb(m) as m from memberships m order by id")).rows as { m: { id: string; main_role_key: string | null } }[];
    expect((await members()).every((x) => x.m.main_role_key === null)).toBe(true);
    const held = (await db.query<{ membership_id: string; key: string; owner: string }>(`select mr.membership_id, r.key, m.user_id as owner
      from membership_roles mr join roles r on r.id = mr.role_id join memberships m on m.id = mr.membership_id where mr.organization_id = $1 and r.key = 'owner'`, [org])).rows[0]!;
    await call(held.owner, "set_member_main_role", [org, held.membership_id, "owner", key()]);
    const wasMembers = await members();
    expect(wasMembers.find((x) => x.m.id === held.membership_id)!.m.main_role_key).toBe("owner");
    await db.query(readFileSync("supabase/rollbacks/20270331000001_main_role_rollback.sql", "utf8"));
    expect(await members()).toEqual(wasMembers);
    await expect(call(held.owner, "set_member_main_role", [org, held.membership_id, null, key()])).rejects.toThrow("does not exist");
    await migrate(files.filter((f) => f >= MAIN_ROLE));
    expect(await members()).toEqual(wasMembers);
    await call(held.owner, "set_member_main_role", [org, held.membership_id, null, key()]);
  }, 60_000);
});
