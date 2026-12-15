import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Finance group 17: receivables, payables, supplier payments, statement, cash flow, export (07.09-07.14). Synthetic only.
interface Supplier { id: string; name: string; archived: boolean; row_version: number }
interface Bill { id: string; bill_number: string; status: string; row_version: number; amount_minor: number; paid_minor: number;
  due_minor: number; can_decide: boolean; can_pay: boolean; payments: { amount_minor: number; in_register: boolean }[] }

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const saveSupplier = (user: string, org: string, name: string, s: Partial<Supplier> = {}) =>
  call<Supplier>(user, "select public.save_supplier($1, $2, $3, $4, '+237 699 00 00 00', null, $5, $6) as r",
    [org, s.id ?? null, s.row_version ?? null, name, s.archived ?? false, key()]);
const createBill = (user: string, org: string, facility: string, supplier: string, category: string, amount: number,
  billDate = "(now() at time zone 'Africa/Douala')::date", dueDate = "(now() at time zone 'Africa/Douala')::date + 30") =>
  call<Bill>(user, `select public.create_supplier_bill($1, $2, $3, 'FAC-881', $4, 'Gants et compresses', $5, ${billDate}, ${dueDate}, $6) as r`,
    [org, facility, supplier, category, amount, key()]);
const decide = (user: string, org: string, b: Bill, approve: boolean, note: string | null = null) =>
  call<Bill>(user, "select public.decide_supplier_bill($1, $2, $3, $4, $5, $6) as r", [org, b.id, b.row_version, approve, note, key()]);
const payBill = (user: string, org: string, b: Bill, amount: number, method = "cash", provider: string | null = null, ref: string | null = null) =>
  call<Bill>(user, "select public.pay_supplier_bill($1, $2, $3, $4, $5, $6, $7, $8) as r",
    [org, b.id, b.row_version, amount, method, provider, ref, key()]);

async function clinic(label: string) {
  const c = await createClinic(label);
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carl Cashier");
  const stock = await addStaff(c.owner, c.org, ["inventory_officer"], "Ivan Inventory");
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const cats = await call<{ id: string; name: string }[]>(c.owner, "select public.list_expense_categories($1) as r", [c.org]);
  const supplies = cats.find((x) => x.name === "Fournitures médicales")!.id;
  const rent = cats.find((x) => x.name === "Loyer")!.id;
  return { ...c, cashier, stock, reception, supplies, rent };
}

