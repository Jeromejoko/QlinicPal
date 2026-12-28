import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, passLabGate, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Screen standard, phase 4: the Pharmacy board and one line per visit on the patient's page. Synthetic data only.
interface Ticket { kind: "rx" | "sale"; id: string; code: string | null; stage: string; prepared: boolean; paid: boolean; urgent: boolean;
  medicines: number; today: boolean; family_name: string | null; buyer_name: string | null }
interface Board { tickets: Ticket[]; earlier: number }
interface Line { note_id: string | null; diagnoses: string[]; medicines: number | null; given: boolean;
  tests: { order_id: string; name: string; flag: string | null }[] }

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const AMOX = { medicine: "Amoxicilline 500 mg", dose: "1 gélule", frequency: "3 fois par jour", duration_days: 5, quantity: "15" };
const PARA = { medicine: "Paracétamol 500 mg", dose: "1 comprimé", frequency: "si fièvre", quantity: "10" };
const PHONE = "+237699000041";

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carine Caisse");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Daniel Tchoua");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nadia Nurse");
  const store = await addStaff(c.owner, c.org, ["pharmacist", "inventory_officer"], "Pierre Pharmacie");
  const setup = await call<{ categories: { id: string; name: string }[] }>(store.user, "select public.list_stock_setup($1) as r", [c.org]);
  const medicines = setup.categories.find((x) => x.name === "Médicaments")!.id;
  const item = (name: string) => call<{ id: string }>(store.user,
    "select public.save_inventory_item($1, null, null, $2, $3, null, 'comprimé', true, 0, false, $4) as r",
    [c.org, medicines, name, key()]).then((r) => r.id);
  const pharmacy = await call<{ id: string }>(store.user,
    "select public.save_stock_location($1, $2, null, null, 'Pharmacie', 'pharmacy', null, false, $3) as r",
    [c.org, c.facility, key()]).then((r) => r.id);
  const amox = await item("Amoxicilline 500 mg gélule");
  const para = await item("Paracétamol 500 mg comprimé");
  for (const [it, batch] of [[amox, "AMX-1"], [para, "PAR-1"]] as const) {
    await call(store.user, "select public.receive_stock($1, $2, $3, 40, $4, '2031-12-31'::date, null, null, null, null, $5) as r",
      [c.org, pharmacy, it, batch, key()]);
  }
  const price = await call<{ id: string }>(c.owner, "select public.create_service($1, 'Amoxicilline 500 mg', null, 'medication', 150, $2) as r",
    [c.org, key()]);
  await call(store.user, "select public.link_item_service($1, $2, $3, $4) as r", [c.org, amox, price.id, key()]);

  const prescribe = async (family: string, prescriptions: unknown[], o: { urgent?: boolean; phone?: string; sign?: boolean } = {}) => {
    const patient = await call<{ patient_id: string }>(reception.user,
      "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 41, $4, null, null, null, null, null, '[]', $5) as r",
      [c.org, c.facility, family, o.phone ?? null, key()]).then((r) => r.patient_id);
    const visit = await call<{ id: string }>(reception.user,
      "select public.check_in_patient($1, $2, $3, 'consultation', $4, 'doctor', null, null, $5) as r",
      [c.org, c.facility, patient, o.urgent ? "urgent" : "normal", key()]).then((v) => v.id);
    const n = await call<{ id: string; row_version: number }>(doctor.user, "select public.start_note($1, $2, 'consultation', $3) as r",
      [c.org, visit, key()]);
    if (o.sign !== false) {
      await call(doctor.user, "select public.sign_note($1, $2, $3, $4, $5) as r", [c.org, n.id, n.row_version,
        JSON.stringify({ complaint: "Fièvre", diagnoses: [{ code: null, label: "Fièvre isolée", certainty: "confirmed" }], prescriptions }), key()]);
    }
    return { patient, visit, note: n.id };
  };
  const board = (user = store.user, earlier = false, query: string | null = null, org = c.org, facility = c.facility) =>
    call<Board>(user, "select public.list_pharmacy_board($1, $2, $3, $4) as r", [org, facility, earlier, query]);
  const one = async (id: string, earlier = false) => (await board(store.user, earlier)).tickets.find((t) => t.id === id);
  const prepare = (note: string, quantity = 15) => call(store.user, "select public.bill_prescription($1, $2, $3, $4) as r",
    [c.org, note, JSON.stringify([{ index: 0, item_id: amox, quantity }]), key()]);
  const give = (note: string, lines: unknown[]) => call(store.user, "select public.dispense_prescription($1, $2, $3, $4, null, $5) as r",
    [c.org, note, pharmacy, JSON.stringify(lines), key()]);
  const pay = (visit: string) => call(cashier.user, "select public.take_visit_payment($1, $2, 'mobile_money', 'mtn', 'MM-TEST-1', $3) as r",
    [c.org, visit, key()]);
  /** Everything about a prescription happened three days ago. */
  const threeDaysAgo = async (note: string) => {
    await asSuperuser(`do $$ begin set local session_replication_role = replica;
      update public.clinical_note_versions set signed_at = signed_at - interval '3 days' where note_id = '${note}';
      update public.prescription_bill_lines set created_at = created_at - interval '3 days' where note_id = '${note}'; end $$`);
  };
  return { ...c, reception, cashier, doctor, nurse, store, pharmacy, amox, para, prescribe, board, one, prepare, give, pay, threeDaysAgo };
}

