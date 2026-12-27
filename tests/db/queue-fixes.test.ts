import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, passGate, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Queue fixes (docs/feature-specs/03.08-queue-fixes.md): tickets that never change, one patient per doctor, waivers
// with a named approver, pay before lab and pharmacy, a receipt for every payment (0 for a waiver), and Done only when
// the bill is settled. Synthetic people, prices and medicines only.
interface Card { visit_id: string; row_version: number; column: string; service_label: string; next_stop: string | null;
  settled: boolean; waiver: string | null; pay_choice: string; with_membership_id: string | null; left_reason: string | null;
  family_name: string }
interface Board { visits: Card[]; done: Card[]; in_room: { membership_id: string; name: string; ticket: string; visit_id: string }[];
  booked: { family_name: string; price_missing: boolean }[] }
interface Receipt { id: string; receipt_number: string; total_minor: number; visit_id: string | null; ticket: string | null;
  waiver: { reason: string; approved_by: string; requested_by: string } | null }

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const board = (user: string, org: string, facility: string) =>
  call<Board>(user, "select public.reception_board($1, $2) as r", [org, facility]);
const version = (visit: string) =>
  asSuperuser<{ row_version: number }>("select row_version from visits where id = $1", [visit]).then((r) => r.rows[0]!.row_version);
const visitRow = (visit: string) =>
  asSuperuser<{ status: string; left_queue_at: string | null; left_reason: string | null; pay_choice: string; next_stop: string | null;
    cancel_reason: string | null; gate_outcome: string | null }>(
    "select status, left_queue_at, left_reason, pay_choice, next_stop, cancel_reason, gate_outcome from visits where id = $1", [visit])
    .then((r) => r.rows[0]!);
const bills = (visit: string) =>
  asSuperuser<{ id: string; status: string; total_minor: string; discount_minor: string; lines: string }>(
    `select i.id, i.status, i.total_minor, i.discount_minor,
            (select count(*) from invoice_items it where it.invoice_id = i.id) as lines
     from invoices i where i.visit_id = $1 order by i.created_at`, [visit]).then((r) => r.rows);

