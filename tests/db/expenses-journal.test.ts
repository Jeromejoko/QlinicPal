import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Finance group 16: categories, expenses, approvals, journal and transaction register (07.01-07.04). Synthetic only.
interface Category { id: string; name: string; archived: boolean; row_version: number }
interface Expense { id: string; expense_number: string; status: string; row_version: number; amount_minor: number;
  category_name: string; mine: boolean; can_decide: boolean; can_pay: boolean; can_cancel: boolean; in_register: boolean;
  decision_note: string | null; method: string | null }
interface Session { id: string; row_version: number; expected_minor: number; cash_in_minor: number; cash_out_minor: number;
  expense_list?: { expense_number: string; amount_minor: number }[] }
interface Register { count: number; totals: Record<string, { debit_minor: number; credit_minor: number }>;
  entries: { kind: string; reference: string; in_register: boolean; lines: { account: string; debit_minor: number; credit_minor: number;
    category_name: string | null }[] }[] }

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const categories = (user: string, org: string) => call<Category[]>(user, "select public.list_expense_categories($1) as r", [org]);
const saveCategory = (user: string, org: string, c: Partial<Category> & { name: string }) =>
  call<Category>(user, "select public.save_expense_category($1, $2, $3, $4, $5, $6) as r",
    [org, c.id ?? null, c.row_version ?? null, c.name, c.archived ?? false, key()]);
const create = (user: string, org: string, facility: string, category: string, amount: number,
  o: { description?: string; spentOn?: string; payee?: string | null } = {}) =>
  call<Expense>(user, "select public.create_expense($1, $2, $3, $4, $5, coalesce($6::date, (now() at time zone 'Africa/Douala')::date), $7, $8) as r",
    [org, facility, category, o.description ?? "Carburant du groupe électrogène", amount, o.spentOn ?? null, o.payee ?? null, key()]);
const decide = (user: string, org: string, e: Expense, approve: boolean, note: string | null = null) =>
  call<Expense>(user, "select public.decide_expense($1, $2, $3, $4, $5, $6) as r", [org, e.id, e.row_version, approve, note, key()]);
const cancel = (user: string, org: string, e: Expense) =>
  call<Expense>(user, "select public.cancel_expense($1, $2, $3, $4) as r", [org, e.id, e.row_version, key()]);
const pay = (user: string, org: string, e: Expense, method: string, provider: string | null = null, reference: string | null = null) =>
  call<Expense>(user, "select public.pay_expense($1, $2, $3, $4, $5, $6, $7) as r", [org, e.id, e.row_version, method, provider, reference, key()]);
const list = (user: string, org: string) =>
  call<{ expenses: Expense[] }>(user, "select public.list_expenses($1, null, (now() at time zone 'Africa/Douala')::date - 1, (now() at time zone 'Africa/Douala')::date) as r", [org]).then((r) => r.expenses);
const register = (user: string, org: string) =>
  call<Register>(user, "select public.transaction_register($1, null, (now() at time zone 'Africa/Douala')::date - 1, (now() at time zone 'Africa/Douala')::date + 1) as r", [org]);

async function clinic(label: string) {
  const c = await createClinic(label);
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carl Cashier");
  const admin = await addStaff(c.owner, c.org, ["clinic_admin"], "Ada Admin");
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const owner2 = await addStaff(c.owner, c.org, ["owner"], "Odile Owner");
  const cats = await categories(c.owner, c.org);
  const fuel = cats.find((x) => x.name === "Transport")!;
  return { ...c, cashier, admin, reception, owner2, cats, fuel };
}

describe("expense categories (07.02)", () => {
  it("a clinic starts with a default list; names are unique; archived ones cannot be chosen", async () => {
    const c = await clinic("Exp-Cat");
    expect(c.cats.map((x) => x.name)).toEqual(expect.arrayContaining(["Loyer", "Salaires", "Fournitures médicales", "Autres"]));
    expect(c.cats).toHaveLength(7);
    const fuel = await saveCategory(c.admin.user, c.org, { name: "  Carburant  " });
    expect(fuel.name).toBe("Carburant");
    await expect(saveCategory(c.owner, c.org, { name: "loyer" })).rejects.toThrow("CATEGORY_TAKEN");
    await expect(saveCategory(c.owner, c.org, { name: "x" })).rejects.toThrow("INVALID_NAME");
    await expect(saveCategory(c.cashier.user, c.org, { name: "Divers" })).rejects.toThrow("PERMISSION_DENIED");
    const archived = await saveCategory(c.owner, c.org, { ...fuel, archived: true });
    expect(archived).toMatchObject({ archived: true, row_version: 2 });
    await expect(saveCategory(c.owner, c.org, { ...fuel, archived: false })).rejects.toThrow("CONFLICT");
    await expect(create(c.cashier.user, c.org, c.facility, fuel.id, 1000)).rejects.toThrow("CATEGORY_UNAVAILABLE");
    // The cashier can read the list to choose; reception cannot.
    expect(await categories(c.cashier.user, c.org)).toHaveLength(8);
    await expect(categories(c.reception.user, c.org)).rejects.toThrow("PERMISSION_DENIED");
    // Another clinic's category cannot be used.
    const other = await createClinic("Exp-Cat-Other");
    const otherCat = (await categories(other.owner, other.org))[0]!;
    await expect(create(c.cashier.user, c.org, c.facility, otherCat.id, 1000)).rejects.toThrow("CATEGORY_UNAVAILABLE");
  });
});