describe("the Pharmacy board (screen standard, phase 4)", () => {
  it("a prescription goes from To pay (prepare, then payment) to To give and Done", async () => {
    const c = await clinic("Pb-Steps");
    const rx = await c.prescribe("Alpha", [AMOX, PARA]);
    expect(await c.one(rx.note)).toMatchObject({ kind: "rx", stage: "pay", prepared: false, paid: false, medicines: 2, today: true,
      family_name: "Alpha" });
    await c.prepare(rx.note);
    expect(await c.one(rx.note)).toMatchObject({ stage: "pay", prepared: true, paid: false });
    await c.pay(rx.visit);
    expect(await c.one(rx.note)).toMatchObject({ stage: "give", paid: true });
    // The paid medicine is given; the other one is still to prepare.
    await c.give(rx.note, [{ index: 0, outcome: "full", item_id: c.amox, quantity: 15 }]);
    expect(await c.one(rx.note)).toMatchObject({ stage: "pay", prepared: false });
    await c.give(rx.note, [{ index: 1, outcome: "partial", item_id: c.para, quantity: 4 }]);
    // Part given, the rest later: nothing to pay, still to give.
    expect(await c.one(rx.note)).toMatchObject({ stage: "give" });
    await c.give(rx.note, [{ index: 1, outcome: "full", item_id: c.para, quantity: 6 }]);
    expect(await c.one(rx.note)).toMatchObject({ stage: "done", paid: true });
  });

  it("an urgent patient's medicine is never held for payment", async () => {
    const c = await clinic("Pb-Urgent");
    const rx = await c.prescribe("Alpha", [AMOX], { urgent: true });
    expect(await c.one(rx.note)).toMatchObject({ stage: "give", urgent: true });
  });

  it("a walk-in sale goes the same way; a cancelled one leaves the board; its page reads one sale", async () => {
    const c = await clinic("Pb-Sale");
    const sell = (buyer: string | null, phone: string | null = null) => call<{ sale_id: string; invoice_id: string; invoice_number: string }>(c.store.user,
      "select public.create_counter_sale($1, $2, $3, $4, $5, $6) as r",
      [c.org, c.pharmacy, JSON.stringify([{ item_id: c.amox, quantity: 2 }]), buyer, phone, key()]);
    const s = await sell("Acheteur Test", PHONE);
    expect(await c.one(s.sale_id)).toMatchObject({ kind: "sale", stage: "pay", prepared: true, code: s.invoice_number, buyer_name: "Acheteur Test" });
    const bill = await call<{ invoice: { row_version: number } }>(c.cashier.user, "select public.get_counter_bill($1, $2) as r", [c.org, s.invoice_id]);
    await call(c.cashier.user, "select public.record_payment($1, $2, $3, $4, $5) as r", [c.org, s.invoice_id, bill.invoice.row_version,
      JSON.stringify([{ method: "mobile_money", provider: "mtn", reference: "MM-TEST-2", amount_minor: 300 }]), key()]);
    expect(await c.one(s.sale_id)).toMatchObject({ stage: "give", paid: true });
    await call(c.store.user, "select public.hand_over_counter_sale($1, $2, $3) as r", [c.org, s.sale_id, key()]);
    expect(await c.one(s.sale_id)).toMatchObject({ stage: "done" });
    const gone = await sell(null);
    await call(c.store.user, "select public.cancel_counter_sale($1, $2, 'Le client est parti', $3) as r", [c.org, gone.sale_id, key()]);
    expect(await c.one(gone.sale_id)).toBeUndefined();

    const page = (user: string, org = c.org) => call<{ sale_id: string; state: string }>(user, "select public.get_counter_sale($1, $2) as r", [org, s.sale_id]);
    expect(await page(c.store.user)).toMatchObject({ sale_id: s.sale_id, state: "handed_over" });
    await expect(page(c.cashier.user)).rejects.toThrow("PERMISSION_DENIED");
    const other = await clinic("Pb-Sale-Other");
    await expect(page(other.store.user)).rejects.toThrow("PERMISSION_DENIED");
    await expect(page(other.store.user, other.org)).rejects.toThrow("NOT_FOUND");
  });

  it("an unfinished prescription of an earlier day is counted apart, and comes back the day it moves", async () => {
    const c = await clinic("Pb-Earlier");
    const old = await c.prescribe("Alpha", [AMOX]);
    await c.prepare(old.note);
    await c.threeDaysAgo(old.note);
    expect((await c.board()).tickets).toEqual([]);
    expect((await c.board()).earlier).toBe(1);
    expect((await c.board(c.store.user, true)).tickets).toMatchObject([{ id: old.note, stage: "pay", prepared: true, today: false }]);
    // Paid today: on today's board, to give.
    await c.pay(old.visit);
    expect(await c.one(old.note)).toMatchObject({ stage: "give", today: true });
    expect((await c.board()).earlier).toBe(0);
  });

  it("finds by name, number or whole phone number, on any day; a phone number is never returned", async () => {
    const c = await clinic("Pb-Find");
    const rx = await c.prescribe("Élan", [AMOX], { phone: PHONE });
    await c.prescribe("Beta", [AMOX]);
    await asSuperuser("update visits set service_prefix = 'C', service_number = 9 where id = $1", [rx.visit]);
    const find = async (q: string) => (await c.board(c.store.user, false, q)).tickets.map((t) => t.id);
    for (const q of ["elan", "C-009", "c9", "9", "009", PHONE]) expect(await find(q), q).toContain(rx.note);
    for (const q of ["elan", "C-009", PHONE]) expect(await find(q), q).toHaveLength(1);
    // Part of a phone number, or another one, finds nothing.
    for (const q of ["+237699000", "+237699000042", "699000041", "C-010", "zzz"]) expect(await find(q), q).toEqual([]);
    await c.threeDaysAgo(rx.note);
    expect(await find("elan")).toEqual([rx.note]);
    await expect(find("x".repeat(81))).rejects.toThrow("INVALID_REQUEST");

    expect(JSON.stringify(await c.board(c.store.user, false, PHONE))).not.toContain(PHONE);
    for (const [fn, args] of [["list_pharmacy_queue($1, $2)", [c.org, c.facility]], ["get_prescription_dispensing($1, $2)", [c.org, rx.note]]] as const) {
      expect(JSON.stringify(await call(c.store.user, `select public.${fn} as r`, [...args]))).not.toContain(PHONE);
    }
  });

  it("only who gives medicine out sees it, at their own clinic", async () => {
    const c = await clinic("Pb-Rights");
    const other = await clinic("Pb-Other");
    await c.prescribe("Alpha", [AMOX]);
    for (const s of [c.reception, c.cashier, c.nurse, c.doctor]) await expect(c.board(s.user)).rejects.toThrow("PERMISSION_DENIED");
    await expect(c.board(other.store.user)).rejects.toThrow("PERMISSION_DENIED");
    await expect(c.board(other.store.user, false, null, other.org, c.facility)).rejects.toThrow("NOT_FOUND");
    expect((await other.board()).tickets).toEqual([]);
    expect((await c.board(c.owner)).tickets).toHaveLength(1);
  });
});

