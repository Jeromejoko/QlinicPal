import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// 11.01 part 2: pharmacy counter sales (no prescription, no patient). Synthetic buyers, medicines and batches only.
interface SaleLine { line_id: string; item_name: string; quantity: number; returned: number; refund_due_minor: number;
  batches: { batch_number: string; quantity: number }[] }
interface Sale { sale_id: string; invoice_id: string; invoice_number: string; invoice_status: string; state: string;
  total_minor: number; paid_minor: number; buyer_name: string | null; lines: SaleLine[]; refund_due_minor?: number }
interface Invoice { id: string; row_version: number; status: string; kind: string; total_minor: number; due_minor: number }

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);

async function clinic(label: string) {
  const c = await createClinic(label);
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nadia Nurse");
  // Task 23: only the pharmacist (and the owner) sells and hands over, so the pharmacy keeper holds both roles.
  const store = await addStaff(c.owner, c.org, ["pharmacist", "inventory_officer"], "Pierre Pharmacie");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carine Caisse");
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Dr Daniel");
  const setup = await call<{ categories: { id: string; name: string }[] }>(store.user, "select public.list_stock_setup($1) as r", [c.org]);
  const medicines = setup.categories.find((x) => x.name === "Médicaments")!.id;
  const item = (name: string) => call<{ id: string }>(store.user,
    "select public.save_inventory_item($1, null, null, $2, $3, null, 'comprimé', true, 0, false, $4) as r",
    [c.org, medicines, name, key()]).then((r) => r.id);
  const location = (name: string, kind: string) => call<{ id: string }>(store.user,
    "select public.save_stock_location($1, $2, null, null, $3, $4, null, false, $5) as r",
    [c.org, c.facility, name, kind, key()]).then((r) => r.id);
  const pharmacy = await location("Pharmacie", "pharmacy");
  const para = await item("Paracétamol 500 mg comprimé");
  const ors = await item("Sels de réhydratation sachet");
  const gloves = await item("Gants d'examen");
  const receive = (it: string, qty: number, batch: string, expiry: string) =>
    call(store.user, "select public.receive_stock($1, $2, $3, $4, $5, $6::date, null, null, null, null, $7) as r",
      [c.org, pharmacy, it, qty, batch, expiry, key()]);
  await receive(para, 5, "PAR-EARLY", "2031-01-31");
  await receive(para, 20, "PAR-LATE", "2032-06-30");
  await receive(ors, 10, "SRO-1", "2031-12-31");
  await receive(gloves, 100, "GNT-1", "2033-01-31");
  // Paracetamol 50 FCFA a tablet, ORS 300 a sachet. Gloves have no price: not for sale.
  const price = async (it: string, name: string, amount: number) => {
    const s = await call<{ id: string }>(c.owner, "select public.create_service($1, $2, null, 'medication', $3, $4) as r",
      [c.org, name, amount, key()]);
    await call(store.user, "select public.link_item_service($1, $2, $3, $4) as r", [c.org, it, s.id, key()]);
  };
  await price(para, "Paracétamol 500 mg", 50);
  await price(ors, "SRO sachet", 300);
  return { ...c, nurse, store, cashier, reception, doctor, pharmacy, para, ors, gloves, location };
}
type Clinic = Awaited<ReturnType<typeof clinic>>;

const sell = (user: string, c: Clinic, lines: unknown[], buyer: string | null = null, phone: string | null = null, location = c.pharmacy) =>
  call<Sale>(user, "select public.create_counter_sale($1, $2, $3, $4, $5, $6) as r",
    [c.org, location, JSON.stringify(lines), buyer, phone, key()]);
const handOver = (user: string, c: Clinic, sale: string, idem = key()) =>
  call<Sale>(user, "select public.hand_over_counter_sale($1, $2, $3) as r", [c.org, sale, idem]);
const cancel = (user: string, c: Clinic, sale: string, reason = "Le client est parti") =>
  call<Sale>(user, "select public.cancel_counter_sale($1, $2, $3, $4) as r", [c.org, sale, reason, key()]);
const bring = (user: string, c: Clinic, line: string, qty: number, restock: boolean) =>
  call<Sale>(user, "select public.return_counter_sale($1, $2, $3, $4, 'Erreur de produit', $5) as r", [c.org, line, qty, restock, key()]);
const bill = (user: string, c: Clinic, invoice: string) =>
  call<{ invoice: Invoice; state: string; receipts: { id: string }[] }>(user, "select public.get_counter_bill($1, $2) as r", [c.org, invoice]);
