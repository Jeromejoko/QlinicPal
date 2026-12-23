import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Billing group C: outstanding balances (04.09) and billing history (04.13). Synthetic people only.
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

const unpaid = (user: string, org: string, facility: string | null = null) =>
  asUser<{ invoice_number: string; due_minor: string; family_name: string; facility_name: string; ticket_date: string; bill_open: boolean }>(user,
    "select * from public.list_unpaid_invoices($1, $2)", [org, facility]).then((r) => r.rows);
interface History { patient: { patient_number: string }; due_minor: number;
  invoices: { invoice_number: string | null; status: string; due_minor: number; facility_name: string; item_count: number }[];
  receipts: { receipt_number: string; total_minor: number; methods: string[] }[] }
const history = (user: string, org: string, patient: string) =>
  asUser<{ r: History }>(user, "select public.get_patient_billing($1, $2) as r", [org, patient]).then((r) => r.rows[0]!.r);

/** A visit of the patient with one issued invoice of the given service. */
async function billedVisit(c: Awaited<ReturnType<typeof clinic>>, patient: string, svc: string) {
  const visit = await checkIn(c.reception.user, c.org, c.facility, patient);
  return { visit: visit.id, inv: await bill(c, visit.id, svc) };
}
/** One issued invoice of the given service on an existing visit. */
async function bill(c: Awaited<ReturnType<typeof clinic>>, visit: string, svc: string) {
  let inv = await start(c.cashier.user, c.org, visit);
  inv = await addItem(c.cashier.user, c.org, inv, svc);
  return issue(c.cashier.user, c.org, inv);
}
const close = (visit: string) => asSuperuser("update visits set status = 'clinically_closed' where id = $1", [visit]);

describe("outstanding balances (04.09)", () => {
  it("lists every invoice still owed, oldest first, with open visit bills; paid invoices are left out", async () => {
    const c = await clinic("Bal-List");
    // The patient's first visit: issued, then partly paid.
    let first = await start(c.cashier.user, c.org, c.visit);
    first = await addItem(c.cashier.user, c.org, first, c.consult);
    first = await issue(c.cashier.user, c.org, first);
    await pay(c.cashier.user, c.org, first, [{ method: "cash", amount_minor: 2000 }]);
    await close(c.visit);
    // A second patient: one invoice paid in full, another visit with only a draft.
    const bravo = await register(c.reception.user, c.org, c.facility, "Bravo");
    const paid = await billedVisit(c, bravo, c.dressing);
    await pay(c.cashier.user, c.org, paid.inv, [{ method: "cash", amount_minor: 1500 }]);
    await close(paid.visit);
    const charlie = await register(c.reception.user, c.org, c.facility, "Charlie");
    const draftVisit = await checkIn(c.reception.user, c.org, c.facility, charlie);
    await addItem(c.cashier.user, c.org, await start(c.cashier.user, c.org, draftVisit.id), c.consult);
    // A third, issued later and not paid at all.
    const delta = await register(c.reception.user, c.org, c.facility, "Delta");
    const later = await billedVisit(c, delta, c.dressing);

    const rows = await unpaid(c.cashier.user, c.org);
    // UAT-12: Charlie's open (draft) visit bill is owed too, flagged "bill open", as the queue's Pay tag counts it.
    expect(rows.map((r) => [r.family_name, Number(r.due_minor), r.bill_open])).toEqual(
      [["Alpha", 3000, false], ["Charlie", 5000, true], ["Delta", 1500, false]]);
    expect(rows[2]!.invoice_number).toBe(later.inv.invoice_number);
    // The owner sees the same; one site only works too.
    expect(await unpaid(c.owner, c.org, c.facility)).toHaveLength(3);
  });

  it("is limited to the full billing view, the person's sites and the clinic", async () => {
    const c = await clinic("Bal-Perm");
    await bill(c, c.visit, c.consult);
    for (const who of [c.reception.user, c.nurse.user, c.doctor.user]) {
      await expect(unpaid(who, c.org)).rejects.toThrow("PERMISSION_DENIED");
    }
    const intruder = await clinic("Bal-Other");
    await expect(unpaid(intruder.cashier.user, c.org)).rejects.toThrow("PERMISSION_DENIED");

    const site2 = (await asSuperuser<{ id: string }>(
      "insert into facilities (organization_id, name, code) values ($1, 'Annexe', 'ANX') returning id", [c.org])).rows[0]!.id;
    const other = await addStaff(c.owner, c.org, ["cashier"], "Annex Cashier");
    await asSuperuser("update memberships set all_facilities = false where id = $1", [other.membership]);
    await asSuperuser("insert into membership_facilities (organization_id, membership_id, facility_id) values ($1, $2, $3)",
      [c.org, other.membership, site2]);
    expect(await unpaid(other.user, c.org)).toEqual([]);
    await expect(unpaid(other.user, c.org, c.facility)).rejects.toThrow("PERMISSION_DENIED");
  });
});

