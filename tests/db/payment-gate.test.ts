// One payment gate before the doctor and the sample (docs/feature-specs/03.08d-payment-gate-and-boards.md,
// docs/adr/0011-payment-gate.md): nothing passes Payment without a decision, whatever the command; the four outcomes
// on visits and lab requests, and how they show in Finance; Already covered; the stage log. Synthetic data only.
import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, checkInLab, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

type Item = { id: string; status: string; row_version: number };
type Order = { id: string; visit_id: string; row_version: number; board_stage: string; gate_outcome: string | null; items: Item[] };
type Decision = { outcome: string | null; status?: string; waiver_id?: string; stage?: string; board_stage?: string;
  amount_minor: number };

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const one = <T>(sql: string, args: unknown[]) => asSuperuser<T & Record<string, unknown>>(sql, args).then((r) => r.rows[0]!);
const visitRow = (id: string) => one<{ status: string; waiting_for: string; gate_outcome: string | null; row_version: number;
  stage: string; pay_choice: string }>(
  "select v.status, v.waiting_for, v.gate_outcome, v.row_version, v.pay_choice, private.visit_stage(v) as stage from visits v where v.id = $1",
  [id]);
const orderRow = (id: string) => one<{ board_stage: string; gate_outcome: string | null; row_version: number }>(
  "select board_stage, gate_outcome, row_version from lab_orders where id = $1", [id]);
const bills = (visit: string) => asSuperuser<{ status: string; total_minor: string; paid_minor: string; billed_later_at: string | null;
  payer_kind: string | null; payer_name: string | null; discount_minor: string }>(
  "select status, total_minor, paid_minor, billed_later_at, payer_kind, payer_name, discount_minor from invoices where visit_id = $1 and status <> 'void' order by created_at",
  [visit]).then((r) => r.rows);
const decisions = (visit: string) => asSuperuser<{ outcome: string; source: string; lab_order_id: string | null; reason: string | null;
  payer_kind: string | null; decided_by: string | null; requested_by: string | null; amount_minor: string }>(
  "select outcome, source, lab_order_id, reason, payer_kind, decided_by, requested_by, amount_minor from payment_decisions where visit_id = $1 order by decided_at",
  [visit]).then((r) => r.rows);

const HB = { name: "Hémoglobine", section: "haematology", sample_type: "blood",
  parameters: [{ key: "hb", name: "Hb", kind: "number", unit: "g/dL", decimals: 1, ranges: [{ low: 11.5, high: 16.5 }] }] };