describe("suppliers, bills and payments (07.10, 07.11)", () => {
  it("a bill is recorded, approved by someone else, paid in two parts, and posted to the journal", async () => {
    const c = await clinic("Pay-Bills");
    const s = await saveSupplier(c.stock.user, c.org, "Pharma Distribution SARL");
    await expect(saveSupplier(c.cashier.user, c.org, "pharma distribution sarl")).rejects.toThrow("SUPPLIER_TAKEN");
    await expect(saveSupplier(c.reception.user, c.org, "Autre")).rejects.toThrow("PERMISSION_DENIED");
    const old = await saveSupplier(c.stock.user, c.org, "Ancien fournisseur");
    await saveSupplier(c.stock.user, c.org, old.name, { ...old, archived: true });
    await expect(createBill(c.stock.user, c.org, c.facility, old.id, c.supplies, 1000)).rejects.toThrow("SUPPLIER_UNAVAILABLE");
    await expect(createBill(c.stock.user, c.org, c.facility, s.id, c.supplies, 1000, "(now() at time zone 'Africa/Douala')::date", "(now() at time zone 'Africa/Douala')::date - 1"))
      .rejects.toThrow("INVALID_DATE");

    const bill = await createBill(c.stock.user, c.org, c.facility, s.id, c.supplies, 50000);
    expect(bill).toMatchObject({ status: "pending", due_minor: 50000, can_pay: false });
    expect(bill.bill_number).toMatch(/-BIL-\d{4}-000001$/);
    await expect(payBill(c.cashier.user, c.org, bill, 1000)).rejects.toThrow("INVALID_TRANSITION");
    await expect(decide(c.stock.user, c.org, bill, true)).rejects.toThrow("PERMISSION_DENIED");
    const own = await createBill(c.owner, c.org, c.facility, s.id, c.rent, 9000);
    await expect(decide(c.owner, c.org, own, true)).rejects.toThrow("SELF_APPROVAL");
    await expect(decide(c.owner, c.org, bill, false)).rejects.toThrow("REASON_REQUIRED");
    let b = await decide(c.owner, c.org, bill, true);
    expect(b).toMatchObject({ status: "approved" });

    // Part in cash from the cashier's open register, the rest by Mobile Money.
    const session = await call<{ id: string }>(c.cashier.user, "select public.open_cash_session($1, $2, 60000, null, $3) as r",
      [c.org, c.facility, key()]);
    await expect(payBill(c.cashier.user, c.org, b, 60000)).rejects.toThrow("AMOUNT_TOO_HIGH");
    b = await payBill(c.cashier.user, c.org, b, 20000);
    expect(b).toMatchObject({ status: "partially_paid", paid_minor: 20000, due_minor: 30000 });
    b = await payBill(c.stock.user, c.org, b, 30000, "mobile_money", "orange", "OM2612.99");
    expect(b).toMatchObject({ status: "paid", due_minor: 0, can_pay: false });
    expect(b.payments.map((p) => p.in_register)).toEqual([true, false]);
    await expect(payBill(c.cashier.user, c.org, b, 1)).rejects.toThrow("INVALID_TRANSITION");

    const s2 = await call<{ expected_minor: number; cash_out_minor: number; supplier_payment_list: unknown[] }>(c.owner,
      "select public.get_cash_session($1, $2) as r", [c.org, session.id]);
    expect(s2).toMatchObject({ expected_minor: 40000, cash_out_minor: 20000 });
    expect(s2.supplier_payment_list).toHaveLength(1);
    const lines = await asSuperuser<{ account: string; debit: string; credit: string }>(
      `select l.account, sum(l.debit_minor) as debit, sum(l.credit_minor) as credit from journal_lines l
       join journal_entries j on j.id = l.entry_id where j.organization_id = $1 and j.kind = 'supplier_payment'
       group by l.account order by l.account`, [c.org]);
    expect(lines.rows.map((r) => [r.account, Number(r.debit), Number(r.credit)])).toEqual([
      ["cash", 0, 20000], ["expenses", 50000, 0], ["mobile_money", 0, 30000]]);

    await expect(asSuperuser("update supplier_bills set amount_minor = 1 where id = $1", [b.id])).rejects.toThrow("IMMUTABLE_RECORD");
    await expect(asSuperuser("delete from supplier_payments where bill_id = $1", [b.id])).rejects.toThrow();
    const other = await createClinic("Pay-Bills-Other");
    await expect(decide(other.owner, other.org, own, true)).rejects.toThrow("NOT_FOUND");
    await expect(createBill(other.owner, other.org, other.facility, s.id, c.supplies, 100)).rejects.toThrow("SUPPLIER_UNAVAILABLE");
  });
});

