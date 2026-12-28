import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, makeLabTestFree, passLabGate, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Stock group 19: transfers, consumption, lab reagents, adjustments, counts (08.06, 08.08, 08.09, 08.12, 08.13). Synthetic only.
interface Named { id: string; name: string; row_version: number }
interface Lot { lot_id: string; batch_number: string | null; quantity: number; expired: boolean }
interface Moved { on_hand: number; moved: { batch_number: string | null; quantity: number }[]; lots: Lot[]; to_on_hand?: number }
interface Adjustment { id: string; status: string; quantity: number; row_version: number; held: number; can_decide: boolean;
  can_cancel: boolean; mine: boolean }
interface Line { id: string; lot_id: string; batch_number: string | null; expected: number | null; counted: number | null;
  difference: number | null }
interface Count { id: string; status: string; row_version: number; lines: Line[]; can_decide: boolean; can_cancel: boolean }

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const n = (v: unknown) => Number(v);

const saveItem = (user: string, org: string, category: string, name: string) =>
  call<Named>(user, "select public.save_inventory_item($1, null, null, $2, $3, null, 'boîte', true, 10, false, $4) as r",
    [org, category, name, key()]);
const saveLocation = (user: string, org: string, facility: string, name: string, kind = "store", department: string | null = null) =>
  call<Named>(user, "select public.save_stock_location($1, $2, null, null, $3, $4, $5, false, $6) as r",
    [org, facility, name, kind, department, key()]);
const receive = (user: string, org: string, location: string, item: string, qty: number, batch: string, expiry: string) =>
  call<Moved>(user, `select public.receive_stock($1, $2, $3, $4, $5, ${expiry}, null, null, null, null, $6) as r`,
    [org, location, item, qty, batch, key()]);
const onHand = (_user: string, _org: string, location: string, item: string) =>
  asSuperuser<{ q: string }>("select coalesce(sum(quantity), 0) as q from stock_movements where location_id = $1 and item_id = $2",
    [location, item]).then((r) => n(r.rows[0]!.q));
const transfer = (user: string, org: string, from: string, to: string, item: string, qty: number, lot: string | null = null) =>
  call<Moved>(user, "select public.transfer_stock($1, $2, $3, $4, $5, $6, 'Pour la semaine', $7) as r",
    [org, from, to, item, qty, lot, key()]);
const request = (user: string, org: string, location: string, lot: string, qty: number, reason: string, note = "Flacon cassé") =>
  call<Adjustment>(user, "select public.request_stock_adjustment($1, $2, $3, $4, $5, $6, $7) as r",
    [org, location, lot, qty, reason, note, key()]);
const decide = (user: string, org: string, a: { id: string; row_version: number }, approve: boolean, note: string | null = null) =>
  call<Adjustment>(user, "select public.decide_stock_adjustment($1, $2, $3, $4, $5, $6) as r",
    [org, a.id, a.row_version, approve, note, key()]);
const startCount = (user: string, org: string, location: string) =>
  call<Count>(user, "select public.start_stock_count($1, $2, null, $3) as r", [org, location, key()]);
const saveCount = (user: string, org: string, c: Count, lines: { line_id: string; counted: number | null }[], submit: boolean) =>
  call<Count>(user, "select public.save_stock_count($1, $2, $3, $4, $5, $6) as r",
    [org, c.id, c.row_version, JSON.stringify(lines), submit, key()]);
const decideCount = (user: string, org: string, c: Count, approve: boolean, note: string | null = null) =>
  call<Count>(user, "select public.decide_stock_count($1, $2, $3, $4, $5, $6) as r", [org, c.id, c.row_version, approve, note, key()]);

async function clinic(label: string) {
  const c = await createClinic(label);
  const store = await addStaff(c.owner, c.org, ["inventory_officer"], "Ivan Inventory");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nina Nurse");
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carl Cashier");
  const setup = await call<{ categories: Named[] }>(store.user, "select public.list_stock_setup($1) as r", [c.org]);
  const medicines = setup.categories.find((x) => x.name === "Médicaments")!.id;
  const reagents = setup.categories.find((x) => x.name === "Réactifs de laboratoire")!.id;
  const main = await saveLocation(store.user, c.org, c.facility, "Magasin central");
  const dept = await call<{ department_id: string }>(c.owner, "select public.create_department($1, $2, 'Maternité', $3) as r",
    [c.org, c.facility, key()]);
  const ward = await saveLocation(store.user, c.org, c.facility, "Salle maternité", "ward", dept.department_id);
  return { ...c, store, nurse, lab, cashier, medicines, reagents, main, ward, department: dept.department_id };
}

