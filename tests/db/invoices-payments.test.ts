import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Synthetic people only.
interface Invoice { id: string; invoice_number: string | null; status: string; total_minor: number; paid_minor: number;
  due_minor: number; row_version: number; items: { id: string; description: string; unit_price_minor: number; quantity: number }[] }
interface Part { method: string; amount_minor: number; provider?: string; reference?: string }

const register = (user: string, org: string, facility: string, family: string) =>
  asUser<{ r: { patient_id: string } }>(user,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $4) as r",
    [org, facility, family, key()]).then((r) => r.rows[0]!.r.patient_id);
const checkIn = (user: string, org: string, facility: string, patient: string, priority = "normal", waitingFor = "doctor") =>
  asUser<{ r: { id: string; row_version: number } }>(user,
    "select public.check_in_patient($1, $2, $3, 'consultation', $4, $5, null, null, $6) as r",
    [org, facility, patient, priority, waitingFor, key()]).then((r) => r.rows[0]!.r);
const service = (user: string, org: string, name: string, amount: number, category = "consultation") =>
  asUser<{ r: { id: string; row_version: number } }>(user, "select public.create_service($1, $2, null, $3, $4, $5) as r",
    [org, name, category, amount, key()]).then((r) => r.rows[0]!.r);
const start = (user: string, org: string, visit: string, idem = key()) =>
  asUser<{ r: Invoice }>(user, "select public.start_invoice($1, $2, $3) as r", [org, visit, idem]).then((r) => r.rows[0]!.r);
const addItem = (user: string, org: string, inv: Invoice, svc: string, qty = 1, idem = key()) =>
  asUser<{ r: Invoice }>(user, "select public.add_invoice_item($1, $2, $3, $4, $5, $6) as r",
    [org, inv.id, inv.row_version, svc, qty, idem]).then((r) => r.rows[0]!.r);
const removeItem = (user: string, org: string, inv: Invoice, item: string) =>
  asUser<{ r: Invoice }>(user, "select public.remove_invoice_item($1, $2, $3, $4, $5) as r",
    [org, inv.id, inv.row_version, item, key()]).then((r) => r.rows[0]!.r);
const issue = (user: string, org: string, inv: Invoice, idem = key()) =>
  asUser<{ r: Invoice }>(user, "select public.issue_invoice($1, $2, $3, $4) as r", [org, inv.id, inv.row_version, idem])
    .then((r) => r.rows[0]!.r);
const pay = (user: string, org: string, inv: Invoice, parts: Part[], idem = key()) =>
  asUser<{ r: { receipt_id: string; receipt_number: string; invoice: Invoice } }>(user,
    "select public.record_payment($1, $2, $3, $4, $5) as r", [org, inv.id, inv.row_version, JSON.stringify(parts), idem])
    .then((r) => r.rows[0]!.r);
const billing = (user: string, org: string, visit: string) =>
  asUser<{ r: { billing_state: string; payment_required: boolean; invoices: Invoice[]; receipts: { id: string }[] } }>(user,
    "select public.get_visit_billing($1, $2) as r", [org, visit]).then((r) => r.rows[0]!.r);
const desk = (user: string, org: string, facility: string) =>
  asUser<{ ticket_number: number; billing_state: string; due_minor: string; family_name: string }>(user,
    "select * from public.list_billing_visits($1, $2)", [org, facility]).then((r) => r.rows);
const move = (user: string, org: string, visit: string, action: string) =>
  asSuperuser<{ row_version: number }>("select row_version from visits where id = $1", [visit]).then((v) =>
    asUser(user, "select public.move_visit($1, $2, $3, $4, null, $5)", [org, visit, v.rows[0]!.row_version, action, key()]));

async function clinic(label: string) {
  const c = await createClinic(label);
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carl Cashier");
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nadia Nurse");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Dr Daniel");
  const consult = await service(c.owner, c.org, "Consultation générale", 5000);
  const dressing = await service(c.owner, c.org, "Pansement", 1500, "nursing");
  const patient = await register(reception.user, c.org, c.facility, "Alpha");
  const visit = await checkIn(reception.user, c.org, c.facility, patient);
  return { ...c, cashier, reception, nurse, doctor, consult: consult.id, dressing: dressing.id, patient, visit: visit.id };
}

