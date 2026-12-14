import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Backlog 14 Dec 2026, task 10: the Pharmacist role. Synthetic medicines and buyers only.
const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);

describe("the Pharmacist role (backlog task 10)", () => {
  it("holds exactly the pharmacy keys: give out, sell, add and price medicines, receive them", async () => {
    const roles = await asSuperuser<{ key: string; name_fr: string; keys: string[] }>(
      `select r.key, r.name_fr, array_agg(rp.permission_key order by rp.permission_key) as keys
       from roles r join role_permissions rp on rp.role_id = r.id
       where r.organization_id is null and r.key = 'pharmacist' group by r.key, r.name_fr`);
    expect(roles.rows).toEqual([{ key: "pharmacist", name_fr: "Pharmacien",
      keys: ["medicine.price.manage", "pharmacy.dispense", "stock.items.medicine", "stock.movement.post"] }]);
  });

  it("adds a medicine, receives it and sells it at the counter; the cashier takes the money", async () => {
    const c = await createClinic("Pharmacist");
    const pharmacist = await addStaff(c.owner, c.org, ["pharmacist"], "Paul Pharmacien");
    const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carine Caisse");
    const setup = await call<{ categories: { id: string; name: string }[]; can_manage: boolean }>(pharmacist.user,
      "select public.list_stock_setup($1) as r", [c.org]);
    const medicines = setup.categories.find((x) => x.name === "Médicaments")!.id;
    const item = await call<{ id: string }>(pharmacist.user,
      "select public.save_inventory_item($1, null, null, $2, 'Paracétamol 500 mg comprimé', null, 'comprimé', true, 0, false, $3) as r",
      [c.org, medicines, key()]);
    // Store locations are set up by the owner or the store (backlog task 13), not the pharmacist.
    await expect(call(pharmacist.user, "select public.save_stock_location($1, $2, null, null, 'Pharmacie', 'pharmacy', null, false, $3) as r",
      [c.org, c.facility, key()])).rejects.toThrow("PERMISSION_DENIED");
    const pharmacy = await call<{ id: string }>(c.owner,
      "select public.save_stock_location($1, $2, null, null, 'Pharmacie', 'pharmacy', null, false, $3) as r", [c.org, c.facility, key()]);
    await call(pharmacist.user, "select public.receive_stock($1, $2, $3, 20, 'PAR-1', '2031-01-31'::date, null, null, null, null, $4) as r",
      [c.org, pharmacy.id, item.id, key()]);
    await call(pharmacist.user, "select public.set_medicine_price($1, $2, 50, $3) as r", [c.org, item.id, key()]);

    const sale = await call<{ invoice_id: string; total_minor: number }>(pharmacist.user,
      "select public.create_counter_sale($1, $2, $3, null, null, $4) as r",
      [c.org, pharmacy.id, JSON.stringify([{ item_id: item.id, quantity: 4 }]), key()]);
    expect(sale.total_minor).toBe(200);

    // Separation of duties (owner, 14 Dec 2026): the pharmacist neither reads the bill nor takes the money.
    await expect(call(pharmacist.user, "select public.get_counter_bill($1, $2) as r", [c.org, sale.invoice_id]))
      .rejects.toThrow("PERMISSION_DENIED");
    const bill = await call<{ invoice: { row_version: number } }>(cashier.user, "select public.get_counter_bill($1, $2) as r",
      [c.org, sale.invoice_id]);
    await expect(call(pharmacist.user, "select public.record_payment($1, $2, $3, $4, $5) as r",
      [c.org, sale.invoice_id, bill.invoice.row_version, JSON.stringify([{ method: "cash", amount_minor: 200 }]), key()]))
      .rejects.toThrow("PERMISSION_DENIED");
  });

  it("sees no clinical notes, lab results, bills, finance or reports", async () => {
    const c = await createClinic("Pharmacist-No");
    const pharmacist = await addStaff(c.owner, c.org, ["pharmacist"], "Paul Pharmacien");
    for (const permission of ["patient.read", "clinical.read", "lab.result.read", "invoice.read", "payment.record",
      "finance.reports.read", "reports.operational.read", "price.manage", "service.catalog.manage", "expense.create"]) {
      const has = await asUser<{ ok: boolean }>(pharmacist.user, "select app.has_permission($1, $2) as ok", [c.org, permission]);
      expect([permission, has.rows[0]!.ok]).toEqual([permission, false]);
    }
  });
});