async function clinic(label: string, priced = true) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carine Caisse");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nadia Nurse");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Daniel Tchoua");
  const doctor2 = await addStaff(c.owner, c.org, ["doctor"], "Dora Mbarga");
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  const labCash = await addStaff(c.owner, c.org, ["lab_technician", "lab_payments"], "Lina Labo Caisse");
  const approver = await addStaff(c.owner, c.org, ["receptionist", "discount_approver"], "Paul Approbateur");
  let hb: string | null = null;
  if (priced) {
    const consult = await call<{ id: string }>(c.owner,
      "select public.create_service($1, 'Consultation générale', null, 'consultation', 5000, $2) as r", [c.org, key()]);
    await asUser(c.owner, "select public.set_visit_type_service($1, 'consultation', $2, $3)", [c.org, consult.id, key()]);
    const service = await call<{ id: string }>(c.owner,
      "select public.create_service($1, 'Hémoglobine', null, 'laboratory', 3000, $2) as r", [c.org, key()]);
    hb = (await call<{ id: string }>(lab.user, "select public.create_lab_test($1, $2, $3) as r",
      [c.org, JSON.stringify({ ...HB, service_id: service.id }), key()])).id;
  }
  const patient = (family: string) => call<{ patient_id: string }>(reception.user,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 41, null, null, null, null, null, null, '[]', $4) as r",
    [c.org, c.facility, family, key()]).then((r) => r.patient_id);
  const arrive = async (family: string, settle = "none", reason: string | null = null, urgent = false, user = reception.user) => {
    const card = await call<{ walk_in_id: string }>(reception.user, "select public.add_walk_in_card($1, $2, $3, $4) as r",
      [c.org, c.facility, await patient(family), key()]);
    return call<{ id: string; stage: string; gate_outcome: string | null }>(user,
      "select public.arrive_visit($1, $2, null, null, $3, $4, $5, null, null, null, null, null, null, $6, $7) as r",
      [c.org, c.facility, card.walk_in_id, urgent, settle, key(), reason]);
  };
  const decide = (user: string, o: { visit?: string | null; order?: string | null; outcome: string; amount?: number | null;
    method?: string | null; reason?: string | null; approver?: string | null; payerKind?: string | null; payerName?: string | null },
  idem = key()) =>
    call<Decision>(user,
      "select public.record_payment_decision($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, null, $13) as r",
      [c.org, o.visit ?? null, o.order ?? null, o.outcome, o.amount ?? null,
        o.method ?? (o.outcome === "paid" ? "mobile_money" : null), o.outcome === "paid" && o.method !== "cash" ? "mtn" : null,
        o.outcome === "paid" ? "MM-TEST-1" : null,
        o.reason ?? null, o.approver ?? null, o.payerKind ?? null, o.payerName ?? null, idem]);
  const start = async (visit: string, user = doctor.user) =>
    call(user, "select public.start_visit($1, $2, $3, $4) as r", [c.org, visit, (await visitRow(visit)).row_version, key()]);
  const moveTo = async (user: string, visit: string, to: string) =>
    call(user, "select public.move_visit_to($1, $2, $3, $4, $5, 'menu', $6) as r",
      [c.org, visit, (await visitRow(visit)).row_version, to, to === "with_doctor" ? doctor.membership : null, key()]);
  const labWalkIn = (family: string, urgent = false) => patient(family).then((p) => call<Order>(lab.user,
    "select public.create_walk_in_lab_request($1, $2, $3, null, $4, null, $5, false, $6) as r",
    [c.org, c.facility, p, [hb], urgent, key()]));
  const order = (visit: string) => call<Order>(doctor.user,
    "select public.create_lab_order($1, $2, 'walk_in', null, null, false, $3, $4) as r", [c.org, visit, [hb], key()]);
  const send = async (id: string, user = lab.user) => call<Order>(user,
    "select public.send_lab_to_payment($1, $2, $3, $4) as r", [c.org, id, (await orderRow(id)).row_version, key()]);
  const collect = async (id: string, user = lab.user) => {
    const items = await asSuperuser<{ id: string }>("select id from lab_order_items where order_id = $1", [id]);
    return call<Order>(user, "select public.collect_lab_samples($1, $2, $3, $4) as r", [c.org, id, items.rows.map((i) => i.id), key()]);
  };
  return { ...c, reception, cashier, nurse, doctor, doctor2, lab, labCash, approver, hb, patient, arrive, decide, start, moveTo,
    labWalkIn, order, send, collect };
}