describe("invoices (04.03 / 04.04)", () => {
  it("a cashier builds a draft from the catalogue, issues it with the site's yearly number; lines keep their price", async () => {
    const c = await clinic("Inv-Build");
    let inv = await start(c.cashier.user, c.org, c.visit);
    expect(inv).toMatchObject({ status: "draft", invoice_number: null, total_minor: 0 });
    // Starting again gives the same draft.
    expect((await start(c.cashier.user, c.org, c.visit)).id).toBe(inv.id);
    inv = await addItem(c.cashier.user, c.org, inv, c.consult);
    inv = await addItem(c.cashier.user, c.org, inv, c.dressing, 2);
    expect(inv).toMatchObject({ total_minor: 8000 });
    inv = await removeItem(c.cashier.user, c.org, inv, inv.items[1]!.id);
    inv = await addItem(c.cashier.user, c.org, inv, c.dressing, 1);
    expect(inv.total_minor).toBe(6500);

    // A price change after the line was added does not change it.
    const svc = (await asSuperuser<{ row_version: number }>("select row_version from services where id = $1", [c.consult])).rows[0]!;
    await asUser(c.owner, "select public.set_service_price($1, $2, $3, 9000, $4)", [c.org, c.consult, svc.row_version, key()]);
    const issued = await issue(c.cashier.user, c.org, inv);
    const year = new Date().getFullYear();
    expect(issued).toMatchObject({ status: "issued", total_minor: 6500, due_minor: 6500 });
    expect(issued.invoice_number).toMatch(new RegExp(`^[A-Z0-9]+-INV-${year}-000001$`));
    expect(issued.items.map((i) => [i.description, i.unit_price_minor, i.quantity])).toEqual([["Consultation générale", 5000, 1], ["Pansement", 1500, 1]]);

    // The next invoice gets the next number; a second draft can be opened for the same visit.
    let second = await start(c.cashier.user, c.org, c.visit);
    second = await addItem(c.cashier.user, c.org, second, c.consult);
    expect((await issue(c.cashier.user, c.org, second)).invoice_number).toMatch(/-000002$/);
    expect((await billing(c.cashier.user, c.org, c.visit)).invoices).toHaveLength(2);
  });

  it("an issued invoice cannot change, and an empty one cannot be issued", async () => {
    const c = await clinic("Inv-Locked");
    let inv = await start(c.cashier.user, c.org, c.visit);
    await expect(issue(c.cashier.user, c.org, inv)).rejects.toThrow("INVOICE_EMPTY");
    inv = await addItem(c.cashier.user, c.org, inv, c.consult);
    const issued = await issue(c.cashier.user, c.org, inv);
    await expect(addItem(c.cashier.user, c.org, issued, c.dressing)).rejects.toThrow("INVOICE_NOT_DRAFT");
    await expect(removeItem(c.cashier.user, c.org, issued, issued.items[0]!.id)).rejects.toThrow("INVOICE_NOT_DRAFT");
    // Even the database owner cannot rewrite it.
    await expect(asSuperuser("update invoices set total_minor = 1 where id = $1", [issued.id])).rejects.toThrow("INVOICE_NOT_DRAFT");
    await expect(asSuperuser("delete from invoice_items where invoice_id = $1", [issued.id])).rejects.toThrow("INVOICE_NOT_DRAFT");
    await expect(asSuperuser("delete from invoices where id = $1", [issued.id])).rejects.toThrow("INVOICE_NOT_DRAFT");
  });

  it("checks quantities, archived services, stale versions and cancelled visits", async () => {
    const c = await clinic("Inv-Checks");
    const inv = await start(c.cashier.user, c.org, c.visit);
    await expect(addItem(c.cashier.user, c.org, inv, c.consult, 0)).rejects.toThrow("INVALID_QUANTITY");
    await expect(addItem(c.cashier.user, c.org, inv, c.consult, 101)).rejects.toThrow("INVALID_QUANTITY");
    const svc = (await asSuperuser<{ row_version: number }>("select row_version from services where id = $1", [c.dressing])).rows[0]!;
    await asUser(c.owner, "select public.update_service($1, $2, $3, 'Pansement', null, 'nursing', true, $4)",
      [c.org, c.dressing, svc.row_version, key()]);
    await expect(addItem(c.cashier.user, c.org, inv, c.dressing)).rejects.toThrow("SERVICE_ARCHIVED");
    await addItem(c.cashier.user, c.org, inv, c.consult);
    await expect(addItem(c.cashier.user, c.org, inv, c.consult)).rejects.toThrow("CONFLICT");

    const other = await register(c.reception.user, c.org, c.facility, "Bravo");
    const v2 = await checkIn(c.reception.user, c.org, c.facility, other);
    await asUser(c.reception.user, "select public.move_visit($1, $2, $3, 'cancel', 'checked_in_by_mistake', $4)",
      [c.org, v2.id, v2.row_version, key()]);
    await expect(start(c.cashier.user, c.org, v2.id)).rejects.toThrow("VISIT_CANCELLED");
  });

  it("cashiers and owners bill (ADR 0006); reception, nurses and doctors cannot open invoices; other clinics see nothing", async () => {
    const c = await clinic("Inv-Perm");
    for (const who of [c.reception.user, c.nurse.user, c.doctor.user]) {
      await expect(start(who, c.org, c.visit)).rejects.toThrow("PERMISSION_DENIED");
    }
    let inv = await start(c.cashier.user, c.org, c.visit);
    inv = await addItem(c.cashier.user, c.org, inv, c.consult);
    await expect(billing(c.owner, c.org, c.visit)).resolves.toMatchObject({ billing_state: "draft" });
    for (const who of [c.reception.user, c.nurse.user, c.doctor.user]) {
      await expect(billing(who, c.org, c.visit)).rejects.toThrow("PERMISSION_DENIED");
      await expect(desk(who, c.org, c.facility)).rejects.toThrow("PERMISSION_DENIED");
    }
    const b = await clinic("Inv-Perm-B");
    await expect(billing(b.cashier.user, b.org, c.visit)).rejects.toThrow("NOT_FOUND");
    await expect(billing(b.cashier.user, c.org, c.visit)).rejects.toThrow("PERMISSION_DENIED");
    await expect(addItem(b.cashier.user, b.org, inv, b.consult)).rejects.toThrow("NOT_FOUND");
    // A service of another clinic cannot be put on this invoice.
    await expect(addItem(c.cashier.user, c.org, inv, b.consult)).rejects.toThrow("NOT_FOUND");
    // No direct table access.
    await expect(asUser(c.cashier.user, "select * from public.invoices")).rejects.toThrow("permission denied");
    await expect(asUser(c.cashier.user, "select * from public.payments")).rejects.toThrow("permission denied");
  });

  it("a cashier limited to another site cannot bill this site's visits", async () => {
    const c = await clinic("Inv-Site");
    const site2 = (await asSuperuser<{ id: string }>(
      "insert into facilities (organization_id, name, code) values ($1, 'Annexe', 'ANX') returning id", [c.org])).rows[0]!.id;
    const other = await addStaff(c.owner, c.org, ["cashier"], "Other Cashier");
    await asSuperuser("update memberships set all_facilities = false where id = $1", [other.membership]);
    await asSuperuser("insert into membership_facilities (organization_id, membership_id, facility_id) values ($1, $2, $3)",
      [c.org, other.membership, site2]);
    await expect(start(other.user, c.org, c.visit)).rejects.toThrow("PERMISSION_DENIED");
    await expect(desk(other.user, c.org, c.facility)).rejects.toThrow("PERMISSION_DENIED");
  });
});