const NOTE = { complaint: "Toux", diagnoses: [{ code: null, label: "Toux isolée", certainty: "confirmed" }] };
const AMOX = { medicine: "Amoxicilline 500 mg", dose: "1 gélule", frequency: "3 fois par jour", duration_days: 5, quantity: "15" };
const PARA = { medicine: "Paracétamol 500 mg", dose: "1 comprimé", frequency: "si fièvre", quantity: "10" };

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carine Caisse");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Daniel Tchoua");
  const doctor2 = await addStaff(c.owner, c.org, ["doctor"], "Dora Ngo");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nadia Nurse");
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  const store = await addStaff(c.owner, c.org, ["pharmacist", "inventory_officer"], "Pierre Pharmacie");
  // Consultation at 5000 (minor units of the clinic's currency); imaging has no price yet.
  const consult = await call<{ id: string }>(c.owner,
    "select public.create_service($1, 'Consultation générale', null, 'consultation', 5000, $2) as r", [c.org, key()]);
  for (const type of ["consultation", "follow_up"]) {
    await asUser(c.owner, "select public.set_visit_type_service($1, $2, $3, $4)", [c.org, type, consult.id, key()]);
  }
  const patient = (family: string) => call<{ patient_id: string }>(reception.user,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 41, null, null, null, null, null, null, '[]', $4) as r",
    [c.org, c.facility, family, key()]).then((r) => r.patient_id);
  // A consultation walk-in: card, then Check in (settle: none / bill / waive).
  const arrive = async (family: string, o: { settle?: string; urgent?: boolean; reason?: string | null; approver?: string | null;
    by?: string } = {}) => {
    const p = await patient(family);
    const card = await call<{ walk_in_id: string }>(reception.user, "select public.add_walk_in_card($1, $2, $3, $4) as r",
      [c.org, c.facility, p, key()]);
    return call<{ id: string; service_label: string; pay_choice: string; line_number: number }>(o.by ?? reception.user,
      "select public.arrive_visit($1, $2, null, null, $3, $4, $5, null, null, null, $6, $7, null, $8, $9, $10) as r",
      [c.org, c.facility, card.walk_in_id, o.urgent ?? false, o.settle ?? "none",
        o.settle === "bill" ? "employer" : null, o.settle === "bill" ? "Brasseries Test SA" : null, key(),
        o.reason ?? null, o.approver ?? null]);
  };
  const service = async (family: string, s: string, urgent = false) =>
    call<{ id: string; service_label: string }>(reception.user, "select public.check_in_service($1, $2, $3, $4, $5, $6) as r",
      [c.org, c.facility, await patient(family), s, urgent, key()]);
  // The payment gate is tested in payment-gate.test.ts; here it is passed first, leaving the bills as they are.
  const start = async (user: string, visit: string, doctorMembership: string | null = null) => {
    await passGate(visit);
    return call<{ status: string }>(user, "select public.start_visit($1, $2, $3, $4, $5) as r",
      [c.org, visit, await version(visit), key(), doctorMembership]);
  };
  const sendOn = async (user: string, visit: string, stop: string) =>
    call<{ next_stop: string | null; left_queue_at: string | null }>(user,
      "select public.send_visit_on($1, $2, $3, 'home', $4, null, null, null, $5) as r",
      [c.org, visit, await version(visit), stop, key()]);
  const finish = async (user: string, visit: string) =>
    call<{ left_queue_at: string | null }>(user, "select public.complete_after_visit($1, $2, $3, $4) as r",
      [c.org, visit, await version(visit), key()]);
  const left = async (user: string, visit: string, reason: string) =>
    call<{ left_queue_at: string | null }>(user, "select public.patient_left($1, $2, $3, $4, $5) as r",
      [c.org, visit, await version(visit), reason, key()]);
  const pay = (visit: string, method = "mobile_money") =>
    call<{ receipts: { receipt_id: string }[] }>(cashier.user, "select public.take_visit_payment($1, $2, $3, $4, $5, $6) as r",
      [c.org, visit, method, method === "cash" ? null : "mtn", method === "cash" ? null : "MM-TEST-1", key()]);
  const openRegister = () => asUser(cashier.user, "select public.open_cash_session($1, $2, 10000, null, $3)", [c.org, c.facility, key()]);
  const waive = (user: string, visit: string, reason: string | null, approver: string | null) =>
    call<{ waiver_id: string; pay_choice: string }>(user, "select public.request_visit_waiver($1, $2, $3, $4, $5) as r",
      [c.org, visit, reason, approver, key()]);
  const decide = (user: string, waiver: string, approve: boolean) =>
    call<{ status: string; receipt_id: string | null }>(user, "select public.decide_visit_waiver($1, $2, $3, $4, $5) as r",
      [c.org, waiver, approve, approve ? null : "Pas justifié", key()]);
  const waiverOf = (visit: string) =>
    asSuperuser<{ id: string; status: string; receipt_id: string | null }>(
      "select id, status, receipt_id from visit_waivers where visit_id = $1 order by requested_at desc limit 1", [visit])
      .then((r) => r.rows[0]!);
  return { ...c, reception, cashier, doctor, doctor2, nurse, lab, store, patient, arrive, service, start, sendOn, finish,
    left, pay, openRegister, waive, decide, waiverOf };
}

describe("ticket numbers", () => {
  it("gives a service prefix and a number for the day, and the ticket never changes during the visit", async () => {
    const c = await clinic("Qf-Tickets");
    const a = await c.arrive("Alpha");
    const b = await c.arrive("Bravo");
    const l = await c.service("Lima", "lab");
    const p = await c.service("Papa", "pharmacy");
    expect([a.service_label, b.service_label, l.service_label, p.service_label]).toEqual(["C-001", "C-002", "L-001", "P-001"]);
    // Line number (per doctor) is still returned for older screens.
    expect(typeof a.line_number).toBe("number");

    await c.start(c.doctor.user, a.id);
    expect((await board(c.reception.user, c.org, c.facility)).visits.find((v) => v.visit_id === a.id)!.service_label).toBe("C-001");
    await c.sendOn(c.doctor.user, a.id, "cashier");
    const after = (await board(c.reception.user, c.org, c.facility)).visits.find((v) => v.visit_id === a.id)!;
    expect(after).toMatchObject({ column: "after", service_label: "C-001", next_stop: "cashier" });
  });
});