describe("nothing passes Payment without a decision", () => {
  it("a consultation waits at Payment, and no command, old or new, sends it to the doctor", async () => {
    const c = await clinic("Gate-Bypass");
    const v = await c.arrive("Abena");
    expect(v.stage).toBe("payment");
    expect(v.gate_outcome).toBeNull();
    await expect(c.start(v.id)).rejects.toThrow("PAYMENT_REQUIRED");
    // Putting the card in the doctor's line does not pass the gate: it is still at Payment.
    await c.moveTo(c.reception.user, v.id, "waiting");
    expect((await visitRow(v.id)).stage).toBe("payment");
    await expect(c.moveTo(c.nurse.user, v.id, "with_doctor")).rejects.toThrow("PAYMENT_REQUIRED");
    // An urgent arrival is not let through on its own either: Emergency, pay later is the choice for it.
    const u = await c.arrive("Urgent", "none", null, true);
    expect((await visitRow(u.id)).stage).toBe("payment");
    await expect(c.start(u.id)).rejects.toThrow("PAYMENT_REQUIRED");
    // The older check-in command asked for the doctor's line straight away: it is at Payment all the same.
    const p = await c.patient("Old");
    const old = await call<{ id: string }>(c.reception.user,
      "select public.check_in_patient($1, $2, $3, 'consultation', 'urgent', 'doctor', null, null, $4) as r",
      [c.org, c.facility, p, key()]);
    expect((await visitRow(old.id)).stage).toBe("payment");
    await expect(c.start(old.id)).rejects.toThrow("PAYMENT_REQUIRED");
    // Writing the table directly: staff cannot touch it at all, and even the database owner is stopped by the rule.
    await expect(asUser(c.doctor.user, "update public.visits set status = 'in_care' where id = $1", [v.id]))
      .rejects.toThrow(/permission denied/);
    await expect(asSuperuser("update visits set status = 'in_care', waiting_for = 'doctor' where id = $1", [v.id]))
      .rejects.toThrow("PAYMENT_REQUIRED");
    // The decision columns change only through a decision.
    await expect(asSuperuser("update visits set gate_outcome = 'paid', gate_at = now() where id = $1", [v.id]))
      .rejects.toThrow("IMMUTABLE_RECORD");
    await expect(call(c.doctor.user, "select public.record_payment_decision($1, $2, null, 'paid', 5000, 'mobile_money', null, 'X', null, null, null, null, null, $3) as r",
      [c.org, v.id, key()])).rejects.toThrow("PERMISSION_DENIED");
    expect((await visitRow(v.id)).stage).toBe("payment");
  });

  it("a lab request waits at Requested, and no sample is taken before its check-in (ADR 0018)", async () => {
    const c = await clinic("Gate-Lab-Bypass");
    const o = await c.labWalkIn("Bisi");
    expect(o.board_stage).toBe("requested");
    await expect(c.collect(o.id)).rejects.toThrow("CHECK_IN_REQUIRED");
    // Urgent requests are no longer let through on their own.
    const u = await c.labWalkIn("Urgent", true);
    await expect(c.collect(u.id)).rejects.toThrow("CHECK_IN_REQUIRED");
    // "Send to payment" of a screen opened before the release: nothing to send, no error.
    expect((await c.send(o.id)).board_stage).toBe("requested");
    await expect(c.collect(o.id)).rejects.toThrow("CHECK_IN_REQUIRED");
    await expect(asSuperuser("update lab_order_items set status = 'collected' where order_id = $1", [o.id]))
      .rejects.toThrow("CHECK_IN_REQUIRED");
    await expect(asSuperuser("update lab_orders set checked_in_at = now() where id = $1", [o.id])).rejects.toThrow("IMMUTABLE_RECORD");
    await expect(asSuperuser("update lab_orders set gate_outcome = 'covered', gate_at = now() where id = $1", [o.id]))
      .rejects.toThrow("IMMUTABLE_RECORD");
    // Decisions are never changed or removed.
    const paid = await c.decide(c.labCash.user, { order: o.id, outcome: "paid", amount: 3000 });
    expect(paid.outcome).toBe("paid");
    await expect(asSuperuser("update payment_decisions set outcome = 'free' where lab_order_id = $1", [o.id])).rejects.toThrow("APPEND_ONLY");
    await expect(asSuperuser("delete from payment_decisions where lab_order_id = $1", [o.id])).rejects.toThrow("APPEND_ONLY");
    // Paid is not checked in.
    await expect(c.collect(o.id)).rejects.toThrow("CHECK_IN_REQUIRED");
    await checkInLab(c.lab.user, c.org, o.id);
    expect((await c.collect(o.id)).board_stage).toBe("enter_result");
  });
});

