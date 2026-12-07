import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Billing group D: discounts and approval (04.10, D8), cancelling, refunds and reversals (04.11). Synthetic people only.
interface Invoice { id: string; invoice_number: string | null; status: string; total_minor: number; paid_minor: number;
  subtotal_minor: number; discount_minor: number; refunded_minor: number; adjustments: Adjustment[];
  due_minor: number; row_version: number; items: { id: string; description: string; unit_price_minor: number; quantity: number }[] }
interface Adjustment { id: string; kind: string; status: string; amount_minor: number | null; requested_by: string }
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
const issue = (user: string, org: string, inv: Invoice, idem = key()) =>
  asUser<{ r: Invoice }>(user, "select public.issue_invoice($1, $2, $3, $4) as r", [org, inv.id, inv.row_version, idem])
    .then((r) => r.rows[0]!.r);
const pay = (user: string, org: string, inv: Invoice, parts: Part[], idem = key()) =>
  asUser<{ r: { receipt_id: string; receipt_number: string; invoice: Invoice } }>(user,
    "select public.record_payment($1, $2, $3, $4, $5) as r", [org, inv.id, inv.row_version, JSON.stringify(parts), idem])
    .then((r) => r.rows[0]!.r);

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


const inv = (id: string) => asSuperuser<{ status: string; total_minor: string; paid_minor: string; refunded_minor: string;
  discount_minor: string; row_version: number }>("select * from invoices where id = $1", [id]).then((r) => r.rows[0]!);
const version = (id: string) => inv(id).then((i) => i.row_version);
const discount = (user: string, org: string, i: Invoice, amount: number, reason = "Patient en difficulté") =>
  asUser<{ r: Invoice }>(user, "select public.apply_discount($1, $2, $3, $4, $5, $6) as r",
    [org, i.id, i.row_version, amount, reason, key()]).then((r) => r.rows[0]!.r);
const ask = async (user: string, org: string, invoiceId: string, kind: string,
  o: { amount?: number; reason?: string; method?: string; provider?: string; reference?: string; receipt?: string } = {}) =>
  asUser<{ r: Adjustment }>(user, "select public.request_adjustment($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) as r",
    [org, invoiceId, await version(invoiceId), kind, o.amount ?? null, o.reason ?? "Erreur de saisie à la caisse", o.method ?? null,
      o.provider ?? null, o.reference ?? null, o.receipt ?? null, key()]).then((r) => r.rows[0]!.r);
const decide = (user: string, org: string, adj: string, approve: boolean, note: string | null = null) =>
  asUser<{ r: Adjustment & { invoice: Invoice } }>(user, "select public.decide_adjustment($1, $2, $3, $4, $5) as r",
    [org, adj, approve, note, key()]).then((r) => r.rows[0]!.r);
const withdraw = (user: string, org: string, adj: string) =>
  asUser<{ r: Adjustment }>(user, "select public.cancel_adjustment($1, $2, $3) as r", [org, adj, key()]).then((r) => r.rows[0]!.r);
const pending = (user: string, org: string) =>
  asUser<{ adjustment: Adjustment; can_decide: boolean; family_name: string }>(user,
    "select * from public.list_adjustments($1)", [org]).then((r) => r.rows);

/** A draft of one consultation (5 000) on the clinic's visit. */
async function draft(c: Awaited<ReturnType<typeof clinic>>) {
  return addItem(c.cashier.user, c.org, await start(c.cashier.user, c.org, c.visit), c.consult);
}
async function issuedInvoice(c: Awaited<ReturnType<typeof clinic>>) {
  return issue(c.cashier.user, c.org, await draft(c));
}