describe("prices come from the service list", () => {
  it("refuses a non-urgent check-in without a price (NO_SERVICE_PRICE); urgent always goes through", async () => {
    const c = await clinic("Qf-Price");
    await expect(c.service("India", "imaging")).rejects.toThrow("NO_SERVICE_PRICE");
    const urgent = await c.service("Juliet", "imaging", true);
    expect(urgent.service_label).toBe("I-001");
    // Lab and pharmacy are priced per test or medicine, not at check-in.
    await c.service("Kilo", "lab");

    const xray = await call<{ id: string }>(c.owner, "select public.create_service($1, 'Radiographie', null, 'imaging', 12000, $2) as r",
      [c.org, key()]);
    await asUser(c.owner, "select public.set_visit_type_service($1, 'imaging_only', $2, $3)", [c.org, xray.id, key()]);
    const priced = await c.service("Mike", "imaging");
    expect(priced.service_label).toBe("I-002");
    expect((await bills(priced.id)).map((x) => [x.total_minor, x.lines])).toEqual([["12000", "1"]]);
  });

  it("adds the consultation fee as a bill line at check-in", async () => {
    const c = await clinic("Qf-Line");
    const a = await c.arrive("Alpha");
    expect((await bills(a.id)).map((x) => [x.status, x.total_minor, x.lines])).toEqual([["issued", "5000", "1"]]);
  });
});

describe("one patient per doctor", () => {
  it("refuses Call in for a doctor who already has a patient (DOCTOR_BUSY), on every path", async () => {
    const c = await clinic("Qf-Doctor");
    const a = await c.arrive("Alpha");
    const b = await c.arrive("Bravo");
    await c.start(c.doctor.user, a.id);
    const bd = await board(c.reception.user, c.org, c.facility);
    expect(bd.in_room).toEqual([{ membership_id: c.doctor.membership, name: "Daniel Tchoua", ticket: "C-001", visit_id: a.id,
      patient: "Alpha Synthia" }]);
    expect(bd.visits.find((v) => v.visit_id === a.id)).toMatchObject({ column: "with_doctor", with_membership_id: c.doctor.membership });

    await expect(c.start(c.doctor.user, b.id)).rejects.toThrow("DOCTOR_BUSY");
    // The desk names the doctor: still busy. Without a doctor at all: DOCTOR_REQUIRED.
    await expect(c.start(c.nurse.user, b.id, c.doctor.membership)).rejects.toThrow("DOCTOR_BUSY");
    await expect(c.start(c.nurse.user, b.id)).rejects.toThrow("DOCTOR_REQUIRED");
    // Even a direct table update hits the same rule.
    await expect(asSuperuser("update visits set status = 'in_care', waiting_for = 'doctor', with_membership_id = $2 where id = $1",
      [b.id, c.doctor.membership])).rejects.toThrow("DOCTOR_BUSY");

    // Another doctor is free; once Dr Tchoua sends C-001 on, they can call the next one.
    await c.start(c.nurse.user, b.id, c.doctor2.membership);
    const c3 = await c.arrive("Charlie");
    await c.sendOn(c.doctor.user, a.id, "cashier");
    expect((await c.start(c.doctor.user, c3.id)).status).toBe("in_care");
  });
});

