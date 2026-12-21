import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Group 12: lab requests, walk-in and external requests, worklist, billing of ordered tests. Synthetic data only.
interface Note { id: string; status: string; current_version: number; row_version: number }
interface Item { id: string; test_id: string; test_name: string; note: string | null; status: string; price_minor: number | null;
  billing: string; cancel_reason: string | null; row_version: number }
interface Order { id: string; order_number: string; source: string; urgent: boolean; clinical_info: string | null; prescriber: string;
  requested_by_me: boolean; items: Item[]; row_version: number; family_name?: string; patient_number?: string; phone_primary?: string }
interface Invoice { id: string; status: string; total_minor: number; row_version: number; items: { description: string; line_total_minor: number }[] }

const register = (user: string, org: string, facility: string, family: string) =>
  asUser<{ r: { patient_id: string } }>(user,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, '+237699000001', null, null, null, null, null, '[]', $4) as r",
    [org, facility, family, key()]).then((r) => r.rows[0]!.r.patient_id);
const checkIn = (user: string, org: string, facility: string, patient: string, type = "consultation") =>
  asUser<{ r: { id: string; row_version: number } }>(user,
    "select public.check_in_patient($1, $2, $3, $4, 'normal', 'doctor', null, null, $5) as r",
    [org, facility, patient, type, key()]).then((r) => r.rows[0]!.r);
const start = (user: string, org: string, visit: string) =>
  asUser<{ r: Note }>(user, "select public.start_note($1, $2, 'consultation', $3) as r", [org, visit, key()]).then((r) => r.rows[0]!.r);
const sign = (user: string, org: string, n: Note, content: Record<string, unknown>) =>
  asUser<{ r: Note }>(user, "select public.sign_note($1, $2, $3, $4, $5) as r", [org, n.id, n.row_version, JSON.stringify(content), key()])
    .then((r) => r.rows[0]!.r);
const amend = (user: string, org: string, n: Note) =>
  asUser<{ r: Note }>(user, "select public.start_amendment($1, $2, $3, 'Correction', $4) as r", [org, n.id, n.row_version, key()])
    .then((r) => r.rows[0]!.r);
const visitOrders = (user: string, org: string, visit: string) =>
  asUser<{ r: Order[] }>(user, "select public.list_visit_lab_orders($1, $2) as r", [org, visit]).then((r) => r.rows[0]!.r);
const worklist = (user: string, org: string, facility: string) =>
  asUser<{ r: { orders: Order[]; waiting: { visit_id: string; family_name: string }[] } }>(user,
    "select public.list_lab_worklist($1, $2) as r", [org, facility]).then((r) => r.rows[0]!.r);
const order = (user: string, org: string, visit: string, source: string, prescriber: string | null, tests: string[], urgent = false,
  info: string | null = null) =>
  asUser<{ r: Order }>(user, "select public.create_lab_order($1, $2, $3, $4, $5, $6, $7, $8) as r",
    [org, visit, source, prescriber, info, urgent, tests, key()]).then((r) => r.rows[0]!.r);
const cancel = (user: string, org: string, item: Item, reason: string | null) =>
  asUser<{ r: Order }>(user, "select public.cancel_lab_item($1, $2, $3, $4, $5) as r", [org, item.id, item.row_version, reason, key()])
    .then((r) => r.rows[0]!.r);
const invoices = (visit: string) =>
  asSuperuser<{ r: Invoice }>("select private.invoice_json(i.id) as r from invoices i where i.visit_id = $1 " +
    // The empty bill opened at arrival (queue flow) is left out: only bills with lines.
    "and exists (select 1 from invoice_items it where it.invoice_id = i.id) order by i.created_at", [visit])
    .then((r) => r.rows.map((x) => x.r));