describe("payments and receipts (04.05-04.08, 04.12)", () => {
  async function issued(label: string) {
    const c = await clinic(label);
    let inv = await start(c.cashier.user, c.org, c.visit);
    inv = await addItem(c.cashier.user, c.org, inv, c.consult);
    return { ...c, inv: await issue(c.cashier.user, c.org, inv) };
  }

  it("a split payment (cash and MTN MoMo) settles the invoice with one numbered receipt", async () => {
    const c = await issued("Pay-Split");
    const r = await pay(c.cashier.user, c.org, c.inv,
      [{ method: "cash", amount_minor: 3000 }, { method: "mobile_money", provider: "mtn", reference: "MP2612060001", amount_minor: 2000 }]);
    expect(r.receipt_number).toMatch(new RegExp(`-REC-${new Date().getFullYear()}-000001$`));
    expect(r.invoice).toMatchObject({ status: "paid", paid_minor: 5000, due_minor: 0 });
    const receipt = (await asUser<{ r: Record<string, unknown> }>(c.cashier.user, "select public.get_receipt($1, $2) as r",
      [c.org, r.receipt_id])).rows[0]!.r;
    expect(receipt).toMatchObject({ total_minor: 5000, received_by: "Carl Cashier",
      patient: { family_name: "Alpha" },
      parts: [{ method: "cash", amount_minor: 3000 }, { method: "mobile_money", provider: "mtn", reference: "MP2612060001", amount_minor: 2000 }] });
    expect((receipt.invoices as Invoice[])[0]).toMatchObject({ invoice_number: c.inv.invoice_number, paid_now_minor: 5000 });
    expect((await desk(c.cashier.user, c.org, c.facility))[0]).toMatchObject({ billing_state: "paid", due_minor: "0" });
    const audit = await asSuperuser<{ summary: Record<string, unknown> }>(
      "select summary from audit_events where entity_id = $1 and action = 'payment.record'", [r.receipt_id]);
    expect(audit.rows[0]!.summary).toMatchObject({ total_minor: 5000, methods: ["cash", "mobile_money"] });
  });

  it("a partial payment leaves a balance; the rest is paid later on a second receipt", async () => {
    const c = await issued("Pay-Partial");
    const first = await pay(c.cashier.user, c.org, c.inv, [{ method: "cash", amount_minor: 2000 }]);
    expect(first.invoice).toMatchObject({ status: "partially_paid", due_minor: 3000 });
    expect((await desk(c.cashier.user, c.org, c.facility))[0]).toMatchObject({ billing_state: "partly_paid", due_minor: "3000" });
    await expect(pay(c.cashier.user, c.org, first.invoice, [{ method: "card", amount_minor: 3001 }])).rejects.toThrow("AMOUNT_TOO_HIGH");
    const second = await pay(c.cashier.user, c.org, first.invoice, [{ method: "card", amount_minor: 3000 }]);
    expect(second.invoice.status).toBe("paid");
    expect(second.receipt_number).toMatch(/-000002$/);
    expect((await billing(c.owner, c.org, c.visit)).receipts).toHaveLength(2);
    await expect(pay(c.cashier.user, c.org, second.invoice, [{ method: "cash", amount_minor: 1 }])).rejects.toThrow("INVOICE_NOT_PAYABLE");
  });

  it("refuses bad parts: no amount, unknown method, mobile money without provider or reference, transfer without reference", async () => {
    const c = await issued("Pay-Bad");
    const bad = (parts: unknown[]) => pay(c.cashier.user, c.org, c.inv, parts as Part[]);
    await expect(bad([])).rejects.toThrow("INVALID_PAYMENT");
    await expect(bad([{ method: "cheque", amount_minor: 100 }])).rejects.toThrow("INVALID_PAYMENT");
    await expect(bad([{ method: "cash", amount_minor: 0 }])).rejects.toThrow("INVALID_AMOUNT");
    await expect(bad([{ method: "cash", amount_minor: 10.5 }])).rejects.toThrow("INVALID_AMOUNT");
    await expect(bad([{ method: "mobile_money", amount_minor: 100, reference: "MP1234" }])).rejects.toThrow("PROVIDER_REQUIRED");
    await expect(bad([{ method: "mobile_money", provider: "orange", amount_minor: 100 }])).rejects.toThrow("REFERENCE_REQUIRED");
    await expect(bad([{ method: "bank_transfer", amount_minor: 100 }])).rejects.toThrow("REFERENCE_REQUIRED");
    await expect(bad(Array(5).fill({ method: "cash", amount_minor: 1 }))).rejects.toThrow("INVALID_PAYMENT");
    // Nothing was written.
    const { rows } = await asSuperuser("select 1 from receipts where organization_id = $1", [c.org]);
    expect(rows).toEqual([]);
  });

  it("a double tap records once; a second cashier with the old version is refused", async () => {
    const c = await issued("Pay-Twice");
    const idem = key();
    const first = await pay(c.cashier.user, c.org, c.inv, [{ method: "cash", amount_minor: 5000 }], idem);
    await expect(pay(c.cashier.user, c.org, c.inv, [{ method: "cash", amount_minor: 5000 }], idem)).resolves.toEqual(first);
    await expect(pay(c.cashier.user, c.org, c.inv, [{ method: "cash", amount_minor: 5000 }])).rejects.toThrow("CONFLICT");
    const { rows } = await asSuperuser("select 1 from receipts where organization_id = $1", [c.org]);
    expect(rows).toHaveLength(1);
  });

  it("payments and receipts cannot be changed or deleted; only cashiers (and owners) take payments", async () => {
    const c = await issued("Pay-Immutable");
    await expect(pay(c.reception.user, c.org, c.inv, [{ method: "cash", amount_minor: 100 }])).rejects.toThrow("PERMISSION_DENIED");
    const r = await pay(c.cashier.user, c.org, c.inv, [{ method: "cash", amount_minor: 100 }]);
    await expect(asSuperuser("update payments set amount_minor = 1 where receipt_id = $1", [r.receipt_id])).rejects.toThrow("APPEND_ONLY");
    await expect(asSuperuser("delete from receipts where id = $1", [r.receipt_id])).rejects.toThrow("APPEND_ONLY");
    await expect(asSuperuser("update payment_allocations set amount_minor = 1 where invoice_id = $1", [c.inv.id])).rejects.toThrow("APPEND_ONLY");
    // The paid amount of an invoice can only go up.
    await expect(asSuperuser("update invoices set paid_minor = 0 where id = $1", [c.inv.id])).rejects.toThrow("INVOICE_NOT_DRAFT");
    const chain = await asSuperuser<{ ok: boolean }>("select private.verify_audit_chain($1) as ok", [c.org]);
    expect(chain.rows[0]!.ok).toBe(true);
  });

  it("an invoice of 0 is paid as soon as it is issued", async () => {
    const c = await clinic("Pay-Free");
    const free = await service(c.owner, c.org, "Contrôle gratuit", 0);
    let inv = await start(c.cashier.user, c.org, c.visit);
    inv = await addItem(c.cashier.user, c.org, inv, free.id);
    expect((await issue(c.cashier.user, c.org, inv)).status).toBe("paid");
  });
});

