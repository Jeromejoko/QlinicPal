import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, checkInLab, clinicDay, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Screen standard, phase 5 (docs/feature-specs/screen-standard-phase-5.md): the numbers in the menu, and the whole visit of one
// invented patient with one ticket number. Synthetic data only.
type J = Record<string, unknown>;
const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const counts = (user: string, org: string, facility: string | null) =>
  call<{ approvals: Record<string, number>; stock_low?: number; to_give?: number; my_to_close?: number }>(user,
    "select public.menu_counts($1, $2) as r", [org, facility]);
const day = async (n: number) => asSuperuser<{ d: string }>(
  "select to_char((now() at time zone 'Africa/Douala')::date + $1::int, 'YYYY-MM-DD') as d", [n]).then((r) => r.rows[0]!.d);

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carine Caisse");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Daniel Tchoua");
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  const pharmacist = await addStaff(c.owner, c.org, ["pharmacist"], "Pierre Pharmacie");
  const store = await addStaff(c.owner, c.org, ["inventory_officer"], "Irene Magasin");
  const setup = await call<{ categories: { id: string; name: string; kind?: string }[] }>(c.owner, "select public.list_stock_setup($1) as r", [c.org]);
  const category = (name: string) => setup.categories.find((x) => x.name === name)!.id;
  const item = (cat: string, name: string, min: number) => call<{ id: string }>(c.owner,
    "select public.save_inventory_item($1, null, null, $2, $3, null, 'comprimé', false, $4, false, $5) as r",
    [c.org, cat, name, min, key()]).then((r) => r.id);
  const receive = (location: string, it: string, quantity: number, expiry: string | null = null) => call(c.owner,
    "select public.receive_stock($1, $2, $3, $4, null, $5::date, null, null, null, null, $6) as r",
    [c.org, location, it, quantity, expiry, key()]);
  const pharmacy = () => call<{ id: string }>(c.owner,
    "select public.save_stock_location($1, $2, null, null, 'Pharmacie', 'pharmacy', null, false, $3) as r",
    [c.org, c.facility, key()]).then((r) => r.id);
  return { ...c, reception, cashier, doctor, lab, pharmacist, store, category, item, receive, pharmacy, categories: setup.categories };
}

