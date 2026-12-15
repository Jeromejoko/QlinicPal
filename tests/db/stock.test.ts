import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Stock group 18: catalogue, categories, locations, stock in and out, batches (08.01-08.05, 08.07). Synthetic only.
interface Named { id: string; name: string; row_version: number; archived: boolean }
interface Moved { on_hand: number; moved: { batch_number: string | null; quantity: number }[];
  lots: { lot_id: string; batch_number: string | null; quantity: number; expired: boolean }[] }

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const saveItem = (user: string, org: string, category: string, name: string, extra: { tracks?: boolean; code?: string | null } = {}) =>
  call<Named>(user, "select public.save_inventory_item($1, null, null, $2, $3, $4, 'boîte', $5, 10, false, $6) as r",
    [org, category, name, extra.code ?? null, extra.tracks ?? true, key()]);
const saveLocation = (user: string, org: string, facility: string, name: string, kind = "store", department: string | null = null) =>
  call<Named>(user, "select public.save_stock_location($1, $2, null, null, $3, $4, $5, false, $6) as r",
    [org, facility, name, kind, department, key()]);
const receive = (user: string, org: string, location: string, item: string, qty: number, batch: string | null, expiry: string | null,
  note: string | null = null, cost: number | null = null) =>
  call<Moved>(user, `select public.receive_stock($1, $2, $3, $4, $5, ${expiry ?? "null"}, $6, null, 'BL-77', $7, $8) as r`,
    [org, location, item, qty, batch, cost, note, key()]);
const issue = (user: string, org: string, location: string, item: string, qty: number, reason = "care",
  extra: { lot?: string; department?: string; note?: string } = {}) =>
  call<Moved>(user, "select public.issue_stock($1, $2, $3, $4, $5, $6, $7, $8, $9) as r",
    [org, location, item, qty, extra.lot ?? null, reason, extra.department ?? null, extra.note ?? null, key()]);

async function clinic(label: string) {
  const c = await createClinic(label);
  const store = await addStaff(c.owner, c.org, ["inventory_officer"], "Ivan Inventory");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nina Nurse");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carl Cashier");
  const setup = await call<{ categories: Named[] }>(store.user, "select public.list_stock_setup($1) as r", [c.org]);
  const medicines = setup.categories.find((x) => x.name === "Médicaments")!.id;
  return { ...c, store, nurse, cashier, medicines, categories: setup.categories };
}

describe("catalogue, categories and locations (08.01-08.03)", () => {
  it("starts with default categories; names are unique; only the storekeeper or the owner sets it up", async () => {
    const c = await clinic("Stock-Setup");
    expect(c.categories.map((x) => x.name).sort()).toEqual(["Autres", "Consommables", "Matériel", "Médicaments", "Réactifs de laboratoire"]);
    await expect(call(c.store.user, "select public.save_stock_category($1, null, null, 'médicaments', false, $2) as r", [c.org, key()]))
      .rejects.toThrow("CATEGORY_TAKEN");
    const item = await saveItem(c.store.user, c.org, c.medicines, "Paracétamol 500 mg", { code: "PARA500" });
    await expect(saveItem(c.owner, c.org, c.medicines, "paracétamol 500 MG")).rejects.toThrow("ITEM_TAKEN");
    await expect(saveItem(c.owner, c.org, c.medicines, "Autre nom", { code: "para500" })).rejects.toThrow("ITEM_TAKEN");
    await expect(saveItem(c.nurse.user, c.org, c.medicines, "Amoxicilline")).rejects.toThrow("PERMISSION_DENIED");
    await saveLocation(c.store.user, c.org, c.facility, "Magasin central");
    await expect(saveLocation(c.owner, c.org, c.facility, "MAGASIN CENTRAL", "pharmacy")).rejects.toThrow("LOCATION_TAKEN");
    const dept = await call<{ department_id: string }>(c.owner, "select public.create_department($1, $2, 'Laboratoire', $3) as r",
      [c.org, c.facility, key()]);
    const lab = await saveLocation(c.store.user, c.org, c.facility, "Paillasse labo", "laboratory", dept.department_id);
    expect(lab).toMatchObject({ kind: "laboratory", department_name: "Laboratoire" });

    // An archived category stays on its items but cannot be given to a new one.
    const cat = await call<Named>(c.store.user, "select public.save_stock_category($1, null, null, 'Vaccins', false, $2) as r", [c.org, key()]);
    const vaccine = await saveItem(c.store.user, c.org, cat.id, "BCG");
    await call(c.store.user, "select public.save_stock_category($1, $2, $3, 'Vaccins', true, $4) as r", [c.org, cat.id, cat.row_version, key()]);
    await expect(saveItem(c.store.user, c.org, cat.id, "Polio")).rejects.toThrow("CATEGORY_UNAVAILABLE");
    await call(c.store.user, "select public.save_inventory_item($1, $2, $3, $4, 'BCG', null, 'flacon', true, 5, false, $5) as r",
      [c.org, vaccine.id, vaccine.row_version, cat.id, key()]);

    // Readers see the setup; a cashier does not; another clinic cannot touch this one.
    const seen = await call<{ items: Named[]; locations: Named[]; can_manage: boolean; can_move: boolean }>(c.nurse.user,
      "select public.list_stock_setup($1) as r", [c.org]);
    expect(seen).toMatchObject({ can_manage: false, can_move: true });
    expect(seen.items.map((i) => i.name)).toEqual(["BCG", "Paracétamol 500 mg"]);
    expect(seen.locations).toHaveLength(2);
    await expect(call(c.cashier.user, "select public.list_stock_setup($1) as r", [c.org])).rejects.toThrow("PERMISSION_DENIED");
    const other = await createClinic("Stock-Setup-Other");
    await expect(call(other.owner, "select public.save_inventory_item($1, $2, $3, $4, 'Xylo', null, 'u', true, 0, false, $5) as r",
      [other.org, item.id, item.row_version, c.medicines, key()])).rejects.toThrow("CATEGORY_UNAVAILABLE");
    await expect(saveLocation(other.owner, other.org, c.facility, "Intrus")).rejects.toThrow("NOT_FOUND");
  });
});