describe("D12: paying before the doctor", () => {
  it("a doctor cannot call a normal patient with money due; can once paid; reception sees the tag", async () => {
    const c = await clinic("D12-Before");
    const queue = () => asUser<{ pay_tag: string | null; due_minor: string; payment_required: boolean }>(c.reception.user,
      "select pay_tag, due_minor, payment_required from public.list_queue($1, $2)", [c.org, c.facility]).then((r) => r.rows);
    // Queue flow: the bill opened at arrival is empty (no fee chosen for the type): nothing to pay, nobody held.
    expect(await queue()).toEqual([{ pay_tag: null, due_minor: "0", payment_required: false }]);
    let inv = await start(c.cashier.user, c.org, c.visit);
    inv = await addItem(c.cashier.user, c.org, inv, c.consult);
    // A draft with a line is money due at the desk.
    expect(await queue()).toEqual([{ pay_tag: "to_pay", due_minor: "5000", payment_required: true }]);
    await expect(move(c.doctor.user, c.org, c.visit, "call")).rejects.toThrow("PAYMENT_REQUIRED");
    inv = await issue(c.cashier.user, c.org, inv);
    await expect(move(c.doctor.user, c.org, c.visit, "call")).rejects.toThrow("PAYMENT_REQUIRED");
    await pay(c.cashier.user, c.org, inv, [{ method: "cash", amount_minor: 5000 }]);
    expect(await queue()).toEqual([{ pay_tag: "paid", due_minor: "0", payment_required: false }]);
    await expect(move(c.doctor.user, c.org, c.visit, "call")).resolves.toBeTruthy();
  });

  it("urgent patients are never held, and triage is never held", async () => {
    const c = await clinic("D12-Urgent");
    const p2 = await register(c.reception.user, c.org, c.facility, "Bravo");
    const urgent = await checkIn(c.reception.user, c.org, c.facility, p2, "urgent");
    await expect(move(c.doctor.user, c.org, urgent.id, "call")).resolves.toBeTruthy();
    const p3 = await register(c.reception.user, c.org, c.facility, "Charlie");
    const triage = await checkIn(c.reception.user, c.org, c.facility, p3, "normal", "triage");
    await expect(move(c.nurse.user, c.org, triage.id, "call")).resolves.toBeTruthy();
  });

  it("with 'after the visit', or while the clinic does not bill through QlinicPal, nobody is held", async () => {
    const c = await clinic("D12-After");
    const version = async () => (await asSuperuser<{ v: number }>("select row_version as v from organizations where id = $1", [c.org])).rows[0]!.v;
    await expect(asUser(c.cashier.user, "select public.update_billing_settings($1, $2, 'after_visit', $3)", [c.org, await version(), key()]))
      .rejects.toThrow("PERMISSION_DENIED");
    await asUser(c.owner, "select public.update_billing_settings($1, $2, 'after_visit', $3)", [c.org, await version(), key()]);
    await expect(move(c.doctor.user, c.org, c.visit, "call")).resolves.toBeTruthy();

    const d = await createClinic("D12-NoBilling");
    const doctor = await addStaff(d.owner, d.org, ["doctor"], "Dr Daniel");
    const reception = await addStaff(d.owner, d.org, ["receptionist"], "Aline Reception");
    const p = await register(reception.user, d.org, d.facility, "Delta");
    const v = await checkIn(reception.user, d.org, d.facility, p);
    const q = await asUser<{ pay_tag: string | null }>(reception.user, "select pay_tag from public.list_queue($1, $2)", [d.org, d.facility]);
    expect(q.rows[0]!.pay_tag).toBeNull();
    await expect(move(doctor.user, d.org, v.id, "call")).resolves.toBeTruthy();
  });
});
