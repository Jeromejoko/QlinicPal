import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Backlog 14 Dec 2026, tasks 11-12: "Add medicine" and a selling price required for medicines. Synthetic medicines only.
interface Item { id: string; name: string; category_kind: string; service_id: string | null; price_minor: number | null;
  tracks_batches: boolean; min_level: number }

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const add = (user: string, org: string, name: string, price: number | null, first: { location: string; qty: number } | null = null,
  idem = key()) =>
  call<Item>(user, "select public.add_medicine($1, $2, null, 'comprimé', 10, $3, $4, $5, $6, $7::date, $8) as r",
    [org, name, price, first?.location ?? null, first?.qty ?? null, first ? "LOT-1" : null, first ? "2031-06-30" : null, idem]);
const setPrice = (user: string, org: string, item: string, price: number) =>
  call<Item>(user, "select public.set_medicine_price($1, $2, $3, $4) as r", [org, item, price, key()]);
const progress = (user: string, org: string) =>
  call<{ unpriced_medicines: number; tasks: Record<string, boolean> }>(user, "select public.setup_progress($1) as r", [org]);

async function clinic(label: string) {
  const c = await createClinic(label);
  const pharmacist = await addStaff(c.owner, c.org, ["pharmacist"], "Paul Pharmacien");
  const store = await addStaff(c.owner, c.org, ["inventory_officer"], "Ivan Magasin");
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carine Caisse");
  const pharmacy = await call<{ id: string }>(store.user,
    "select public.save_stock_location($1, $2, null, null, 'Pharmacie', 'pharmacy', null, false, $3) as r", [c.org, c.facility, key()]);
  return { ...c, pharmacist, store, lab, cashier, pharmacy: pharmacy.id };
}

describe("medicines and their selling price (backlog tasks 11-12)", () => {
  it("knows which categories hold medicines", async () => {
    const c = await createClinic("Kinds");
    const kinds = await asSuperuser<{ name: string; kind: string }>(
      "select name, kind from stock_categories where organization_id = $1 order by name", [c.org]);
    expect(kinds.rows).toEqual([{ name: "Autres", kind: "other" }, { name: "Consommables", kind: "consumable" },
      { name: "Matériel", kind: "equipment" }, { name: "Médicaments", kind: "medicine" },
      { name: "Réactifs de laboratoire", kind: "lab" }]);
  });

  it("adds a medicine with its price and first delivery in one step; a retry adds nothing more", async () => {
    const c = await clinic("Add-Med");
    const idem = key();
    const item = await add(c.pharmacist.user, c.org, "Amoxicilline 500 mg gélule", 75, { location: c.pharmacy, qty: 30 }, idem);
    expect(item).toMatchObject({ category_kind: "medicine", price_minor: 75, tracks_batches: true, min_level: 10 });
    expect((await add(c.pharmacist.user, c.org, "Amoxicilline 500 mg gélule", 75, { location: c.pharmacy, qty: 30 }, idem)).id)
      .toBe(item.id);
    const onHand = await asSuperuser<{ q: string }>("select coalesce(sum(quantity), 0) as q from stock_movements where item_id = $1", [item.id]);
    expect(Number(onHand.rows[0]!.q)).toBe(30);
    const services = await asSuperuser<{ name: string; category: string }>(
      "select name, category from services where id = $1", [item.service_id]);
    expect(services.rows).toEqual([{ name: "Amoxicilline 500 mg gélule", category: "medication" }]);

    // Without a first delivery, nothing is received.
    const other = await add(c.owner, c.org, "Métronidazole 250 mg comprimé", 40);
    expect(other.price_minor).toBe(40);
    // Task 23: the storekeeper no longer sets medicine prices, so cannot add a medicine either.
    await expect(add(c.store.user, c.org, "Zinc 20 mg comprimé", 15)).rejects.toThrow("PERMISSION_DENIED");
  });

  it("refuses a medicine without a price, and a price of zero", async () => {
    const c = await clinic("Add-NoPrice");
    await expect(add(c.pharmacist.user, c.org, "Ibuprofène 400 mg", null)).rejects.toThrow("PRICE_REQUIRED");
    await expect(add(c.pharmacist.user, c.org, "Ibuprofène 400 mg", 0)).rejects.toThrow("INVALID_AMOUNT");
    const none = await asSuperuser("select 1 from inventory_items where organization_id = $1", [c.org]);
    expect(none.rows).toEqual([]);
  });

  it("changes a price from now on, keeping the history; flags old medicines with no price", async () => {
    const c = await clinic("Price");
    const setup = await call<{ categories: { id: string; kind: string }[] }>(c.store.user, "select public.list_stock_setup($1) as r", [c.org]);
    const medicines = setup.categories.find((x) => x.kind === "medicine")!.id;
    // A medicine added the old way, without a price: flagged, still usable.
    const old = await call<Item>(c.store.user,
      "select public.save_inventory_item($1, null, null, $2, 'Paracétamol 500 mg comprimé', null, 'comprimé', true, 0, false, $3) as r",
      [c.org, medicines, key()]);
    expect(old.price_minor).toBeNull();
    expect(await progress(c.owner, c.org)).toMatchObject({ unpriced_medicines: 1, tasks: { medicine_prices: false } });

    const priced = await setPrice(c.pharmacist.user, c.org, old.id, 50);
    expect(priced.price_minor).toBe(50);
    expect(await progress(c.owner, c.org)).toMatchObject({ unpriced_medicines: 0, tasks: { medicine_prices: true } });
    await setPrice(c.pharmacist.user, c.org, old.id, 60);
    const history = await asSuperuser<{ amount_minor: string }>(
      "select amount_minor from service_prices where service_id = $1 order by valid_from, id", [priced.service_id]);
    expect(history.rows.map((r) => Number(r.amount_minor))).toEqual([50, 60]);
    // The same price again adds nothing.
    await setPrice(c.pharmacist.user, c.org, old.id, 60);
    expect((await asSuperuser("select 1 from service_prices where service_id = $1", [priced.service_id])).rows).toHaveLength(2);
  });

  it("is for owners, admins, pharmacists and the store; the lab and the cashier are refused; other clinics see nothing", async () => {
    const c = await clinic("Price-Who");
    const item = await add(c.owner, c.org, "Fer acide folique comprimé", 25);
    for (const u of [c.lab.user, c.cashier.user]) {
      await expect(setPrice(u, c.org, item.id, 30)).rejects.toThrow("PERMISSION_DENIED");
      await expect(add(u, c.org, "Vitamine C 500 mg", 20)).rejects.toThrow("PERMISSION_DENIED");
    }
    const admin = await addStaff(c.owner, c.org, ["clinic_admin"], "Ada Admin");
    expect((await setPrice(admin.user, c.org, item.id, 30)).price_minor).toBe(30);
    // Admins have no stock movements: a first delivery is refused, the medicine alone is fine.
    await expect(add(admin.user, c.org, "Zinc 20 mg comprimé", 15, { location: c.pharmacy, qty: 5 })).rejects.toThrow("PERMISSION_DENIED");
    const other = await clinic("Price-Other");
    await expect(setPrice(other.pharmacist.user, other.org, item.id, 30)).rejects.toThrow("NOT_FOUND");
  });
});