describe("reports and export (07.09, 07.10, 07.12, 07.13, 07.14)", () => {
  it("receivables, payables, statement and cash flow agree with the journal; export is audited", async () => {
    const c = await clinic("Pay-Reports");
    const consult = await call<{ id: string }>(c.owner, "select public.create_service($1, 'Consultation', null, 'consultation', 5000, $2) as r",
      [c.org, key()]);
    const lab = await call<{ id: string }>(c.owner, "select public.create_service($1, 'NFS', null, 'laboratory', 3000, $2) as r",
      [c.org, key()]);
    let n = 0;
    const invoice = async (services: string[]) => {
      const p = await call<{ patient_id: string }>(c.reception.user,
        "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $4) as r",
        [c.org, c.facility, `Rapport ${++n}`, key()]);
      const v = await call<{ id: string }>(c.reception.user,
        "select public.check_in_patient($1, $2, $3, 'consultation', 'normal', 'doctor', null, null, $4) as r",
        [c.org, c.facility, p.patient_id, key()]);
      let inv = await call<{ id: string; row_version: number }>(c.cashier.user, "select public.start_invoice($1, $2, $3) as r", [c.org, v.id, key()]);
      for (const s of services) {
        inv = await call(c.cashier.user, "select public.add_invoice_item($1, $2, $3, $4, 1, $5) as r", [c.org, inv.id, inv.row_version, s, key()]);
      }
      return call<{ id: string; row_version: number }>(c.cashier.user, "select public.issue_invoice($1, $2, $3, $4) as r",
        [c.org, inv.id, inv.row_version, key()]);
    };
    // One paid in full (8 000: cash), one partly paid (5 000, 2 000 by Mobile Money), one unpaid issued 45 days ago.
    const full = await invoice([consult.id, lab.id]);
    await call(c.cashier.user, "select public.record_payment($1, $2, $3, $4, $5) as r",
      [c.org, full.id, full.row_version, JSON.stringify([{ method: "cash", amount_minor: 8000 }]), key()]);
    const part = await invoice([consult.id]);
    await call(c.cashier.user, "select public.record_payment($1, $2, $3, $4, $5) as r",
      [c.org, part.id, part.row_version, JSON.stringify([{ method: "mobile_money", amount_minor: 2000, provider: "mtn", reference: "MP9.11" }]), key()]);
    const unpaid = await invoice([lab.id]);
    await asSuperuser("alter table invoices disable trigger invoices_protect_issued");
    await asSuperuser("update invoices set issued_at = now() - interval '45 days' where id = $1", [unpaid.id]);
    await asSuperuser("alter table invoices enable trigger invoices_protect_issued");
    // An expense paid in cash (1 500, rent) and a supplier bill 40 days late, unpaid (12 000).
    const e = await call<{ id: string; row_version: number }>(c.cashier.user,
      "select public.create_expense($1, $2, $3, 'Avance sur loyer', 1500, (now() at time zone 'Africa/Douala')::date, null, $4) as r", [c.org, c.facility, c.rent, key()]);
    const ea = await call<{ id: string; row_version: number }>(c.owner, "select public.decide_expense($1, $2, $3, true, null, $4) as r",
      [c.org, e.id, e.row_version, key()]);
    await call(c.cashier.user, "select public.pay_expense($1, $2, $3, 'cash', null, null, $4) as r", [c.org, ea.id, ea.row_version, key()]);
    const s = await saveSupplier(c.stock.user, c.org, "Labo Réactifs");
    const late = await decide(c.owner, c.org,
      await createBill(c.stock.user, c.org, c.facility, s.id, c.supplies, 12000, "(now() at time zone 'Africa/Douala')::date - 60", "(now() at time zone 'Africa/Douala')::date - 40"), true);
    expect(late.status).toBe("approved");

    const ar = await call<{ total_minor: number; count: number; buckets: Record<string, number>;
      invoices: { invoice_number: string; patient_number: string; due_minor: number; days: number }[] }>(c.owner,
      "select public.accounts_receivable($1, null) as r", [c.org]);
    expect(ar).toMatchObject({ total_minor: 6000, count: 2, buckets: { d0_30: 3000, d31_60: 3000, d61_90: 0, d90_plus: 0 } });
    expect(ar.invoices[0]).toMatchObject({ due_minor: 3000, days: 45 });
    expect(JSON.stringify(ar)).not.toContain("Synthia");

    const ap = await call<{ total_minor: number; buckets: Record<string, number>; suppliers: { supplier_name: string; overdue_minor: number }[] }>(
      c.owner, "select public.accounts_payable($1, null) as r", [c.org]);
    expect(ap).toMatchObject({ total_minor: 12000, buckets: { not_due: 0, d31_60: 12000 } });
    expect(ap.suppliers).toEqual([expect.objectContaining({ supplier_name: "Labo Réactifs", overdue_minor: 12000 })]);

    const st = await call<Record<string, unknown>>(c.owner, "select public.finance_statement($1, null, (now() at time zone 'Africa/Douala')::date - 1, (now() at time zone 'Africa/Douala')::date) as r", [c.org]);
    expect(st).toMatchObject({ received_minor: 10000, reversed_minor: 0, refunded_minor: 0, net_revenue_minor: 10000,
      expenses_minor: 1500, result_minor: 8500, discounts_minor: 0,
      expenses: [{ category_name: "Loyer", amount_minor: 1500 }] });
    // Billed in the period: the unpaid bill was issued 45 days ago, so only 8 000 + 5 000.
    expect(st.billed).toEqual(expect.arrayContaining([{ category: "consultation", amount_minor: 10000 },
      { category: "laboratory", amount_minor: 3000 }]));

    const cf = await call<{ grain: string; rows: { in_minor: number; out_minor: number; net_minor: number; running_minor: number;
      methods: Record<string, { in_minor: number; out_minor: number }> }[] }>(c.owner,
      "select public.cash_flow($1, null, (now() at time zone 'Africa/Douala')::date - 6, (now() at time zone 'Africa/Douala')::date) as r", [c.org]);
    expect(cf.grain).toBe("day");
    expect(cf.rows).toHaveLength(1);
    expect(cf.rows[0]).toMatchObject({ in_minor: 10000, out_minor: 1500, net_minor: 8500, running_minor: 8500,
      methods: { cash: { in_minor: 8000, out_minor: 1500 }, mobile_money: { in_minor: 2000, out_minor: 0 } } });
    expect((await call<{ grain: string }>(c.owner, "select public.cash_flow($1, null, (now() at time zone 'Africa/Douala')::date - 200, (now() at time zone 'Africa/Douala')::date) as r", [c.org])).grain)
      .toBe("month");

    const ex = await call<{ columns: string[]; rows: unknown[][] }>(c.owner,
      "select public.export_finance($1, 'transactions', null, (now() at time zone 'Africa/Douala')::date - 1, (now() at time zone 'Africa/Douala')::date) as r", [c.org]);
    expect(ex.columns).toEqual(["date", "site", "type", "reference", "account", "category", "debit", "credit"]);
    expect(ex.rows).toHaveLength(6); // 2 payments + 1 expense, 2 lines each
    const bills = await call<{ rows: unknown[][] }>(c.owner, "select public.export_finance($1, 'supplier_bills', null, (now() at time zone 'Africa/Douala')::date - 1, (now() at time zone 'Africa/Douala')::date) as r", [c.org]);
    expect(bills.rows[0]).toEqual(expect.arrayContaining(["Labo Réactifs", 12000, 0, "approved"]));
    const rec = await call<{ rows: unknown[][] }>(c.owner, "select public.export_finance($1, 'receivables', null, (now() at time zone 'Africa/Douala')::date - 60, (now() at time zone 'Africa/Douala')::date) as r", [c.org]);
    expect(rec.rows).toHaveLength(2);
    await expect(call(c.owner, "select public.export_finance($1, 'patients', null, (now() at time zone 'Africa/Douala')::date, (now() at time zone 'Africa/Douala')::date) as r", [c.org]))
      .rejects.toThrow("INVALID_REQUEST");
    const audit = await asSuperuser<{ summary: { kind: string; rows: number } }>(
      "select summary from audit_events where organization_id = $1 and action = 'finance.export' order by seq", [c.org]);
    expect(audit.rows.map((a) => [a.summary.kind, a.summary.rows])).toEqual([["transactions", 6], ["supplier_bills", 1], ["receivables", 2]]);

    // Permissions: reports are the owner's; export needs data.export; other clinics see nothing of this one.
    for (const fn of ["accounts_receivable($1, null)", "accounts_payable($1, null)"]) {
      await expect(call(c.cashier.user, `select public.${fn} as r`, [c.org])).rejects.toThrow("PERMISSION_DENIED");
    }
    await expect(call(c.cashier.user, "select public.finance_statement($1, null, (now() at time zone 'Africa/Douala')::date, (now() at time zone 'Africa/Douala')::date) as r", [c.org]))
      .rejects.toThrow("PERMISSION_DENIED");
    await expect(call(c.cashier.user, "select public.export_finance($1, 'expenses', null, (now() at time zone 'Africa/Douala')::date, (now() at time zone 'Africa/Douala')::date) as r", [c.org]))
      .rejects.toThrow("PERMISSION_DENIED");
    const other = await createClinic("Pay-Reports-Other");
    expect(await call(other.owner, "select public.accounts_receivable($1, null) as r", [other.org])).toMatchObject({ total_minor: 0, count: 0 });
    await expect(call(other.owner, "select public.cash_flow($1, $2, (now() at time zone 'Africa/Douala')::date, (now() at time zone 'Africa/Douala')::date) as r", [other.org, c.facility]))
      .rejects.toThrow("NOT_FOUND");
  });
});