describe("menu_counts", () => {
  it("gives each person only what they handle; reception and the cashier have nothing to count", async () => {
    const c = await clinic("Menu-Roles");
    await c.pharmacy();
    const keys = async (user: string) => Object.keys(await counts(user, c.org, c.facility)).sort();
    expect(await keys(c.reception.user)).toEqual(["approvals"]);
    expect(await counts(c.cashier.user, c.org, c.facility)).toEqual({ approvals: {} });
    expect(await keys(c.doctor.user)).toEqual(["approvals", "my_to_close", "stock_low"]);
    expect(await keys(c.pharmacist.user)).toEqual(["approvals", "stock_low", "to_give"]);
    expect(await keys(c.store.user)).toEqual(["approvals", "stock_low"]);
    expect((await counts(c.owner, c.org, c.facility)).approvals).toEqual({ billing: 0, expenses: 0, supplier_bills: 0, stock_adjustments: 0,
      stock_counts: 0, cash_sessions: 0 });
  });

  it("counts what waits for a decision like dashboard_summary, never the person's own requests", async () => {
    const c = await clinic("Menu-Approvals");
    const [cat] = await call<{ id: string }[]>(c.owner, "select public.list_expense_categories($1) as r", [c.org]);
    for (const u of [c.cashier.user, c.owner]) {
      await call(u, "select public.create_expense($1, $2, $3, 'Carburant du groupe électrogène', 5000, current_date, null, $4) as r",
        [c.org, c.facility, cat!.id, key()]);
    }
    const mine = await counts(c.owner, c.org, c.facility);
    expect(mine.approvals).toMatchObject({ expenses: 1 });
    expect(mine.approvals).toEqual((await call<{ approvals: J }>(c.owner, "select public.dashboard_summary($1, $2) as r",
      [c.org, c.facility])).approvals);
  });

  it("counts items under their minimum, of the kinds the person may see, without what has expired", async () => {
    const c = await clinic("Menu-Stock");
    const pharmacy = await c.pharmacy();
    const amox = await c.item(c.category("Médicaments"), "Amoxicilline", 10);
    const fer = await c.item(c.category("Médicaments"), "Fer", 5);
    await c.receive(pharmacy, amox, 20);
    const labKind = await asSuperuser<{ id: string }>("select id from stock_categories where organization_id = $1 and kind = 'lab' limit 1", [c.org]);
    await c.item(labKind.rows[0]!.id, "Réactif", 2);
    const low = async (user: string) => (await counts(user, c.org, c.facility)).stock_low;
    expect(await low(c.owner)).toBe(2);
    // The pharmacist sees medicines only: Fer.
    expect(await low(c.pharmacist.user)).toBe(1);
    const alerts = await call<{ low: unknown[] }>(c.pharmacist.user, "select public.stock_alerts($1, $2, 90) as r", [c.org, c.facility]);
    expect(alerts.low).toHaveLength(1);
    await c.receive(pharmacy, fer, 5);
    expect(await low(c.pharmacist.user)).toBe(0);
    await asSuperuser(`do $$ begin set local session_replication_role = replica;
      update public.stock_lots set expiry_date = current_date - 3 where item_id = '${amox}'; end $$`);
    expect(await low(c.pharmacist.user)).toBe(1);
  });

  it("counts a doctor's own consultations of earlier days", async () => {
    const c = await clinic("Menu-Close");
    const doctor2 = await addStaff(c.owner, c.org, ["doctor"], "Dora Mbarga");
    const p = await call<{ patient_id: string }>(c.reception.user,
      "select public.register_patient($1, $2, 'Alpha', 'Synthia', 'female', null, 41, null, null, null, null, null, null, '[]', $3) as r",
      [c.org, c.facility, key()]);
    const v = await call<{ id: string }>(c.reception.user,
      "select public.check_in_patient($1, $2, $3, 'consultation', 'normal', 'doctor', null, null, $4) as r", [c.org, c.facility, p.patient_id, key()]);
    const version = await asSuperuser<{ row_version: number }>("select row_version from visits where id = $1", [v.id]);
    await asSuperuser(`do $$ begin set local session_replication_role = replica;
      update public.visits set gate_outcome = 'free', gate_at = now() where id = '${v.id}'; end $$`);
    await call(c.doctor.user, "select public.start_visit($1, $2, $3, $4) as r", [c.org, v.id, version.rows[0]!.row_version, key()]);
    expect((await counts(c.doctor.user, c.org, c.facility)).my_to_close).toBe(0);
    await asSuperuser("update visits set ticket_date = $2::date where id = $1", [v.id, clinicDay(-1)]);
    expect((await counts(c.doctor.user, c.org, c.facility)).my_to_close).toBe(1);
    expect((await counts(doctor2.user, c.org, c.facility)).my_to_close).toBe(0);
  });

  it("keeps clinics and sites apart", async () => {
    const c = await clinic("Menu-Iso");
    const other = await clinic("Menu-Other");
    await expect(counts(c.owner, other.org, other.facility)).rejects.toThrow("PERMISSION_DENIED");
    for (const f of [other.facility, randomUUID(), null]) await expect(counts(c.owner, c.org, f)).rejects.toThrow("NOT_FOUND");
    await expect(asUser(null, "select public.menu_counts($1, $2)", [c.org, c.facility])).rejects.toThrow();
  });
});