describe("transfers (08.06)", () => {
  it("moves the first batches to expire, keeps batch numbers and totals, and stays inside one site", async () => {
    const c = await clinic("Moves-Transfer");
    const item = await saveItem(c.store.user, c.org, c.medicines, "Ocytocine 10 UI");
    await receive(c.store.user, c.org, c.main.id, item.id, 10, "LATE", "(now() at time zone 'Africa/Douala')::date + 700");
    await receive(c.store.user, c.org, c.main.id, item.id, 4, "SOON", "(now() at time zone 'Africa/Douala')::date + 300");

    const moved = await transfer(c.store.user, c.org, c.main.id, c.ward.id, item.id, 6);
    expect(moved.moved.map((m) => [m.batch_number, n(m.quantity)])).toEqual([["SOON", -4], ["LATE", -2]]);
    expect(n(moved.on_hand)).toBe(8);
    expect(n(moved.to_on_hand)).toBe(6);
    const total = await asSuperuser<{ q: string }>("select sum(quantity) as q from stock_movements where item_id = $1", [item.id]);
    expect(n(total.rows[0]!.q)).toBe(14);
    const wardLots = await asSuperuser<{ batch_number: string; q: string }>(
      `select l.batch_number, sum(m.quantity) as q from stock_movements m join stock_lots l on l.id = m.lot_id
       where m.location_id = $1 group by l.batch_number order by 1`, [c.ward.id]);
    expect(wardLots.rows.map((r) => [r.batch_number, n(r.q)])).toEqual([["LATE", 2], ["SOON", 4]]);

    await expect(transfer(c.store.user, c.org, c.main.id, c.ward.id, item.id, 9)).rejects.toThrow("INSUFFICIENT_STOCK");
    await expect(transfer(c.store.user, c.org, c.main.id, c.main.id, item.id, 1)).rejects.toThrow("INVALID_REQUEST");
    await expect(transfer(c.cashier.user, c.org, c.main.id, c.ward.id, item.id, 1)).rejects.toThrow("PERMISSION_DENIED");
    // Backlog task 13: the nurse records use only; moving stock between stores is for the store.
    await expect(transfer(c.nurse.user, c.org, c.main.id, c.ward.id, item.id, 1)).rejects.toThrow("PERMISSION_DENIED");

    // Another site of the same clinic is refused.
    const annexe = (await asSuperuser<{ id: string }>(
      "insert into facilities (organization_id, name, code) values ($1, 'Annexe', 'ANX') returning id", [c.org])).rows[0]!.id;
    const far = await saveLocation(c.owner, c.org, annexe, "Magasin annexe");
    await expect(transfer(c.store.user, c.org, c.main.id, far.id, item.id, 1)).rejects.toThrow("INVALID_REQUEST");

    // Another clinic cannot move this clinic's stock.
    const stranger = await createClinic("Moves-Stranger");
    await expect(transfer(stranger.owner, c.org, c.main.id, c.ward.id, item.id, 1)).rejects.toThrow(/PERMISSION_DENIED|NOT_FOUND/);
    await expect(transfer(stranger.owner, stranger.org, c.main.id, c.ward.id, item.id, 1)).rejects.toThrow(/PERMISSION_DENIED|NOT_FOUND/);
  });
});