describe("waivers", () => {
  it("needs a reason and a named approver who is someone else with discount approval", async () => {
    const c = await clinic("Qf-Waive-Rules");
    await expect(c.arrive("Alpha", { settle: "free" })).rejects.toThrow("INVALID_REQUEST");
    await expect(c.arrive("Alpha2", { settle: "waive", reason: null, approver: c.owner })).rejects.toThrow("WAIVER_REASON_REQUIRED");
    await expect(c.arrive("Alpha3", { settle: "waive", reason: "Indigent patient", approver: null }))
      .rejects.toThrow("WAIVER_APPROVER_REQUIRED");
    await expect(c.arrive("Alpha4", { settle: "waive", reason: "Indigent patient", approver: c.cashier.user }))
      .rejects.toThrow("NOT_AN_APPROVER");
    // 03.08d (ADR 0011): a discount approver's own Free is recorded at once, with no second person.
    expect(await c.arrive("Alpha5", { settle: "waive", reason: "Indigent patient", approver: c.owner, by: c.owner }))
      .toMatchObject({ pay_choice: "waived", gate_outcome: "free" });
    // The list of approvers never holds the person asking.
    const approvers = await call<{ user_id: string }[]>(c.reception.user, "select public.list_waiver_approvers($1, $2) as r",
      [c.org, c.facility]);
    expect(approvers.map((x) => x.user_id)).toContain(c.owner);
    expect(approvers.map((x) => x.user_id)).not.toContain(c.reception.user);
  });

  it("approved: bill lines kept with a 0 total, a 0 receipt marked Waived with reason and approver; settled", async () => {
    const c = await clinic("Qf-Waive-Yes");
    const v = await c.arrive("Alpha", { settle: "waive", reason: "Indigent patient", approver: c.owner });
    expect(v.pay_choice).toBe("waived");
    let card = (await board(c.reception.user, c.org, c.facility)).visits[0]!;
    expect(card).toMatchObject({ waiver: "pending", settled: false });
    // 03.08d: a pending waiver holds the card at Payment (the doctor waits), and no money can be taken meanwhile.
    await expect(call(c.doctor.user, "select public.start_visit($1, $2, $3, $4) as r", [c.org, v.id, await version(v.id), key()]))
      .rejects.toThrow("PAYMENT_REQUIRED");
    await expect(c.pay(v.id)).rejects.toThrow("WAIVER_PENDING");
    // Finance → Approvals lists it for the approver only.
    const pending = await call<{ waiver_id: string; reason: string }[]>(c.owner, "select public.list_pending_waivers($1) as r", [c.org]);
    expect(pending).toMatchObject([{ reason: "Indigent patient" }]);
    await expect(call(c.reception.user, "select public.list_pending_waivers($1) as r", [c.org])).rejects.toThrow("PERMISSION_DENIED");

    const w = await c.waiverOf(v.id);
    await expect(c.decide(c.reception.user, w.id, true)).rejects.toThrow("PERMISSION_DENIED");
    await c.decide(c.owner, w.id, true);
    await expect(c.decide(c.owner, w.id, true)).rejects.toThrow("ALREADY_DECIDED");
    expect(await visitRow(v.id)).toMatchObject({ gate_outcome: "free" });
    await c.start(c.doctor.user, v.id);

    const done = await c.waiverOf(v.id);
    expect(done.status).toBe("approved");
    const [inv] = await bills(v.id);
    expect(inv).toMatchObject({ status: "paid", total_minor: "0", discount_minor: "5000", lines: "1" });
    const receipt = await call<Receipt>(c.owner, "select public.get_receipt($1, $2) as r", [c.org, done.receipt_id]);
    expect(receipt).toMatchObject({ total_minor: 0, visit_id: v.id, ticket: "C-001",
      waiver: { reason: "Indigent patient", approved_by: expect.stringContaining("Owner") } });
    expect(receipt.receipt_number).toBeTruthy();
    card = (await board(c.reception.user, c.org, c.facility)).visits[0]!;
    expect(card).toMatchObject({ waiver: "approved", settled: true });
    // Done straight away: nothing is due.
    expect((await c.sendOn(c.doctor.user, v.id, "done")).left_queue_at).not.toBeNull();
    expect((await board(c.reception.user, c.org, c.facility)).done).toMatchObject([{ visit_id: v.id, left_reason: "finished" }]);
  });

  it("rejected: the bill is issued and the visit is unpaid again", async () => {
    const c = await clinic("Qf-Waive-No");
    const v = await c.arrive("Alpha");
    const asked = await c.waive(c.reception.user, v.id, "Student", c.owner);
    expect(asked.pay_choice).toBe("waived");
    await expect(c.waive(c.reception.user, v.id, "Student", c.owner)).rejects.toThrow("WAIVER_PENDING");
    await c.decide(c.owner, asked.waiver_id, false);
    expect((await visitRow(v.id)).pay_choice).toBe("unpaid");
    expect((await bills(v.id)).map((x) => [x.status, x.total_minor])).toEqual([["issued", "5000"]]);
    expect((await board(c.reception.user, c.org, c.facility)).visits[0]).toMatchObject({ waiver: "rejected", settled: false });
  });
});