describe("the whole visit (the brief's \"Done when\")", () => {
  it("booking, payment, doctor, lab, back to the doctor, pharmacy and a follow-up: one number, never twice on Today", async () => {
    const c = await clinic("Whole-Visit");
    const service = (name: string, kind: string, price: number) => call<{ id: string }>(c.owner,
      "select public.create_service($1, $2, null, $3, $4, $5) as r", [c.org, name, kind, price, key()]).then((r) => r.id);
    await asUser(c.owner, "select public.set_visit_type_service($1, 'consultation', $2, $3)",
      [c.org, await service("Consultation générale", "consultation", 5000), key()]);
    const test = await call<{ id: string }>(c.lab.user, "select public.create_lab_test($1, $2, $3) as r", [c.org, JSON.stringify({ name: "Hémoglobine",
      section: "haematology", sample_type: "blood", service_id: await service("Hémoglobine", "laboratory", 3000),
      parameters: [{ key: "v", name: "V", kind: "number", unit: "g/dL", decimals: 1, ranges: [{ low: 11.5, high: 16.5 }] }] }), key()]);
    const pharmacy = await c.pharmacy();
    const fer = await c.item(c.category("Médicaments"), "Fer", 0);
    await c.receive(pharmacy, fer, 60);
    await call(c.owner, "select public.link_item_service($1, $2, $3, $4) as r", [c.org, fer, await service("Fer", "medication", 100), key()]);
    await asUser(c.reception.user, "select public.set_clinician_schedule($1, $2, $3, null, 20, $4, $5)", [c.org, c.facility, c.doctor.membership,
      JSON.stringify([1, 2, 3, 4, 5, 6, 7].map((n) => ({ day: n, start: "07:00", end: "12:00" }))), key()]);

    const patient = await call<{ patient_id: string }>(c.reception.user,
      "select public.register_patient($1, $2, 'Zeta', 'Synthia', 'female', null, 41, null, null, null, null, null, null, '[]', $3) as r",
      [c.org, c.facility, key()]).then((r) => r.patient_id);
    /** Every place Zeta has on Today: expected, or one of the visits. */
    const onToday = async () => {
      const b = await call<{ booked: J[]; visits: J[]; done: J[] }>(c.reception.user, "select public.reception_board($1, $2) as r", [c.org, c.facility]);
      return [...b.booked.map(() => "expected"), ...[...b.visits, ...b.done].map((v) => `${String(v.service_label)} ${String(v.stage)}`)];
    };
    const pay = (visit: string | null, order: string | null, amount: number) => call(c.cashier.user,
      "select public.record_payment_decision($1, $2, $3, 'paid', $4, 'mobile_money', 'mtn', 'MM-TEST-1', null, null, null, null, null, $5) as r",
      [c.org, visit, order, amount, key()]);
    const version = (id: string) => asSuperuser<{ v: number }>("select row_version as v from visits where id = $1", [id]).then((r) => r.rows[0]!.v);

    // Booked (for tomorrow, then put on today: a time already past cannot be booked).
    const appt = await call<{ id: string }>(c.reception.user, "select public.book_appointment($1, $2, $3, $4, $5, 'consultation', null, $6) as r",
      [c.org, c.facility, patient, c.doctor.membership, new Date(`${await day(1)}T09:00:00+01:00`).toISOString(), key()]);
    await asSuperuser("update appointments set starts_at = starts_at - interval '1 day', ends_at = ends_at - interval '1 day' where id = $1", [appt.id]);
    expect(await onToday()).toEqual(["expected"]);

    const row = await asSuperuser<{ v: number }>("select row_version as v from appointments where id = $1", [appt.id]);
    const visit = await call<{ id: string }>(c.reception.user,
      "select test_support.arrive_visit($1, $2, $3, $4, null, false, 'none', null, null, null, null, null, null, $5, null) as r",
      [c.org, c.facility, appt.id, row.rows[0]!.v, key()]).then((r) => r.id);
    expect(await onToday()).toEqual(["C-001 waiting"]);
    await pay(visit, null, 5000);
    expect(await onToday()).toEqual(["C-001 waiting"]);
    const start = async () => call(c.doctor.user, "select public.start_visit($1, $2, $3, $4) as r", [c.org, visit, await version(visit), key()]);
    await start();
    expect(await onToday()).toEqual(["C-001 with_doctor"]);

    // Tests today: back in Waiting with the same number; the lab works on it; no second fee.
    const finish = async (next: string, content: J, sign: boolean, followUp: J | null) => {
      const n = await call<{ id: string; row_version: number }>(c.doctor.user, "select public.start_note($1, $2, 'consultation', $3) as r",
        [c.org, visit, key()]);
      return call<J>(c.doctor.user, "select public.finish_consultation($1, $2, $3, $4, 'home', $5, $6, $7) as r", [c.org, visit, await version(visit), next,
        JSON.stringify({ id: n.id, row_version: n.row_version, content, sign }), followUp && JSON.stringify(followUp), key()]).then(() => n.id);
    };
    const content = { complaint: "Fatigue", diagnoses: [], prescriptions: [],
      requests: [{ category: "lab", test: "Hémoglobine", test_id: test.id, urgent: false, note: null }] };
    await finish("tests_today", content, false, null);
    expect(await onToday()).toEqual(["C-001 waiting"]);
    const order = await asSuperuser<{ id: string }>("select id from lab_orders where visit_id = $1", [visit]).then((r) => r.rows[0]!.id);
    await pay(null, order, 3000);
    await checkInLab(c.lab.user, c.org, order);
    type Order = { service_label?: string; items: { id: string; row_version: number }[] };
    const read = () => call<Order>(c.lab.user, "select public.get_lab_order($1, $2) as r", [c.org, order]).then((o) => o.items[0]!);
    await call(c.lab.user, "select public.collect_lab_samples($1, $2, $3, $4) as r", [c.org, order, [(await read()).id], key()]);
    let i = await read();
    await call(c.lab.user, "select public.enter_lab_result($1, $2, $3, $4, null, null, $5) as r", [c.org, i.id, i.row_version, JSON.stringify({ v: 13 }), key()]);
    i = await read();
    await call(c.lab.user, "select public.validate_lab_result($1, $2, $3, $4) as r", [c.org, i.id, i.row_version, key()]);
    expect(await onToday()).toEqual(["C-001 waiting"]);

    // Back with the doctor, who prescribes and asks for a follow-up.
    await start();
    const note = await finish("come_back", { ...content, diagnoses: [{ code: "R53", label: "Fatigue", certainty: "confirmed" }],
      prescriptions: [{ medicine: "Fer", dose: "1 comprimé", frequency: "1 fois par jour", duration_days: 30, quantity: "30" }] }, true, { on: null });
    expect(await onToday()).toEqual(["C-001 done"]);

    // Pharmacy: the same number, and the menu's number is the board's.
    const board = () => call<{ tickets: { id: string; code: string; stage: string }[] }>(c.pharmacist.user,
      "select public.list_pharmacy_board($1, $2, false, null) as r", [c.org, c.facility]).then((b) => b.tickets);
    expect(await board()).toMatchObject([{ id: note, code: "C-001", stage: "pay" }]);
    expect((await counts(c.pharmacist.user, c.org, c.facility)).to_give).toBe(0);
    await call(c.pharmacist.user, "select public.bill_prescription($1, $2, $3, $4) as r",
      [c.org, note, JSON.stringify([{ index: 0, item_id: fer, quantity: 30 }]), key()]);
    await call(c.cashier.user, "select public.take_visit_payment($1, $2, 'mobile_money', 'mtn', 'MM-TEST-2', $3) as r", [c.org, visit, key()]);
    expect(await board()).toMatchObject([{ id: note, code: "C-001", stage: "give" }]);
    expect((await counts(c.pharmacist.user, c.org, c.facility)).to_give).toBe(1);
    await call(c.pharmacist.user, "select public.dispense_prescription($1, $2, $3, $4, null, $5) as r",
      [c.org, note, pharmacy, JSON.stringify([{ index: 0, outcome: "full", item_id: fer, quantity: 30 }]), key()]);
    expect(await board()).toMatchObject([{ id: note, code: "C-001", stage: "done" }]);
    expect((await counts(c.pharmacist.user, c.org, c.facility)).to_give).toBe(0);
    expect(await onToday()).toEqual(["C-001 done"]);

    // The follow-up waits in Backlog to be given a day; one consultation fee was paid.
    const backlog = await call<{ items: J[] }>(c.reception.user, "select public.list_backlog($1, $2, 'follow_up') as r", [c.org, c.facility]);
    expect(backlog.items).toMatchObject([{ kind: "follow_up", family_name: "Zeta", day: null }]);
    const paid = await asSuperuser<{ total: string }>("select sum(paid_minor) as total from invoices where visit_id = $1", [visit]);
    expect(Number(paid.rows[0]!.total)).toBe(5000 + 3000 + 3000);
  });
});
