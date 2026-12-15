import { afterAll, describe, expect, it } from "vitest";
import { addStaff, clinicDay, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Stock group 20: alerts, suppliers, purchase orders, goods received, valuation (08.10, 08.11, 08.14-08.17). Synthetic only.
interface Named { id: string; name: string; row_version: number }
interface Line { id: string; item_id: string; quantity: number; unit_cost_minor: number; line_total_minor: number;
  received_quantity: number }
interface Order { id: string; order_number: string; status: string; total_minor: number; row_version: number; lines: Line[];
  receipts: { receipt_number: string; value_minor: number }[]; can_edit: boolean; can_receive: boolean; can_cancel: boolean;
  can_close: boolean }

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const n = (v: unknown) => Number(v);

const saveItem = (user: string, org: string, category: string, name: string, min = 0, tracks = true) =>
  call<Named>(user, "select public.save_inventory_item($1, null, null, $2, $3, null, 'boîte', $4, $5, false, $6) as r",
    [org, category, name, tracks, min, key()]);
const saveLocation = (user: string, org: string, facility: string, name: string, kind = "store") =>
  call<Named>(user, "select public.save_stock_location($1, $2, null, null, $3, $4, null, false, $5) as r",
    [org, facility, name, kind, key()]);
const receive = (user: string, org: string, location: string, item: string, qty: number, batch: string | null, expiry: string,
  cost: number | null = null, note: string | null = null) =>
  call(user, `select public.receive_stock($1, $2, $3, $4, $5, ${expiry}, $6, null, null, $7, $8) as r`,
    [org, location, item, qty, batch, cost, note, key()]);
const saveOrder = (user: string, org: string, facility: string, supplier: string, lines: unknown[], order: Order | null = null) =>
  call<Order>(user, "select public.save_purchase_order($1, $2, $3, $4, $5, null, 'Commande mensuelle', $6, $7) as r",
    [org, order?.id ?? null, order?.row_version ?? null, facility, supplier, JSON.stringify(lines), key()]);
const place = (user: string, org: string, o: Order) =>
  call<Order>(user, "select public.place_purchase_order($1, $2, $3, $4) as r", [org, o.id, o.row_version, key()]);
const end = (user: string, org: string, o: Order, note: string | null) =>
  call<Order>(user, "select public.end_purchase_order($1, $2, $3, $4, $5) as r", [org, o.id, o.row_version, note, key()]);
const receiveOrder = (user: string, org: string, o: Order, location: string, lines: unknown[], idem = key()) =>
  call<Order>(user, "select public.receive_purchase_order($1, $2, $3, $4, 'BL-2026-88', null, $5, $6) as r",
    [org, o.id, o.row_version, location, JSON.stringify(lines), idem]);

async function clinic(label: string) {
  const c = await createClinic(label);
  const store = await addStaff(c.owner, c.org, ["inventory_officer"], "Ivan Inventory");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nina Nurse");
  const setup = await call<{ categories: Named[] }>(store.user, "select public.list_stock_setup($1) as r", [c.org]);
  const medicines = setup.categories.find((x) => x.name === "Médicaments")!.id;
  const main = await saveLocation(store.user, c.org, c.facility, "Magasin central");
  const supplier = await call<Named>(store.user, "select public.save_supplier($1, null, null, 'Pharma Distribution SARL', null, null, false, $2) as r",
    [c.org, key()]);
  return { ...c, store, nurse, medicines, main, supplier };
}

describe("suppliers from Stock (08.14)", () => {
  it("lets the storekeeper keep suppliers, still not the nurse", async () => {
    const c = await clinic("Purch-Suppliers");
    const list = await call<Named[]>(c.store.user, "select public.list_suppliers($1) as r", [c.org]);
    expect(list.map((s) => s.name)).toEqual(["Pharma Distribution SARL"]);
    await expect(call(c.store.user, "select public.save_supplier($1, null, null, 'pharma distribution sarl', null, null, false, $2) as r",
      [c.org, key()])).rejects.toThrow("SUPPLIER_TAKEN");
    await expect(call(c.nurse.user, "select public.save_supplier($1, null, null, 'Autre', null, null, false, $2) as r", [c.org, key()]))
      .rejects.toThrow("PERMISSION_DENIED");
    await expect(call(c.nurse.user, "select public.list_suppliers($1) as r", [c.org])).rejects.toThrow("PERMISSION_DENIED");
  });
});

describe("purchase orders and goods received (08.15, 08.16)", () => {
  it("drafts, places, receives in parts with batches, never more than ordered", async () => {
    const c = await clinic("Purch-Orders");
    const amox = await saveItem(c.store.user, c.org, c.medicines, "Amoxicilline 500 mg");
    const gloves = await saveItem(c.store.user, c.org, c.medicines, "Gants d'examen", 0, false);

    await expect(saveOrder(c.nurse.user, c.org, c.facility, c.supplier.id, [{ item_id: amox.id, quantity: 1, unit_cost_minor: 1 }]))
      .rejects.toThrow("PERMISSION_DENIED");
    await expect(saveOrder(c.store.user, c.org, c.facility, c.supplier.id, [])).rejects.toThrow("ORDER_EMPTY");
    let o = await saveOrder(c.store.user, c.org, c.facility, c.supplier.id, [{ item_id: amox.id, quantity: 10, unit_cost_minor: 2500 }]);
    const code = (await asSuperuser<{ code: string }>("select code from facilities where id = $1", [c.facility])).rows[0]!.code;
    expect(o).toMatchObject({ status: "draft", order_number: `${code}-PO-${clinicDay().slice(0, 4)}-000001`, can_edit: true });
    expect(n(o.total_minor)).toBe(25000);
    o = await saveOrder(c.store.user, c.org, c.facility, c.supplier.id,
      [{ item_id: amox.id, quantity: 10, unit_cost_minor: 2500 }, { item_id: gloves.id, quantity: 2.5, unit_cost_minor: 333 }], o);
    expect(n(o.total_minor)).toBe(25000 + 833); // 2.5 × 333 = 832.5, rounded to the unit
    o = await place(c.store.user, c.org, o);
    expect(o).toMatchObject({ status: "ordered", can_edit: false, can_receive: true, can_cancel: true });
    await expect(saveOrder(c.store.user, c.org, c.facility, c.supplier.id, [{ item_id: amox.id, quantity: 1, unit_cost_minor: 1 }], o))
      .rejects.toThrow("INVALID_TRANSITION");
    await expect(asSuperuser("update purchase_order_items set quantity = 99 where order_id = $1", [o.id])).rejects.toThrow("IMMUTABLE_RECORD");

    const [amoxLine, glovesLine] = o.lines as [Line, Line];
    await expect(receiveOrder(c.store.user, c.org, o, c.main.id, [{ line_id: amoxLine.id, quantity: 4 }])).rejects.toThrow("BATCH_REQUIRED");
    await expect(receiveOrder(c.store.user, c.org, o, c.main.id, [{ line_id: amoxLine.id, quantity: 11, batch_number: "AMX-1",
      expiry_date: "2028-06-30" }])).rejects.toThrow("RECEIPT_EXCEEDS_ORDER");
    await expect(receiveOrder(c.nurse.user, c.org, o, c.main.id, [{ line_id: glovesLine.id, quantity: 1 }])).rejects.toThrow("PERMISSION_DENIED");

    const idem = key();
    o = await receiveOrder(c.store.user, c.org, o, c.main.id, [
      { line_id: amoxLine.id, quantity: 4, batch_number: "amx-1", expiry_date: "2028-06-30", unit_cost_minor: 2400 },
      { line_id: glovesLine.id, quantity: 2.5 }], idem);
    expect(o.status).toBe("partially_received");
    expect(o.receipts.map((r) => [r.receipt_number, n(r.value_minor)])).toEqual([[`${code}-GRN-${clinicDay().slice(0, 4)}-000001`, 9600 + 833]]);
    expect((await receiveOrder(c.store.user, c.org, { ...o, row_version: o.row_version - 1 }, c.main.id, [
      { line_id: amoxLine.id, quantity: 4, batch_number: "amx-1", expiry_date: "2028-06-30", unit_cost_minor: 2400 },
      { line_id: glovesLine.id, quantity: 2.5 }], idem)).receipts).toHaveLength(1); // same key, same answer
    await expect(end(c.store.user, c.org, o, null)).rejects.toThrow(/REASON_REQUIRED|INVALID_TRANSITION/);

    o = await receiveOrder(c.store.user, c.org, o, c.main.id, [{ line_id: amoxLine.id, quantity: 6, batch_number: "AMX-2",
      expiry_date: "2028-09-30" }]);
    expect(o.status).toBe("received");
    expect(o.lines.map((l) => n(l.received_quantity))).toEqual([10, 2.5]);
    const moves = await asSuperuser<{ batch_number: string | null; q: string; cost: string; reference: string; source_type: string }>(
      `select l.batch_number, m.quantity as q, m.unit_cost_minor as cost, m.reference, m.source_type
       from stock_movements m join stock_lots l on l.id = m.lot_id where m.item_id = $1 order by m.occurred_at, l.batch_number`, [amox.id]);
    expect(moves.rows.map((r) => [r.batch_number, n(r.q), n(r.cost), r.source_type])).toEqual([
      ["AMX-1", 4, 2400, "goods_receipt"], ["AMX-2", 6, 2500, "goods_receipt"]]);
    expect(moves.rows[0]!.reference).toMatch(/-GRN-/);
    await expect(receiveOrder(c.store.user, c.org, o, c.main.id, [{ line_id: glovesLine.id, quantity: 1 }])).rejects.toThrow("INVALID_TRANSITION");
    await expect(asSuperuser("update goods_receipts set value_minor = 1 where order_id = $1", [o.id])).rejects.toThrow("APPEND_ONLY");
  });

  it("cancels only while nothing came, closes after a part, and stays inside the clinic", async () => {
    const c = await clinic("Purch-End");
    const item = await saveItem(c.store.user, c.org, c.medicines, "Paracétamol 500 mg");
    const draft = await saveOrder(c.store.user, c.org, c.facility, c.supplier.id, [{ item_id: item.id, quantity: 5, unit_cost_minor: 100 }]);
    expect((await end(c.store.user, c.org, draft, null)).status).toBe("cancelled");

    let o = await place(c.store.user, c.org,
      await saveOrder(c.store.user, c.org, c.facility, c.supplier.id, [{ item_id: item.id, quantity: 5, unit_cost_minor: 100 }]));
    o = await receiveOrder(c.store.user, c.org, o, c.main.id, [{ line_id: o.lines[0]!.id, quantity: 2, batch_number: "P1",
      expiry_date: "2028-01-31" }]);
    expect(o).toMatchObject({ can_cancel: false, can_close: true });
    await expect(end(c.store.user, c.org, o, "x")).rejects.toThrow("REASON_REQUIRED");
    o = await end(c.store.user, c.org, o, "Le fournisseur n'a plus de stock");
    expect(o.status).toBe("closed");

    // The owner reads and may manage orders (ADR 0006); another clinic sees nothing and changes nothing.
    const list = await call<{ can_manage: boolean; orders: Order[] }>(c.owner, "select public.list_purchase_orders($1, (now() at time zone 'Africa/Douala')::date - 1, (now() at time zone 'Africa/Douala')::date) as r", [c.org]);
    expect(list.can_manage).toBe(true);
    expect(list.orders.map((x) => x.status).sort()).toEqual(["cancelled", "closed"]);
    await expect(call(c.nurse.user, "select public.list_purchase_orders($1, (now() at time zone 'Africa/Douala')::date, (now() at time zone 'Africa/Douala')::date) as r", [c.org]))
      .rejects.toThrow("PERMISSION_DENIED");
    const stranger = await createClinic("Purch-Stranger");
    await expect(call(stranger.owner, "select public.list_purchase_orders($1, (now() at time zone 'Africa/Douala')::date, (now() at time zone 'Africa/Douala')::date) as r", [c.org]))
      .rejects.toThrow("PERMISSION_DENIED");
    await expect(saveOrder(stranger.owner, stranger.org, c.facility, c.supplier.id, [{ item_id: item.id, quantity: 1, unit_cost_minor: 1 }]))
      .rejects.toThrow(/PERMISSION_DENIED|NOT_FOUND/);
  });
});

describe("alerts and valuation (08.10, 08.11, 08.17)", () => {
  it("flags low and expiring stock, and values each batch at its received cost", async () => {
    const c = await clinic("Purch-Alerts");
    const amox = await saveItem(c.store.user, c.org, c.medicines, "Amoxicilline 500 mg", 20);
    const para = await saveItem(c.store.user, c.org, c.medicines, "Paracétamol 500 mg", 5);
    await receive(c.store.user, c.org, c.main.id, amox.id, 10, "AMX-OLD", "(now() at time zone 'Africa/Douala')::date - 2", 1000, "Reçu pour retour");
    await receive(c.store.user, c.org, c.main.id, amox.id, 6, "AMX-NEW", "(now() at time zone 'Africa/Douala')::date + 45", 1000);
    await receive(c.store.user, c.org, c.main.id, amox.id, 4, "AMX-NEW", "(now() at time zone 'Africa/Douala')::date + 45", 1500);
    await receive(c.store.user, c.org, c.main.id, para.id, 8, "PARA-1", "(now() at time zone 'Africa/Douala')::date + 400", null);
    const o = await place(c.store.user, c.org,
      await saveOrder(c.store.user, c.org, c.facility, c.supplier.id, [{ item_id: amox.id, quantity: 30, unit_cost_minor: 1000 }]));
    expect(o.status).toBe("ordered");

    interface Alerts { low: { item_name: string; usable: number; min_level: number; on_order: number }[];
      expiring: { batch_number: string; expired: boolean; quantity: number }[] }
    const alerts = (days: number) => call<Alerts>(c.nurse.user, "select public.stock_alerts($1, null, $2) as r", [c.org, days]);
    let a = await alerts(30);
    // 20 boxes on hand but 10 expired: 10 usable, below 20.
    expect(a.low.map((x) => [x.item_name, n(x.usable), n(x.min_level), n(x.on_order)])).toEqual([["Amoxicilline 500 mg", 10, 20, 30]]);
    expect(a.expiring.map((x) => [x.batch_number, x.expired, n(x.quantity)])).toEqual([["AMX-OLD", true, 10]]);
    a = await alerts(60);
    expect(a.expiring.map((x) => x.batch_number)).toEqual(["AMX-OLD", "AMX-NEW"]);
    await expect(alerts(45)).rejects.toThrow("INVALID_REQUEST");

    interface Value { total_minor: number; expired_minor: number; uncosted_items: number;
      items: { item_name: string; value_minor: number; uncosted_quantity: number }[] }
    const v = await call<Value>(c.owner, "select public.stock_valuation($1, null) as r", [c.org]);
    // AMX-OLD 10 × 1000 + AMX-NEW 10 × (6×1000 + 4×1500)/10 = 10 000 + 12 000.
    expect(n(v.total_minor)).toBe(22000);
    expect(n(v.expired_minor)).toBe(10000);
    expect(n(v.uncosted_items)).toBe(1);
    expect(v.items.map((x) => [x.item_name, n(x.value_minor), n(x.uncosted_quantity)])).toEqual([
      ["Amoxicilline 500 mg", 22000, 0], ["Paracétamol 500 mg", 0, 8]]);
    await expect(call(c.nurse.user, "select public.stock_valuation($1, null) as r", [c.org])).rejects.toThrow("PERMISSION_DENIED");
    const stranger = await createClinic("Purch-Alerts-Stranger");
    await expect(call(stranger.owner, "select public.stock_alerts($1, null, 30) as r", [c.org])).rejects.toThrow("PERMISSION_DENIED");
    await expect(call(stranger.owner, "select public.stock_valuation($1, null) as r", [c.org])).rejects.toThrow("PERMISSION_DENIED");
  });
});