describe("the four outcomes, on a visit", () => {
  it("Paid: the amount due, a method and a receipt; the patient goes on to the doctor", async () => {
    const c = await clinic("Gate-Paid");
    const v = await c.arrive("Paid");
    await expect(c.decide(c.cashier.user, { visit: v.id, outcome: "paid", amount: 4000 })).rejects.toThrow("AMOUNT_CHANGED");
    await expect(c.decide(c.reception.user, { visit: v.id, outcome: "paid", amount: 5000 })).rejects.toThrow("PERMISSION_DENIED");
    await expect(c.decide(c.cashier.user, { visit: v.id, outcome: "paid", amount: 5000, method: "cash" })).rejects.toThrow("NO_OPEN_REGISTER");
    const d = await c.decide(c.cashier.user, { visit: v.id, outcome: "paid", amount: 5000 });
    expect(d).toMatchObject({ outcome: "paid", stage: "waiting", amount_minor: 5000 });
    expect(await bills(v.id)).toMatchObject([{ status: "paid", paid_minor: "5000" }]);
    expect(await decisions(v.id)).toMatchObject([{ outcome: "paid", source: "board", decided_by: c.cashier.user }]);
    await expect(c.decide(c.cashier.user, { visit: v.id, outcome: "paid", amount: 5000 })).rejects.toThrow("ALREADY_DECIDED");
    await c.start(v.id);
    expect((await visitRow(v.id)).stage).toBe("with_doctor");
  });

  it("Free: a discount approver records it at once; anyone else asks, and the card waits for the answer", async () => {
    const c = await clinic("Gate-Free");
    const v = await c.arrive("Asked");
    await expect(c.decide(c.reception.user, { visit: v.id, outcome: "free", reason: "x" })).rejects.toThrow("WAIVER_REASON_REQUIRED");
    await expect(c.decide(c.reception.user, { visit: v.id, outcome: "free", reason: "Patient indigent" }))
      .rejects.toThrow("WAIVER_APPROVER_REQUIRED");
    const asked = await c.decide(c.reception.user, { visit: v.id, outcome: "free", reason: "Patient indigent", approver: c.approver.user });
    expect(asked).toMatchObject({ outcome: null, status: "pending" });
    expect((await visitRow(v.id)).stage).toBe("payment");
    await expect(c.decide(c.cashier.user, { visit: v.id, outcome: "paid", amount: 5000 })).rejects.toThrow("WAIVER_PENDING");
    await expect(c.start(v.id)).rejects.toThrow("PAYMENT_REQUIRED");
    await call(c.approver.user, "select public.decide_visit_waiver($1, $2, true, null, $3) as r", [c.org, asked.waiver_id, key()]);
    expect(await visitRow(v.id)).toMatchObject({ stage: "waiting", gate_outcome: "free", pay_choice: "waived" });
    expect(await decisions(v.id)).toMatchObject([{ outcome: "free", reason: "Patient indigent", requested_by: c.reception.user,
      decided_by: c.approver.user }]);

    // A rejection issues the bill; the card stays at Payment.
    const r = await c.arrive("Rejected");
    const ask = await c.decide(c.reception.user, { visit: r.id, outcome: "free", reason: "Patient indigent", approver: c.approver.user });
    await call(c.approver.user, "select public.decide_visit_waiver($1, $2, false, null, $3) as r", [c.org, ask.waiver_id, key()]);
    expect(await visitRow(r.id)).toMatchObject({ stage: "payment", pay_choice: "unpaid" });
    expect(await bills(r.id)).toMatchObject([{ status: "issued", total_minor: "5000" }]);

    // The approver's own Free: at once, with a 0 receipt for Finance.
    const own = await c.arrive("Own");
    expect(await c.decide(c.approver.user, { visit: own.id, outcome: "free", reason: "Staff family" }))
      .toMatchObject({ outcome: "free", stage: "waiting" });
    // The bill was issued at arrival: Free voids it (a draft would be discounted to 0 instead).
    expect((await asSuperuser<{ status: string }>("select status from invoices where visit_id = $1", [own.id])).rows)
      .toEqual([{ status: "void" }]);
    expect((await one<{ n: string }>("select count(*) as n from receipts where visit_id = $1 and waiver_id is not null and total_minor = 0",
      [own.id])).n).toBe("1");
  });

  it("Billed to invoice: who pays; an unpaid bill in Finance, billed later", async () => {
    const c = await clinic("Gate-Invoiced");
    const v = await c.arrive("Insured");
    await expect(c.decide(c.nurse.user, { visit: v.id, outcome: "invoiced", payerKind: "patient" })).rejects.toThrow("PERMISSION_DENIED");
    await expect(c.decide(c.reception.user, { visit: v.id, outcome: "invoiced", payerKind: "insurer" })).rejects.toThrow("PAYER_NAME_REQUIRED");
    expect(await c.decide(c.reception.user, { visit: v.id, outcome: "invoiced", payerKind: "insurer", payerName: "Assurance Test SA" }))
      .toMatchObject({ outcome: "invoiced", stage: "waiting" });
    expect(await bills(v.id)).toMatchObject([{ status: "issued", paid_minor: "0", payer_kind: "insurer", payer_name: "Assurance Test SA" }]);
    expect((await bills(v.id))[0]!.billed_later_at).not.toBeNull();
  });

  it("Emergency, pay later: a reason; the doctor takes the patient at once and the balance stays open", async () => {
    const c = await clinic("Gate-Emergency");
    const v = await c.arrive("Emergency");
    await expect(c.decide(c.nurse.user, { visit: v.id, outcome: "pay_later" })).rejects.toThrow("REASON_REQUIRED");
    expect(await c.decide(c.nurse.user, { visit: v.id, outcome: "pay_later", reason: "Détresse respiratoire" }))
      .toMatchObject({ outcome: "pay_later", stage: "waiting" });
    await c.start(v.id);
    expect((await visitRow(v.id)).stage).toBe("with_doctor");
    expect(await bills(v.id)).toMatchObject([{ status: "issued", paid_minor: "0", payer_kind: "patient" }]);
    expect(await decisions(v.id)).toMatchObject([{ outcome: "pay_later", reason: "Détresse respiratoire", decided_by: c.nurse.user }]);

    // At the desk in one step, even before a price is set for the visit type.
    const e = await c.arrive("Arrival", "emergency", "Accident de la route");
    expect(e).toMatchObject({ stage: "waiting", gate_outcome: "pay_later" });
    await c.start(e.id, c.doctor2.user);
    const bare = await clinic("Gate-Emergency-NoPrice", false);
    const b = await bare.arrive("NoPrice", "emergency", "Accident de la route");
    expect(b.stage).toBe("waiting");
  });
});