describe("patient billing history (04.13)", () => {
  it("shows a patient's invoices and receipts across visits, what is still owed, and is audited", async () => {
    const c = await clinic("Hist-Show");
    let first = await start(c.cashier.user, c.org, c.visit);
    first = await addItem(c.cashier.user, c.org, first, c.consult);
    first = await addItem(c.cashier.user, c.org, first, c.dressing);
    first = await issue(c.cashier.user, c.org, first);
    const receipt = await pay(c.cashier.user, c.org, first,
      [{ method: "cash", amount_minor: 4000 }, { method: "mobile_money", provider: "orange", reference: "OM-1", amount_minor: 1000 }]);
    await close(c.visit);
    const second = await billedVisit(c, c.patient, c.consult);

    const h = await history(c.cashier.user, c.org, c.patient);
    expect(h.due_minor).toBe(1500 + 5000);
    expect(h.invoices.map((i) => [i.invoice_number, i.status, i.due_minor, i.item_count]))
      .toEqual([[second.inv.invoice_number, "issued", 5000, 1], [first.invoice_number, "partially_paid", 1500, 2]]);
    expect(h.receipts).toHaveLength(1);
    expect(h.receipts[0]).toMatchObject({ receipt_number: receipt.receipt_number, total_minor: 5000 });
    expect([...h.receipts[0]!.methods].sort()).toEqual(["cash", "mobile_money"]);

    // The visit page tells the cashier about the other visit's balance.
    const visitPage = await asUser<{ r: { other_due_minor: number } }>(c.cashier.user,
      "select public.get_visit_billing($1, $2) as r", [c.org, second.visit]);
    expect(visitPage.rows[0]!.r.other_due_minor).toBe(1500);

    const audit = await asSuperuser<{ action: string; summary: Record<string, unknown> }>(
      "select action, summary from audit_events where organization_id = $1 and entity_id = $2 and action = 'patient.billing_open'",
      [c.org, c.patient]);
    expect(audit.rows).toHaveLength(1);
    // The audit keeps a count only, never service names.
    expect(JSON.stringify(audit.rows[0]!.summary)).not.toContain("Consultation");
    const verify = await asSuperuser<{ ok: boolean }>("select private.verify_audit_chain($1) as ok", [c.org]);
    expect(verify.rows[0]!.ok).toBe(true);
  });

  it("follows the visits after a merge", async () => {
    const c = await clinic("Hist-Merge");
    const dup = await register(c.reception.user, c.org, c.facility, "Alpha-Dup");
    const billed = await billedVisit(c, dup, c.consult);
    await close(billed.visit);
    await close(c.visit);
    const v = await asSuperuser<{ id: string; row_version: number }>("select id, row_version from patients where id = any($1)",
      [[c.patient, dup]]);
    const version = (id: string) => v.rows.find((r) => r.id === id)!.row_version;
    await asUser(c.owner, "select public.merge_patients($1, $2, $3, $4, $5, 'Même personne', $6)",
      [c.org, c.patient, version(c.patient), dup, version(dup), key()]);
    const h = await history(c.cashier.user, c.org, c.patient);
    expect(h.invoices.map((i) => i.invoice_number)).toEqual([billed.inv.invoice_number]);
    expect(h.due_minor).toBe(5000);
    expect((await history(c.cashier.user, c.org, dup)).invoices).toEqual([]);
  });

  it("is refused to reception and nurses, limited to the person's sites, and hidden from other clinics", async () => {
    const c = await clinic("Hist-Perm");
    await bill(c, c.visit, c.consult);
    await expect(history(c.reception.user, c.org, c.patient)).rejects.toThrow("PERMISSION_DENIED");
    await expect(history(c.nurse.user, c.org, c.patient)).rejects.toThrow("PERMISSION_DENIED");
    const intruder = await clinic("Hist-Other");
    await expect(history(intruder.cashier.user, intruder.org, c.patient)).rejects.toThrow("NOT_FOUND");
    await expect(history(intruder.cashier.user, c.org, c.patient)).rejects.toThrow("PERMISSION_DENIED");

    const site2 = (await asSuperuser<{ id: string }>(
      "insert into facilities (organization_id, name, code) values ($1, 'Annexe', 'ANX') returning id", [c.org])).rows[0]!.id;
    const other = await addStaff(c.owner, c.org, ["cashier"], "Annex Cashier");
    await asSuperuser("update memberships set all_facilities = false where id = $1", [other.membership]);
    await asSuperuser("insert into membership_facilities (organization_id, membership_id, facility_id) values ($1, $2, $3)",
      [c.org, other.membership, site2]);
    const h = await history(other.user, c.org, c.patient);
    expect(h).toMatchObject({ due_minor: 0, invoices: [], receipts: [] });
  });

  it("the billing desk shows an earlier day", async () => {
    const c = await clinic("Desk-Day");
    await asSuperuser("update visits set ticket_date = ticket_date - 1 where id = $1", [c.visit]);
    const today = await asUser(c.cashier.user, "select * from public.list_billing_visits($1, $2)", [c.org, c.facility]);
    expect(today.rows).toHaveLength(0);
    const day = (await asSuperuser<{ d: string }>("select ticket_date::text as d from visits where id = $1", [c.visit])).rows[0]!.d;
    const yesterday = await asUser(c.cashier.user, "select * from public.list_billing_visits($1, $2, $3)", [c.org, c.facility, day]);
    expect(yesterday.rows).toHaveLength(1);
  });
});
