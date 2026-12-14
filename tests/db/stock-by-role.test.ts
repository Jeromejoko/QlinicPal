import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addStaff, asUser, createClinic, key, pool } from "./helpers";

/**
 * Backlog 14 Dec 2026, task 13: one stock catalogue, filtered by what each role handles.
 * Pharmacist: medicines. Lab technician: lab items and consumables. Nurse: record use only. Store and owner: everything.
 * Synthetic data only.
 */
afterAll(async () => {
  await pool.end();
});

type Named = { id: string; name: string };
type Setup = { categories: { id: string; kind: string }[]; items: { name: string }[]; kinds: string[];
  add_kinds: string[]; receive_kinds: string[] };

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const saveItem = (user: string, org: string, category: string, name: string) =>
  call<Named>(user, "select public.save_inventory_item($1, null, null, $2, $3, null, 'boîte', true, 0, false, $4) as r",
    [org, category, name, key()]);
const receive = (user: string, org: string, location: string, item: string, qty = 10) =>
  call(user, "select public.receive_stock($1, $2, $3, $4, 'LOT-1', current_date + 400, null, null, null, null, $5) as r",
    [org, location, item, qty, key()]);
const use = (user: string, org: string, location: string, item: string) =>
  call(user, "select public.issue_stock($1, $2, $3, 1, null, 'care', null, null, $4) as r", [org, location, item, key()]);
const setup = (user: string, org: string) => call<Setup>(user, "select public.list_stock_setup($1) as r", [org]);
const onHand = (user: string, org: string) =>
  call<{ items: { item: { name: string } }[] }>(user, "select public.stock_on_hand($1, null, null) as r", [org])
    .then((r) => r.items.map((i) => i.item.name).sort());

let c: Awaited<ReturnType<typeof createClinic>>;
let pharmacist: string, lab: string, nurse: string, store: string;
let cat: Record<string, string>;
let store1: string, medicine: string, strips: string, gloves: string;

beforeAll(async () => {
  c = await createClinic("StockByRole");
  pharmacist = (await addStaff(c.owner, c.org, ["pharmacist"], "Paul Pharmacien")).user;
  lab = (await addStaff(c.owner, c.org, ["lab_technician"], "Léa Labo")).user;
  nurse = (await addStaff(c.owner, c.org, ["nurse"], "Nina Soins")).user;
  store = (await addStaff(c.owner, c.org, ["inventory_officer"], "Simon Magasin")).user;
  const all = await setup(c.owner, c.org);
  cat = Object.fromEntries(all.categories.map((x) => [x.kind, x.id]));
  store1 = (await call<Named>(c.owner, "select public.save_stock_location($1, $2, null, null, 'Magasin', 'store', null, false, $3) as r",
    [c.org, c.facility, key()])).id;
  medicine = (await saveItem(store, c.org, cat.medicine!, "Paracétamol 500 mg")).id;
  strips = (await saveItem(store, c.org, cat.lab!, "Bandelettes glycémie")).id;
  gloves = (await saveItem(store, c.org, cat.consumable!, "Gants d'examen")).id;
  for (const item of [medicine, strips, gloves]) await receive(store, c.org, store1, item);
});

