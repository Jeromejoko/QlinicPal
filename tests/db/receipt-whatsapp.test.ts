import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// 04.12 extension: send a receipt on WhatsApp by hand (docs/feature-specs/04.12-receipt-on-whatsapp.md). Synthetic people only.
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
const ask = async (user: string, org: string, invoiceId: string, kind: string,
  o: { amount?: number; reason?: string; method?: string; provider?: string; reference?: string; receipt?: string } = {}) =>
  asUser<{ r: Adjustment }>(user, "select public.request_adjustment($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) as r",
    [org, invoiceId, await version(invoiceId), kind, o.amount ?? null, o.reason ?? "Erreur de saisie à la caisse", o.method ?? null,
      o.provider ?? null, o.reference ?? null, o.receipt ?? null, key()]).then((r) => r.rows[0]!.r);
const decide = (user: string, org: string, adj: string, approve: boolean, note: string | null = null) =>
  asUser<{ r: Adjustment & { invoice: Invoice } }>(user, "select public.decide_adjustment($1, $2, $3, $4, $5) as r",
    [org, adj, approve, note, key()]).then((r) => r.rows[0]!.r);

interface Contact { whatsapp_phone: string | null; phone: string | null; language: string | null }
const receipt = (user: string, org: string, id: string) =>
  asUser<{ r: { contact: Contact } }>(user, "select public.get_receipt($1, $2) as r", [org, id]).then((r) => r.rows[0]!.r);
const shared = (user: string, org: string, id: string, onFile: boolean | null = true, channel = "whatsapp", idem = key()) =>
  asUser<{ r: { shared: boolean } }>(user, "select public.record_receipt_shared($1, $2, $3, $4, $5) as r",
    [org, id, channel, onFile, idem]).then((r) => r.rows[0]!.r);

async function paid(label: string) {
  const c = await clinic(label);
  const draft = await addItem(c.cashier.user, c.org, await start(c.cashier.user, c.org, c.visit), c.consult);
  const invoice = await issue(c.cashier.user, c.org, draft);
  const r = await pay(c.cashier.user, c.org, invoice, [{ method: "cash", amount_minor: 5000 }]);
  return { ...c, invoice, receiptId: r.receipt_id };
}

describe("a receipt sent on WhatsApp (04.12)", () => {
  it("fills in the main phone, then the WhatsApp number once the patient agrees to messages", async () => {
    const c = await paid("RcptWa-Contact");
    expect((await receipt(c.cashier.user, c.org, c.receiptId)).contact).toEqual({ whatsapp_phone: null, phone: null, language: null });
    await asSuperuser("update patients set phone_primary = '+237699000123', preferred_language = 'en' where id = $1", [c.patient]);
    expect((await receipt(c.cashier.user, c.org, c.receiptId)).contact)
      .toEqual({ whatsapp_phone: null, phone: "+237699000123", language: "en" });
    const v = await asSuperuser<{ row_version: number }>("select row_version from patients where id = $1", [c.patient]);
    await asUser(c.reception.user, "select public.set_patient_message_consent($1, $2, $3, 'yes', 'whatsapp', '+237677000456', 'fr', $4)",
      [c.org, c.patient, v.rows[0]!.row_version, key()]);
    expect((await receipt(c.cashier.user, c.org, c.receiptId)).contact)
      .toEqual({ whatsapp_phone: "+237677000456", phone: "+237699000123", language: "fr" });
    // A patient who says no: the WhatsApp number is no longer offered (the main phone still is).
    const v2 = await asSuperuser<{ row_version: number }>("select row_version from patients where id = $1", [c.patient]);
    await asUser(c.reception.user, "select public.set_patient_message_consent($1, $2, $3, 'no', null, null, null, $4)",
      [c.org, c.patient, v2.rows[0]!.row_version, key()]);
    expect((await receipt(c.cashier.user, c.org, c.receiptId)).contact.whatsapp_phone).toBeNull();
  });

  it("records each sending in the audit log, without the number, and once per key", async () => {
    const c = await paid("RcptWa-Audit");
    const idem = key();
    expect(await shared(c.cashier.user, c.org, c.receiptId, false, "whatsapp", idem)).toMatchObject({ shared: true });
    await shared(c.cashier.user, c.org, c.receiptId, false, "whatsapp", idem);
    await shared(c.owner, c.org, c.receiptId, true);
    const audit = await asSuperuser<{ summary: Record<string, unknown> }>(
      "select summary from audit_events where entity_id = $1 and action = 'receipt.shared' order by occurred_at", [c.receiptId]);
    expect(audit.rows.map((r) => r.summary)).toEqual([
      { channel: "whatsapp", number_on_file: false }, { channel: "whatsapp", number_on_file: true }]);
  });

  it("refuses other roles, other clinics, a bad request and a reversed receipt", async () => {
    const c = await paid("RcptWa-Refuse");
    const other = await createClinic("RcptWa-Other");
    for (const user of [c.reception.user, c.nurse.user, c.doctor.user]) {
      await expect(shared(user, c.org, c.receiptId)).rejects.toThrow("PERMISSION_DENIED");
    }
    await expect(shared(other.owner, c.org, c.receiptId)).rejects.toThrow("PERMISSION_DENIED");
    await expect(shared(other.owner, other.org, c.receiptId)).rejects.toThrow("NOT_FOUND");
    await expect(shared(c.cashier.user, c.org, c.receiptId, true, "email")).rejects.toThrow("INVALID_REQUEST");
    await expect(shared(c.cashier.user, c.org, c.receiptId, null)).rejects.toThrow("INVALID_REQUEST");
    const req = await ask(c.cashier.user, c.org, c.invoice.id, "reversal", { receipt: c.receiptId, reason: "Paiement saisi par erreur" });
    await decide(c.owner, c.org, req.id, true);
    await expect(shared(c.cashier.user, c.org, c.receiptId)).rejects.toThrow("CONFLICT");
  });
});
