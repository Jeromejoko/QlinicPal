import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Backlog 14 Dec 2026, task 9: "New bill" for a patient without a visit
// (docs/feature-specs/backlog-2026-12-14-task09-new-bill.md). Synthetic people only.
interface Invoice { id: string; kind: string; visit_id: string | null; status: string; row_version: number; total_minor: number;
  paid_minor: number; invoice_number: string | null }

const call = <T>(user: string, sql: string, params: unknown[]) =>
  asUser<{ r: T }>(user, sql, params).then((r) => r.rows[0]!.r);
const register = (user: string, org: string, facility: string, family: string) =>
  call<{ patient_id: string }>(user,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $4) as r",
    [org, facility, family, key()]).then((r) => r.patient_id);
const start = (user: string, org: string, facility: string, patient: string, idem = key()) =>
  call<Invoice>(user, "select public.start_patient_bill($1, $2, $3, $4) as r", [org, facility, patient, idem]);
const add = (user: string, org: string, inv: Invoice, service: string) =>
  call<Invoice>(user, "select public.add_invoice_item($1, $2, $3, $4, 1, $5) as r", [org, inv.id, inv.row_version, service, key()]);
const issue = (user: string, org: string, inv: Invoice) =>
  call<Invoice>(user, "select public.issue_invoice($1, $2, $3, $4) as r", [org, inv.id, inv.row_version, key()]);
const pay = (user: string, org: string, inv: Invoice, amount: number) =>
  call<{ receipt_id: string; invoice: Invoice }>(user, "select public.record_payment($1, $2, $3, $4, $5) as r",
    [org, inv.id, inv.row_version, JSON.stringify([{ method: "cash", amount_minor: amount }]), key()]);
const history = (user: string, org: string, patient: string) =>
  call<{ due_minor: number; invoices: { id: string; kind: string; visit_id: string | null; invoice_number: string | null;
    ticket_date: string }[]; receipts: { id: string }[] }>(user, "select public.get_patient_billing($1, $2) as r", [org, patient]);
const getBill = (user: string, org: string, invoice: string) =>
  call<{ invoice: Invoice; patient: { id: string; family_name: string }; facility_name: string; receipts: { id: string }[] }>(
    user, "select public.get_patient_bill($1, $2) as r", [org, invoice]);

async function clinic(label: string) {
  const c = await createClinic(label);
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carl Cashier");
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Dora Doctor");
  const certificate = await call<{ id: string }>(c.owner, "select public.create_service($1, 'Certificat médical', null, 'other', 3000, $2) as r",
    [c.org, key()]);
  const patient = await register(reception.user, c.org, c.facility, "Alpha");
  return { ...c, cashier, reception, doctor, certificate: certificate.id, patient };
}

