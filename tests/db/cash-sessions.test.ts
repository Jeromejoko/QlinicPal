import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Finance group 15: cash registers: open, close, reconcile, discrepancies (07.05-07.08). Synthetic people only.
interface Invoice { id: string; row_version: number }
interface Part { method: string; amount_minor: number; provider?: string; reference?: string }
interface Session { id: string; status: string; row_version: number; opening_float_minor: number; receipts: number;
  cash_in_minor: number | null; cash_out_minor: number | null; expected_minor: number | null; counted_minor: number | null;
  difference_minor: number | null; other_methods: Record<string, number> | null; cashier_name: string; mine: boolean;
  close_note: string | null; reconcile_note: string | null; reconciled_by_name: string | null; can_reconcile?: boolean;
  receipt_list?: { receipt_number: string; cash_minor: number; reversed: boolean; reversed_after_close: boolean }[] | null;
  refund_list?: { amount_minor: number }[] | null }
interface Discrepancies { cashiers: { cashier_name: string; sessions: number; short_minor: number; over_minor: number;
  to_check: number; with_difference: number }[]; differences: Session[]; left_open: Session[];
  outside: { receipt_number: string; cash_minor: number; received_by_name: string }[] }

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const register = (user: string, org: string, facility: string, family: string) =>
  call<{ patient_id: string }>(user,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $4) as r",
    [org, facility, family, key()]).then((r) => r.patient_id);
const checkIn = (user: string, org: string, facility: string, patient: string) =>
  call<{ id: string }>(user, "select public.check_in_patient($1, $2, $3, 'consultation', 'normal', 'doctor', null, null, $4) as r",
    [org, facility, patient, key()]).then((r) => r.id);
const open = (user: string, org: string, facility: string, float: number, note: string | null = null, idem = key()) =>
  call<Session>(user, "select public.open_cash_session($1, $2, $3, $4, $5) as r", [org, facility, float, note, idem]);
const mine = (user: string, org: string, facility: string) =>
  call<{ open: Session | null; last: Session | null }>(user, "select public.get_my_cash_session($1, $2) as r", [org, facility]);
const close = (user: string, org: string, s: Session, counted: number, note: string | null = null) =>
  call<Session>(user, "select public.close_cash_session($1, $2, $3, $4, $5, $6) as r", [org, s.id, s.row_version, counted, note, key()]);
const one = (user: string, org: string, id: string) => call<Session>(user, "select public.get_cash_session($1, $2) as r", [org, id]);
const list = (user: string, org: string, facility: string | null = null) =>
  call<{ sessions: Session[] }>(user, "select public.list_cash_sessions($1, $2, current_date - 1, current_date + 1) as r",
    [org, facility]).then((r) => r.sessions);
const reconcile = (user: string, org: string, s: Session, note: string | null = null) =>
  call<Session>(user, "select public.reconcile_cash_session($1, $2, $3, $4, $5) as r", [org, s.id, s.row_version, note, key()]);
const discrepancies = (user: string, org: string, facility: string | null = null) =>
  call<Discrepancies>(user, "select public.cash_discrepancies($1, $2, current_date - 1, current_date + 1) as r", [org, facility]);