describe("never charged twice", () => {
  it("nothing due passes at once as Already covered; money taken elsewhere passes the gate too", async () => {
    const bare = await clinic("Gate-Covered", false);
    const v = await bare.arrive("Free clinic");
    expect(v).toMatchObject({ stage: "waiting", gate_outcome: "covered" });

    const c = await clinic("Gate-Elsewhere");
    const p = await c.arrive("Cashier");
    // The cashier's own command (Finance, the till) settles the bill: the gate records it and the card moves on.
    await call(c.cashier.user, "select public.take_visit_payment($1, $2, 'mobile_money', 'mtn', 'MM-TEST-2', $3) as r",
      [c.org, p.id, key()]);
    expect(await visitRow(p.id)).toMatchObject({ stage: "waiting", gate_outcome: "paid" });
    expect(await decisions(p.id)).toMatchObject([{ outcome: "paid", source: "finance" }]);
    // A choice after that is refused, so nobody pays again.
    await expect(c.decide(c.cashier.user, { visit: p.id, outcome: "paid", amount: 5000 })).rejects.toThrow("ALREADY_DECIDED");
  });
});

describe("the four outcomes, on a lab request", () => {
  it("Paid by the lab's till, Free, Billed to invoice and Emergency settle the request; it is checked in after", async () => {
    const c = await clinic("Gate-Lab-Outcomes");
    const a = await c.labWalkIn("LabPaid");
    await expect(c.decide(c.lab.user, { order: a.id, outcome: "paid", amount: 3000 })).rejects.toThrow("PERMISSION_DENIED");
    expect(await c.decide(c.labCash.user, { order: a.id, outcome: "paid", amount: 3000 })).toMatchObject({ outcome: "paid",
      board_stage: "requested" });
    expect((await checkInLab(c.lab.user, c.org, a.id)).board_stage).toBe("take_sample");

    const f = await c.labWalkIn("LabFree");
    const ask = await c.decide(c.lab.user, { order: f.id, outcome: "free", reason: "Dépistage offert", approver: c.approver.user });
    expect((await orderRow(f.id)).board_stage).toBe("requested");
    await call(c.approver.user, "select public.decide_visit_waiver($1, $2, true, null, $3) as r", [c.org, ask.waiver_id, key()]);
    expect(await orderRow(f.id)).toMatchObject({ board_stage: "requested", gate_outcome: "free" });
    // Nothing left to pay: no reason asked.
    expect((await checkInLab(c.lab.user, c.org, f.id)).board_stage).toBe("take_sample");

    const i = await c.labWalkIn("LabInvoiced");
    expect(await c.decide(c.reception.user, { order: i.id, outcome: "invoiced", payerKind: "employer", payerName: "Entreprise Test" }))
      .toMatchObject({ outcome: "invoiced", board_stage: "requested" });
    expect(await bills(i.visit_id)).toMatchObject([{ payer_kind: "employer", paid_minor: "0" }]);

    const e = await c.labWalkIn("LabEmergency");
    expect(await c.decide(c.lab.user, { order: e.id, outcome: "pay_later", reason: "Urgence vitale" }))
      .toMatchObject({ outcome: "pay_later", board_stage: "requested" });
    await checkInLab(c.lab.user, c.org, e.id, { reason: "urgent" });
    expect((await c.collect(e.id)).board_stage).toBe("enter_result");
  });

  it("tests of a consultation billed to invoice or paid later keep the same payer; every request waits at Requested", async () => {
    const c = await clinic("Gate-Lab-Parent");
    const inv = await c.arrive("Parent invoiced");
    await c.decide(c.reception.user, { visit: inv.id, outcome: "invoiced", payerKind: "insurer", payerName: "Assurance Test SA" });
    await c.start(inv.id);
    const o1 = await c.order(inv.id);
    expect((await orderRow(o1.id)).board_stage).toBe("requested");
    expect(await decisions(inv.id)).toMatchObject([{ outcome: "invoiced", lab_order_id: null },
      { outcome: "invoiced", source: "auto", payer_kind: "insurer", lab_order_id: o1.id }]);

    const cash = await c.arrive("Parent paid");
    await c.decide(c.cashier.user, { visit: cash.id, outcome: "paid", amount: 5000 });
    await c.start(cash.id, c.doctor2.user);
    const o2 = await c.order(cash.id);
    expect((await orderRow(o2.id)).board_stage).toBe("requested");
    expect(await c.decide(c.cashier.user, { order: o2.id, outcome: "paid", amount: 3000 })).toMatchObject({ board_stage: "requested" });
    expect((await bills(cash.id)).map((b) => b.status)).toEqual(["paid", "paid"]);
  });
});

