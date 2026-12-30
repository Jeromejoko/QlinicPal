import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Queue flow (docs/feature-specs/queue-flow.md): the bill at arrival, one payment tag, payment and "bill to invoice" from
// the queue. The gate before the doctor is the payment gate since 03.08d (payment-gate.test.ts); Next / ← retired. Synthetic people only.
interface QueueRow { visit_id: string; family_name: string; journey: string; pay_tag: string | null; due_minor: string;
  invoiced_minor: string; payer_kind: string | null; fee_missing: boolean; has_vitals: boolean; payment_required: boolean;
  row_version: number }
interface Flow { journey: string; pay_tag: string | null; due_minor: number; fee_missing: boolean; has_vitals: boolean }

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const queue = (user: string, org: string, facility: string) =>
  asUser<QueueRow>(user, "select * from public.list_queue($1, $2)", [org, facility]).then((r) => r.rows);
const row = async (user: string, org: string, facility: string, visit: string) =>
  (await queue(user, org, facility)).find((r) => r.visit_id === visit);
const patient = (user: string, org: string, facility: string, family: string) =>
  call<{ patient_id: string }>(user,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $4) as r",
    [org, facility, family, key()]).then((r) => r.patient_id);
const takePayment = (user: string, org: string, visit: string, method = "cash", provider: string | null = null,
  reference: string | null = null) =>
  call<{ receipts: { receipt_id: string }[]; flow: Flow }>(user, "select public.take_visit_payment($1, $2, $3, $4, $5, $6) as r",
    [org, visit, method, provider, reference, key()]);
const billLater = (user: string, org: string, visit: string, kind = "employer", name: string | null = "Brasseries Test SA",
  due: string | null = null) =>
  call<{ bills: number; flow: Flow }>(user, "select public.bill_visit_later($1, $2, $3, $4, $5, $6) as r",
    [org, visit, kind, name, due, key()]);

async function clinic(label: string, fee = true) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carine Caisse");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Daniel Owona");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nadia Nurse");
  const admin = await addStaff(c.owner, c.org, ["clinic_admin"], "Ada Admin");
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  const service = await call<{ id: string }>(c.owner,
    "select public.create_service($1, 'Consultation générale', null, 'consultation', 5000, $2) as r", [c.org, key()]);
  if (fee) {
    await asUser(c.owner, "select public.set_visit_type_service($1, 'consultation', $2, $3)", [c.org, service.id, key()]);
  }
  const arrive = async (family: string, o: { urgent?: boolean; waiting?: string } = {}) =>
    call<{ id: string }>(reception.user, "select test_support.check_in_patient($1, $2, $3, 'consultation', $4, $5, null, null, $6) as r",
      [c.org, c.facility, await patient(reception.user, c.org, c.facility, family), o.urgent ? "urgent" : "normal",
        o.waiting ?? "triage", key()]).then((v) => v.id);
  return { ...c, reception, cashier, doctor, nurse, admin, lab, service: service.id, arrive };
}

describe("the bill at arrival and the payment tag", () => {
  it("opens the visit bill with the fee of the price list, or empty with 'Set consultation fee'", async () => {
    const c = await clinic("Flow-Fee");
    const v = await c.arrive("Alpha");
    expect(await row(c.reception.user, c.org, c.facility, v)).toMatchObject({ journey: "waiting_nurse", pay_tag: "to_pay",
      due_minor: "5000", fee_missing: false, has_vitals: false });

    const d = await clinic("Flow-NoFee", false);
    const w = await d.arrive("Bravo");
    expect(await row(d.reception.user, d.org, d.facility, w)).toMatchObject({ pay_tag: null, due_minor: "0", fee_missing: true });
    const bills = await asSuperuser<{ status: string; total_minor: string }>(
      "select status, total_minor from invoices where visit_id = $1", [w]);
    expect(bills.rows).toEqual([{ status: "draft", total_minor: "0" }]);
  });

  it("is the same on the queue, Today, the 'To pay' tile and Finance", async () => {
    const c = await clinic("Flow-Same");
    await c.arrive("Alpha");
    const paid = await c.arrive("Bravo");
    await takePayment(c.cashier.user, c.org, paid, "mobile_money", "mtn", "MM-TEST-1");
    const invoiced = await c.arrive("Charlie");
    await billLater(c.owner, c.org, invoiced, "employer", "Brasseries Test SA", null);

    const q = Object.fromEntries((await queue(c.owner, c.org, c.facility)).map((r) => [r.family_name, [r.pay_tag, r.due_minor]]));
    expect(q).toEqual({ Alpha: ["to_pay", "5000"], Bravo: ["paid", "0"], Charlie: ["invoiced", "0"] });
    const board = await call<{ list: { family_name: string; pay_tag: string | null; due_minor: number }[];
      to_pay: { count: number; due_minor: number } }>(c.owner, "select public.today_board($1, $2) as r", [c.org, c.facility]);
    expect(Object.fromEntries(board.list.map((r) => [r.family_name, [r.pay_tag, String(r.due_minor)]]))).toEqual(q);
    // UAT-14: To pay is every bill still owed, as Finance → Unpaid lists them: Alpha's open bill and Charlie's bill
    // for later, all of today.
    expect(board.to_pay).toMatchObject({ count: 2, due_minor: 10000, today_count: 2, older_count: 0, older_minor: 0 });
    // Finance → Unpaid (UAT-12): Alpha's open bill, flagged, and the bill billed for later, with who pays.
    const unpaid = await asUser<{ family_name: string; due_minor: string; payer_kind: string | null; payer_name: string | null;
      bill_open: boolean }>(c.owner,
      "select family_name, due_minor, payer_kind, payer_name, bill_open from public.list_unpaid_invoices($1, $2)", [c.org, c.facility]);
    expect(unpaid.rows).toEqual([
      { family_name: "Alpha", due_minor: "5000", payer_kind: null, payer_name: null, bill_open: true },
      { family_name: "Charlie", due_minor: "5000", payer_kind: "employer", payer_name: "Brasseries Test SA", bill_open: false }]);
  });
});