describe("pay before service", () => {
  it("lab: no sample before the tests are paid (NOT_PAID), unless urgent", async () => {
    const c = await clinic("Qf-Lab");
    const svc = await call<{ id: string }>(c.owner, "select public.create_service($1, 'Hémoglobine', null, 'laboratory', 3000, $2) as r",
      [c.org, key()]);
    const test = await call<{ id: string }>(c.lab.user, "select public.create_lab_test($1, $2, $3) as r", [c.org, JSON.stringify({
      name: "Hémoglobine", section: "haematology", sample_type: "blood", service_id: svc.id,
      parameters: [{ key: "hb", name: "Hémoglobine", kind: "number", unit: "g/dL", decimals: 1 }] }), key()]);
    const order = async (visit: string, urgent: boolean) => {
      const o = await call<{ id: string }>(c.lab.user, "select public.create_lab_order($1, $2, 'walk_in', null, null, $3, $4, $5) as r",
        [c.org, visit, urgent, [test.id], key()]);
      const d = await call<{ id: string; items: { id: string }[] }>(c.lab.user, "select public.get_lab_order($1, $2) as r", [c.org, o.id]);
      return () => call(c.lab.user, "select public.collect_lab_samples($1, $2, $3, $4) as r", [c.org, d.id, d.items.map((i) => i.id), key()]);
    };
    const v = await c.service("Lima", "lab");
    const collect = await order(v.id, false);
    await expect(collect()).rejects.toThrow("PAYMENT_REQUIRED");
    const finishWalkIn = async () => call<{ left_queue_at: string | null }>(c.lab.user,
      "select public.finish_service_visit($1, $2, $3, $4) as r", [c.org, v.id, await version(v.id), key()]);
    await expect(finishWalkIn()).rejects.toThrow("NOT_SETTLED");
    await c.pay(v.id);
    await collect();
    // The lab walk-in's Finish on the board (finish_service_visit) once paid.
    expect((await finishWalkIn()).left_queue_at).not.toBeNull();

    // 03.08d: urgent is not let through on its own; Emergency, pay later is recorded with a reason, then the sample.
    const u = await c.service("Uniform", "lab", true);
    const urgent = await order(u.id, true);
    await expect(urgent()).rejects.toThrow("PAYMENT_REQUIRED");
    const uo = await asSuperuser<{ id: string }>("select id from lab_orders where visit_id = $1", [u.id]).then((r) => r.rows[0]!.id);
    await call(c.lab.user,
      "select public.record_payment_decision($1, null, $2, 'pay_later', null, null, null, null, 'Urgence vitale', null, null, null, null, $3) as r",
      [c.org, uo, key()]);
    await urgent();
  });

  it("pharmacy: bill the medicine first, give it out once paid (urgent visits: pharmacy-dispensing.test.ts)", async () => {
    const c = await clinic("Qf-Rx");
    const setup = await call<{ categories: { id: string; name: string }[] }>(c.store.user, "select public.list_stock_setup($1) as r", [c.org]);
    const medicines = setup.categories.find((x) => x.name === "Médicaments")!.id;
    const item = (name: string) => call<{ id: string }>(c.store.user,
      "select public.save_inventory_item($1, null, null, $2, $3, null, 'comprimé', true, 0, false, $4) as r",
      [c.org, medicines, name, key()]).then((r) => r.id);
    const pharmacy = await call<{ id: string }>(c.store.user,
      "select public.save_stock_location($1, $2, null, null, 'Pharmacie', 'pharmacy', null, false, $3) as r",
      [c.org, c.facility, key()]).then((r) => r.id);
    const amox = await item("Amoxicilline 500 mg gélule");
    const para = await item("Paracétamol 500 mg comprimé");
    for (const [it, batch] of [[amox, "AMX-1"], [para, "PAR-1"]] as const) {
      await call(c.store.user, "select public.receive_stock($1, $2, $3, 40, $4, '2031-12-31'::date, null, null, null, null, $5) as r",
        [c.org, pharmacy, it, batch, key()]);
    }
    const price = await call<{ id: string }>(c.owner, "select public.create_service($1, 'Amoxicilline 500 mg', null, 'medication', 150, $2) as r",
      [c.org, key()]);
    await call(c.store.user, "select public.link_item_service($1, $2, $3, $4) as r", [c.org, amox, price.id, key()]);

    // A consultation (not urgent), paid, then a prescription.
    const v = await c.arrive("Alpha");
    await c.pay(v.id);
    await c.start(c.doctor.user, v.id);
    const started = await call<{ id: string; row_version: number }>(c.doctor.user,
      "select public.start_note($1, $2, 'consultation', $3) as r", [c.org, v.id, key()]);
    const note = (await call<{ id: string }>(c.doctor.user, "select public.sign_note($1, $2, $3, $4, $5) as r",
      [c.org, started.id, started.row_version, JSON.stringify({ ...NOTE, prescriptions: [AMOX, PARA] }), key()])).id;
    expect((await c.sendOn(c.doctor.user, v.id, "pharmacy")).next_stop).toBe("pharmacy");

    const dispense = (lines: unknown[]) => call(c.store.user, "select public.dispense_prescription($1, $2, $3, $4, null, $5) as r",
      [c.org, note, pharmacy, JSON.stringify(lines), key()]);
    const bill = (lines: unknown[]) => call<{ bills: unknown[] }>(c.store.user, "select public.bill_prescription($1, $2, $3, $4) as r",
      [c.org, note, JSON.stringify(lines), key()]);
    // Not billed yet: refused.
    await expect(dispense([{ index: 0, outcome: "full", item_id: amox, quantity: 15 }])).rejects.toThrow("NOT_BILLED");
    // Paracetamol has no price: it cannot be billed, but may be given (nothing to pay).
    await expect(bill([{ index: 1, item_id: para, quantity: 10 }])).rejects.toThrow("NO_PRICE");
    await expect(bill([{ index: 0, item_id: amox, quantity: 0 }])).rejects.toThrow("WHOLE_UNITS");
    await bill([{ index: 0, item_id: amox, quantity: 15 }]);
    const rxBills = (await bills(v.id)).filter((x) => x.total_minor === "2250");
    expect(rxBills).toHaveLength(1);
    // Billed but unpaid: refused, and the card says Unpaid — send to cashier.
    await expect(dispense([{ index: 0, outcome: "full", item_id: amox, quantity: 15 }])).rejects.toThrow("NOT_PAID");
    await expect(dispense([{ index: 0, outcome: "full", item_id: amox, quantity: 16 }])).rejects.toThrow("MORE_THAN_BILLED");
    expect((await board(c.reception.user, c.org, c.facility)).visits[0]).toMatchObject({ next_stop: "pharmacy", settled: false });
    await c.pay(v.id);
    await dispense([{ index: 0, outcome: "full", item_id: amox, quantity: 15 }, { index: 1, outcome: "full", item_id: para, quantity: 10 }]);
    // The medicine is not billed twice.
    expect((await bills(v.id)).filter((x) => x.total_minor === "2250")).toHaveLength(1);
    // 03.08c: paid and given out, the card goes to Done by itself.
    expect((await board(c.reception.user, c.org, c.facility)).visits.find((x) => x.visit_id === v.id)).toBeUndefined();
  });
});