describe("the stage log and going back", () => {
  it("every stage change is logged with who and when; a step back needs a reason", async () => {
    const c = await clinic("Gate-Log");
    const v = await c.arrive("Logged");
    await c.decide(c.cashier.user, { visit: v.id, outcome: "paid", amount: 5000 });
    await c.start(v.id);
    await expect(call(c.doctor.user, "select public.step_back($1, $2, null, $3, ' ', $4) as r",
      [c.org, v.id, (await visitRow(v.id)).row_version, key()])).rejects.toThrow("REASON_REQUIRED");
    await call(c.doctor.user, "select public.step_back($1, $2, null, $3, 'Appelé par erreur', $4) as r",
      [c.org, v.id, (await visitRow(v.id)).row_version, key()]);
    expect((await visitRow(v.id)).stage).toBe("waiting");
    const moves = await asSuperuser<{ from_stage: string; to_stage: string; reason: string | null; actor_user_id: string | null }>(
      "select from_stage, to_stage, reason, actor_user_id from stage_moves where visit_id = $1 and lab_order_id is null order by occurred_at",
      [v.id]);
    expect(moves.rows.map((m) => [m.from_stage, m.to_stage, m.reason])).toEqual([["expected", "payment", null],
      ["payment", "waiting", null], ["waiting", "with_doctor", null], ["with_doctor", "waiting", "Appelé par erreur"]]);
    expect(moves.rows.map((m) => m.actor_user_id)).toEqual([c.reception.user, c.cashier.user, c.doctor.user, c.doctor.user]);
    // Payment is not left backwards once decided.
    await expect(call(c.doctor.user, "select public.step_back($1, $2, null, $3, 'Encore une fois', $4) as r",
      [c.org, v.id, (await visitRow(v.id)).row_version, key()])).rejects.toThrow("INVALID_TRANSITION");

    const o = await c.labWalkIn("LabBack");
    // Requested is the first step.
    await expect(call(c.lab.user, "select public.step_back($1, null, $2, $3, 'Envoyé trop tôt', $4) as r",
      [c.org, o.id, (await orderRow(o.id)).row_version, key()])).rejects.toThrow("INVALID_TRANSITION");
    await c.decide(c.labCash.user, { order: o.id, outcome: "paid", amount: 3000 });
    await checkInLab(c.lab.user, c.org, o.id);
    await c.collect(o.id);
    await call(c.lab.user, "select public.step_back($1, null, $2, $3, 'Échantillon hémolysé', $4) as r",
      [c.org, o.id, (await orderRow(o.id)).row_version, key()]);
    expect((await orderRow(o.id)).board_stage).toBe("take_sample");
    const lab = await asSuperuser<{ from_stage: string | null; to_stage: string; reason: string | null }>(
      "select from_stage, to_stage, reason from stage_moves where lab_order_id = $1 order by occurred_at", [o.id]);
    expect(lab.rows.map((m) => [m.from_stage, m.to_stage])).toEqual([[null, "requested"], ["requested", "take_sample"], ["take_sample", "enter_result"],
      ["enter_result", "take_sample"]]);
    expect(lab.rows.at(-1)!.reason).toBe("Échantillon hémolysé");
  });
});

