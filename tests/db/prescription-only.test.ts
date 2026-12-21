import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// TD-194: prescription-only medicines at the counter: flag, warn, record, never block.
// Spec: docs/feature-specs/TD-194-prescription-only.md. Synthetic medicines, prescribers and buyers only.
interface Item { id: string; prescription_only: boolean; row_version: number }
interface SaleLine { item_name: string; prescription_only: boolean; prescriber: string | null; prescription_from: string | null }
interface Sale { sale_id: string; lines: SaleLine[] }

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);

async function clinic(label: string) {
  const c = await createClinic(label);
  const store = await addStaff(c.owner, c.org, ["pharmacist"], "Pierre Pharmacie");
  const officer = await addStaff(c.owner, c.org, ["inventory_officer"], "Inès Inventaire");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carine Caisse");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nadia Nurse");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Dr Daniel");
  const setup = await call<{ categories: { id: string; name: string; kind: string }[] }>(c.owner,
    "select public.list_stock_setup($1) as r", [c.org]);
  const medicines = setup.categories.find((x) => x.kind === "medicine")!.id;
  const other = setup.categories.find((x) => x.kind !== "medicine")!.id;
  const item = (name: string, category = medicines) => call<Item>(c.owner,
    "select public.save_inventory_item($1, null, null, $2, $3, null, 'comprimé', true, 0, false, $4) as r",
    [c.org, category, name, key()]);
  const pharmacy = (await call<{ id: string }>(c.owner, "select public.save_stock_location($1, $2, null, null, 'Pharmacie', 'pharmacy', null, false, $3) as r",
    [c.org, c.facility, key()])).id;
  const amox = await item("Amoxicilline 500 mg gélule");
  const para = await item("Paracétamol 500 mg comprimé");
  const gloves = await item("Gants d'examen", other);
  for (const [it, name, amount] of [[amox.id, "Amoxicilline 500 mg", 100], [para.id, "Paracétamol 500 mg", 50]] as const) {
    await call(c.owner, "select public.receive_stock($1, $2, $3, 50, $4, '2032-01-31'::date, null, null, null, null, $5) as r",
      [c.org, pharmacy, it, `LOT-${amount}`, key()]);
    const s = await call<{ id: string }>(c.owner, "select public.create_service($1, $2, null, 'medication', $3, $4) as r",
      [c.org, name, amount, key()]);
    await call(c.owner, "select public.link_item_service($1, $2, $3, $4) as r", [c.org, it, s.id, key()]);
  }
  return { ...c, store, officer, cashier, nurse, doctor, pharmacy, amox: amox.id, para: para.id, gloves: gloves.id };
}
type Clinic = Awaited<ReturnType<typeof clinic>>;

const version = (id: string) => asSuperuser<{ row_version: number }>("select row_version from inventory_items where id = $1", [id])
  .then((r) => r.rows[0]!.row_version);
const flag = async (user: string, c: Clinic, item: string, value: boolean, idem = key()) =>
  call<Item>(user, "select public.set_prescription_only($1, $2, $3, $4, $5) as r", [c.org, item, await version(item), value, idem]);
const sell = (user: string, c: Clinic, lines: unknown[]) =>
  call<Sale>(user, "select public.create_counter_sale($1, $2, $3, null, null, $4) as r", [c.org, c.pharmacy, JSON.stringify(lines), key()]);

