import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// TD-103: a test cancelled after the bill was issued is credited; what was already paid becomes a refund
// request that a second person approves. Spec: docs/feature-specs/TD-103-cancelled-test-credit.md. Synthetic data only.
interface Item { id: string; status: string; billing: string; row_version: number }
interface Order { id: string; items: Item[] }
interface Credit { id: string; invoice_item_id: string; description: string; value_minor: number; credited_minor: number;
  refund_due_minor: number; state: string }
interface Invoice { id: string; status: string; total_minor: number; subtotal_minor: number; discount_minor: number;
  credited_minor: number; paid_minor: number; refunded_minor: number; due_minor: number; row_version: number; credits: Credit[] }
interface Adjustment { id: string; kind: string; status: string; amount_minor: number; reason: string; method: string }

const register = (user: string, org: string, facility: string, family: string) =>
  asUser<{ r: { patient_id: string } }>(user,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, '+237699000001', null, null, null, null, null, '[]', $4) as r",
    [org, facility, family, key()]).then((r) => r.rows[0]!.r.patient_id);
const checkIn = (user: string, org: string, facility: string, patient: string) =>
  asUser<{ r: { id: string } }>(user,
    "select public.check_in_patient($1, $2, $3, 'lab_only', 'normal', 'doctor', null, null, $4) as r",
    [org, facility, patient, key()]).then((r) => r.rows[0]!.r);
const order = (user: string, org: string, visit: string, tests: string[]) =>
  asUser<{ r: Order }>(user, "select public.create_lab_order($1, $2, 'walk_in', null, null, false, $3, $4) as r",
    [org, visit, tests, key()]).then((r) => r.rows[0]!.r);
const cancel = (user: string, org: string, item: Item, reason = "Patient parti") =>
  asUser<{ r: Order }>(user, "select public.cancel_lab_item($1, $2, $3, $4, $5) as r", [org, item.id, item.row_version, reason, key()])
    .then((r) => r.rows[0]!.r);
const bill = (visit: string) =>
  asSuperuser<{ r: Invoice }>("select private.invoice_json(i.id) as r from invoices i where i.visit_id = $1 " +
    "and exists (select 1 from invoice_items it where it.invoice_id = i.id) order by i.created_at", [visit])
    .then((r) => r.rows[0]!.r);
const issue = (user: string, org: string, inv: Invoice) =>
  asUser(user, "select public.issue_invoice($1, $2, $3, $4)", [org, inv.id, inv.row_version, key()]);
const pay = (user: string, org: string, inv: Invoice, amount: number) =>
  asUser(user, "select public.record_payment($1, $2, $3, $4, $5)",
    [org, inv.id, inv.row_version, JSON.stringify([{ method: "cash", amount_minor: amount }]), key()]);
const discount = (user: string, org: string, inv: Invoice, amount: number) =>
  asUser(user, "select public.apply_discount($1, $2, $3, $4, 'Patient en difficulté', $5)", [org, inv.id, inv.row_version, amount, key()]);
const askRefund = (user: string, org: string, credit: string, o: { method?: string; provider?: string | null; idem?: string } = {}) =>
  asUser<{ r: Adjustment }>(user, "select public.request_credit_refund($1, $2, $3, $4, null, $5) as r",
    [org, credit, o.method ?? "cash", o.provider ?? null, o.idem ?? key()]).then((r) => r.rows[0]!.r);
const decide = (user: string, org: string, adj: string, approve: boolean) =>
  asUser<{ r: Adjustment & { invoice: Invoice } }>(user, "select public.decide_adjustment($1, $2, $3, $4, $5) as r",
    [org, adj, approve, approve ? null : "Patient revenu", key()]).then((r) => r.rows[0]!.r);
const labState = (visit: string) =>
  asSuperuser<{ r: Order }>("select private.lab_order_json(o.id) as r from lab_orders o where o.visit_id = $1", [visit])
    .then((r) => r.rows[0]!.r.items.map((i) => i.billing));

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carine Caisse");
  const cashier2 = await addStaff(c.owner, c.org, ["cashier"], "Cyril Caisse");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nadia Nurse");
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  const approver = await addStaff(c.owner, c.org, ["refund_approver"], "Rita Remboursement");
  const svc = (name: string, amount: number) =>
    asUser<{ r: { id: string } }>(c.owner, "select public.create_service($1, $2, null, 'laboratory', $3, $4) as r", [c.org, name, amount, key()])
      .then((r) => r.rows[0]!.r.id);
  const test = (name: string, service: string) =>
    asUser<{ r: { id: string } }>(lab.user, "select public.create_lab_test($1, $2, $3) as r", [c.org, JSON.stringify({
      name, section: "parasitology", sample_type: "blood", service_id: service,
      parameters: [{ key: "result", name: "Résultat", kind: "choice", choices: ["Négatif", "Positif"], abnormal: ["Positif"] }] }), key()])
      .then((r) => r.rows[0]!.r.id);
  const ge = await test("Goutte épaisse", await svc("Goutte épaisse", 2000));
  const nfs = await test("NFS", await svc("Numération formule sanguine", 5000));
  // A visit with both tests ordered: a bill of 7000 XAF.
  const visitWithTests = async (family: string) => {
    const visit = (await checkIn(reception.user, c.org, c.facility, await register(reception.user, c.org, c.facility, family))).id;
    const o = await order(lab.user, c.org, visit, [ge, nfs]);
    return { visit, o };
  };
  return { ...c, reception, cashier, cashier2, nurse, lab, approver, ge, nfs, visitWithTests };
}