const pay = async (user: string, c: Clinic, invoice: string, amount: number) => {
  const b = await bill(user, c, invoice);
  return call<{ receipt_id: string }>(user, "select public.record_payment($1, $2, $3, $4, $5) as r",
    [c.org, invoice, b.invoice.row_version, JSON.stringify([{ method: "cash", amount_minor: amount }]), key()]);
};
const onHand = (location: string, item: string) =>
  asSuperuser<{ q: string }>("select coalesce(sum(quantity), 0) as q from public.stock_movements where location_id = $1 and item_id = $2",
    [location, item]).then((r) => Number(r.rows[0]!.q));
const range = () => {
  const d = new Date();
  const from = new Date(d.getTime() - 2 * 86400000).toISOString().slice(0, 10);
  const to = new Date(d.getTime() + 2 * 86400000).toISOString().slice(0, 10);
  return [from, to] as const;
};

describe("counter sales (11.01 part 2)", () => {
  it("sells, is paid at the cashier, then hands over first-to-expire-first; the receipt has no patient", async () => {
    const c = await clinic("Sale-Flow");
    const sale = await sell(c.store.user, c, [{ item_id: c.para, quantity: 8 }, { item_id: c.ors, quantity: 2 }],
      "  Client   Passant ", "+237690000001");
    // 8 × 50 + 2 × 300, issued at once with a number; no visit, no patient; nothing has left the shelf.
    expect(sale).toMatchObject({ state: "to_pay", invoice_status: "issued", total_minor: 1000, buyer_name: "Client Passant" });
    expect(sale.invoice_number).toBeTruthy();
    const row = await asSuperuser<{ kind: string; visit_id: string | null; patient_id: string | null }>(
      "select kind, visit_id, patient_id from public.invoices where id = $1", [sale.invoice_id]);
    expect(row.rows[0]).toEqual({ kind: "counter", visit_id: null, patient_id: null });
    expect(await onHand(c.pharmacy, c.para)).toBe(25);

    // Not paid: no hand-over.
    await expect(handOver(c.store.user, c, sale.sale_id)).rejects.toThrow("NOT_PAID");

    // The cashier sees it in the counter list and in the unpaid list, and takes the money as for any bill.
    const list = await call<{ invoice_id: string; state: string; due_minor: number }[]>(c.cashier.user,
      "select public.list_counter_bills($1, $2) as r", [c.org, c.facility]);
    expect(list).toEqual([expect.objectContaining({ invoice_id: sale.invoice_id, state: "to_pay", due_minor: 1000 })]);
    const unpaid = await asUser<{ invoice_id: string; invoice_kind: string; patient_id: string | null }>(c.cashier.user,
      "select * from public.list_unpaid_invoices($1)", [c.org]);
    expect(unpaid.rows).toEqual([expect.objectContaining({ invoice_id: sale.invoice_id, invoice_kind: "counter", patient_id: null })]);
    await pay(c.cashier.user, c, sale.invoice_id, 400);
    await expect(handOver(c.store.user, c, sale.sale_id)).rejects.toThrow("NOT_PAID");
    const paid = await pay(c.cashier.user, c, sale.invoice_id, 600);
    const receipt = await call<{ patient: unknown; counter_sale: boolean; buyer_name: string; invoices: { kind: string }[] }>(
      c.cashier.user, "select public.get_receipt($1, $2) as r", [c.org, paid.receipt_id]);
    expect(receipt).toMatchObject({ patient: null, counter_sale: true, buyer_name: "Client Passant", invoices: [{ kind: "counter" }] });
    expect((await bill(c.cashier.user, c, sale.invoice_id)).state).toBe("paid");

    // Hand over: 8 tablets = the 5 of the early batch, then 3 of the late one. Once only (and safe to retry).
    const idem = key();
    const given = await handOver(c.owner, c, sale.sale_id, idem);
    expect(given.state).toBe("handed_over");
    expect(given.lines[0]!.batches).toEqual([
      expect.objectContaining({ batch_number: "PAR-EARLY", quantity: 5 }),
      expect.objectContaining({ batch_number: "PAR-LATE", quantity: 3 })]);
    expect(await handOver(c.owner, c, sale.sale_id, idem)).toEqual(given);
    await expect(handOver(c.store.user, c, sale.sale_id)).rejects.toThrow("ALREADY_HANDED_OVER");
    expect(await onHand(c.pharmacy, c.para)).toBe(17);
    expect(await onHand(c.pharmacy, c.ors)).toBe(8);

    // The pharmacy's list shows it.
    const [from, to] = range();
    const mine = await call<Sale[]>(c.store.user, "select public.list_counter_sales($1, $2, $3, $4) as r", [c.org, c.facility, from, to]);
    expect(mine.map((s) => [s.sale_id, s.state])).toEqual([[sale.sale_id, "handed_over"]]);

    // Audit: counts and amounts only, never the medicine names.
    const audit = await asSuperuser<{ action: string; details: Record<string, unknown> }>(
      "select action, summary as details from public.audit_events where organization_id = $1 and action like 'counter_sale.%' order by seq", [c.org]);
    expect(audit.rows.map((a) => a.action)).toEqual(["counter_sale.create", "counter_sale.hand_over"]);
    expect(audit.rows[0]!.details).toMatchObject({ lines: 2, total_minor: 1000, buyer_given: true });
    expect(JSON.stringify(audit.rows)).not.toContain("Paracétamol");
    expect(JSON.stringify(audit.rows)).not.toContain("Client Passant");
  });

  it("refuses what it cannot sell: no price, not enough stock, fractions, a store, too many lines, bad buyer details", async () => {
    const c = await clinic("Sale-Refuse");
    await expect(sell(c.store.user, c, [{ item_id: c.gloves, quantity: 1 }])).rejects.toThrow("NO_PRICE");
    await expect(sell(c.store.user, c, [{ item_id: c.ors, quantity: 11 }])).rejects.toThrow("INSUFFICIENT_STOCK");
    await expect(sell(c.store.user, c, [{ item_id: c.para, quantity: 1.5 }])).rejects.toThrow("WHOLE_UNITS");
    await expect(sell(c.store.user, c, [{ item_id: c.para, quantity: 0 }])).rejects.toThrow("INVALID_QUANTITY");
    await expect(sell(c.store.user, c, [{ item_id: c.para, quantity: 1 }, { item_id: c.para, quantity: 2 }])).rejects.toThrow("INVALID_REQUEST");
    await expect(sell(c.store.user, c, [])).rejects.toThrow("INVALID_REQUEST");
    await expect(sell(c.store.user, c, Array.from({ length: 31 }, () => ({ item_id: c.para, quantity: 1 })))).rejects.toThrow("TOO_MANY_LINES");
    await expect(sell(c.store.user, c, [{ item_id: c.para, quantity: 1 }], "X")).rejects.toThrow("INVALID_NAME");
    await expect(sell(c.store.user, c, [{ item_id: c.para, quantity: 1 }], null, "690000001")).rejects.toThrow("INVALID_PHONE");
    const store = await c.location("Magasin", "store");
    await expect(sell(c.store.user, c, [{ item_id: c.para, quantity: 1 }], null, null, store)).rejects.toThrow("NOT_A_PHARMACY");
    // Nothing half-made: no bill was left behind.
    const left = await asSuperuser<{ n: string }>("select count(*) as n from public.invoices where organization_id = $1", [c.org]);
    expect(Number(left.rows[0]!.n)).toBe(0);

    // Stock checked again at hand-over: sold, paid, but the shelf was emptied meanwhile → nothing moves.
    const sale = await sell(c.store.user, c, [{ item_id: c.ors, quantity: 6 }, { item_id: c.para, quantity: 1 }]);
    const other = await sell(c.store.user, c, [{ item_id: c.ors, quantity: 6 }]);
    await pay(c.cashier.user, c, sale.invoice_id, sale.total_minor);
    await pay(c.cashier.user, c, other.invoice_id, other.total_minor);
    await handOver(c.store.user, c, other.sale_id);
    await expect(handOver(c.store.user, c, sale.sale_id)).rejects.toThrow("INSUFFICIENT_STOCK");
    expect(await onHand(c.pharmacy, c.para)).toBe(25);
  });

  it("cancels an unpaid sale the same day; a paid one only through the usual request; a refunded one is not handed over", async () => {
    const c = await clinic("Sale-Cancel");
    const sale = await sell(c.store.user, c, [{ item_id: c.para, quantity: 2 }]);
    await expect(cancel(c.store.user, c, sale.sale_id, "x")).rejects.toThrow("REASON_REQUIRED");
    const gone = await cancel(c.store.user, c, sale.sale_id);
    expect(gone).toMatchObject({ state: "cancelled", invoice_status: "void", void_reason: "Le client est parti" });
    await expect(pay(c.cashier.user, c, sale.invoice_id, 100)).rejects.toThrow("INVOICE_NOT_PAYABLE");
    await expect(handOver(c.store.user, c, sale.sale_id)).rejects.toThrow("NOT_PAID");
    await expect(cancel(c.store.user, c, sale.sale_id)).rejects.toThrow("NOT_CANCELLABLE");

    // Paid in part: the pharmacy cannot cancel.
    const part = await sell(c.store.user, c, [{ item_id: c.ors, quantity: 1 }]);
    await pay(c.cashier.user, c, part.invoice_id, 100);
    await expect(cancel(c.owner, c, part.sale_id)).rejects.toThrow("NOT_CANCELLABLE");

    // Made yesterday (moved back in time for the test): the usual cancel request with approval.
    const old = await sell(c.store.user, c, [{ item_id: c.ors, quantity: 1 }]);
    await asSuperuser("alter table public.invoices disable trigger invoices_protect_issued");
    await asSuperuser("update public.invoices set issued_at = issued_at - interval '2 days' where id = $1", [old.invoice_id]);
    await asSuperuser("alter table public.invoices enable trigger invoices_protect_issued");
    await expect(cancel(c.store.user, c, old.sale_id)).rejects.toThrow("NOT_CANCELLABLE");
    const b = await bill(c.cashier.user, c, old.invoice_id);
    const adj = await call<{ id: string }>(c.cashier.user,
      "select public.request_adjustment($1, $2, $3, 'void', null, 'Client jamais revenu', null, null, null, null, $4) as r",
      [c.org, old.invoice_id, b.invoice.row_version, key()]);
    const pending = await asUser<{ invoice_kind: string; patient_id: string | null }>(c.owner, "select * from public.list_adjustments($1)", [c.org]);
    expect(pending.rows).toEqual([expect.objectContaining({ invoice_kind: "counter", patient_id: null })]);
    await call(c.owner, "select public.decide_adjustment($1, $2, true, null, $3) as r", [c.org, adj.id, key()]);
    expect((await bill(c.cashier.user, c, old.invoice_id)).state).toBe("cancelled");

    // Paid then refunded before hand-over (the buyer changed their mind): nothing to hand over.
    const back = await sell(c.store.user, c, [{ item_id: c.para, quantity: 1 }]);
    await pay(c.cashier.user, c, back.invoice_id, 50);
    const paidBill = await bill(c.cashier.user, c, back.invoice_id);
    const refund = await call<{ id: string }>(c.cashier.user,
      "select public.request_adjustment($1, $2, $3, 'refund', 50, 'Client a changé avis', 'cash', null, null, null, $4) as r",
      [c.org, back.invoice_id, paidBill.invoice.row_version, key()]);
    await call(c.owner, "select public.decide_adjustment($1, $2, true, null, $3) as r", [c.org, refund.id, key()]);
    expect((await bill(c.cashier.user, c, back.invoice_id)).state).toBe("refunded");
    await expect(handOver(c.store.user, c, back.sale_id)).rejects.toThrow("NOT_PAID");
  });

  it("takes medicine back after hand-over: on the shelf into its batch, or thrown away; shows the refund due", async () => {
    const c = await clinic("Sale-Return");
    const sale = await sell(c.store.user, c, [{ item_id: c.para, quantity: 8 }]);
    const line = sale.lines[0]!.line_id;
    await expect(bring(c.store.user, c, line, 1, true)).rejects.toThrow("INVALID_REQUEST");
    await pay(c.cashier.user, c, sale.invoice_id, 400);
    await handOver(c.store.user, c, sale.sale_id);
    // 3 back on the shelf: into the batch that expires last (PAR-LATE gave 3).
    const back = await bring(c.store.user, c, line, 3, true);
    expect(back.refund_due_minor).toBe(150);
    expect(back.lines[0]).toMatchObject({ returned: 3, refund_due_minor: 150 });
    expect(await onHand(c.pharmacy, c.para)).toBe(20);
    const late = await asSuperuser<{ q: string }>(`select sum(m.quantity) as q from public.stock_movements m join public.stock_lots l on l.id = m.lot_id
      where m.location_id = $1 and l.batch_number = 'PAR-LATE'`, [c.pharmacy]);
    expect(Number(late.rows[0]!.q)).toBe(20);
    // 2 thrown away: the bill is still owed back, the stock stays as it is.
    await bring(c.owner, c, line, 2, false);
    expect(await onHand(c.pharmacy, c.para)).toBe(20);
    await expect(bring(c.store.user, c, line, 4, false)).rejects.toThrow("RETURN_TOO_MUCH");
    // The batch recall lists the counter sale (net of what came back).
    const early = await asSuperuser<{ id: string }>("select id from public.stock_lots where batch_number = 'PAR-EARLY' and organization_id = $1", [c.org]);
    const recall = await call<{ recipients: unknown[]; counter_sales: { invoice_number: string; quantity: number }[] }>(c.store.user,
      "select public.list_batch_recipients($1, $2) as r", [c.org, early.rows[0]!.id]);
    expect(recall.recipients).toEqual([]);
    expect(recall.counter_sales).toEqual([expect.objectContaining({ invoice_number: sale.invoice_number, quantity: 5 })]);
  });

  it("counts counter sales in revenue, receivables, the statement and exports; visit bills are unchanged", async () => {
    const c = await clinic("Sale-Reports");
    const paid = await sell(c.store.user, c, [{ item_id: c.ors, quantity: 2 }]);
    await pay(c.cashier.user, c, paid.invoice_id, 600);
    const owed = await sell(c.store.user, c, [{ item_id: c.para, quantity: 4 }]);
    const [from, to] = range();
    const revenue = await call<{ totals: Record<string, number>; by_department: { name: string | null; counter: boolean; amount_minor: number }[] }>(
      c.owner, "select public.report_revenue($1, null, $2, $3) as r", [c.org, from, to]);
    expect(revenue.totals).toMatchObject({ invoices: 2, billed_minor: 800, paid_minor: 600 });
    expect(revenue.by_department).toEqual([{ name: null, counter: true, amount_minor: 800, invoices: 2 }]);
    const ar = await call<{ total_minor: number; invoices: { invoice_number: string; kind: string; patient_number: string | null }[] }>(
      c.owner, "select public.accounts_receivable($1, null) as r", [c.org]);
    expect(ar.total_minor).toBe(200);
    expect(ar.invoices).toEqual([expect.objectContaining({ invoice_number: owed.invoice_number, kind: "counter", patient_number: null })]);
    const statement = await call<Record<string, number>>(c.owner, "select public.finance_statement($1, null, $2, $3) as r", [c.org, from, to]);
    expect(statement).toMatchObject({ received_minor: 600 });
    const exported = await call<{ rows: unknown[][] }>(c.owner, "select public.export_finance($1, 'receivables', null, $2, $3) as r",
      [c.org, from, to]);
    expect(exported.rows).toEqual([[owed.invoice_number, null, expect.any(String), expect.any(String), 200, 0, 200]]);
  });

  it("is the pharmacist and the owner; the cashier pays; nurses and the storekeeper are refused; other roles and other clinics are refused; records never change", async () => {
    const c = await clinic("Sale-Who");
    const keeper = await addStaff(c.owner, c.org, ["inventory_officer"], "Ivan Magasin");
    for (const u of [c.cashier.user, c.reception.user, c.doctor.user, c.nurse.user, keeper.user]) {
      await expect(sell(u, c, [{ item_id: c.para, quantity: 1 }])).rejects.toThrow("PERMISSION_DENIED");
    }
    const sale = await sell(c.store.user, c, [{ item_id: c.para, quantity: 1 }]);
    // The pharmacy does not take money; the cashier does not hand over.
    await expect(pay(c.store.user, c, sale.invoice_id, 50)).rejects.toThrow("PERMISSION_DENIED");
    await pay(c.cashier.user, c, sale.invoice_id, 50);
    await expect(handOver(c.cashier.user, c, sale.sale_id)).rejects.toThrow("PERMISSION_DENIED");
    await expect(call(c.doctor.user, "select public.list_counter_bills($1, $2) as r", [c.org, c.facility])).rejects.toThrow("PERMISSION_DENIED");

    const other = await clinic("Sale-Other");
    await expect(handOver(other.store.user, { ...other }, sale.sale_id)).rejects.toThrow("NOT_FOUND");
    await expect(call(other.owner, "select public.get_counter_bill($1, $2) as r", [other.org, sale.invoice_id])).rejects.toThrow("NOT_FOUND");
    await expect(sell(other.store.user, other, [{ item_id: c.para, quantity: 1 }])).rejects.toThrow("ITEM_UNAVAILABLE");

    // Append-only, and a bill keeps what it is for.
    await handOver(c.store.user, c, sale.sale_id);
    for (const t of ["counter_sales", "counter_sale_lines", "counter_sale_handovers"]) {
      await expect(asSuperuser(`update public.${t} set organization_id = organization_id`)).rejects.toThrow();
      await expect(asSuperuser(`delete from public.${t}`)).rejects.toThrow();
    }
    await expect(asSuperuser("update public.invoices set kind = 'visit' where id = $1", [sale.invoice_id])).rejects.toThrow();
    await expect(asSuperuser("update public.invoices set buyer_name = 'Autre' where id = $1", [sale.invoice_id])).rejects.toThrow();
    // The browser cannot read the tables directly.
    await expect(asUser(c.store.user, "select * from public.counter_sales", [])).rejects.toThrow();
  });
});
