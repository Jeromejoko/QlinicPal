import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// UAT batch 1, money agrees (docs/feature-specs/uat-batch1-money-agrees.md): one definition of a bill still owed for
// the queue's Pay tag, Today's "To pay" and Finance → Unpaid (UAT-12, UAT-14). Synthetic people and prices only.
interface Card { visit_id: string; bill_tag: string }
interface Unpaid { visit_id: string | null; family_name: string; due_minor: string; bill_open: boolean; status: string }
interface ToPay { count: number; due_minor: number; today_count: number; today_minor: number; older_count: number;
  older_minor: number }

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carine Caisse");
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  const consult = await call<{ id: string }>(c.owner,
    "select public.create_service($1, 'Consultation générale', null, 'consultation', 5000, $2) as r", [c.org, key()]);
  await asUser(c.owner, "select public.set_visit_type_service($1, 'consultation', $2, $3)", [c.org, consult.id, key()]);
  const patient = (family: string) => call<{ patient_id: string }>(reception.user,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 41, null, null, null, null, null, null, '[]', $4) as r",
    [c.org, c.facility, family, key()]).then((r) => r.patient_id);
  const arrive = async (family: string) => {
    const card = await call<{ walk_in_id: string }>(reception.user,
      "select public.add_walk_in_card($1, $2, $3, $4) as r", [c.org, c.facility, await patient(family), key()]);
    return call<{ id: string }>(reception.user,
      "select test_support.arrive_visit($1, $2, null, null, $3, false, 'none', null, null, null, null, null, null, $4) as r",
      [c.org, c.facility, card.walk_in_id, key()]).then((v) => v.id);
  };
  const tags = async () => {
    const b = await call<{ visits: Card[]; done: Card[] }>(reception.user, "select public.reception_board($1, $2) as r",
      [c.org, c.facility]);
    return Object.fromEntries([...b.visits, ...b.done].map((v) => [v.visit_id, v.bill_tag]));
  };
  const unpaid = () => asUser<Unpaid>(cashier.user,
    "select visit_id, family_name, due_minor, bill_open, status from public.list_unpaid_invoices($1, $2)",
    [c.org, c.facility]).then((r) => r.rows);
  const toPay = () => call<{ to_pay: ToPay }>(c.owner, "select public.today_board($1, $2) as r", [c.org, c.facility])
    .then((b) => b.to_pay);
  // A lab test ordered after arrival goes onto an open (draft) bill of the visit (UAT-41).
  const svc = await call<{ id: string }>(c.owner, "select public.create_service($1, 'Goutte épaisse', null, 'laboratory', 1500, $2) as r",
    [c.org, key()]);
  const test = await call<{ id: string }>(lab.user, "select public.create_lab_test($1, $2, $3) as r", [c.org, JSON.stringify({
    name: "Goutte épaisse", section: "parasitology", sample_type: "blood", service_id: svc.id,
    parameters: [{ key: "ge", name: "Goutte épaisse", kind: "text" }] }), key()]);
  const orderTest = (visit: string) => call<{ id: string }>(lab.user,
    "select public.create_lab_order($1, $2, 'walk_in', null, null, false, $3, $4) as r", [c.org, visit, [test.id], key()]);
  const pay = (visit: string) => call(cashier.user,
    "select public.take_visit_payment($1, $2, 'mobile_money', 'mtn', 'MM-TEST-1', $3) as r", [c.org, visit, key()]);
  return { ...c, reception, cashier, lab, patient, arrive, tags, unpaid, toPay, orderTest, pay };
}

describe("a bill still owed (UAT-12, UAT-14, UAT-41)", () => {
  it("is the same on the queue's Pay tag, in Finance → Unpaid and in Today's To pay", async () => {
    const c = await clinic("Ma-Same");
    // Alpha paid the consultation, then a lab test was ordered: the test is on an open (draft) bill.
    const alpha = await c.arrive("Alpha");
    await c.pay(alpha);
    await c.orderTest(alpha);
    // Bravo has not paid the consultation (an issued bill). Charlie paid and owes nothing.
    const bravo = await c.arrive("Bravo");
    const charlie = await c.arrive("Charlie");
    await c.pay(charlie);

    const tags = await c.tags();
    expect([tags[alpha], tags[bravo], tags[charlie]]).toEqual(["partly_paid", "unpaid", "paid"]);
    const rows = await c.unpaid();
    expect(rows.map((r) => [r.family_name, r.due_minor, r.bill_open, r.status]).sort()).toEqual([
      ["Alpha", "1500", true, "draft"], ["Bravo", "5000", false, "issued"]]);
    // Every patient owing on the board is in the list, and nobody else.
    const owing = Object.entries(tags).filter(([, t]) => t === "unpaid" || t === "partly_paid").map(([v]) => v).sort();
    expect([...new Set(rows.map((r) => r.visit_id))].sort()).toEqual(owing);
    expect(await c.toPay()).toMatchObject({ count: 2, due_minor: 6500, today_count: 2, older_count: 0 });
  });

  it("leaves out an empty bill and a paid one", async () => {
    const c = await clinic("Ma-Out");
    const paid = await c.arrive("Alpha");
    await c.pay(paid);
    // A lab walk-in with nothing billed: an empty bill.
    const empty = await call<{ id: string }>(c.reception.user,
      "select public.check_in_service($1, $2, $3, 'lab', false, $4) as r", [c.org, c.facility, await c.patient("Bravo"), key()]);

    const tags = await c.tags();
    expect([tags[paid], tags[empty.id]]).toEqual(["paid", "none"]);
    expect(await c.unpaid()).toEqual([]);
    expect(await c.toPay()).toMatchObject({ count: 0, due_minor: 0 });
  });

  it("splits Today's To pay into today and older days", async () => {
    const c = await clinic("Ma-Older");
    const old = await c.arrive("Alpha");
    await c.arrive("Bravo");
    // Alpha's visit was on an earlier day; its bill is still due.
    await asSuperuser("update visits set ticket_date = ticket_date - 3 where id = $1", [old]);

    expect(await c.toPay()).toEqual(expect.objectContaining({
      count: 2, due_minor: 10000, today_count: 1, today_minor: 5000, older_count: 1, older_minor: 5000 }));
    expect((await c.unpaid()).map((r) => r.family_name).sort()).toEqual(["Alpha", "Bravo"]);
  });

  it("stays behind the billing view and the person's sites", async () => {
    const c = await clinic("Ma-Perm");
    await c.arrive("Alpha");
    await expect(asUser(c.reception.user, "select * from public.list_unpaid_invoices($1, $2)", [c.org, c.facility]))
      .rejects.toThrow("PERMISSION_DENIED");
    const other = await clinic("Ma-Other");
    await expect(asUser(other.cashier.user, "select * from public.list_unpaid_invoices($1, $2)", [c.org, null]))
      .rejects.toThrow("PERMISSION_DENIED");
  });
});