describe("receipts and Done", () => {
  it("cash needs the cashier's open register; every payment makes a numbered receipt linked to the visit and register", async () => {
    const c = await clinic("Qf-Receipt");
    const v = await c.arrive("Alpha");
    await expect(c.pay(v.id, "cash")).rejects.toThrow("NO_OPEN_REGISTER");
    await c.openRegister();
    const paid = await c.pay(v.id, "cash");
    const id = paid.receipts[0]!.receipt_id;
    const row = await asSuperuser<{ visit_id: string; cash_session_id: string | null; total_minor: string; receipt_number: string }>(
      "select visit_id, cash_session_id, total_minor, receipt_number from receipts where id = $1", [id]);
    expect(row.rows[0]).toMatchObject({ visit_id: v.id, total_minor: "5000" });
    expect(row.rows[0]!.cash_session_id).not.toBeNull();
    expect(row.rows[0]!.receipt_number).toBeTruthy();
    const receipt = await call<Receipt>(c.cashier.user, "select public.get_receipt($1, $2) as r", [c.org, id]);
    expect(receipt).toMatchObject({ visit_id: v.id, ticket: "C-001", waiver: null });
  });

  it("a visit reaches Done only when settled; Send on → Done goes to the cashier while money is due", async () => {
    const c = await clinic("Qf-Done");
    const v = await c.arrive("Alpha");
    await c.start(c.doctor.user, v.id);
    await expect(c.sendOn(c.doctor.user, v.id, "lab")).rejects.toThrow("NO_LAB_ORDER");
    const sent = await c.sendOn(c.doctor.user, v.id, "done");
    expect(sent).toMatchObject({ next_stop: "cashier", left_queue_at: null });
    expect((await board(c.reception.user, c.org, c.facility)).visits[0]).toMatchObject({ column: "after", next_stop: "cashier" });
    await expect(c.finish(c.reception.user, v.id)).rejects.toThrow("NOT_SETTLED");
    // Move it to another stop and back.
    await call(c.reception.user, "select public.set_next_stop($1, $2, $3, 'imaging', $4) as r", [c.org, v.id, await version(v.id), key()]);
    expect((await visitRow(v.id)).next_stop).toBe("imaging");
    await c.pay(v.id);
    await c.finish(c.reception.user, v.id);
    const bd = await board(c.reception.user, c.org, c.facility);
    expect(bd.visits).toEqual([]);
    expect(bd.done).toMatchObject([{ visit_id: v.id, column: "done", left_reason: "finished", service_label: "C-001" }]);

    // Invoiced (bill later) counts as settled.
    const inv = await c.arrive("Bravo", { settle: "bill" });
    expect(inv.pay_choice).toBe("invoiced");
    await c.start(c.doctor.user, inv.id);
    expect((await c.sendOn(c.doctor.user, inv.id, "done")).left_queue_at).not.toBeNull();
  });

  it("Patient left asks for a reason and saves it: left before being seen, finished, referred", async () => {
    const c = await clinic("Qf-Left");
    const gone = await c.arrive("Alpha");
    await expect(c.left(c.reception.user, gone.id, "bored")).rejects.toThrow("INVALID_REQUEST");
    await expect(c.left(c.reception.user, gone.id, "finished")).rejects.toThrow("INVALID_TRANSITION");
    await expect(c.left(c.lab.user, gone.id, "left_before_seen")).rejects.toThrow("PERMISSION_DENIED");
    await c.left(c.reception.user, gone.id, "left_before_seen");
    expect(await visitRow(gone.id)).toMatchObject({ status: "cancelled", left_reason: "left_before_seen",
      cancel_reason: "left_without_being_seen" });

    // Referred elsewhere with money due: leaves the board, the bill stays due in Finance.
    const ref = await c.arrive("Bravo");
    await c.start(c.doctor.user, ref.id);
    await c.sendOn(c.doctor.user, ref.id, "done");
    expect((await c.left(c.reception.user, ref.id, "referred")).left_queue_at).not.toBeNull();
    expect(await visitRow(ref.id)).toMatchObject({ status: "clinically_closed", left_reason: "referred" });
    expect((await bills(ref.id)).map((x) => x.status)).toEqual(["issued"]);
    const bd = await board(c.reception.user, c.org, c.facility);
    expect(bd.done.map((d) => d.left_reason).sort()).toEqual(["left_before_seen", "referred"]);
  });
});