describe("lab reagents (08.09)", () => {
  it("uses the reagents on a test's first result only, and records what is missing without blocking the result", async () => {
    const c = await clinic("Moves-Reagents");
    const strip = await saveItem(c.store.user, c.org, c.reagents, "Bandelette glycémie");
    const lancet = await saveItem(c.store.user, c.org, c.reagents, "Lancette");
    const labLoc = await saveLocation(c.store.user, c.org, c.facility, "Paillasse", "laboratory");
    await receive(c.store.user, c.org, labLoc.id, strip.id, 5, "BG-1", "(now() at time zone 'Africa/Douala')::date + 400");
    // No lancets in stock at all.

    const test = await call<{ id: string }>(c.lab.user, "select public.create_lab_test($1, $2, $3) as r", [c.org, JSON.stringify(
      { name: "Glycémie", section: "biochemistry", sample_type: "blood",
        parameters: [{ key: "glu", name: "Glucose", kind: "number", unit: "g/L", decimals: 2, ranges: [{ low: 0.7, high: 1.1 }] }] }),
    key()]).then((t) => t.id);
    await makeLabTestFree(test);
    const set = (user: string, reagents: unknown) =>
      call<unknown>(user, "select public.set_lab_test_reagents($1, $2, $3, $4) as r", [c.org, test, JSON.stringify(reagents), key()]);
    await expect(set(c.nurse.user, [{ item_id: strip.id, quantity: 1 }])).rejects.toThrow("PERMISSION_DENIED");
    await expect(set(c.lab.user, [{ item_id: strip.id, quantity: 0 }])).rejects.toThrow("INVALID_QUANTITY");
    await set(c.lab.user, [{ item_id: strip.id, quantity: 1 }, { item_id: lancet.id, quantity: 1 }]);
    const listed = await call<{ can_edit: boolean; tests: { test_id: string; reagents: { item_name: string }[] }[] }>(c.store.user,
      "select public.list_lab_test_reagents($1) as r", [c.org]);
    expect(listed.can_edit).toBe(true);
    expect(listed.tests.find((t) => t.test_id === test)!.reagents.map((r) => r.item_name)).toEqual(["Bandelette glycémie", "Lancette"]);

    const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
    const patient = await call<{ patient_id: string }>(reception.user,
      "select public.register_patient($1, $2, 'Bravo', 'Synthia', 'female', null, 30, '+237699000002', null, null, null, null, null, '[]', $3) as r",
      [c.org, c.facility, key()]);
    const visit = await call<{ id: string }>(reception.user,
      "select public.check_in_patient($1, $2, $3, 'lab_only', 'normal', 'doctor', null, null, $4) as r",
      [c.org, c.facility, patient.patient_id, key()]);
    const order = await call<{ id: string }>(c.lab.user,
      "select public.create_lab_order($1, $2, 'walk_in', null, null, false, $3, $4) as r", [c.org, visit.id, [test], key()]);
    interface Item { id: string; row_version: number; status: string }
    const detail = () => call<{ items: Item[] }>(c.lab.user, "select public.get_lab_order($1, $2) as r", [c.org, order.id]);
    let d = await detail();
    await passLabGate(order.id);
    await call(c.lab.user, "select public.collect_lab_samples($1, $2, $3, $4) as r", [c.org, order.id, d.items.map((i) => i.id), key()]);
    d = await detail();
    const enter = (it: Item, v: number) => call<{ items: Item[] }>(c.lab.user,
      "select public.enter_lab_result($1, $2, $3, $4, null, null, $5) as r", [c.org, it.id, it.row_version, JSON.stringify({ glu: v }), key()]);
    d = await enter(d.items[0]!, 0.95);
    expect(d.items[0]!.status).not.toBe("collected");
    expect(await onHand(c.owner, c.org, labLoc.id, strip.id)).toBe(4);
    const short = await asSuperuser<{ item_id: string; quantity: string }>("select item_id, quantity from stock_shortfalls where organization_id = $1", [c.org]);
    expect(short.rows.map((r) => [r.item_id, n(r.quantity)])).toEqual([[lancet.id, 1]]);

    // Correcting the result does not use reagents again.
    await enter(d.items[0]!, 0.96).catch(() => null);
    expect(await onHand(c.owner, c.org, labLoc.id, strip.id)).toBe(4);
    expect((await asSuperuser("select 1 from stock_shortfalls where organization_id = $1", [c.org])).rowCount).toBe(1);

    const after = await call<{ shortfalls: { item_name: string; test_name: string }[] }>(c.store.user,
      "select public.list_lab_test_reagents($1) as r", [c.org]);
    expect(after.shortfalls.map((s) => [s.item_name, s.test_name])).toEqual([["Lancette", "Glycémie"]]);
    const movement = await asSuperuser<{ reason: string; source_type: string }>(
      "select reason, source_type from stock_movements where item_id = $1 and quantity < 0", [strip.id]);
    expect(movement.rows).toEqual([{ reason: "lab_test", source_type: "lab_item" }]);
  });
});

