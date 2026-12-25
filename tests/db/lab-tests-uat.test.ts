import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// UAT batch 3 (docs/feature-specs/uat-batch3-lab-tests.md): a test needs a price (0 = free) before the lab orders it.
// Synthetic data only.
interface Test { id: string; amount_minor: number | null; orderable?: boolean; recent_orders?: number }
interface Item { id: string; price_minor: number | null; invoice_item_id?: string | null }

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const def = (name: string) => JSON.stringify({ name, section: "other", sample_type: "urine", parameters: [{ key: "x", name: "X", kind: "text" }] });

async function setup() {
  const c = await createClinic("LabPrice");
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Rita Accueil");
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  const labPrices = await addStaff(c.owner, c.org, ["lab_technician", "lab_prices"], "Lea Prix");
  const test = (name: string) => call<Test>(lab.user, "select public.create_lab_test($1, $2, $3) as r", [c.org, def(name), key()]);
  const price = (user: string, id: string, amount: number) =>
    call<Test>(user, "select public.set_lab_test_price($1, $2, $3, $4) as r", [c.org, id, amount, key()]);
  const tests = { none: await test("Sans prix"), free: await test("Gratuit"), paid: await test("Payant") };
  await price(labPrices.user, tests.free.id, 0);
  await price(labPrices.user, tests.paid.id, 4000);
  let n = 0;
  const visit = async (priority = "normal") => {
    n += 1;
    const patient = await call<{ patient_id: string }>(reception.user,
      "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $4) as r",
      [c.org, c.facility, `Patient${n}`, key()]).then((r) => r.patient_id);
    return call<{ id: string }>(reception.user,
      "select public.check_in_patient($1, $2, $3, 'lab_only', $4, 'doctor', null, null, $5) as r",
      [c.org, c.facility, patient, priority, key()]).then((v) => v.id);
  };
  const order = (visitId: string, ids: string[], urgent = false) =>
    call<{ id: string; items: Item[] }>(lab.user, "select public.create_lab_order($1, $2, 'walk_in', null, null, $3, $4, $5) as r",
      [c.org, visitId, urgent, ids, key()]);
  return { ...c, reception, lab, labPrices, tests, price, visit, order };
}

describe("lab test prices (UAT-50)", () => {
  it("refuses a test with no price, unless the request or the visit is urgent", async () => {
    const c = await setup();
    await expect(c.order(await c.visit(), [c.tests.paid.id, c.tests.none.id])).rejects.toThrow("TEST_NO_PRICE");
    expect((await c.order(await c.visit(), [c.tests.none.id], true)).items).toHaveLength(1);
    expect((await c.order(await c.visit("urgent"), [c.tests.none.id])).items).toHaveLength(1);
  });

  it("a free test (price 0) is ordered with no bill line; a priced one adds its line", async () => {
    const c = await setup();
    const v = await c.visit();
    await c.order(v, [c.tests.free.id, c.tests.paid.id]);
    const items = await asSuperuser<Item>("select price_minor, invoice_item_id from lab_order_items it join lab_orders o on o.id = it.order_id where o.visit_id = $1 order by price_minor", [v]);
    expect(items.rows.map((i) => [Number(i.price_minor), i.invoice_item_id !== null])).toEqual([[0, false], [4000, true]]);
    const bill = await asSuperuser<{ total_minor: string }>("select total_minor from invoices where visit_id = $1", [v]);
    expect(Number(bill.rows[0]!.total_minor)).toBe(4000);
  });

  it("a walk-in with a test that has no price is refused before the patient is registered", async () => {
    const c = await setup();
    const patients = async () => Number((await asSuperuser<{ n: string }>("select count(*) as n from patients where organization_id = $1", [c.org])).rows[0]!.n);
    const before = await patients();
    await expect(call(c.lab.user,
      "select public.create_walk_in_lab_request($1, $2, null, $3, $4, null, false, true, $5) as r",
      [c.org, c.facility, JSON.stringify({ family_name: "Echo", given_names: "Synthia", sex: "female", estimated_age_years: 25 }), [c.tests.none.id], key()]))
      .rejects.toThrow("TEST_NO_PRICE");
    expect(await patients()).toBe(before);
  });

  it("only Lab prices (or price rights) set a price; the technician alone cannot", async () => {
    const c = await setup();
    await expect(c.price(c.lab.user, c.tests.none.id, 1000)).rejects.toThrow("PERMISSION_DENIED");
    expect(Number((await c.price(c.owner, c.tests.none.id, 1000)).amount_minor)).toBe(1000);
  });

  it("the test list says which tests can be ordered and how often each was ordered (UAT-51)", async () => {
    const c = await setup();
    await c.order(await c.visit(), [c.tests.paid.id]);
    await c.order(await c.visit(), [c.tests.paid.id, c.tests.free.id]);
    const list = await call<(Test & { name: string })[]>(c.reception.user, "select public.list_lab_tests($1) as r", [c.org]);
    const by = Object.fromEntries(list.map((t) => [t.name, [t.orderable, Number(t.recent_orders)]]));
    expect(by).toEqual({ "Sans prix": [false, 0], Gratuit: [true, 1], Payant: [true, 2] });
  });
});

describe("lab services with no test (UAT-48)", () => {
  it("lists a priced lab service no test uses, until a test is linked to it; members only", async () => {
    const c = await setup();
    const service = await call<{ id: string }>(c.owner, "select public.create_service($1, $2, null, 'laboratory', $3, $4) as r",
      [c.org, "Numération formule sanguine", 4000, key()]);
    await call(c.owner, "select public.create_service($1, $2, null, 'laboratory', null, $3) as r", [c.org, "Sans tarif", key()]).catch(() => null);
    const list = () => call<{ id: string; name: string; amount_minor: number }[]>(c.lab.user,
      "select public.list_lab_services_without_test($1) as r", [c.org]);
    expect((await list()).map((s) => [s.name, Number(s.amount_minor)])).toEqual([["Numération formule sanguine", 4000]]);
    const nfs = await call<Test & { row_version: number }>(c.lab.user, "select public.create_lab_test($1, $2, $3) as r",
      [c.org, JSON.stringify({ ...JSON.parse(def("NFS")), service_id: service.id }), key()]);
    expect(nfs.orderable ?? true).toBe(true);
    expect(await list()).toEqual([]);
    const other = await createClinic("Other");
    await expect(call(other.owner, "select public.list_lab_services_without_test($1) as r", [c.org])).rejects.toThrow("PERMISSION_DENIED");
  });
});