describe("taking payment from the queue", () => {
  it("issues the bill and takes the whole amount; cash joins the person's open register", async () => {
    const c = await clinic("Flow-Pay");
    const v = await c.arrive("Alpha");
    for (const who of [c.reception.user, c.nurse.user, c.admin.user]) {
      await expect(takePayment(who, c.org, v)).rejects.toThrow("PERMISSION_DENIED");
    }
    await expect(takePayment(c.cashier.user, c.org, v, "mobile_money", "mtn", null)).rejects.toThrow("REFERENCE_REQUIRED");
    // Cash needs the cashier's open register (queue fixes).
    await expect(takePayment(c.cashier.user, c.org, v)).rejects.toThrow("NO_OPEN_REGISTER");
    const session = await call<{ id: string }>(c.cashier.user, "select public.open_cash_session($1, $2, 10000, null, $3) as r",
      [c.org, c.facility, key()]);
    const paid = await takePayment(c.cashier.user, c.org, v);
    expect(paid.flow).toMatchObject({ pay_tag: "paid", due_minor: 0 });
    const receipt = await asSuperuser<{ cash_session_id: string; total_minor: string }>(
      "select cash_session_id, total_minor from receipts where id = $1", [paid.receipts[0]!.receipt_id]);
    expect(receipt.rows[0]).toEqual({ cash_session_id: session.id, total_minor: "5000" });
    await expect(takePayment(c.cashier.user, c.org, v)).rejects.toThrow("NOTHING_TO_PAY");
    // Mobile Money with its reference, by the owner.
    const w = await c.arrive("Bravo");
    expect((await takePayment(c.owner, c.org, w, "mobile_money", "orange", "OM-2612-0001")).flow.pay_tag).toBe("paid");
  });
});

describe("bill to invoice", () => {
  it("is for the desk (owner, admin, reception, cashier: 20270218000001); asks who pays; the balance goes to Finance → Unpaid", async () => {
    const c = await clinic("Flow-Later");
    const v = await c.arrive("Alpha");
    for (const who of [c.nurse.user, c.doctor.user]) {
      await expect(billLater(who, c.org, v)).rejects.toThrow("PERMISSION_DENIED");
    }
    await expect(billLater(c.admin.user, c.org, v, "neighbour")).rejects.toThrow("INVALID_PAYER");
    await expect(billLater(c.admin.user, c.org, v, "insurer", null)).rejects.toThrow("PAYER_NAME_REQUIRED");
    await expect(billLater(c.admin.user, c.org, v, "employer", "Brasseries Test SA", "2020-01-01")).rejects.toThrow("INVALID_DUE_DATE");
    const due = (await asSuperuser<{ d: string }>("select to_char(current_date + 30, 'YYYY-MM-DD') as d")).rows[0]!.d;
    const r = await billLater(c.admin.user, c.org, v, "insurer", "Assurance Test", due);
    // An insurer is tagged "invoiced" for now; its payer kind travels with it for the future "Insurance" tag.
    expect(r.flow).toMatchObject({ pay_tag: "invoiced", due_minor: 0 });
    expect(await row(c.reception.user, c.org, c.facility, v)).toMatchObject({ pay_tag: "invoiced", invoiced_minor: "5000",
      payer_kind: "insurer", payment_required: false });
    const inv = await asSuperuser<{ status: string; payer_name: string; due_on: string; billed_later_by: string }>(
      "select status, payer_name, to_char(due_on, 'YYYY-MM-DD') as due_on, billed_later_by from invoices where visit_id = $1", [v]);
    expect(inv.rows[0]).toEqual({ status: "issued", payer_name: "Assurance Test", due_on: due, billed_later_by: c.admin.user });
    await expect(billLater(c.admin.user, c.org, v)).rejects.toThrow("NOTHING_TO_PAY");
    const audit = await asSuperuser<{ summary: Record<string, unknown> }>(
      "select summary from audit_events where organization_id = $1 and action = 'invoice.bill_later'", [c.org]);
    expect(audit.rows[0]!.summary).toMatchObject({ payer_kind: "insurer", due_minor: 5000 });
    // The bill is paid later at the desk: the tag becomes "Paid".
    const issued = await asSuperuser<{ id: string; row_version: number }>("select id, row_version from invoices where visit_id = $1", [v]);
    await asUser(c.cashier.user, "select public.record_payment($1, $2, $3, $4, $5)", [c.org, issued.rows[0]!.id,
      issued.rows[0]!.row_version, JSON.stringify([{ method: "cash", amount_minor: 5000 }]), key()]);
    expect((await row(c.reception.user, c.org, c.facility, v))!.pay_tag).toBe("paid");
  });
});
