import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, makeLabTestFree, passLabGate, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Today v2 (docs/feature-specs/today-v2.md): one read for the Today page of one site. Synthetic data only.
interface Row { kind: string; visit_id: string | null; ticket: number | null; status: string; family_name: string;
  checked_in_at: string | null; appointment_at: string | null; to_pay: boolean; lab_order_id: string | null; mine: boolean }
interface Event { at: string; kind: string; family_name: string; ticket?: number }
type Board = Record<string, unknown> & { list?: Row[]; activity: Event[] };
interface Invoice { id: string; row_version: number }

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const board = (user: string, org: string, facility: string) =>
  call<Board>(user, "select public.today_board($1, $2) as r", [org, facility]);
const patient = (user: string, org: string, facility: string, given: string) =>
  call<{ patient_id: string }>(user,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $4) as r",
    [org, facility, given, key()]).then((r) => r.patient_id);
const checkIn = (user: string, org: string, facility: string, p: string, kind = "consultation", waiting = "doctor") =>
  call<{ id: string }>(user, "select public.check_in_patient($1, $2, $3, $4, 'normal', $5, null, null, $6) as r",
    [org, facility, p, kind, waiting, key()]).then((v) => v.id);
const move = async (user: string, org: string, visit: string, action: string) => {
  const v = await asSuperuser<{ row_version: number }>("select row_version from visits where id = $1", [visit]);
  await asUser(user, "select public.move_visit($1, $2, $3, $4, null, $5)", [org, visit, v.rows[0]!.row_version, action, key()]);
};

async function clinic(label: string) {
  const c = await createClinic(label);
  await asSuperuser("update public.organizations set payment_timing = 'after_visit' where id = $1", [c.org]);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carine Caisse");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Daniel Owona");
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  const pharmacist = await addStaff(c.owner, c.org, ["pharmacist"], "Paul Pharma");
  return { ...c, reception, cashier, doctor, lab, pharmacist };
}