const TEXT = { complaint: "Fièvre", diagnoses: [{ code: "B54", label: "Paludisme", certainty: "provisional" }] };

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carine Caisse");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nadia Nurse");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Dr Daniel");
  const doctor2 = await addStaff(c.owner, c.org, ["doctor"], "Dr Diane");
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  const svc = (name: string, amount: number) =>
    asUser<{ r: { id: string } }>(c.owner, "select public.create_service($1, $2, null, 'laboratory', $3, $4) as r", [c.org, name, amount, key()])
      .then((r) => r.rows[0]!.r.id);
  const test = (name: string, service: string | null) =>
    asUser<{ r: { id: string } }>(lab.user, "select public.create_lab_test($1, $2, $3) as r", [c.org, JSON.stringify({
      name, section: "parasitology", sample_type: "blood", service_id: service,
      parameters: [{ key: "result", name: "Résultat", kind: "choice", choices: ["Négatif", "Positif"], abnormal: ["Positif"] }] }), key()])
      .then((r) => r.rows[0]!.r.id);
  const ge = await test("Goutte épaisse", await svc("Goutte épaisse", 2000));
  const nfs = await test("NFS", await svc("Numération formule sanguine", 5000));
  const free = await test("Test sans prix", null);
  const a = await register(reception.user, c.org, c.facility, "Alpha");
  const visit = await checkIn(reception.user, c.org, c.facility, a);
  return { ...c, reception, cashier, nurse, doctor, doctor2, lab, ge, nfs, free, a, visit };
}

describe("lab orders from the consultation (06.03, 06.02)", () => {
  it("signing orders the catalogue tests and bills them; typed tests stay outside; amendments add and cancel", async () => {
    const c = await clinic("LabOrders-Sign");
    const GE = { category: "lab", test: "Goutte épaisse", urgent: true, note: "Avant traitement", test_id: c.ge };
    const OUTSIDE = { category: "lab", test: "Ferritine", urgent: false, note: null };
    let n = await sign(c.doctor.user, c.org, await start(c.doctor.user, c.org, c.visit.id),
      { ...TEXT, requests: [GE, OUTSIDE, { ...GE, note: null }, { category: "lab", test: "Sans prix", test_id: c.free }] });
    let [o] = await visitOrders(c.nurse.user, c.org, c.visit.id);
    expect(o!.order_number).toMatch(/-LAB-\d{4}-000001$/);
    expect(o).toMatchObject({ source: "consultation", urgent: true, clinical_info: "B54 Paludisme", prescriber: "Daniel" });
    expect(o!.items.map((i) => [i.test_name, i.note, i.status, i.price_minor, i.billing])).toEqual([
      ["Goutte épaisse", "Avant traitement", "requested", 2000, "draft"], ["Test sans prix", null, "requested", null, "no_price"]]);
    let [inv] = await invoices(c.visit.id);
    expect(inv).toMatchObject({ status: "draft", total_minor: 2000, items: [{ description: "Goutte épaisse", line_total_minor: 2000 }] });

    // Amend: drop the smear, add the blood count.
    n = await amend(c.doctor.user, c.org, n);
    await sign(c.doctor.user, c.org, n, { ...TEXT, requests: [OUTSIDE, { category: "lab", test: "NFS", test_id: c.nfs },
      { category: "lab", test: "Sans prix", test_id: c.free }] });
    [o] = await visitOrders(c.doctor.user, c.org, c.visit.id);
    expect(o!.items.map((i) => [i.test_name, i.status, i.cancel_reason, i.billing])).toEqual([
      ["Goutte épaisse", "cancelled", "amended", "removed"], ["Test sans prix", "requested", null, "no_price"],
      ["NFS", "requested", null, "draft"]]);
    [inv] = await invoices(c.visit.id);
    expect(inv).toMatchObject({ total_minor: 5000, items: [{ description: "Numération formule sanguine" }] });
    expect(await visitOrders(c.doctor.user, c.org, c.visit.id)).toHaveLength(1);
  });

  it("refuses unknown, archived and imaging test ids; a nursing note or a note without tests orders nothing", async () => {
    const c = await clinic("LabOrders-Rules");
    const n = await start(c.doctor.user, c.org, c.visit.id);
    const other = await createClinic("LabOrders-Rules-B");
    await expect(sign(c.doctor.user, c.org, n, { ...TEXT, requests: [{ category: "lab", test: "X ray", test_id: "nope" }] }))
      .rejects.toThrow("INVALID_EXAM_REQUEST");
    await expect(sign(c.doctor.user, c.org, n, { ...TEXT, requests: [{ category: "imaging", test: "Radio", test_id: c.ge }] }))
      .rejects.toThrow("INVALID_EXAM_REQUEST");
    await expect(sign(c.doctor.user, c.org, n, { ...TEXT, requests: [{ category: "lab", test: "Autre", test_id: other.org }] }))
      .rejects.toThrow("INVALID_EXAM_REQUEST");
    await asSuperuser("update lab_tests set archived_at = now() where id = $1", [c.nfs]);
    await expect(sign(c.doctor.user, c.org, n, { ...TEXT, requests: [{ category: "lab", test: "NFS", test_id: c.nfs }] }))
      .rejects.toThrow("INVALID_EXAM_REQUEST");
    await sign(c.doctor.user, c.org, n, { ...TEXT, requests: [{ category: "lab", test: "Ferritine" }] });
    expect(await visitOrders(c.doctor.user, c.org, c.visit.id)).toEqual([]);
    expect(await invoices(c.visit.id)).toEqual([]);
  });
});