describe("expenses and approvals (07.03, 07.04)", () => {
  it("asked, approved by someone else or rejected with a note, withdrawn, then paid", async () => {
    const c = await clinic("Exp-Flow");
    const e = await create(c.cashier.user, c.org, c.facility, c.fuel.id, 15000, { payee: "Station Total Akwa" });
    expect(e).toMatchObject({ status: "pending", amount_minor: 15000, category_name: "Transport", mine: true, can_cancel: true,
      can_decide: false });
    expect(e.expense_number).toMatch(/^[A-Z0-9]+-EXP-\d{4}-000001$/);
    await expect(create(c.cashier.user, c.org, c.facility, c.fuel.id, 0)).rejects.toThrow("INVALID_AMOUNT");
    await expect(create(c.cashier.user, c.org, c.facility, c.fuel.id, 100, { description: "x" })).rejects.toThrow("INVALID_REQUEST");
    await expect(create(c.cashier.user, c.org, c.facility, c.fuel.id, 100, { spentOn: "2099-01-01" })).rejects.toThrow("INVALID_DATE");
    await expect(create(c.reception.user, c.org, c.facility, c.fuel.id, 100)).rejects.toThrow("PERMISSION_DENIED");

    // Not paid before approval; the cashier cannot approve; nor can the owner approve their own.
    await expect(pay(c.cashier.user, c.org, e, "cash")).rejects.toThrow("INVALID_TRANSITION");
    await expect(decide(c.cashier.user, c.org, e, true)).rejects.toThrow("PERMISSION_DENIED");
    const ownersOwn = await create(c.owner, c.org, c.facility, c.fuel.id, 5000);
    await expect(decide(c.owner, c.org, ownersOwn, true)).rejects.toThrow("SELF_APPROVAL");
    expect((await decide(c.owner2.user, c.org, ownersOwn, true)).status).toBe("approved");

    const ownerView = (await list(c.owner, c.org)).find((x) => x.id === e.id)!;
    expect(ownerView).toMatchObject({ can_decide: true, mine: false });
    await expect(decide(c.owner, c.org, e, false)).rejects.toThrow("REASON_REQUIRED");
    const approved = await decide(c.owner, c.org, e, true);
    expect(approved).toMatchObject({ status: "approved", can_pay: true });
    await expect(decide(c.owner, c.org, approved, false, "Trop tard")).rejects.toThrow("INVALID_TRANSITION");
    await expect(cancel(c.cashier.user, c.org, approved)).rejects.toThrow("INVALID_TRANSITION");

    const rejected = await decide(c.owner, c.org, await create(c.cashier.user, c.org, c.facility, c.fuel.id, 900), false,
      "Pas de justificatif");
    expect(rejected).toMatchObject({ status: "rejected", decision_note: "Pas de justificatif" });
    const withdrawn = await create(c.cashier.user, c.org, c.facility, c.fuel.id, 700);
    await expect(cancel(c.admin.user, c.org, withdrawn)).rejects.toThrow("NOT_FOUND");
    expect((await cancel(c.cashier.user, c.org, withdrawn)).status).toBe("cancelled");

    // Mobile Money needs an operator and a reference; paid once.
    await expect(pay(c.cashier.user, c.org, approved, "mobile_money")).rejects.toThrow("PROVIDER_REQUIRED");
    await expect(pay(c.cashier.user, c.org, approved, "mobile_money", "orange")).rejects.toThrow("REFERENCE_REQUIRED");
    const paid = await pay(c.cashier.user, c.org, approved, "mobile_money", "orange", "OM2612.77");
    expect(paid).toMatchObject({ status: "paid", method: "mobile_money", in_register: false, can_pay: false });
    await expect(pay(c.cashier.user, c.org, paid, "cash")).rejects.toThrow("INVALID_TRANSITION");

    // Who sees what: the cashier sees their own and approved ones to pay, not the owner's other requests.
    const pendingOwner = await create(c.owner, c.org, c.facility, c.fuel.id, 300);
    const mine = (await list(c.cashier.user, c.org)).map((x) => x.id);
    expect(mine).toEqual(expect.arrayContaining([e.id, rejected.id, withdrawn.id, ownersOwn.id]));
    expect(mine).not.toContain(pendingOwner.id);
    expect((await list(c.owner, c.org)).map((x) => x.id)).toContain(pendingOwner.id);
    await expect(list(c.reception.user, c.org)).rejects.toThrow("PERMISSION_DENIED");

    // Records cannot be changed directly; the audit has no description.
    await expect(asSuperuser("update expenses set amount_minor = 1 where id = $1", [e.id])).rejects.toThrow("IMMUTABLE_RECORD");
    await expect(asSuperuser("delete from expenses where id = $1", [e.id])).rejects.toThrow("IMMUTABLE_RECORD");
    const audit = await asSuperuser<{ action: string; summary: Record<string, unknown> }>(
      "select action, summary from audit_events where entity_id = $1 order by seq", [e.id]);
    expect(audit.rows.map((a) => a.action)).toEqual(["expense.create", "expense.approve", "expense.pay"]);
    expect(JSON.stringify(audit.rows)).not.toContain("groupe");
    // Other clinics.
    const other = await createClinic("Exp-Flow-Other");
    await expect(decide(other.owner, other.org, pendingOwner, true)).rejects.toThrow("NOT_FOUND");
  });
});