describe("adjustments and wastage (08.12)", () => {
  it("needs someone else's approval, posts on approval, and never goes below zero", async () => {
    const c = await clinic("Moves-Adjust");
    const item = await saveItem(c.store.user, c.org, c.medicines, "Amoxicilline 500 mg");
    const got = await receive(c.store.user, c.org, c.main.id, item.id, 10, "AMX-1", "(now() at time zone 'Africa/Douala')::date + 500");
    const lot = got.lots[0]!.lot_id;

    await expect(request(c.nurse.user, c.org, c.main.id, lot, -1, "damaged")).rejects.toThrow("PERMISSION_DENIED");
    await expect(request(c.store.user, c.org, c.main.id, lot, -11, "damaged")).rejects.toThrow("INSUFFICIENT_STOCK");
    await expect(request(c.store.user, c.org, c.main.id, lot, 2, "lost")).rejects.toThrow("INVALID_QUANTITY");
    await expect(request(c.store.user, c.org, c.main.id, lot, -1, "lost", "x")).rejects.toThrow("REASON_REQUIRED");

    const broken = await request(c.store.user, c.org, c.main.id, lot, -3, "damaged");
    expect(broken).toMatchObject({ status: "pending", mine: true, can_cancel: true, can_decide: false });
    expect(await onHand(c.owner, c.org, c.main.id, item.id)).toBe(10); // nothing moves while it waits
    await expect(decide(c.store.user, c.org, broken, true)).rejects.toThrow(/SELF_APPROVAL|PERMISSION_DENIED/);
    await expect(decide(c.owner, c.org, broken, false)).rejects.toThrow("REASON_REQUIRED");
    const approved = await decide(c.owner, c.org, broken, true);
    expect(approved.status).toBe("approved");
    expect(await onHand(c.owner, c.org, c.main.id, item.id)).toBe(7);
    await expect(decide(c.owner, c.org, approved, true)).rejects.toThrow(/INVALID_TRANSITION|CONFLICT/);

    // The owner may ask too (ADR 0006), but never approves their own request.
    const own = await request(c.owner, c.org, c.main.id, lot, -1, "lost");
    await expect(decide(c.owner, c.org, own, true)).rejects.toThrow("SELF_APPROVAL");
    await call(c.owner, "select public.cancel_stock_adjustment($1, $2, $3, $4) as r", [c.org, own.id, own.row_version, key()]);

    // A correction up, a request withdrawn, and a decrease re-checked on approval.
    const up = await request(c.store.user, c.org, c.main.id, lot, 2, "correction", "Recompté");
    await decide(c.owner, c.org, up, true);
    expect(await onHand(c.owner, c.org, c.main.id, item.id)).toBe(9);
    const gone = await request(c.store.user, c.org, c.main.id, lot, -2, "expired", "Périmé");
    const cancelled = await call<Adjustment>(c.store.user, "select public.cancel_stock_adjustment($1, $2, $3, $4) as r",
      [c.org, gone.id, gone.row_version, key()]);
    expect(cancelled.status).toBe("cancelled");
    const big = await request(c.store.user, c.org, c.main.id, lot, -9, "lost", "Volé");
    await asUser(c.nurse.user, "select public.issue_stock($1, $2, $3, 1, null, 'care', null, null, $4)", [c.org, c.main.id, item.id, key()]);
    await expect(decide(c.owner, c.org, big, true)).rejects.toThrow("INSUFFICIENT_STOCK");
    const rejected = await decide(c.owner, c.org, big, false, "Retrouvé au fond");
    expect(rejected.status).toBe("rejected");

    const { adjustments: list } = await call<{ adjustments: Adjustment[] }>(c.owner, "select public.list_stock_adjustments($1, null, (now() at time zone 'Africa/Douala')::date - 1, (now() at time zone 'Africa/Douala')::date) as r", [c.org]);
    expect(list.map((a) => a.status).sort()).toEqual(
      // Two cancelled: the broken one and the owner's own request (ADR 0006).
      ["approved", "approved", "cancelled", "cancelled", "rejected"]);
    await expect(asSuperuser("update stock_adjustments set quantity = -1 where id = $1", [broken.id])).rejects.toThrow("IMMUTABLE_RECORD");

    const stranger = await createClinic("Moves-Adjust-Stranger");
    await expect(call(stranger.owner, "select public.list_stock_adjustments($1, null, (now() at time zone 'Africa/Douala')::date, (now() at time zone 'Africa/Douala')::date) as r", [c.org]))
      .rejects.toThrow("PERMISSION_DENIED");
    await expect(decide(stranger.owner, stranger.org, big, true)).rejects.toThrow(/NOT_FOUND|PERMISSION_DENIED/);
  });
});