describe("walk-in and external requests, cancelling, worklist (06.04, 06.05)", () => {
  it("the lab enters requests for lab-only visits; rules; cancelling before and after the invoice is issued", async () => {
    const c = await clinic("LabOrders-Walkin");
    const b = await register(c.reception.user, c.org, c.facility, "Bravo");
    const lv = await checkIn(c.reception.user, c.org, c.facility, b, "lab_only");
    let w = await worklist(c.lab.user, c.org, c.facility);
    expect(w.waiting.map((x) => x.family_name)).toEqual(["Bravo"]);

    await expect(order(c.lab.user, c.org, lv.id, "external", " ", [c.ge])).rejects.toThrow("PRESCRIBER_REQUIRED");
    await expect(order(c.lab.user, c.org, lv.id, "walk_in", null, [])).rejects.toThrow("INVALID_TESTS");
    await expect(order(c.lab.user, c.org, lv.id, "walk_in", null, [c.ge, c.ge])).rejects.toThrow("INVALID_TESTS");
    await expect(order(c.lab.user, c.org, lv.id, "consultation", null, [c.ge])).rejects.toThrow("INVALID_REQUEST");
    for (const who of [c.reception.user, c.nurse.user, c.cashier.user]) {
      await expect(order(who, c.org, lv.id, "walk_in", null, [c.ge])).rejects.toThrow("PERMISSION_DENIED");
    }
    let o = await order(c.lab.user, c.org, lv.id, "external", "Ekane, Hôpital Laquintinie", [c.ge, c.nfs], true, "Fièvre");
    expect(o).toMatchObject({ source: "external", prescriber: "Ekane, Hôpital Laquintinie", urgent: true, clinical_info: "Fièvre" });
    expect((await invoices(lv.id))[0]).toMatchObject({ total_minor: 7000 });

    w = await worklist(c.lab.user, c.org, c.facility);
    expect(w.waiting).toEqual([]);
    expect(w.orders[0]).toMatchObject({ family_name: "Bravo", order_number: o.order_number });
    expect(Object.keys(w.orders[0]!)).not.toContain("address_text");

    // Cancel the blood count while the invoice is a draft: its line goes.
    await expect(cancel(c.lab.user, c.org, o.items[1]!, " ")).rejects.toThrow("REASON_REQUIRED");
    await expect(cancel(c.lab.user, c.org, { ...o.items[1]!, row_version: 9 }, "Erreur")).rejects.toThrow("CONFLICT");
    o = await cancel(c.lab.user, c.org, o.items[1]!, "Demandé par erreur");
    expect(o.items[1]).toMatchObject({ status: "cancelled", billing: "removed" });
    const inv = (await invoices(lv.id))[0]!;
    expect(inv.total_minor).toBe(2000);
    await expect(cancel(c.lab.user, c.org, o.items[1]!, "Encore")).rejects.toThrow("INVALID_TRANSITION");

    // Issue the invoice, then cancel the smear: the line stays and is credited (TD-103).
    await asUser(c.cashier.user, "select public.issue_invoice($1, $2, $3, $4)", [c.org, inv.id, inv.row_version, key()]);
    expect((await visitOrders(c.lab.user, c.org, lv.id))[0]!.items[0]!.billing).toBe("to_pay");
    o = await cancel(c.lab.user, c.org, o.items[0]!, "Patient parti");
    expect(o.items[0]).toMatchObject({ status: "cancelled", billing: "credited" });
    expect((await invoices(lv.id))[0]).toMatchObject({ total_minor: 0, status: "paid" });
    // Nothing open any more: the order leaves the worklist.
    expect((await worklist(c.lab.user, c.org, c.facility)).orders).toEqual([]);

    // A visit that is not active is refused.
    await asSuperuser("update visits set status = 'clinically_closed' where id = $1", [c.visit.id]);
    await expect(order(c.lab.user, c.org, c.visit.id, "walk_in", null, [c.ge])).rejects.toThrow("VISIT_NOT_ACTIVE");
  });

  it("only the asking doctor or the lab cancel; worklist and visit orders by role, site and clinic; audit without test names", async () => {
    const c = await clinic("LabOrders-Roles");
    await sign(c.doctor.user, c.org, await start(c.doctor.user, c.org, c.visit.id),
      { ...TEXT, requests: [{ category: "lab", test: "Goutte épaisse", test_id: c.ge }, { category: "lab", test: "NFS", test_id: c.nfs }] });
    const o = (await visitOrders(c.doctor.user, c.org, c.visit.id))[0]!;
    expect(o.requested_by_me).toBe(true);
    await expect(cancel(c.doctor2.user, c.org, o.items[0]!, "Non")).rejects.toThrow("PERMISSION_DENIED");
    await expect(cancel(c.nurse.user, c.org, o.items[0]!, "Non")).rejects.toThrow("PERMISSION_DENIED");
    await cancel(c.doctor.user, c.org, o.items[0]!, "Inutile");

    for (const who of [c.reception.user, c.cashier.user, c.doctor.user, c.nurse.user]) {
      await expect(worklist(who, c.org, c.facility)).rejects.toThrow("PERMISSION_DENIED");
    }
    for (const who of [c.reception.user, c.cashier.user]) {
      await expect(visitOrders(who, c.org, c.visit.id)).rejects.toThrow("PERMISSION_DENIED");
    }
    expect(await visitOrders(c.lab.user, c.org, c.visit.id)).toHaveLength(1);
    await expect(asUser(c.lab.user, "select * from lab_orders")).rejects.toThrow(/permission denied/);

    await asSuperuser("update memberships set all_facilities = false where id = $1", [c.lab.membership]);
    await expect(worklist(c.lab.user, c.org, c.facility)).rejects.toThrow(/PERMISSION_DENIED|NOT_FOUND/);
    await expect(visitOrders(c.lab.user, c.org, c.visit.id)).rejects.toThrow("PERMISSION_DENIED");
    const other = await clinic("LabOrders-Roles-B");
    await expect(worklist(other.lab.user, c.org, c.facility)).rejects.toThrow("PERMISSION_DENIED");
    await expect(visitOrders(other.doctor.user, other.org, c.visit.id)).rejects.toThrow("NOT_FOUND");
    await expect(order(other.lab.user, other.org, c.visit.id, "walk_in", null, [other.ge])).rejects.toThrow("NOT_FOUND");

    const audit = await asSuperuser<{ action: string; summary: Record<string, unknown> }>(
      "select action, summary from audit_events where organization_id = $1 and (action like 'patient.lab%' or action like 'invoice.%') order by seq",
      [c.org]);
    expect(audit.rows.map((r) => r.action)).toEqual(["invoice.create", "invoice.item_add", "invoice.item_add", "patient.lab_order",
      "invoice.item_remove", "patient.lab_cancel"]);
    expect(audit.rows[3]!.summary).toMatchObject({ section: "lab", source: "consultation", added: 2, cancelled: 0 });
    const text = JSON.stringify(audit.rows);
    expect(text).not.toContain("Goutte");
    expect(text).not.toContain("Numération");
    const chain = await asSuperuser<{ ok: boolean }>("select private.verify_audit_chain($1) as ok", [c.org]);
    expect(chain.rows[0]!.ok).toBe(true);
  });

  it("merging patients moves their orders", async () => {
    const c = await clinic("LabOrders-Merge");
    const b = await register(c.reception.user, c.org, c.facility, "Bravo");
    const lv = await checkIn(c.reception.user, c.org, c.facility, b, "lab_only");
    const o = await order(c.lab.user, c.org, lv.id, "walk_in", null, [c.ge]);
    await asSuperuser("update visits set status = 'clinically_closed' where id = any($1)", [[lv.id, c.visit.id]]);
    const v = (id: string) => asSuperuser<{ row_version: number }>("select row_version from patients where id = $1", [id]).then((r) => r.rows[0]!.row_version);
    await asUser(c.owner, "select public.merge_patients($1, $2, $3, $4, $5, 'Même personne', $6)", [c.org, c.a, await v(c.a), b, await v(b), key()]);
    const moved = await asSuperuser<{ patient_id: string }>("select patient_id from lab_orders where id = $1", [o.id]);
    expect(moved.rows[0]!.patient_id).toBe(c.a);
  });
});