describe("one line per visit on the patient's page", () => {
  const lines = (user: string, org: string, patient: string) =>
    call<{ visits: Record<string, Line> }>(user, "select public.get_patient_clinical($1, $2) as r", [org, patient]).then((r) => r.visits);

  it("nurses and doctors read the signed note; the rest are refused", async () => {
    const c = await clinic("Pl-Signed");
    const v = await c.prescribe("Alpha", [AMOX], { urgent: true });
    expect((await lines(c.nurse.user, c.org, v.patient))[v.visit]).toMatchObject({ note_id: v.note, diagnoses: ["Fièvre isolée"],
      medicines: 1, given: false, tests: [] });
    await c.give(v.note, [{ index: 0, outcome: "full", item_id: c.amox, quantity: 15 }]);
    expect((await lines(c.doctor.user, c.org, v.patient))[v.visit]).toMatchObject({ given: true });
    for (const u of [c.owner, c.reception.user, c.cashier.user, c.store.user]) {
      await expect(lines(u, c.org, v.patient)).rejects.toThrow("PERMISSION_DENIED");
    }
    // A visit without a signed note has no content; another clinic's patient is not found.
    const draft = await c.prescribe("Beta", [AMOX], { sign: false });
    expect((await lines(c.doctor.user, c.org, draft.patient))[draft.visit]).toMatchObject({ note_id: null, diagnoses: [], medicines: null });
    const other = await clinic("Pl-Other");
    await expect(lines(other.doctor.user, other.org, v.patient)).rejects.toThrow("NOT_FOUND");
  });

  it("a test shows its result only once it is checked", async () => {
    const c = await clinic("Pl-Tests");
    const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
    const test = await call<{ id: string }>(lab.user, "select public.create_lab_test($1, $2, $3) as r", [c.org, JSON.stringify({ name: "Hémoglobine",
      section: "haematology", sample_type: "blood", parameters: [{ key: "hb", name: "Hémoglobine", kind: "number", unit: "g/dL", decimals: 1,
        ranges: [{ low: 12, high: 16, critical_low: 7 }] }] }), key()]);
    const v = await c.prescribe("Alpha", [AMOX], { urgent: true });
    const order = await call<{ id: string }>(lab.user, "select public.create_lab_order($1, $2, 'walk_in', null, null, true, $3, $4) as r",
      [c.org, v.visit, [test.id], key()]);
    const tests = async () => (await lines(c.doctor.user, c.org, v.patient))[v.visit]!.tests;
    expect(await tests()).toEqual([]);
    type Order = { items: { id: string; row_version: number }[] };
    await passLabGate(order.id);
    let o = await call<Order>(lab.user, "select public.get_lab_order($1, $2) as r", [c.org, order.id]);
    o = await call<Order>(lab.user, "select public.collect_lab_samples($1, $2, $3, $4) as r", [c.org, order.id, [o.items[0]!.id], key()]);
    o = await call<Order>(lab.user, "select public.enter_lab_result($1, $2, $3, $4, null, null, $5) as r",
      [c.org, o.items[0]!.id, o.items[0]!.row_version, JSON.stringify({ hb: 11 }), key()]);
    expect(await tests()).toEqual([]);
    await call(c.doctor.user, "select public.validate_lab_result($1, $2, $3, $4) as r", [c.org, o.items[0]!.id, o.items[0]!.row_version, key()]);
    expect(await tests()).toMatchObject([{ order_id: order.id, name: "Hémoglobine", flag: "abnormal" }]);
  });
});