describe("physical counts (08.13)", () => {
  it("counts one location at a time, needs every line, posts differences on approval and refuses an outdated count", async () => {
    const c = await clinic("Moves-Count");
    const a = await saveItem(c.store.user, c.org, c.medicines, "Ibuprofène 400 mg");
    const b = await saveItem(c.store.user, c.org, c.medicines, "Métronidazole 250 mg");
    await receive(c.store.user, c.org, c.main.id, a.id, 10, "IBU-1", "(now() at time zone 'Africa/Douala')::date + 500");
    await receive(c.store.user, c.org, c.main.id, b.id, 5, "MET-1", "(now() at time zone 'Africa/Douala')::date + 500");

    await expect(startCount(c.nurse.user, c.org, c.main.id)).rejects.toThrow("PERMISSION_DENIED");
    let count = await startCount(c.store.user, c.org, c.main.id);
    expect(count.status).toBe("open");
    expect(count.lines.map((l) => l.batch_number)).toEqual(["IBU-1", "MET-1"]);
    await expect(startCount(c.store.user, c.org, c.main.id)).rejects.toThrow("COUNT_IN_PROGRESS");

    const [ibu, met] = count.lines as [Line, Line];
    count = await saveCount(c.store.user, c.org, count, [{ line_id: ibu.id, counted: 8 }], false);
    await expect(saveCount(c.store.user, c.org, count, [], true)).rejects.toThrow("COUNT_INCOMPLETE");
    await expect(saveCount(c.store.user, c.org, count, [{ line_id: met.id, counted: -1 }], false)).rejects.toThrow("INVALID_QUANTITY");
    // Stock used while counting is part of the expected quantity, taken at submit.
    await asUser(c.nurse.user, "select public.issue_stock($1, $2, $3, 1, null, 'care', null, null, $4)", [c.org, c.main.id, b.id, key()]);
    count = await saveCount(c.store.user, c.org, count, [{ line_id: met.id, counted: 4 }], true);
    expect(count.status).toBe("submitted");
    expect(count.lines.map((l) => [l.batch_number, n(l.expected), n(l.counted), n(l.difference)]))
      .toEqual([["IBU-1", 10, 8, -2], ["MET-1", 4, 4, 0]]);
    await expect(decideCount(c.store.user, c.org, count, true)).rejects.toThrow(/SELF_APPROVAL|PERMISSION_DENIED/);
    await expect(decideCount(c.owner, c.org, count, false)).rejects.toThrow("REASON_REQUIRED");

    count = await decideCount(c.owner, c.org, count, true);
    expect(count.status).toBe("approved");
    expect(await onHand(c.owner, c.org, c.main.id, a.id)).toBe(8);
    expect(await onHand(c.owner, c.org, c.main.id, b.id)).toBe(4);
    const posted = await asSuperuser<{ kind: string; reason: string; q: string }>(
      "select kind, reason, sum(quantity) as q from stock_movements where source_type = 'count' and source_id = $1 group by 1, 2", [count.id]);
    expect(posted.rows.map((r) => [r.kind, r.reason, n(r.q)])).toEqual([["count", "count", -2]]);

    // Outdated: stock taken after submit makes a shortage impossible to post.
    let late = await startCount(c.store.user, c.org, c.main.id);
    late = await saveCount(c.store.user, c.org, late, late.lines.map((l) => ({ line_id: l.id, counted: l.batch_number === "IBU-1" ? 1 : 4 })), true);
    await asUser(c.nurse.user, "select public.issue_stock($1, $2, $3, 8, null, 'care', null, null, $4)", [c.org, c.main.id, a.id, key()]);
    await expect(decideCount(c.owner, c.org, late, true)).rejects.toThrow("COUNT_OUTDATED");
    late = await decideCount(c.owner, c.org, late, false, "Recompter demain");
    expect(late.status).toBe("rejected");

    // Cancelling an open count frees the location.
    const open = await startCount(c.store.user, c.org, c.main.id);
    const cancelled = await call<Count>(c.store.user, "select public.cancel_stock_count($1, $2, $3, $4) as r",
      [c.org, open.id, open.row_version, key()]);
    expect(cancelled.status).toBe("cancelled");
    const { counts: list } = await call<{ counts: Count[] }>(c.owner, "select public.list_stock_counts($1, (now() at time zone 'Africa/Douala')::date - 1, (now() at time zone 'Africa/Douala')::date) as r", [c.org]);
    expect(list.map((x) => x.status).sort()).toEqual(["approved", "cancelled", "rejected"]);

    const stranger = await createClinic("Moves-Count-Stranger");
    await expect(startCount(stranger.owner, stranger.org, c.main.id)).rejects.toThrow(/NOT_FOUND|PERMISSION_DENIED/);
  });
});