async function clinic(label: string) {
  const c = await createClinic(label);
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carl Cashier");
  const cashier2 = await addStaff(c.owner, c.org, ["cashier"], "Cora Caisse");
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const consult = await call<{ id: string }>(c.owner, "select public.create_service($1, 'Consultation', null, 'consultation', 5000, $2) as r",
    [c.org, key()]);
  let n = 0;
  /** A new patient, visit and issued invoice of 5 000 (a patient has one open visit at a time). */
  async function invoice(by = cashier.user): Promise<Invoice> {
    const patient = await register(reception.user, c.org, c.facility, `Patient ${++n}`);
    const visit = await checkIn(reception.user, c.org, c.facility, patient);
    let inv = await call<Invoice>(by, "select public.start_invoice($1, $2, $3) as r", [c.org, visit, key()]);
    inv = await call<Invoice>(by, "select public.add_invoice_item($1, $2, $3, $4, 1, $5) as r", [c.org, inv.id, inv.row_version, consult.id, key()]);
    return call<Invoice>(by, "select public.issue_invoice($1, $2, $3, $4) as r", [c.org, inv.id, inv.row_version, key()]);
  }
  const pay = (by: string, inv: Invoice, parts: Part[]) =>
    call<{ receipt_id: string; receipt_number: string; invoice: Invoice }>(by, "select public.record_payment($1, $2, $3, $4, $5) as r",
      [c.org, inv.id, inv.row_version, JSON.stringify(parts), key()]);
  const version = (id: string) => asSuperuser<{ row_version: number }>("select row_version from invoices where id = $1", [id])
    .then((r) => r.rows[0]!.row_version);
  const ask = async (by: string, invoiceId: string, kind: string, o: { amount?: number; method?: string; receipt?: string }) =>
    call<{ id: string }>(by, "select public.request_adjustment($1, $2, $3, $4, $5, 'Erreur de saisie', $6, null, null, $7, $8) as r",
      [c.org, invoiceId, await version(invoiceId), kind, o.amount ?? null, o.method ?? null, o.receipt ?? null, key()]);
  const approve = (adjustment: string) =>
    call<unknown>(c.owner, "select public.decide_adjustment($1, $2, true, null, $3) as r", [c.org, adjustment, key()]);
  return { ...c, cashier, cashier2, reception, invoice, pay, ask, approve };
}

describe("opening a register (07.05)", () => {
  it("a cashier opens one register per site; others cannot", async () => {
    const c = await clinic("Cash-Open");
    const s = await open(c.cashier.user, c.org, c.facility, 10000, "Fonds de caisse");
    expect(s).toMatchObject({ status: "open", opening_float_minor: 10000, receipts: 0, expected_minor: null, mine: true });
    await expect(open(c.cashier.user, c.org, c.facility, 0)).rejects.toThrow("SESSION_ALREADY_OPEN");
    await expect(open(c.cashier2.user, c.org, c.facility, -1)).rejects.toThrow("INVALID_AMOUNT");
    await open(c.cashier2.user, c.org, c.facility, 0); // another cashier: their own register
    await expect(open(c.reception.user, c.org, c.facility, 0)).rejects.toThrow("PERMISSION_DENIED");
    // ADR 0006: the owner may take the till too, with their own register (closed and reconciled by someone else).
    expect((await open(c.owner, c.org, c.facility, 0)).mine).toBe(true);
    // Same key, same answer.
    const idem = key();
    const other = await createClinic("Cash-Open-Other");
    const otherCashier = await addStaff(other.owner, other.org, ["cashier"], "Olga Other");
    const a = await open(otherCashier.user, other.org, other.facility, 500, null, idem);
    expect((await open(otherCashier.user, other.org, other.facility, 500, null, idem)).id).toBe(a.id);
    // Other clinics: not this site, not this register.
    await expect(open(otherCashier.user, other.org, c.facility, 0)).rejects.toThrow("NOT_FOUND");
    await expect(one(otherCashier.user, other.org, s.id)).rejects.toThrow("NOT_FOUND");
    await expect(one(c.cashier2.user, c.org, s.id)).rejects.toThrow("NOT_FOUND");
    const audit = await asSuperuser<{ action: string; summary: object }>(
      "select action, summary from audit_events where entity_id = $1", [s.id]);
    expect(audit.rows).toEqual([{ action: "cash_session.open", summary: { opening_float_minor: 10000 } }]);
  });
});