describe("today board (Today v2)", () => {
  it("lists every visit of the day from ticket 1, finished ones included, with the expected appointments", async () => {
    const c = await clinic("Today-List");
    const first = await checkIn(c.reception.user, c.org, c.facility, await patient(c.reception.user, c.org, c.facility, "Alpha"));
    const second = await checkIn(c.reception.user, c.org, c.facility, await patient(c.reception.user, c.org, c.facility, "Bravo"));
    await move(c.doctor.user, c.org, first, "call");
    const v = await asSuperuser<{ row_version: number }>("select row_version from visits where id = $1", [first]);
    await asUser(c.doctor.user, "select public.close_visit($1, $2, $3, 'home', null, null, null, $4)",
      [c.org, first, v.rows[0]!.row_version, key()]);
    const charlie = await patient(c.reception.user, c.org, c.facility, "Charlie");
    await asSuperuser(`insert into appointments (organization_id, facility_id, patient_id, membership_id, starts_at, ends_at,
      appointment_type) values ($1, $2, $3, $4, now(), now() + interval '30 minutes', 'consultation')`,
      [c.org, c.facility, charlie, c.doctor.membership]);

    const b = await board(c.reception.user, c.org, c.facility);
    const visits = b.list!.filter((r) => r.kind === "visit");
    // The day's first visit keeps ticket 1 and stays on the list once finished.
    expect(visits.map((r) => [r.family_name, r.ticket, r.status])).toEqual([
      ["Alpha", 1, "clinically_closed"], ["Bravo", 2, "checked_in"]]);
    expect(visits[0]!.checked_in_at).toBeTruthy();
    const expected = b.list!.find((r) => r.kind === "appointment")!;
    expect(expected).toMatchObject({ family_name: "Charlie", status: "expected", ticket: null, visit_id: null });
    expect(b.patients).toEqual({ seen: 1, booked: 1 });
    expect(b.waiting).toMatchObject({ count: 1 });
    expect(b.site).toMatchObject({ id: c.facility, timezone: "Africa/Douala" });
    expect(second).toBeTruthy();

    // Yesterday's visit is not on today's list.
    await asSuperuser("update visits set ticket_date = ticket_date - 1, checked_in_at = checked_in_at - interval '1 day' where id = $1",
      [second]);
    expect((await board(c.reception.user, c.org, c.facility)).list!.filter((r) => r.kind === "visit")).toHaveLength(1);
  });

  it("feeds today's activity, newest first: check-in, call, payment, lab result; never yesterday's", async () => {
    const c = await clinic("Today-Feed");
    const alpha = await checkIn(c.reception.user, c.org, c.facility, await patient(c.reception.user, c.org, c.facility, "Alpha"));
    await move(c.doctor.user, c.org, alpha, "call");
    // Payment.
    const service = await call<{ id: string }>(c.owner, "select public.create_service($1, 'Consultation', null, 'consultation', 5000, $2) as r",
      [c.org, key()]);
    let inv = await call<Invoice>(c.cashier.user, "select public.start_invoice($1, $2, $3) as r", [c.org, alpha, key()]);
    inv = await call<Invoice>(c.cashier.user, "select public.add_invoice_item($1, $2, $3, $4, 1, $5) as r",
      [c.org, inv.id, inv.row_version, service.id, key()]);
    inv = await call<Invoice>(c.cashier.user, "select public.issue_invoice($1, $2, $3, $4) as r", [c.org, inv.id, inv.row_version, key()]);
    expect((await board(c.cashier.user, c.org, c.facility)).to_pay).toMatchObject({ count: 1, due_minor: 5000, currency: "XAF" });
    await call(c.cashier.user, "select public.record_payment($1, $2, $3, $4, $5) as r",
      [c.org, inv.id, inv.row_version, JSON.stringify([{ method: "cash", amount_minor: 3000 },
        { method: "mobile_money", provider: "mtn", reference: "MP2612150001", amount_minor: 2000 }]), key()]);
    // Lab result validated today.
    const test = await call<{ id: string }>(c.lab.user, "select public.create_lab_test($1, $2, $3) as r",
      [c.org, JSON.stringify({ name: "Test A", section: "other", sample_type: "urine", parameters: [{ key: "x", name: "X", kind: "text" }] }),
        key()]);
    await makeLabTestFree(test.id);
    const bravoVisit = await checkIn(c.reception.user, c.org, c.facility, await patient(c.reception.user, c.org, c.facility, "Bravo"),
      "lab_only");
    const order = await call<{ id: string }>(c.lab.user,
      "select public.create_lab_order($1, $2, 'walk_in', null, null, false, $3, $4) as r", [c.org, bravoVisit, [test.id], key()]);
    type D = { id: string; items: { id: string; row_version: number }[] };
    let d = await call<D>(c.lab.user, "select public.get_lab_order($1, $2) as r", [c.org, order.id]);
    await passLabGate(d.id);
    d = await call<D>(c.lab.user, "select public.collect_lab_samples($1, $2, $3, $4) as r", [c.org, d.id, [d.items[0]!.id], key()]);
    d = await call<D>(c.lab.user, "select public.enter_lab_result($1, $2, $3, $4, null, null, $5) as r",
      [c.org, d.items[0]!.id, d.items[0]!.row_version, JSON.stringify({ x: "Normal" }), key()]);
    // A text result is not compared with normal values: the doctor confirms it (UAT-46).
    await call(c.doctor.user, "select public.validate_lab_result($1, $2, $3, $4) as r", [c.org, d.items[0]!.id, d.items[0]!.row_version, key()]);
    // A visit from yesterday, with its events moved back a day.
    const old = await checkIn(c.reception.user, c.org, c.facility, await patient(c.reception.user, c.org, c.facility, "Yankee"));
    await asSuperuser("update visits set ticket_date = ticket_date - 1, checked_in_at = checked_in_at - interval '1 day' where id = $1", [old]);
    // Queue events are append-only: move them back with the triggers off, in one transaction.
    await asSuperuser(`begin; set local session_replication_role = replica;
      update queue_events set occurred_at = occurred_at - interval '1 day' where visit_id = '${old}'; commit;`);

    const o = await board(c.owner, c.org, c.facility);
    const kinds = o.activity.map((e) => `${e.kind}:${e.family_name}`);
    // The owner is not clinical: queue and payment events, no lab results.
    expect(kinds).toEqual(["checked_in:Bravo", "paid:Alpha", "called:Alpha", "checked_in:Alpha"]);
    expect(kinds.some((k) => k.endsWith(":Yankee"))).toBe(false);
    const times = o.activity.map((e) => Date.parse(e.at));
    expect([...times].sort((x, y) => y - x)).toEqual(times);
    const doc = await board(c.doctor.user, c.org, c.facility);
    expect(doc.activity.map((e) => `${e.kind}:${e.family_name}`)).toEqual(["lab_validated:Bravo", "checked_in:Bravo", "called:Alpha",
      "checked_in:Alpha"]);
    // Revenue for the owner, split by method; never for the cashier.
    expect(o.revenue).toMatchObject({ total_minor: 5000, cash_minor: 3000, mobile_minor: 2000, other_minor: 0 });
    const cash = await board(c.cashier.user, c.org, c.facility);
    expect(cash).not.toHaveProperty("revenue");
    expect(cash).not.toHaveProperty("list");
    expect(cash.activity.map((e) => e.kind)).toEqual(["paid"]);
    // Nothing of finance for the lab: lab pending and lab events only.
    const l = await board(c.lab.user, c.org, c.facility);
    expect(l).not.toHaveProperty("to_pay");
    expect(l).not.toHaveProperty("revenue");
    expect(l).not.toHaveProperty("list");
    expect(l.lab_pending).toBe(0);
    expect(l.activity.map((e) => e.kind)).toEqual(["lab_validated"]);
  });

  it("gives each role its tiles", async () => {
    const c = await clinic("Today-Roles");
    await checkIn(c.reception.user, c.org, c.facility, await patient(c.reception.user, c.org, c.facility, "Alpha"));
    const r = await board(c.reception.user, c.org, c.facility);
    expect(Object.keys(r).sort()).toEqual(["activity", "list", "now", "patients", "site", "to_pay", "today", "waiting"]);
    const d = await board(c.doctor.user, c.org, c.facility);
    expect(d).toHaveProperty("list");
    expect(d).not.toHaveProperty("revenue");
    const p = await board(c.pharmacist.user, c.org, c.facility);
    expect(p.pharmacy).toMatchObject({ to_dispense: 0 });
    expect(p).toHaveProperty("stock_low", 0);
    expect(p).not.toHaveProperty("list");
    const o = await board(c.owner, c.org, c.facility);
    for (const k of ["list", "to_pay", "revenue", "lab_pending", "pharmacy", "stock_low"]) expect(o).toHaveProperty(k);
  });

  it("keeps clinics and sites apart", async () => {
    const c = await clinic("Today-Iso");
    const other = await clinic("Today-Other");
    await checkIn(other.reception.user, other.org, other.facility, await patient(other.reception.user, other.org, other.facility, "Echo"));
    expect((await board(c.reception.user, c.org, c.facility)).list).toEqual([]);
    await expect(board(c.reception.user, other.org, other.facility)).rejects.toThrow("PERMISSION_DENIED");
    await expect(board(c.reception.user, c.org, other.facility)).rejects.toThrow("NOT_FOUND");
    await expect(board(c.reception.user, c.org, randomUUID())).rejects.toThrow("NOT_FOUND");
    const site2 = (await asSuperuser<{ id: string }>(
      "insert into facilities (organization_id, name, code) values ($1, 'Annexe', 'ANX') returning id", [c.org])).rows[0]!.id;
    await asSuperuser("update memberships set all_facilities = false where id = $1", [c.reception.membership]);
    await asSuperuser("insert into membership_facilities (organization_id, membership_id, facility_id) values ($1, $2, $3)",
      [c.org, c.reception.membership, site2]);
    await expect(board(c.reception.user, c.org, c.facility)).rejects.toThrow("NOT_FOUND");
    await expect(asUser(null, "select public.today_board($1, $2)", [c.org, c.facility])).rejects.toThrow();
  });
});