describe("discounts (04.10, D8)", () => {
  it("a cashier gives a discount within 10% at once; changing the lines removes it", async () => {
    const c = await clinic("Disc-Small");
    let d = await draft(c);
    d = await discount(c.cashier.user, c.org, d, 500);
    expect(d).toMatchObject({ subtotal_minor: 5000, discount_minor: 500, total_minor: 4500 });
    await expect(discount(c.cashier.user, c.org, d, 300, "  ")).rejects.toThrow("INVALID_REASON");
    await expect(discount(c.cashier.user, c.org, d, 501)).rejects.toThrow("DISCOUNT_NEEDS_APPROVAL");
    await expect(discount(c.cashier.user, c.org, d, 6000)).rejects.toThrow("DISCOUNT_TOO_HIGH");
    d = await addItem(c.cashier.user, c.org, d, c.dressing);
    expect(d).toMatchObject({ subtotal_minor: 6500, discount_minor: 0, total_minor: 6500 });
    // Reception and nurses cannot discount.
    await expect(discount(c.reception.user, c.org, d, 100)).rejects.toThrow("PERMISSION_DENIED");
    const issued = await issue(c.cashier.user, c.org, await discount(c.cashier.user, c.org, d, 650));
    expect(issued).toMatchObject({ status: "issued", total_minor: 5850, discount_minor: 650 });
    await expect(asSuperuser("update invoices set discount_minor = 0 where id = $1", [issued.id])).rejects.toThrow("INVOICE_NOT_DRAFT");
  });

  it("a bigger discount waits for the owner; the draft is locked meanwhile; the cashier cannot approve it", async () => {
    const c = await clinic("Disc-Big");
    const d = await draft(c);
    const req = await ask(c.cashier.user, c.org, d.id, "discount", { amount: 1000, reason: "Indigent, accord du médecin chef" });
    expect(req).toMatchObject({ kind: "discount", status: "pending", amount_minor: 1000 });
    await expect(addItem(c.cashier.user, c.org, { ...d, row_version: await version(d.id) }, c.dressing)).rejects.toThrow("ADJUSTMENT_PENDING");
    await expect(issue(c.cashier.user, c.org, { ...d, row_version: await version(d.id) })).rejects.toThrow("ADJUSTMENT_PENDING");
    await expect(ask(c.cashier.user, c.org, d.id, "discount", { amount: 900 })).rejects.toThrow("ADJUSTMENT_PENDING");
    // The cashier holds no approval; another cashier neither.
    await expect(decide(c.cashier.user, c.org, req.id, true)).rejects.toThrow("PERMISSION_DENIED");

    const list = await pending(c.owner, c.org);
    expect(list.map((r) => [r.adjustment.kind, r.can_decide])).toEqual([["discount", true]]);
    expect((await pending(c.cashier.user, c.org))[0]!.can_decide).toBe(false);
    const done = await decide(c.owner, c.org, req.id, true, "OK");
    expect(done.status).toBe("approved");
    expect(done.invoice).toMatchObject({ subtotal_minor: 5000, discount_minor: 1000, total_minor: 4000 });
    await expect(decide(c.owner, c.org, req.id, true)).rejects.toThrow("ADJUSTMENT_DECIDED");
    const issued = await issue(c.cashier.user, c.org, { ...d, row_version: await version(d.id) });
    expect(issued.total_minor).toBe(4000);
  });

  it("an owner who asks cannot approve their own request (no self-approval)", async () => {
    const c = await clinic("Disc-Self");
    const second = await addStaff(c.owner, c.org, ["owner"], "Second Owner");
    const i = await issuedInvoice(c);
    const req = await ask(c.owner, c.org, i.id, "void", { reason: "Facture faite en double" });
    await expect(decide(c.owner, c.org, req.id, true)).rejects.toThrow("SELF_APPROVAL");
    // Even directly in the table, approval by the person who asked is impossible.
    await expect(asSuperuser("update billing_adjustments set status = 'approved', decided_by = requested_by, decided_at = now() where id = $1",
      [req.id])).rejects.toThrow("billing_adjustments_check");
    expect((await decide(second.user, c.org, req.id, true)).status).toBe("approved");
  });

  it("the threshold is an owner setting: percentage and an optional fixed amount", async () => {
    const c = await clinic("Disc-Settings");
    const org = async () => (await asSuperuser<{ row_version: number }>("select row_version from organizations where id = $1", [c.org])).rows[0]!.row_version;
    const set = async (user: string, percent: number, fixed: number | null) =>
      asUser(user, "select public.update_discount_settings($1, $2, $3, $4, $5)", [c.org, await org(), percent, fixed, key()]);
    const admin = await addStaff(c.owner, c.org, ["clinic_admin"], "Ada Admin");
    await expect(set(admin.user, 20, null)).rejects.toThrow("PERMISSION_DENIED");
    await expect(set(c.owner, 101, null)).rejects.toThrow("INVALID_PERCENT");
    await set(c.owner, 20, 800);
    const d = await draft(c);
    await expect(discount(c.cashier.user, c.org, d, 900)).rejects.toThrow("DISCOUNT_NEEDS_APPROVAL");
    expect((await discount(c.cashier.user, c.org, d, 800)).total_minor).toBe(4200);
    await set(c.owner, 0, null);
    await expect(discount(c.cashier.user, c.org, { ...d, row_version: await version(d.id) }, 1)).rejects.toThrow("DISCOUNT_NEEDS_APPROVAL");
  });

  it("the owner can make any staff member a discount approver; only owners give that role; it approves discounts only", async () => {
    const c = await clinic("Disc-Approver");
    const admin = await addStaff(c.owner, c.org, ["clinic_admin"], "Ada Admin");
    const setRoles = (user: string, membership: string, roles: string[]) =>
      asUser(user, "select public.set_member_roles($1, $2, $3, $4)", [c.org, membership, roles, key()]);
    // An admin may manage staff but may not hand out approval rights.
    await expect(setRoles(admin.user, c.nurse.membership, ["nurse", "discount_approver"])).rejects.toThrow("OWNER_ONLY");
    await expect(addStaff(admin.user, c.org, ["cashier", "discount_approver"])).rejects.toThrow("OWNER_ONLY");
    await expect(asUser(admin.user, "select public.can_invite_staff($1, $2)", [c.org, ["discount_approver"]])).rejects.toThrow("OWNER_ONLY");
    await setRoles(c.owner, c.nurse.membership, ["nurse", "discount_approver"]);

    const d = await draft(c);
    const big = await ask(c.cashier.user, c.org, d.id, "discount", { amount: 1500 });
    const rows = await pending(c.nurse.user, c.org);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.can_decide).toBe(true);
    expect((await decide(c.nurse.user, c.org, big.id, true)).invoice).toMatchObject({ discount_minor: 1500, total_minor: 3500 });
    // Not the limit itself, and not cancellations or refunds: those stay with the owner.
    const org = (await asSuperuser<{ row_version: number }>("select row_version from organizations where id = $1", [c.org])).rows[0]!.row_version;
    await expect(asUser(c.nurse.user, "select public.update_discount_settings($1, $2, $3, $4, $5)", [c.org, org, 50, null, key()]))
      .rejects.toThrow("PERMISSION_DENIED");
    const i = await issue(c.cashier.user, c.org, { ...d, row_version: await version(d.id) });
    const cancel = await ask(c.cashier.user, c.org, i.id, "void");
    expect((await pending(c.nurse.user, c.org))[0]!.can_decide).toBe(false);
    await expect(decide(c.nurse.user, c.org, cancel.id, true)).rejects.toThrow("PERMISSION_DENIED");
    // A cashier who is also an approver still cannot approve their own request.
    await setRoles(c.owner, c.cashier.membership, ["cashier", "discount_approver"]);
    await withdraw(c.cashier.user, c.org, cancel.id);
    const visit2 = await checkIn(c.reception.user, c.org, c.facility, await register(c.reception.user, c.org, c.facility, "Beta"));
    const d2 = await addItem(c.cashier.user, c.org, await start(c.cashier.user, c.org, visit2.id), c.consult);
    const own = await ask(c.cashier.user, c.org, d2.id, "discount", { amount: 2000 });
    await expect(decide(c.cashier.user, c.org, own.id, true)).rejects.toThrow("SELF_APPROVAL");
    expect((await decide(c.nurse.user, c.org, own.id, true)).status).toBe("approved");
  });
});