describe("closing a register (07.06)", () => {
  it("payments, refunds and reversals make the expected cash; the count is blind; a difference needs a note", async () => {
    const c = await clinic("Cash-Close");
    const s = await open(c.cashier.user, c.org, c.facility, 10000);
    // Cash 5 000; mixed 2 000 cash + 3 000 Mobile Money; another cashier's payment stays out.
    await c.pay(c.cashier.user, await c.invoice(), [{ method: "cash", amount_minor: 5000 }]);
    const mixed = await c.pay(c.cashier.user, await c.invoice(), [{ method: "cash", amount_minor: 2000 },
      { method: "mobile_money", amount_minor: 3000, provider: "mtn", reference: "MP2612.1" }]);
    await c.pay(c.cashier2.user, await c.invoice(c.cashier2.user), [{ method: "cash", amount_minor: 5000 }]);
    // A cash refund of 1 000 asked by this cashier; a reversal of a 5 000 cash receipt entered by mistake.
    const refunded = await c.invoice();
    await c.pay(c.cashier.user, refunded, [{ method: "cash", amount_minor: 5000 }]);
    await c.approve((await c.ask(c.cashier.user, refunded.id, "refund", { amount: 1000, method: "cash" })).id);
    const mistaken = await c.invoice();
    const wrong = await c.pay(c.cashier.user, mistaken, [{ method: "cash", amount_minor: 5000 }]);
    await c.approve((await c.ask(c.cashier.user, mistaken.id, "reversal", { receipt: wrong.receipt_id })).id);

    // Blind while open: the cashier sees how many receipts, not the cash expected.
    const now = (await mine(c.cashier.user, c.org, c.facility)).open!;
    expect(now).toMatchObject({ receipts: 4, expected_minor: null, cash_in_minor: null });
    expect(await one(c.cashier.user, c.org, s.id)).toMatchObject({ expected_minor: null, receipt_list: null });
    // The owner sees it as it stands.
    expect(await one(c.owner, c.org, s.id)).toMatchObject({ cash_in_minor: 17000, cash_out_minor: 6000, expected_minor: 21000 });

    await expect(close(c.cashier.user, c.org, now, 20500)).rejects.toThrow("REASON_REQUIRED");
    await expect(close(c.cashier.user, c.org, now, -5, "x")).rejects.toThrow("INVALID_AMOUNT");
    await expect(close(c.cashier2.user, c.org, now, 21000)).rejects.toThrow("NOT_FOUND");
    await expect(close(c.cashier.user, c.org, { ...now, row_version: 9 }, 21000)).rejects.toThrow("CONFLICT");
    const closed = await close(c.cashier.user, c.org, now, 20500, "Erreur de monnaie");
    expect(closed).toMatchObject({ status: "closed", counted_minor: 20500, expected_minor: 21000, difference_minor: -500,
      cash_in_minor: 17000, cash_out_minor: 6000, other_methods: { mobile_money: 3000 }, close_note: "Erreur de monnaie" });
    await expect(close(c.cashier.user, c.org, closed, 20500, "Encore")).rejects.toThrow("INVALID_TRANSITION");
    expect((await mine(c.cashier.user, c.org, c.facility))).toMatchObject({ open: null, last: { id: s.id, difference_minor: -500 } });

    // After closing, the cashier's receipts go outside the register; the frozen figures do not move.
    await c.pay(c.cashier.user, await c.invoice(), [{ method: "cash", amount_minor: 5000 }]);
    const after = await one(c.owner, c.org, s.id);
    expect(after).toMatchObject({ expected_minor: 21000, receipts: 4 });
    expect(after.receipt_list!.map((r) => r.receipt_number)).toContain(mixed.receipt_number);
    expect(after.receipt_list!.find((r) => r.reversed)).toMatchObject({ cash_minor: 5000, reversed_after_close: false });
    expect(after.refund_list).toEqual([expect.objectContaining({ amount_minor: 1000 })]);

    // The database refuses changes to closed figures and deletion.
    await expect(asSuperuser("update cash_sessions set counted_minor = 21000 where id = $1", [s.id])).rejects.toThrow("IMMUTABLE_RECORD");
    await expect(asSuperuser("delete from cash_sessions where id = $1", [s.id])).rejects.toThrow("IMMUTABLE_RECORD");
    const audit = await asSuperuser<{ summary: object }>(
      "select summary from audit_events where entity_id = $1 and action = 'cash_session.close'", [s.id]);
    expect(audit.rows[0]!.summary).toEqual({ expected_minor: 21000, counted_minor: 20500, difference_minor: -500 });
  });

  it("an exact count needs no note", async () => {
    const c = await clinic("Cash-Exact");
    const s = await open(c.cashier.user, c.org, c.facility, 2000);
    await c.pay(c.cashier.user, await c.invoice(), [{ method: "cash", amount_minor: 5000 }]);
    expect(await close(c.cashier.user, c.org, s, 7000)).toMatchObject({ difference_minor: 0, close_note: null });
  });
});