describe("prescription-only medicines (TD-194)", () => {
  it("those who set medicine prices mark a medicine; others, other clinics and non-medicines are refused", async () => {
    const c = await clinic("Rx-Flag");
    for (const who of [c.cashier.user, c.nurse.user, c.doctor.user, c.officer.user]) {
      await expect(flag(who, c, c.amox, true)).rejects.toThrow("PERMISSION_DENIED");
    }
    const idem = key();
    const marked = await flag(c.store.user, c, c.amox, true, idem);
    expect(marked).toMatchObject({ prescription_only: true });
    // Retry-safe, and a stale version is refused.
    expect(await call<Item>(c.store.user, "select public.set_prescription_only($1, $2, $3, true, $4) as r",
      [c.org, c.amox, marked.row_version - 1, idem])).toMatchObject({ id: c.amox, prescription_only: true });
    await expect(call(c.store.user, "select public.set_prescription_only($1, $2, $3, false, $4) as r",
      [c.org, c.amox, marked.row_version - 1, key()])).rejects.toThrow("CONFLICT");
    const admin = await addStaff(c.owner, c.org, ["clinic_admin"], "Ada Admin");
    expect(await flag(admin.user, c, c.para, true)).toMatchObject({ prescription_only: true });
    expect(await flag(c.owner, c, c.para, false)).toMatchObject({ prescription_only: false });
    await expect(flag(c.owner, c, c.gloves, true)).rejects.toThrow("INVALID_REQUEST");
    const other = await createClinic("Rx-Flag-Other");
    await expect(call(other.owner, "select public.set_prescription_only($1, $2, 1, true, $3) as r", [other.org, c.amox, key()]))
      .rejects.toThrow("NOT_FOUND");

    // The stock list shows it; the audit has the change.
    const list = (await call<{ items: { item: Item }[] }>(c.store.user, "select public.stock_on_hand($1, null, $2) as r", [c.org, c.pharmacy])).items;
    expect(list.find((r) => r.item.id === c.amox)!.item.prescription_only).toBe(true);
    const audit = await asSuperuser<{ summary: Record<string, unknown> }>(
      "select summary from audit_events where organization_id = $1 and action = 'stock.item.prescription_only' order by seq", [c.org]);
    expect(audit.rows.map((r) => r.summary.prescription_only)).toEqual([true, true, false]);
  });

  it("selling a flagged medicine needs the prescriber and where the prescription is from; both are kept on the line", async () => {
    const c = await clinic("Rx-Sell");
    await flag(c.store.user, c, c.amox, true);
    await expect(sell(c.store.user, c, [{ item_id: c.amox, quantity: 12 }])).rejects.toThrow("PRESCRIPTION_REQUIRED");
    await expect(sell(c.store.user, c, [{ item_id: c.amox, quantity: 12, prescriber: "Dr Ekane", prescription_from: " " }]))
      .rejects.toThrow("PRESCRIPTION_REQUIRED");
    await expect(sell(c.store.user, c, [{ item_id: c.amox, quantity: 12, prescriber: "x".repeat(121), prescription_from: "CMA Bonamoussadi" }]))
      .rejects.toThrow("PRESCRIPTION_REQUIRED");
    await expect(sell(c.store.user, c, [{ item_id: c.amox, quantity: 1, prescriber: "Dr Ekane", other: "x" }])).rejects.toThrow("INVALID_REQUEST");

    const sale = await sell(c.store.user, c, [
      { item_id: c.amox, quantity: 12, prescriber: "  Dr   Ekane ", prescription_from: "Hôpital Laquintinie" },
      // Not flagged: the fields are ignored.
      { item_id: c.para, quantity: 6, prescriber: "Dr Ekane", prescription_from: "Hôpital Laquintinie" },
    ]);
    expect(sale.lines).toEqual([
      expect.objectContaining({ prescription_only: true, prescriber: "Dr Ekane", prescription_from: "Hôpital Laquintinie" }),
      expect.objectContaining({ prescription_only: false, prescriber: null, prescription_from: null }),
    ]);
    // Removing the flag later does not change the sale; the line stays append-only.
    await flag(c.store.user, c, c.amox, false);
    const again = await asSuperuser<{ r: Sale }>("select private.counter_sale_json($1) as r", [sale.sale_id]);
    expect(again.rows[0]!.r.lines[0]).toMatchObject({ prescription_only: true, prescriber: "Dr Ekane" });
    await expect(asSuperuser("update counter_sale_lines set prescriber = 'Autre' where sale_id = $1", [sale.sale_id]))
      .rejects.toThrow("APPEND_ONLY");
    // Unflagged now: sold without a prescription.
    expect((await sell(c.store.user, c, [{ item_id: c.amox, quantity: 1 }])).lines[0]).toMatchObject({ prescription_only: false });

    // The audit counts the prescription lines, without the prescriber.
    const audit = await asSuperuser<{ summary: Record<string, unknown> }>(
      "select summary from audit_events where organization_id = $1 and action = 'counter_sale.create' order by seq", [c.org]);
    expect(audit.rows.map((r) => r.summary.prescription_lines)).toEqual([1, 0]);
    expect(JSON.stringify(audit.rows)).not.toContain("Ekane");
    // The table refuses a prescription-only line without its prescription.
    await expect(asSuperuser("insert into counter_sale_lines (organization_id, sale_id, line_index, item_id, quantity, unit_price_minor, " +
      "currency, invoice_item_id, prescription_only) select organization_id, sale_id, 9, item_id, 1, 0, currency, invoice_item_id, true " +
      "from counter_sale_lines where sale_id = $1 limit 1", [sale.sale_id])).rejects.toThrow();
  });
});