describe("journal and transaction register (07.01)", () => {
  it("payments, refunds, reversals and expenses post balanced entries that match the cash register", async () => {
    const c = await clinic("Exp-Journal");
    const consult = await call<{ id: string }>(c.owner, "select public.create_service($1, 'Consultation', null, 'consultation', 5000, $2) as r",
      [c.org, key()]);
    let n = 0;
    const invoice = async () => {
      const patient = await call<{ patient_id: string }>(c.reception.user,
        "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $4) as r",
        [c.org, c.facility, `Journal ${++n}`, key()]);
      const visit = await call<{ id: string }>(c.reception.user,
        "select public.check_in_patient($1, $2, $3, 'consultation', 'normal', 'doctor', null, null, $4) as r",
        [c.org, c.facility, patient.patient_id, key()]);
      let inv = await call<{ id: string; row_version: number }>(c.cashier.user, "select public.start_invoice($1, $2, $3) as r", [c.org, visit.id, key()]);
      inv = await call(c.cashier.user, "select public.add_invoice_item($1, $2, $3, $4, 1, $5) as r", [c.org, inv.id, inv.row_version, consult.id, key()]);
      return call<{ id: string; row_version: number }>(c.cashier.user, "select public.issue_invoice($1, $2, $3, $4) as r",
        [c.org, inv.id, inv.row_version, key()]);
    };
    const takePayment = async (parts: object[]) => {
      const inv = await invoice();
      const r = await call<{ receipt_id: string }>(c.cashier.user, "select public.record_payment($1, $2, $3, $4, $5) as r",
        [c.org, inv.id, inv.row_version, JSON.stringify(parts), key()]);
      return { inv, receipt: r.receipt_id };
    };
    const version = (id: string) => asSuperuser<{ row_version: number }>("select row_version from invoices where id = $1", [id])
      .then((r) => r.rows[0]!.row_version);
    const adjust = async (invoiceId: string, kind: string, amount: number | null, method: string | null, receipt: string | null) => {
      const a = await call<{ id: string }>(c.cashier.user,
        "select public.request_adjustment($1, $2, $3, $4, $5, 'Erreur de saisie', $6, null, null, $7, $8) as r",
        [c.org, invoiceId, await version(invoiceId), kind, amount, method, receipt, key()]);
      await call(c.owner, "select public.decide_adjustment($1, $2, true, null, $3) as r", [c.org, a.id, key()]);
    };

    const session = await call<Session>(c.cashier.user, "select public.open_cash_session($1, $2, 5000, null, $3) as r",
      [c.org, c.facility, key()]);
    await takePayment([{ method: "cash", amount_minor: 2000 }, { method: "mobile_money", amount_minor: 3000, provider: "mtn", reference: "MP1.22" }]);
    const refunded = await takePayment([{ method: "cash", amount_minor: 5000 }]);
    await adjust(refunded.inv.id, "refund", 1000, "cash", null);
    const reversed = await takePayment([{ method: "cash", amount_minor: 4000 }, { method: "card", amount_minor: 1000 }]);
    await adjust(reversed.inv.id, "reversal", null, null, reversed.receipt);
    const expense = await decide(c.owner, c.org, await create(c.cashier.user, c.org, c.facility, c.fuel.id, 2500), true);
    const paid = await pay(c.cashier.user, c.org, expense, "cash");
    expect(paid.in_register).toBe(true);

    // The register: expected = 5 000 + (2 000 + 5 000 + 4 000) − 1 000 refund − 4 000 reversed − 2 500 expense = 8 500.
    const s = await call<Session>(c.owner, "select public.get_cash_session($1, $2) as r", [c.org, session.id]);
    expect(s).toMatchObject({ cash_in_minor: 11000, cash_out_minor: 7500, expected_minor: 8500 });
    expect(s.expense_list).toEqual([expect.objectContaining({ expense_number: paid.expense_number, amount_minor: 2500 })]);

    // The journal: every entry balanced; the reversal takes cash first; the expense carries its category.
    const r = await register(c.owner, c.org);
    expect(r.count).toBe(8); // 5 payment parts, 1 refund, 1 reversal, 1 expense
    for (const e of r.entries) {
      expect(e.lines.reduce((a, l) => a + Number(l.debit_minor), 0)).toBe(e.lines.reduce((a, l) => a + Number(l.credit_minor), 0));
    }
    const reversal = r.entries.find((e) => e.kind === "reversal")!;
    expect(reversal.lines).toEqual(expect.arrayContaining([expect.objectContaining({ account: "cash", credit_minor: 4000 }),
      expect.objectContaining({ account: "card", credit_minor: 1000 })]));
    expect(r.entries.find((e) => e.kind === "expense")!.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ account: "expenses", debit_minor: 2500, category_name: "Transport" })]));
    expect(r.totals.cash).toEqual({ debit_minor: 11000, credit_minor: 7500 });
    expect(r.totals.mobile_money).toEqual({ debit_minor: 3000, credit_minor: 0 });
    expect(r.totals.patient_revenue).toEqual({ debit_minor: 5000, credit_minor: 15000 });

    // Exit criterion: the closed register equals its journal cash lines.
    const closed = await call<Session>(c.cashier.user, "select public.close_cash_session($1, $2, $3, 8500, null, $4) as r",
      [c.org, session.id, (await call<{ open: Session }>(c.cashier.user, "select public.get_my_cash_session($1, $2) as r",
        [c.org, c.facility])).open.row_version, key()]);
    const journalCash = await asSuperuser<{ debit: string; credit: string }>(
      `select sum(l.debit_minor) as debit, sum(l.credit_minor) as credit from journal_lines l
       join journal_entries j on j.id = l.entry_id where j.cash_session_id = $1 and l.account = 'cash'`, [session.id]);
    expect({ in: Number(journalCash.rows[0]!.debit), out: Number(journalCash.rows[0]!.credit) })
      .toEqual({ in: closed.cash_in_minor, out: closed.cash_out_minor });

    // The database refuses an unbalanced entry and any change.
    await expect(asSuperuser(`do $$ declare e uuid; begin
        insert into journal_entries (organization_id, facility_id, kind, source_id, currency, occurred_at)
          values ('${c.org}', '${c.facility}', 'expense', gen_random_uuid(), 'XAF', now()) returning id into e;
        insert into journal_lines (organization_id, entry_id, account, debit_minor) values ('${c.org}', e, 'cash', 100);
        insert into journal_lines (organization_id, entry_id, account, credit_minor) values ('${c.org}', e, 'expenses', 90);
      end $$`)).rejects.toThrow("UNBALANCED_ENTRY");
    await expect(asSuperuser("update journal_lines set debit_minor = 1 where organization_id = $1", [c.org])).rejects.toThrow();
    await expect(asSuperuser("delete from journal_entries where organization_id = $1", [c.org])).rejects.toThrow();

    // Only the owner reads the register.
    await expect(register(c.cashier.user, c.org)).rejects.toThrow("PERMISSION_DENIED");
    await expect(register(c.admin.user, c.org)).rejects.toThrow("PERMISSION_DENIED");
    const other = await createClinic("Exp-Journal-Other");
    expect((await register(other.owner, other.org)).count).toBe(0);
    await expect(call(other.owner, "select public.transaction_register($1, $2, (now() at time zone 'Africa/Douala')::date, (now() at time zone 'Africa/Douala')::date) as r", [other.org, c.facility]))
      .rejects.toThrow("NOT_FOUND");
  });
});