describe("cancelling, refunds and reversals (04.11)", () => {
  it("the owner can make any staff member a refund approver, who can then approve the owner's own requests", async () => {
    const c = await clinic("Refund-Approver");
    const admin = await addStaff(c.owner, c.org, ["clinic_admin"], "Ada Admin");
    const setRoles = (user: string, membership: string, roles: string[]) =>
      asUser(user, "select public.set_member_roles($1, $2, $3, $4)", [c.org, membership, roles, key()]);
    await expect(setRoles(admin.user, c.nurse.membership, ["nurse", "refund_approver"])).rejects.toThrow("OWNER_ONLY");
    await expect(addStaff(admin.user, c.org, ["cashier", "refund_approver"])).rejects.toThrow("OWNER_ONLY");
    await setRoles(c.owner, c.nurse.membership, ["nurse", "refund_approver"]);

    // A one-owner clinic: the owner asks to cancel, the nurse approves.
    const i = await issuedInvoice(c);
    const cancel = await ask(c.owner, c.org, i.id, "void", { reason: "Facture faite en double" });
    await expect(decide(c.owner, c.org, cancel.id, true)).rejects.toThrow("SELF_APPROVAL");
    expect((await decide(c.nurse.user, c.org, cancel.id, true)).invoice.status).toBe("void");

    // Refunds and reversals too, but not discounts.
    const visit2 = await checkIn(c.reception.user, c.org, c.facility, await register(c.reception.user, c.org, c.facility, "Beta"));
    let d = await addItem(c.cashier.user, c.org, await start(c.cashier.user, c.org, visit2.id), c.consult);
    const big = await ask(c.cashier.user, c.org, d.id, "discount", { amount: 2000 });
    expect((await pending(c.nurse.user, c.org))[0]!.can_decide).toBe(false);
    await expect(decide(c.nurse.user, c.org, big.id, true)).rejects.toThrow("PERMISSION_DENIED");
    await withdraw(c.cashier.user, c.org, big.id);
    d = await issue(c.cashier.user, c.org, { ...d, row_version: await version(d.id) });
    const paid = await pay(c.cashier.user, c.org, d, [{ method: "cash", amount_minor: 5000 }]);
    const refund = await ask(c.cashier.user, c.org, d.id, "refund", { amount: 1000, method: "cash" });
    expect((await decide(c.nurse.user, c.org, refund.id, true)).invoice.refunded_minor).toBe(1000);
    expect(paid.receipt_id).toBeTruthy();
    // The approver cannot change the discount limit.
    const org = (await asSuperuser<{ row_version: number }>("select row_version from organizations where id = $1", [c.org])).rows[0]!.row_version;
    await expect(asUser(c.nurse.user, "select public.update_discount_settings($1, $2, $3, $4, $5)", [c.org, org, 50, null, key()]))
      .rejects.toThrow("PERMISSION_DENIED");
  });

  it("an approved cancellation leaves nothing owed; it is refused once something is paid", async () => {
    const c = await clinic("Void");
    const i = await issuedInvoice(c);
    const req = await ask(c.cashier.user, c.org, i.id, "void", { reason: "Facture faite en double" });
    await expect(decide(c.cashier.user, c.org, req.id, true)).rejects.toThrow("PERMISSION_DENIED");
    const done = await decide(c.owner, c.org, req.id, true);
    expect(done.invoice).toMatchObject({ status: "void", due_minor: 0 });
    expect((await asUser<{ billing_state: string; due_minor: string }>(c.cashier.user,
      "select * from public.list_billing_visits($1, $2)", [c.org, c.facility])).rows[0]).toMatchObject({ billing_state: "not_billed", due_minor: "0" });
    await expect(pay(c.cashier.user, c.org, { ...i, row_version: await version(i.id) }, [{ method: "cash", amount_minor: 100 }]))
      .rejects.toThrow("INVOICE_NOT_PAYABLE");
    await expect(ask(c.cashier.user, c.org, i.id, "void")).rejects.toThrow("INVOICE_NOT_VOIDABLE");

    // A payment that arrives while the cancellation waits stops it.
    const other = await register(c.reception.user, c.org, c.facility, "Bravo");
    const v2 = await checkIn(c.reception.user, c.org, c.facility, other);
    let i2 = await addItem(c.cashier.user, c.org, await start(c.cashier.user, c.org, v2.id), c.consult);
    i2 = await issue(c.cashier.user, c.org, i2);
    const req2 = await ask(c.cashier.user, c.org, i2.id, "void");
    await pay(c.cashier.user, c.org, { ...i2, row_version: await version(i2.id) }, [{ method: "cash", amount_minor: 1000 }]);
    await expect(decide(c.owner, c.org, req2.id, true)).rejects.toThrow("INVOICE_HAS_PAYMENTS");
    expect((await decide(c.owner, c.org, req2.id, false, "Déjà payé en partie")).status).toBe("rejected");
    await expect(ask(c.cashier.user, c.org, i2.id, "void")).rejects.toThrow("INVOICE_HAS_PAYMENTS");
  });

  it("a refund is recorded with its method and never more than what was paid", async () => {
    const c = await clinic("Refund");
    const i = await issuedInvoice(c);
    await pay(c.cashier.user, c.org, i, [{ method: "cash", amount_minor: 5000 }]);
    await expect(ask(c.cashier.user, c.org, i.id, "refund", { amount: 6000, method: "cash" })).rejects.toThrow("REFUND_TOO_HIGH");
    await expect(ask(c.cashier.user, c.org, i.id, "refund", { amount: 2000, method: "mobile_money" })).rejects.toThrow("PROVIDER_REQUIRED");
    const req = await ask(c.cashier.user, c.org, i.id, "refund",
      { amount: 2000, method: "mobile_money", provider: "orange", reason: "Examen non réalisé" });
    const done = await decide(c.owner, c.org, req.id, true);
    expect(done.invoice).toMatchObject({ status: "paid", refunded_minor: 2000, paid_minor: 5000, due_minor: 0 });
    const r = await asSuperuser("select amount_minor, method, provider from refunds where adjustment_id = $1", [req.id]);
    expect(r.rows[0]).toMatchObject({ amount_minor: "2000", method: "mobile_money", provider: "orange" });
    await expect(asSuperuser("update refunds set amount_minor = 1 where adjustment_id = $1", [req.id])).rejects.toThrow("APPEND_ONLY");
    await expect(asSuperuser("update billing_adjustments set reason = 'x' where id = $1", [req.id])).rejects.toThrow("APPEND_ONLY");
    await expect(ask(c.cashier.user, c.org, i.id, "refund", { amount: 3001, method: "cash" })).rejects.toThrow("REFUND_TOO_HIGH");
  });

  it("reversing a payment entered by mistake makes it owed again and marks the receipt", async () => {
    const c = await clinic("Reverse");
    const i = await issuedInvoice(c);
    const r1 = await pay(c.cashier.user, c.org, i, [{ method: "cash", amount_minor: 2000 }]);
    const r2 = await pay(c.cashier.user, c.org, r1.invoice,
      [{ method: "mobile_money", provider: "mtn", reference: "MP-NEVER-ARRIVED", amount_minor: 3000 }]);
    expect(r2.invoice.status).toBe("paid");
    const req = await ask(c.cashier.user, c.org, i.id, "reversal", { receipt: r2.receipt_id, reason: "Paiement MoMo jamais reçu" });
    const done = await decide(c.owner, c.org, req.id, true);
    expect(done.invoice).toMatchObject({ status: "partially_paid", paid_minor: 2000, due_minor: 3000 });
    const receipt = await asUser<{ r: { reversed_at: string | null } }>(c.cashier.user, "select public.get_receipt($1, $2) as r",
      [c.org, r2.receipt_id]);
    expect(receipt.rows[0]!.r.reversed_at).not.toBeNull();
    await expect(ask(c.cashier.user, c.org, i.id, "reversal", { receipt: r2.receipt_id })).rejects.toThrow("RECEIPT_REVERSED");
    // A receipt whose money was partly refunded cannot be reversed below the refund.
    const ref = await ask(c.cashier.user, c.org, i.id, "refund", { amount: 1500, method: "cash" });
    await decide(c.owner, c.org, ref.id, true);
    await expect(ask(c.cashier.user, c.org, i.id, "reversal", { receipt: r1.receipt_id })).rejects.toThrow("RECEIPT_REFUNDED");
    // The receipt itself never changes.
    expect((await asSuperuser<{ n: string }>("select count(*) as n from payments where receipt_id = $1", [r2.receipt_id])).rows[0]!.n).toBe("1");
  });

  it("the person who asked can withdraw; others cannot; reception, nurses and admins cannot ask; other clinics see nothing", async () => {
    const c = await clinic("Adj-Perm");
    const i = await issuedInvoice(c);
    const req = await ask(c.cashier.user, c.org, i.id, "void");
    const otherCashier = await addStaff(c.owner, c.org, ["cashier"], "Other Cashier");
    await expect(withdraw(otherCashier.user, c.org, req.id)).rejects.toThrow("PERMISSION_DENIED");
    expect((await withdraw(c.cashier.user, c.org, req.id)).status).toBe("cancelled");
    await expect(decide(c.owner, c.org, req.id, true)).rejects.toThrow("ADJUSTMENT_DECIDED");
    const admin = await addStaff(c.owner, c.org, ["clinic_admin"], "Ada Admin");
    for (const who of [c.reception.user, c.nurse.user, c.doctor.user, admin.user]) {
      await expect(ask(who, c.org, i.id, "void")).rejects.toThrow("PERMISSION_DENIED");
    }
    await expect(pending(c.reception.user, c.org)).rejects.toThrow("PERMISSION_DENIED");
    const intruder = await clinic("Adj-Other");
    const again = await ask(c.cashier.user, c.org, i.id, "void");
    await expect(decide(intruder.owner, c.org, again.id, true)).rejects.toThrow("PERMISSION_DENIED");
    await expect(decide(intruder.owner, intruder.org, again.id, true)).rejects.toThrow("NOT_FOUND");
    expect(await pending(intruder.owner, intruder.org)).toEqual([]);
    await expect(asUser(c.cashier.user, "select * from public.billing_adjustments")).rejects.toThrow("permission denied");
    const verify = await asSuperuser<{ ok: boolean }>("select private.verify_audit_chain($1) as ok", [c.org]);
    expect(verify.rows[0]!.ok).toBe(true);
  });
});