describe("consumption (08.08)", () => {
  it("adds up what left stock per item, reason and department; transfers are not consumption", async () => {
    const c = await clinic("Moves-Use");
    const item = await saveItem(c.store.user, c.org, c.medicines, "Sérum salé 0,9 %");
    const got = await receive(c.store.user, c.org, c.main.id, item.id, 20, "NACL-1", "(now() at time zone 'Africa/Douala')::date + 500");
    await asUser(c.nurse.user, "select public.issue_stock($1, $2, $3, 3, null, 'department', $4, null, $5)",
      [c.org, c.main.id, item.id, c.department, key()]);
    await asUser(c.nurse.user, "select public.issue_stock($1, $2, $3, 2, null, 'care', null, null, $4)", [c.org, c.main.id, item.id, key()]);
    await transfer(c.store.user, c.org, c.main.id, c.ward.id, item.id, 5);
    const lost = await request(c.store.user, c.org, c.main.id, got.lots[0]!.lot_id, -1, "lost", "Introuvable");
    await decide(c.owner, c.org, lost, true);

    interface Use { items: { item_name: string; reasons: Record<string, number>; used: number; written_off: number }[];
      departments: { department_name: string; quantity: number }[] }
    const use = await call<Use>(c.owner, "select public.stock_consumption($1, null, (now() at time zone 'Africa/Douala')::date - 1, (now() at time zone 'Africa/Douala')::date) as r", [c.org]);
    expect(use.items).toHaveLength(1);
    expect(use.items[0]).toMatchObject({ item_name: "Sérum salé 0,9 %" });
    expect(n(use.items[0]!.used)).toBe(5);
    expect(n(use.items[0]!.written_off)).toBe(1);
    expect(Object.fromEntries(Object.entries(use.items[0]!.reasons).map(([k, v]) => [k, n(v)]))).toEqual({ department: 3, care: 2, lost: 1 });
    expect(use.departments.map((d) => [d.department_name, n(d.quantity)])).toEqual([["Maternité", 3]]);

    await expect(call(c.cashier.user, "select public.stock_consumption($1, null, (now() at time zone 'Africa/Douala')::date, (now() at time zone 'Africa/Douala')::date) as r", [c.org]))
      .rejects.toThrow("PERMISSION_DENIED");
    const stranger = await createClinic("Moves-Use-Stranger");
    await expect(call(stranger.owner, "select public.stock_consumption($1, null, (now() at time zone 'Africa/Douala')::date, (now() at time zone 'Africa/Douala')::date) as r", [c.org]))
      .rejects.toThrow("PERMISSION_DENIED");
  });
});