describe("how the gate shows in Finance (pull request 4)", () => {
  type Gate = { outcome: string; source: string; reason: string | null; payer_kind: string | null; payer_name: string | null;
    lab_order_id: string | null; lab_order_number: string | null; decided_by_name: string | null; requested_by_name: string | null;
    decided_at: string; invoice_ids: string[] };
  type Unpaid = { invoice_id: string; visit_id: string | null; gate_outcome: string | null; gate_reason: string | null;
    payer_kind: string | null };
  it("the visit's bill page says how each passed the gate, who decided and when; the unpaid list says why a bill is open", async () => {
    const c = await clinic("Gate-Finance");
    const billing = (visit: string) => call<{ decisions: Gate[] }>(c.cashier.user,
      "select public.get_visit_billing($1, $2) as r", [c.org, visit]);
    const unpaid = () => asUser<Unpaid>(c.cashier.user,
      "select invoice_id, visit_id, gate_outcome, gate_reason, payer_kind from public.list_unpaid_invoices($1)", [c.org])
      .then((r) => r.rows);

    const invoiced = await c.arrive("Insured");
    await c.decide(c.reception.user, { visit: invoiced.id, outcome: "invoiced", payerKind: "insurer", payerName: "Assurance Test SA" });
    const later = await c.arrive("Emergency");
    await c.decide(c.nurse.user, { visit: later.id, outcome: "pay_later", reason: "Détresse respiratoire" });
    const paid = await c.arrive("Paid");
    await c.decide(c.cashier.user, { visit: paid.id, outcome: "paid", amount: 5000 });
    // A lab request of the paid visit, paid later: its decision shows on the same bill page, with the request's number.
    const o = await c.order(paid.id);
    await c.send(o.id);
    await c.decide(c.lab.user, { order: o.id, outcome: "pay_later", reason: "Urgence vitale" });

    const inv = (await billing(invoiced.id)).decisions;
    expect(inv).toMatchObject([{ outcome: "invoiced", source: "board", payer_kind: "insurer", payer_name: "Assurance Test SA",
      decided_by_name: "Aline Reception", lab_order_id: null }]);
    expect(inv[0]!.decided_at).toBeTruthy();
    expect(inv[0]!.invoice_ids).toHaveLength(1);
    expect((await billing(later.id)).decisions).toMatchObject([{ outcome: "pay_later", reason: "Détresse respiratoire",
      decided_by_name: "Nadia Nurse" }]);
    const both = (await billing(paid.id)).decisions;
    expect(both.map((d) => d.outcome)).toEqual(["paid", "pay_later"]);
    expect(both[1]).toMatchObject({ lab_order_id: o.id, reason: "Urgence vitale", decided_by_name: "Luc Labo" });
    expect(both[1]!.lab_order_number).toBeTruthy();

    const rows = await unpaid();
    const byVisit = (v: string) => rows.filter((r) => r.visit_id === v);
    expect(byVisit(invoiced.id)).toMatchObject([{ gate_outcome: "invoiced", gate_reason: null, payer_kind: "insurer" }]);
    expect(byVisit(later.id)).toMatchObject([{ gate_outcome: "pay_later", gate_reason: "Détresse respiratoire" }]);
    // The lab bill left open on the paid visit carries the lab request's decision; the paid consultation is not listed.
    expect(byVisit(paid.id)).toMatchObject([{ gate_outcome: "pay_later", gate_reason: "Urgence vitale" }]);

    // Another clinic sees none of it.
    const other = await clinic("Gate-Finance-Other");
    await expect(call(other.cashier.user, "select public.get_visit_billing($1, $2) as r", [other.org, invoiced.id]))
      .rejects.toThrow("NOT_FOUND");
    expect((await asUser(other.cashier.user, "select * from public.list_unpaid_invoices($1)", [other.org])).rows).toEqual([]);
  });

  it("the 'pay before or after the doctor' setting and the old board's commands are gone", async () => {
    const col = await asSuperuser("select 1 from information_schema.columns where table_schema = 'public' and table_name = 'organizations' and column_name = 'payment_timing'");
    expect(col.rowCount).toBe(0);
    const gone = await asSuperuser<{ name: string }>(
      `select p.proname as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('public', 'private') and p.proname = any ($1)`,
      [["advance_visit", "step_back_visit", "end_visit", "finish_visit", "send_visit_on", "complete_after_visit", "set_next_stop",
        "clear_visit_tag", "update_billing_settings", "check_doctor_gate"]]);
    expect(gone.rows).toEqual([]);
  });
});

describe("isolation", () => {
  it("another clinic's visit or request reads as not found", async () => {
    const a = await clinic("Gate-Iso-A");
    const b = await clinic("Gate-Iso-B");
    const v = await a.arrive("Theirs");
    const o = await a.labWalkIn("TheirLab");
    await expect(b.decide(b.cashier.user, { visit: v.id, outcome: "paid", amount: 5000 })).rejects.toThrow("NOT_FOUND");
    await expect(b.decide(b.labCash.user, { order: o.id, outcome: "paid", amount: 3000 })).rejects.toThrow("NOT_FOUND");
    await expect(call(b.lab.user, "select public.send_lab_to_payment($1, $2, 1, $3) as r", [b.org, o.id, key()]))
      .rejects.toThrow("NOT_FOUND");
    await expect(asUser(b.owner, "select * from public.payment_decisions")).rejects.toThrow(/permission denied/);
    await expect(asUser(b.owner, "select * from public.stage_moves")).rejects.toThrow(/permission denied/);
  });
});