describe("stock in and out with batches (08.04, 08.05, 08.07)", () => {
  it("receives into batches, issues by first expiry, refuses to go below zero, and keeps an immutable ledger", async () => {
    const c = await clinic("Stock-Moves");
    const para = await saveItem(c.store.user, c.org, c.medicines, "Paracétamol 500 mg");
    const consumables = c.categories.find((x) => x.name === "Consommables")!.id;
    const gloves = await saveItem(c.store.user, c.org, consumables, "Gants", { tracks: false });
    const store = await saveLocation(c.store.user, c.org, c.facility, "Magasin central");
    const ward = await saveLocation(c.store.user, c.org, c.facility, "Salle de soins", "ward");
    const dept = await call<{ department_id: string }>(c.owner, "select public.create_department($1, $2, 'Soins infirmiers', $3) as r",
      [c.org, c.facility, key()]);

    await expect(receive(c.store.user, c.org, store.id, para.id, 10, null, null)).rejects.toThrow("BATCH_REQUIRED");
    await expect(receive(c.store.user, c.org, store.id, para.id, 0, "A1", "(now() at time zone 'Africa/Douala')::date + 90")).rejects.toThrow("INVALID_QUANTITY");
    await expect(receive(c.store.user, c.org, store.id, para.id, 1.2345, "A1", "(now() at time zone 'Africa/Douala')::date + 90")).rejects.toThrow("INVALID_QUANTITY");
    await expect(receive(c.store.user, c.org, store.id, para.id, 5, "OLD", "(now() at time zone 'Africa/Douala')::date - 1")).rejects.toThrow("EXPIRED_BATCH");
    await expect(receive(c.cashier.user, c.org, store.id, para.id, 5, "A1", "(now() at time zone 'Africa/Douala')::date + 90")).rejects.toThrow("PERMISSION_DENIED");

    // Two batches; the later one received first. The same batch again adds to it.
    await receive(c.store.user, c.org, store.id, para.id, 30, "late-2", "(now() at time zone 'Africa/Douala')::date + 400", null, 150);
    await receive(c.store.user, c.org, store.id, para.id, 20, "SOON-1", "(now() at time zone 'Africa/Douala')::date + 60");
    let r = await receive(c.store.user, c.org, store.id, para.id, 5, " soon-1 ", "(now() at time zone 'Africa/Douala')::date + 60");
    expect(r.on_hand).toBe(55);
    expect(r.lots.map((l) => [l.batch_number, Number(l.quantity)])).toEqual([["SOON-1", 25], ["LATE-2", 30]]);
    // An expired batch, recorded with a note: on hand, but never issued.
    r = await receive(c.store.user, c.org, store.id, para.id, 4, "EXP-0", "(now() at time zone 'Africa/Douala')::date - 3", "Retour de la salle de soins");
    expect(r.lots[0]).toMatchObject({ batch_number: "EXP-0", expired: true });
    expect(r.on_hand).toBe(59);

    // 30 out: 25 from the first to expire, 5 from the next; the expired batch is skipped.
    r = await issue(c.nurse.user, c.org, store.id, para.id, 30, "department", { department: dept.department_id });
    expect(r.moved.map((m) => [m.batch_number, Number(m.quantity)]).sort()).toEqual([["LATE-2", -5], ["SOON-1", -25]]);
    expect(r.on_hand).toBe(29);
    await expect(issue(c.nurse.user, c.org, store.id, para.id, 26)).rejects.toThrow("INSUFFICIENT_STOCK"); // 25 usable + 4 expired
    const expired = r.lots.find((l) => l.expired)!;
    await expect(issue(c.nurse.user, c.org, store.id, para.id, 1, "care", { lot: expired.lot_id })).rejects.toThrow("BATCH_EXPIRED");
    await expect(issue(c.nurse.user, c.org, store.id, para.id, 1, "department")).rejects.toThrow("DEPARTMENT_REQUIRED");
    await expect(issue(c.nurse.user, c.org, store.id, para.id, 1, "other")).rejects.toThrow("REASON_REQUIRED");
    await expect(issue(c.nurse.user, c.org, ward.id, para.id, 1)).rejects.toThrow("INSUFFICIENT_STOCK"); // nothing in the ward
    const late = r.lots.find((l) => l.batch_number === "LATE-2")!;
    r = await issue(c.store.user, c.org, store.id, para.id, 2.5, "supplier_return", { lot: late.lot_id });
    expect(r.moved).toEqual([expect.objectContaining({ batch_number: "LATE-2" })]);
    expect(r.on_hand).toBe(26.5);

    // An item without batches: one batch with no number.
    await receive(c.store.user, c.org, store.id, gloves.id, 100, "IGNORED", "(now() at time zone 'Africa/Douala')::date + 10");
    r = await issue(c.nurse.user, c.org, store.id, gloves.id, 40);
    expect(r).toMatchObject({ on_hand: 60, moved: [{ batch_number: null }] });
    await expect(call(c.store.user, "select public.save_inventory_item($1, $2, $3, $4, 'Gants', null, 'boîte', true, 0, false, $5) as r",
      [c.org, gloves.id, gloves.row_version, consumables, key()])).rejects.toThrow("ITEM_IN_USE");

    // On hand equals the sum of the movements, per item; the ledger lists them; nothing can be changed.
    const onHand = await call<{ items: { item: { name: string }; quantity: number; lots: unknown[] }[] }>(c.owner,
      "select public.stock_on_hand($1, null, null) as r", [c.org]);
    expect(onHand.items.map((i) => [i.item.name, Number(i.quantity)])).toEqual([["Gants", 60], ["Paracétamol 500 mg", 26.5]]);
    const sums = await asSuperuser<{ name: string; q: string }>(`select i.name, sum(m.quantity) as q from stock_movements m
      join inventory_items i on i.id = m.item_id where m.organization_id = $1 group by i.name order by i.name`, [c.org]);
    expect(sums.rows.map((x) => [x.name, Number(x.q)])).toEqual([["Gants", 60], ["Paracétamol 500 mg", 26.5]]);
    const ledger = await call<{ movements: { kind: string; reason: string; department_name: string | null }[] }>(c.store.user,
      "select public.list_stock_movements($1, null, null, $2, (now() at time zone 'Africa/Douala')::date, (now() at time zone 'Africa/Douala')::date) as r", [c.org, para.id]);
    expect(ledger.movements).toHaveLength(7); // 4 in, 2 out (two batches), 1 return
    expect(ledger.movements.filter((m) => m.department_name === "Soins infirmiers")).toHaveLength(2);
    await expect(asSuperuser("update stock_movements set quantity = 1000 where organization_id = $1", [c.org])).rejects.toThrow();
    await expect(asSuperuser("delete from stock_movements where organization_id = $1", [c.org])).rejects.toThrow();
    const audit = await asSuperuser<{ action: string }>(
      "select action from audit_events where organization_id = $1 and action in ('stock.in', 'stock.out')", [c.org]);
    expect(audit.rows).toHaveLength(8); // one per stock in or out, whatever the batches

    // Other clinics and people without stock rights.
    const other = await createClinic("Stock-Moves-Other");
    await expect(issue(other.owner, other.org, store.id, para.id, 1)).rejects.toThrow(/NOT_FOUND|PERMISSION_DENIED/);
    expect((await call<{ items: unknown[] }>(other.owner, "select public.stock_on_hand($1, null, null) as r", [other.org])).items)
      .toEqual([]);
    await expect(call(other.owner, "select public.stock_on_hand($1, null, $2) as r", [other.org, store.id])).rejects.toThrow("NOT_FOUND");
    await expect(call(c.cashier.user, "select public.stock_on_hand($1, null, null) as r", [c.org])).rejects.toThrow("PERMISSION_DENIED");
  });

  it("two people cannot take the last box at the same time", async () => {
    const c = await clinic("Stock-Race");
    const item = await saveItem(c.store.user, c.org, c.medicines, "Amoxicilline");
    const store = await saveLocation(c.store.user, c.org, c.facility, "Pharmacie", "pharmacy");
    await receive(c.store.user, c.org, store.id, item.id, 1, "B1", "(now() at time zone 'Africa/Douala')::date + 30");
    const results = await Promise.allSettled([issue(c.store.user, c.org, store.id, item.id, 1), issue(c.nurse.user, c.org, store.id, item.id, 1)]);
    expect(results.map((x) => x.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(String((results.find((x) => x.status === "rejected") as PromiseRejectedResult).reason)).toContain("INSUFFICIENT_STOCK");
  });
});