describe("stock by role (backlog task 13)", () => {
  it("the lab technician sees, adds, receives and uses lab items and consumables, never medicines", async () => {
    const s = await setup(lab, c.org);
    expect(s.kinds.sort()).toEqual(["consumable", "lab"]);
    expect(s.add_kinds.sort()).toEqual(["consumable", "lab"]);
    expect(s.categories.map((x) => x.kind).sort()).toEqual(["consumable", "lab"]);
    expect(s.items.map((i) => i.name).sort()).toEqual(["Bandelettes glycémie", "Gants d'examen"]);
    expect(await onHand(lab, c.org)).toEqual(["Bandelettes glycémie", "Gants d'examen"]);

    const slides = await saveItem(lab, c.org, cat.lab!, "Lames porte-objet");
    await receive(lab, c.org, store1, slides.id, 50);
    await use(lab, c.org, store1, strips);

    await expect(saveItem(lab, c.org, cat.medicine!, "Amoxicilline 500 mg")).rejects.toThrow("PERMISSION_DENIED");
    await expect(receive(lab, c.org, store1, medicine)).rejects.toThrow("PERMISSION_DENIED");
    await expect(use(lab, c.org, store1, medicine)).rejects.toThrow("PERMISSION_DENIED");
    await expect(call(lab, "select public.set_medicine_price($1, $2, 100, $3) as r", [c.org, medicine, key()]))
      .rejects.toThrow("PERMISSION_DENIED");
    // A lab test's reagents are chosen from lab items only.
    const test = { rows: [await call<{ id: string }>(lab, "select public.create_lab_test($1, $2, $3) as r", [c.org,
      JSON.stringify({ name: "Glycémie", section: "other", sample_type: "blood", parameters: [{ key: "x", name: "X", kind: "text" }] }),
      key()])] };
    await expect(call(lab, "select public.set_lab_test_reagents($1, $2, $3, $4) as r",
      [c.org, test.rows[0]!.id, JSON.stringify([{ item_id: medicine, quantity: 1 }]), key()])).rejects.toThrow("ITEM_UNAVAILABLE");
    await call(lab, "select public.set_lab_test_reagents($1, $2, $3, $4) as r",
      [c.org, test.rows[0]!.id, JSON.stringify([{ item_id: strips, quantity: 1 }]), key()]);
  });

  it("the pharmacist sees, adds, prices and receives medicines only; no store set-up, no orders", async () => {
    const s = await setup(pharmacist, c.org);
    expect(s.kinds).toEqual(["medicine"]);
    expect(s.receive_kinds).toEqual(["medicine"]);
    expect(s.items.map((i) => i.name)).toEqual(["Paracétamol 500 mg"]);
    expect(await onHand(pharmacist, c.org)).toEqual(["Paracétamol 500 mg"]);

    const added = await call<{ id: string }>(pharmacist,
      "select public.add_medicine($1, 'Ibuprofène 400 mg', null, 'comprimé', 0, 75, $2, 30, 'IBU-1', current_date + 300, $3) as r",
      [c.org, store1, key()]);
    expect(added.id).toBeTruthy();
    await receive(pharmacist, c.org, store1, medicine, 5);

    await expect(saveItem(pharmacist, c.org, cat.lab!, "Bandelettes urinaires")).rejects.toThrow("PERMISSION_DENIED");
    await expect(receive(pharmacist, c.org, store1, gloves)).rejects.toThrow("PERMISSION_DENIED");
    await expect(call(pharmacist, "select public.save_stock_category($1, null, null, 'Divers', false, $2) as r", [c.org, key()]))
      .rejects.toThrow("PERMISSION_DENIED");
    await expect(call(pharmacist, "select public.list_purchase_orders($1, null::date, null::date) as r", [c.org])).rejects.toThrow("PERMISSION_DENIED");
  });

  it("the nurse sees all stock and records use, but receives nothing and adds nothing", async () => {
    expect(await onHand(nurse, c.org)).toEqual(expect.arrayContaining(["Bandelettes glycémie", "Gants d'examen", "Paracétamol 500 mg"]));
    const s = await setup(nurse, c.org);
    expect(s.add_kinds).toEqual([]);
    expect(s.receive_kinds).toEqual([]);
    await use(nurse, c.org, store1, gloves);
    await use(nurse, c.org, store1, medicine);
    await expect(receive(nurse, c.org, store1, gloves)).rejects.toThrow("PERMISSION_DENIED");
    await expect(saveItem(nurse, c.org, cat.consumable!, "Compresses")).rejects.toThrow("PERMISSION_DENIED");
  });

  it("the store and the owner still handle every kind", async () => {
    for (const user of [store, c.owner]) {
      const s = await setup(user, c.org);
      expect(s.kinds.sort()).toEqual(["consumable", "equipment", "lab", "medicine", "other"]);
      expect(s.add_kinds.sort()).toEqual(["consumable", "equipment", "lab", "medicine", "other"]);
    }
    await receive(store, c.org, store1, medicine);
    await receive(store, c.org, store1, strips);
    await saveItem(c.owner, c.org, cat.equipment!, "Tensiomètre");
  });
});