describe("cancelled tests on an issued bill (TD-103)", () => {
  it("nothing paid: the line is credited at once and the bill owes less; the line itself never changes", async () => {
    const c = await clinic("Credit-Unpaid");
    const { visit, o } = await c.visitWithTests("Alpha");
    await issue(c.cashier.user, c.org, await bill(visit));
    const lines = await asSuperuser("select id, line_total_minor from invoice_items where invoice_id = $1 order by line_total_minor",
      [(await bill(visit)).id]);

    await cancel(c.lab.user, c.org, o.items[0]!);
    const b = await bill(visit);
    expect(b).toMatchObject({ status: "issued", total_minor: 5000, subtotal_minor: 7000, credited_minor: 2000, due_minor: 5000 });
    expect(b.credits).toEqual([expect.objectContaining({ description: "Goutte épaisse", value_minor: 2000, credited_minor: 2000,
      refund_due_minor: 0, state: "credited" })]);
    expect(await labState(visit)).toEqual(["credited", "to_pay"]);
    // The invoice lines are as before.
    expect((await asSuperuser("select id, line_total_minor from invoice_items where invoice_id = $1 order by line_total_minor",
      [b.id])).rows).toEqual(lines.rows);
    // Nothing to refund.
    await expect(askRefund(c.cashier.user, c.org, b.credits[0]!.id)).rejects.toThrow("NOTHING_TO_REFUND");

    // Cancelling the last test credits the rest: the bill is settled at zero.
    await cancel(c.lab.user, c.org, o.items[1]!);
    expect(await bill(visit)).toMatchObject({ status: "paid", total_minor: 0, credited_minor: 7000, due_minor: 0 });

    // The credit is append-only; the total can't be lowered by hand.
    await expect(asSuperuser("update invoice_credits set value_minor = 1 where invoice_id = $1", [b.id])).rejects.toThrow("APPEND_ONLY");
    await expect(asSuperuser("delete from invoice_credits where invoice_id = $1", [b.id])).rejects.toThrow("APPEND_ONLY");
    await expect(asSuperuser("update invoices set total_minor = 0, credited_minor = credited_minor + 1 where id = $1", [b.id]))
      .rejects.toThrow();
    // Audit, without the test's name.
    const audit = await asSuperuser<{ summary: Record<string, unknown> }>(
      "select summary from audit_events where organization_id = $1 and action = 'invoice.credit' order by seq", [c.org]);
    expect(audit.rows).toHaveLength(2);
    expect(audit.rows[0]!.summary).toMatchObject({ value_minor: 2000, credited_minor: 2000, refund_due_minor: 0, source: "lab" });
    expect(JSON.stringify(audit.rows)).not.toContain("Goutte");
  });

  it("a discount is shared: the credit is the line's part of the discounted total", async () => {
    const c = await clinic("Credit-Discount");
    const { visit, o } = await c.visitWithTests("Bravo");
    await discount(c.cashier.user, c.org, await bill(visit), 700);
    await issue(c.cashier.user, c.org, await bill(visit));
    await cancel(c.lab.user, c.org, o.items[0]!);
    // 2000 × 6300 / 7000 = 1800.
    expect(await bill(visit)).toMatchObject({ total_minor: 4500, discount_minor: 700, credited_minor: 1800, subtotal_minor: 7000 });
  });

  it("already paid: a refund request for exactly what is due, approved by a second person, once", async () => {
    const c = await clinic("Credit-Paid");
    const { visit, o } = await c.visitWithTests("Charlie");
    await issue(c.cashier.user, c.org, await bill(visit));
    await pay(c.cashier.user, c.org, await bill(visit), 7000);
    await cancel(c.lab.user, c.org, o.items[1]!);
    let b = await bill(visit);
    expect(b).toMatchObject({ status: "paid", total_minor: 7000, credited_minor: 0, paid_minor: 7000 });
    const credit = b.credits[0]!;
    expect(credit).toMatchObject({ value_minor: 5000, credited_minor: 0, refund_due_minor: 5000, state: "refund_due" });
    expect(await labState(visit)).toEqual(["paid", "refund_due"]);

    // Who may ask; payment details are checked.
    for (const who of [c.nurse.user, c.lab.user, c.reception.user]) {
      await expect(askRefund(who, c.org, credit.id)).rejects.toThrow("PERMISSION_DENIED");
    }
    await expect(askRefund(c.cashier.user, c.org, credit.id, { method: "bitcoin" })).rejects.toThrow("INVALID_PAYMENT");
    await expect(askRefund(c.cashier.user, c.org, credit.id, { method: "mobile_money" })).rejects.toThrow("PROVIDER_REQUIRED");
    const other = await createClinic("Credit-Paid-Other");
    await expect(askRefund(c.cashier.user, other.org, credit.id)).rejects.toThrow();

    // Retry-safe; then one pending request at a time.
    const idem = key();
    const req = await askRefund(c.cashier.user, c.org, credit.id, { idem });
    expect(await askRefund(c.cashier.user, c.org, credit.id, { idem })).toMatchObject({ id: req.id });
    expect(req).toMatchObject({ kind: "refund", status: "pending", amount_minor: 5000, method: "cash",
      reason: "Cancelled test: Numération formule sanguine" });
    expect((await bill(visit)).credits[0]!.state).toBe("refund_asked");
    await expect(askRefund(c.cashier2.user, c.org, credit.id)).rejects.toThrow("ADJUSTMENT_PENDING");

    // The person who asked never approves; a rejected request can be asked again.
    await expect(decide(c.cashier.user, c.org, req.id, true)).rejects.toThrow();
    expect((await decide(c.approver.user, c.org, req.id, false)).status).toBe("rejected");
    expect((await bill(visit)).credits[0]!.state).toBe("refund_due");
    const again = await askRefund(c.cashier.user, c.org, credit.id);
    const done = await decide(c.approver.user, c.org, again.id, true);
    expect(done.invoice).toMatchObject({ refunded_minor: 5000, paid_minor: 7000 });
    b = await bill(visit);
    expect(b.credits[0]!.state).toBe("refunded");
    expect(await labState(visit)).toEqual(["paid", "refunded"]);
    await expect(askRefund(c.cashier.user, c.org, credit.id)).rejects.toThrow("ALREADY_REFUNDED");
  });

  it("partly paid: the unpaid part is credited, the rest is a refund due", async () => {
    const c = await clinic("Credit-Part");
    const { visit, o } = await c.visitWithTests("Delta");
    await issue(c.cashier.user, c.org, await bill(visit));
    await pay(c.cashier.user, c.org, await bill(visit), 3000);
    await cancel(c.lab.user, c.org, o.items[1]!);
    const b = await bill(visit);
    // Owed was 4000: 4000 credited, 1000 to give back; the bill is now settled.
    expect(b).toMatchObject({ status: "paid", total_minor: 3000, credited_minor: 4000, paid_minor: 3000, due_minor: 0 });
    expect(b.credits[0]).toMatchObject({ value_minor: 5000, credited_minor: 4000, refund_due_minor: 1000, state: "refund_due" });
    expect(await askRefund(c.cashier.user, c.org, b.credits[0]!.id)).toMatchObject({ amount_minor: 1000 });
  });

  it("a draft bill still loses the line; a cancelled bill is left alone; another site's cashier can't ask", async () => {
    const c = await clinic("Credit-Draft");
    const { visit, o } = await c.visitWithTests("Echo");
    await cancel(c.lab.user, c.org, o.items[0]!);
    expect(await bill(visit)).toMatchObject({ status: "draft", total_minor: 5000, credited_minor: 0, credits: [] });

    const second = await c.visitWithTests("Foxtrot");
    await issue(c.cashier.user, c.org, await bill(second.visit));
    await asUser(c.cashier.user, "select public.request_adjustment($1, $2, $3, 'void', null, 'Facture en double', null, null, null, null, $4)",
      [c.org, (await bill(second.visit)).id, (await bill(second.visit)).row_version, key()]);
    const pendingVoid = await asSuperuser<{ id: string }>("select id from billing_adjustments where invoice_id = $1",
      [(await bill(second.visit)).id]);
    await decide(c.owner, c.org, pendingVoid.rows[0]!.id, true);
    await cancel(c.lab.user, c.org, second.o.items[0]!);
    expect(await bill(second.visit)).toMatchObject({ status: "void", credits: [] });

    // A cashier of another site.
    const third = await c.visitWithTests("Golf");
    await issue(c.cashier.user, c.org, await bill(third.visit));
    await pay(c.cashier.user, c.org, await bill(third.visit), 7000);
    await cancel(c.lab.user, c.org, third.o.items[0]!);
    const site2 = (await asSuperuser<{ id: string }>(
      "insert into facilities (organization_id, name, code) values ($1, 'Annexe', 'ANX') returning id", [c.org])).rows[0]!.id;
    const remote = await addStaff(c.owner, c.org, ["cashier"], "Rémi Remote");
    await asSuperuser("update memberships set all_facilities = false where id = $1", [remote.membership]);
    await asSuperuser("insert into membership_facilities (organization_id, membership_id, facility_id) values ($1, $2, $3)",
      [c.org, remote.membership, site2]);
    await expect(askRefund(remote.user, c.org, (await bill(third.visit)).credits[0]!.id)).rejects.toThrow("PERMISSION_DENIED");
  });
});