describe("reconciliation and discrepancies (07.07, 07.08)", () => {
  it("the owner checks closed registers, with a note on a difference, never their own", async () => {
    const c = await clinic("Cash-Reconcile");
    const ownerCashier = await addStaff(c.owner, c.org, ["owner", "cashier"], "Odile Owner");
    const short = await close(c.cashier.user, c.org, await open(c.cashier.user, c.org, c.facility, 3000), 2000, "Billet manquant");
    const exact = await close(c.cashier2.user, c.org, await open(c.cashier2.user, c.org, c.facility, 1000), 1000);
    const own = await close(ownerCashier.user, c.org, await open(ownerCashier.user, c.org, c.facility, 500), 800, "Surplus inconnu");
    const stillOpen = await open(c.cashier.user, c.org, c.facility, 0);

    // Who sees what.
    expect((await list(c.cashier.user, c.org)).map((s) => s.id).sort()).toEqual([short.id, stillOpen.id].sort());
    expect(await list(c.owner, c.org)).toHaveLength(4);
    await expect(list(c.reception.user, c.org)).rejects.toThrow("PERMISSION_DENIED");
    expect((await one(c.owner, c.org, short.id)).can_reconcile).toBe(true);
    expect((await one(ownerCashier.user, c.org, own.id)).can_reconcile).toBe(false);

    await expect(reconcile(c.owner, c.org, short)).rejects.toThrow("REASON_REQUIRED");
    await expect(reconcile(c.cashier2.user, c.org, short, "ok")).rejects.toThrow("PERMISSION_DENIED");
    await expect(reconcile(c.owner, c.org, stillOpen, "Pas fermée")).rejects.toThrow("INVALID_TRANSITION");
    await expect(reconcile(ownerCashier.user, c.org, own, "Je valide")).rejects.toThrow("SELF_APPROVAL");
    const checked = await reconcile(c.owner, c.org, short, "Retenue sur salaire");
    expect(checked).toMatchObject({ status: "reconciled", reconcile_note: "Retenue sur salaire", can_reconcile: false });
    await expect(reconcile(c.owner, c.org, checked, "Encore")).rejects.toThrow("INVALID_TRANSITION");
    expect(await reconcile(ownerCashier.user, c.org, exact)).toMatchObject({ status: "reconciled", reconcile_note: null });
    await expect(asSuperuser("update cash_sessions set reconcile_note = 'x' where id = $1", [short.id])).rejects.toThrow("IMMUTABLE_RECORD");

    // Discrepancies: per cashier, the differences, a register left open, cash taken outside a register.
    await asSuperuser("alter table cash_sessions disable trigger cash_sessions_protect");
    await asSuperuser("update cash_sessions set opened_at = now() - interval '30 hours' where id = $1", [stillOpen.id]);
    await asSuperuser("alter table cash_sessions enable trigger cash_sessions_protect");
    await c.pay(c.cashier2.user, await c.invoice(c.cashier2.user), [{ method: "cash", amount_minor: 4000 },
      { method: "card", amount_minor: 1000 }]);
    await c.pay(c.cashier2.user, await c.invoice(c.cashier2.user), [{ method: "card", amount_minor: 5000 }]); // no cash: not listed
    const d = await discrepancies(c.owner, c.org);
    expect(d.cashiers.find((x) => x.cashier_name === "Carl Cashier")).toMatchObject({ sessions: 1, short_minor: 1000, over_minor: 0, to_check: 0 });
    expect(d.cashiers.find((x) => x.cashier_name === "Odile Owner")).toMatchObject({ over_minor: 300, to_check: 1, with_difference: 1 });
    expect(d.differences.map((s) => s.id).sort()).toEqual([short.id, own.id].sort());
    expect(d.left_open.map((s) => s.id)).toEqual([stillOpen.id]);
    expect(d.outside).toEqual([expect.objectContaining({ cash_minor: 4000, received_by_name: "Cora Caisse" })]);
    await expect(discrepancies(c.cashier.user, c.org)).rejects.toThrow("PERMISSION_DENIED");
    await expect(call(c.owner, "select public.cash_discrepancies($1, null, current_date - 400, current_date) as r", [c.org]))
      .rejects.toThrow("INVALID_DATES");
    const other = await createClinic("Cash-Reconcile-Other");
    await expect(discrepancies(other.owner, other.org, c.facility)).rejects.toThrow("NOT_FOUND");
    await expect(reconcile(other.owner, other.org, own, "x y z")).rejects.toThrow("NOT_FOUND");
  });
});