describe("a bill for a patient without a visit (backlog task 9)", () => {
  it("starts once per patient and site, is billed, issued and paid like any bill", async () => {
    const c = await clinic("PB-Flow");
    const idem = key();
    const draft = await start(c.cashier.user, c.org, c.facility, c.patient, idem);
    expect(draft).toMatchObject({ kind: "patient", visit_id: null, status: "draft", total_minor: 0 });
    // A retry, or a second click, opens the same draft.
    expect((await start(c.cashier.user, c.org, c.facility, c.patient, idem)).id).toBe(draft.id);
    expect((await start(c.owner, c.org, c.facility, c.patient)).id).toBe(draft.id);

    const billed = await add(c.cashier.user, c.org, draft, c.certificate);
    expect(billed.total_minor).toBe(3000);
    const issued = await issue(c.cashier.user, c.org, billed);
    expect(issued.invoice_number).toMatch(/\S/);
    // Once issued, the next "New bill" starts a fresh draft.
    expect((await start(c.cashier.user, c.org, c.facility, c.patient)).id).not.toBe(draft.id);

    const unpaid = await asUser<{ invoice_id: string; patient_id: string; invoice_kind: string }>(c.cashier.user,
      "select * from public.list_unpaid_invoices($1, $2)", [c.org, c.facility]);
    expect(unpaid.rows).toEqual([expect.objectContaining({ invoice_id: draft.id, patient_id: c.patient, invoice_kind: "patient" })]);
    expect((await history(c.cashier.user, c.org, c.patient)).due_minor).toBe(3000);

    const paid = await pay(c.cashier.user, c.org, issued, 3000);
    expect(paid.invoice.status).toBe("paid");
    const receipt = await call<{ patient: { family_name: string } | null; counter_sale: boolean }>(c.cashier.user,
      "select public.get_receipt($1, $2) as r", [c.org, paid.receipt_id]);
    expect(receipt).toMatchObject({ patient: { family_name: "Alpha" }, counter_sale: false });

    const bill = await getBill(c.cashier.user, c.org, draft.id);
    expect(bill).toMatchObject({ invoice: { id: draft.id, status: "paid" }, patient: { id: c.patient, family_name: "Alpha" },
      receipts: [{ id: paid.receipt_id }] });
    const h = await history(c.cashier.user, c.org, c.patient);
    expect(h.due_minor).toBe(0);
    expect(h.invoices.find((i) => i.id === draft.id)).toMatchObject({ kind: "patient", visit_id: null, ticket_date: expect.any(String) });
    expect(h.receipts.map((r) => r.id)).toEqual([paid.receipt_id]);

    const audit = await asSuperuser<{ summary: Record<string, unknown> }>(
      "select summary from audit_events where organization_id = $1 and action = 'invoice.create' and entity_id = $2", [c.org, draft.id]);
    expect(audit.rows).toEqual([{ summary: expect.objectContaining({ source: "patient" }) }]);
  });

  it("counts in revenue and receivables; one 'no department' row with visit bills", async () => {
    const c = await clinic("PB-Reports");
    const issued = await issue(c.cashier.user, c.org, await add(c.cashier.user, c.org,
      await start(c.cashier.user, c.org, c.facility, c.patient), c.certificate));
    await pay(c.cashier.user, c.org, issued, 1000);
    const today = new Date().toISOString().slice(0, 10);
    const revenue = await call<{ totals: Record<string, number>; by_department: unknown[] }>(c.owner,
      "select public.report_revenue($1, null, $2, $3) as r", [c.org, today, today]);
    expect(revenue.totals).toMatchObject({ invoices: 1, billed_minor: 3000, paid_minor: 1000 });
    expect(revenue.by_department).toEqual([{ name: null, counter: false, amount_minor: 3000, invoices: 1 }]);
    const ar = await call<{ total_minor: number; invoices: { kind: string; patient_number: string | null }[] }>(c.owner,
      "select public.accounts_receivable($1, null) as r", [c.org]);
    expect(ar.total_minor).toBe(2000);
    expect(ar.invoices).toEqual([expect.objectContaining({ kind: "patient", patient_number: expect.any(String) })]);
  });

  it("follows the patient kept after a merge; a merged record cannot start one", async () => {
    const c = await clinic("PB-Merge");
    const dup = await register(c.reception.user, c.org, c.facility, "Alpha-Dup");
    await issue(c.cashier.user, c.org, await add(c.cashier.user, c.org, await start(c.cashier.user, c.org, c.facility, dup), c.certificate));
    const v = await asSuperuser<{ id: string; row_version: number }>("select id, row_version from patients where id = any($1)",
      [[c.patient, dup]]);
    const version = (id: string) => v.rows.find((r) => r.id === id)!.row_version;
    await asUser(c.owner, "select public.merge_patients($1, $2, $3, $4, $5, 'Même personne', $6)",
      [c.org, c.patient, version(c.patient), dup, version(dup), key()]);
    const h = await history(c.cashier.user, c.org, c.patient);
    expect(h.due_minor).toBe(3000);
    expect(h.invoices).toHaveLength(1);
    await expect(start(c.cashier.user, c.org, c.facility, dup)).rejects.toThrow("PATIENT_MERGED");
  });

  it("is the cashier's and owner's; others, other sites and other clinics are refused", async () => {
    const c = await clinic("PB-Who");
    for (const u of [c.reception.user, c.doctor.user]) {
      await expect(start(u, c.org, c.facility, c.patient)).rejects.toThrow("PERMISSION_DENIED");
    }
    const draft = await start(c.cashier.user, c.org, c.facility, c.patient);
    await expect(getBill(c.doctor.user, c.org, draft.id)).rejects.toThrow("PERMISSION_DENIED");

    const other = await clinic("PB-Other");
    await expect(start(other.cashier.user, other.org, other.facility, c.patient)).rejects.toThrow("NOT_FOUND");
    await expect(getBill(other.cashier.user, other.org, draft.id)).rejects.toThrow("NOT_FOUND");
    await expect(start(other.cashier.user, c.org, c.facility, c.patient)).rejects.toThrow("PERMISSION_DENIED");

    const site2 = (await asSuperuser<{ id: string }>(
      "insert into facilities (organization_id, name, code) values ($1, 'Annexe', 'ANX') returning id", [c.org])).rows[0]!.id;
    const annex = await addStaff(c.owner, c.org, ["cashier"], "Annex Cashier");
    await asSuperuser("update memberships set all_facilities = false where id = $1", [annex.membership]);
    await asSuperuser("insert into membership_facilities (organization_id, membership_id, facility_id) values ($1, $2, $3)",
      [c.org, annex.membership, site2]);
    await expect(start(annex.user, c.org, c.facility, c.patient)).rejects.toThrow();
    await expect(getBill(annex.user, c.org, draft.id)).rejects.toThrow();
    // A visit bill is not opened by the patient-bill reader.
    const visit = await call<{ id: string }>(c.reception.user,
      "select public.check_in_patient($1, $2, $3, 'consultation', 'normal', 'triage', null, null, $4) as r",
      [c.org, c.facility, c.patient, key()]);
    const visitBill = await asSuperuser<{ id: string }>(
      "insert into invoices (organization_id, facility_id, visit_id, patient_id, currency, created_by) " +
      "select organization_id, facility_id, id, patient_id, 'XAF', created_by from visits where id = $1 returning id", [visit.id]);
    await expect(getBill(c.cashier.user, c.org, visitBill.rows[0]!.id)).rejects.toThrow("NOT_FOUND");
  });

  it("a patient bill never carries a visit or a buyer, and never changes what it is for", async () => {
    const c = await clinic("PB-Rules");
    const draft = await start(c.cashier.user, c.org, c.facility, c.patient);
    await expect(asSuperuser("update invoices set buyer_name = 'Someone' where id = $1", [draft.id])).rejects.toThrow();
    await expect(asSuperuser("update invoices set kind = 'counter', patient_id = null where id = $1", [draft.id])).rejects.toThrow();
    await expect(asSuperuser(
      "insert into invoices (organization_id, facility_id, kind, currency, created_by) values ($1, $2, 'patient', 'XAF', $3)",
      [c.org, c.facility, c.owner])).rejects.toThrow();
  });
});
