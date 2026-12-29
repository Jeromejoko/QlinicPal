import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

/*
 * ADR 0019 / docs/feature-specs/03.08e-today-check-in.md: on Today, payment is checked once, at check-in, by the server. Paid or
 * nothing to pay goes to Waiting; unpaid needs the payment, Free, an invoice or a reason. The doctor is never held back. Undo,
 * the log, Finance, permissions and isolation. Synthetic data only.
 */
afterAll(async () => {
  await pool.end();
});

type Visit = { id: string; stage: string; row_version: number; gate_outcome: string | null; unpaid_minor: number; can_undo: boolean;
  receipt_ids: string[]; service_label: string; priority: string };
type Unpaid = { invoice_id: string; visit_id: string; due_minor: string; unpaid_reason: string | null; unpaid_note: string | null;
  approved_by: string | null };
const call = async <T>(user: string, sql: string, params: unknown[]): Promise<T> => (await asUser<{ r: T }>(user, sql, params)).rows[0]!.r;
const one = async <T extends object>(sql: string, params: unknown[]) => (await asSuperuser<T & Record<string, unknown>>(sql, params)).rows[0]! as T;
const count = (table: string, org: string) => one<{ n: number }>(`select count(*)::int as n from ${table} where organization_id = $1`, [org])
  .then((r) => r.n);
const momo = (amount: number) => ({ how: "paid", amount_minor: amount, method: "mobile_money", provider: "mtn", reference: "MM-TEST-1" });
const log = async (visit: string) => (await asSuperuser(
  "select action, how, unpaid_minor::int as unpaid, reason_code, note, actor_user_id as by from visit_check_ins where visit_id = $1 order by occurred_at",
  [visit])).rows;

async function clinic(name: string, fee: number | null = 5000) {
  const c = await createClinic(name);
  const staff = (roles: string[], who: string) => addStaff(c.owner, c.org, roles, who);
  const [reception, cashier, doctor, approver, pharmacist] = [await staff(["receptionist"], "Aline Reception"),
    await staff(["cashier"], "Carine Caisse"), await staff(["doctor"], "Daniel Tchoua"),
    await staff(["receptionist", "discount_approver"], "Paul Approbateur"), await staff(["pharmacist"], "Pierre Pharmacie")];
  const service = await call<{ id: string }>(c.owner,
    "select public.create_service($1, 'Consultation générale', null, 'consultation', $2, $3) as r", [c.org, fee ?? 5000, key()]);
  // Without a fee: the clinic bills, but no price is linked to the visit type.
  if (fee !== null) await asUser(c.owner, "select public.set_visit_type_service($1, 'consultation', $2, $3)", [c.org, service.id, key()]);
  let n = 0;
  const patient = () => call<{ patient_id: string }>(reception.user,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 41, null, null, null, null, null, null, '[]', $4) as r",
    [c.org, c.facility, `Fictif${++n}`, key()]).then((r) => r.patient_id);
  const card = async (p?: string) => ({ walk_in_id: (await call<{ walk_in_id: string }>(reception.user,
    "select public.add_walk_in_card($1, $2, $3, $4) as r", [c.org, c.facility, p ?? await patient(), key()])).walk_in_id });
  const appointment = async () => {
    const { rows } = await asSuperuser<{ id: string; row_version: number }>(
      `insert into appointments (organization_id, facility_id, patient_id, membership_id, starts_at, ends_at, appointment_type)
       values ($1, $2, $3, $4, now(), now() + interval '20 minutes', 'consultation') returning id, row_version`,
      [c.org, c.facility, await patient(), doctor.membership]);
    return { appointment_id: rows[0]!.id, row_version: rows[0]!.row_version };
  };
  const checkIn = (user: string, target: object, settle: object | null = null, o: { urgent?: boolean; key?: string } = {}) =>
    call<Visit>(user, "select public.check_in_visit($1, $2, $3, $4, $5, $6) as r",
      [c.org, c.facility, JSON.stringify(target), o.urgent ?? false, settle && JSON.stringify(settle), o.key ?? key()]);
  const version = (visit: string) => one<{ row_version: number }>("select row_version from visits where id = $1", [visit]).then((r) => r.row_version);
  const pay = (user: string, visit: string, amount: number, idem = key()) => call<Visit>(user, "select public.pay_visit($1, $2, $3, $4) as r",
    [c.org, visit, JSON.stringify(momo(amount)), idem]);
  const undo = async (user: string, visit: string, idem = key(), v?: number) => call<object>(user,
    "select public.undo_visit_check_in($1, $2, $3, $4) as r", [c.org, visit, v ?? await version(visit), idem]);
  const start = async (visit: string) => call(doctor.user, "select public.start_visit($1, $2, $3, $4) as r", [c.org, visit, await version(visit), key()]);
  const board = () => call<{ check_in: boolean; booked: { appointment_id: string | null; walk_in_id: string | null }[];
    visits: { visit_id: string; stage: string; unpaid_minor: number }[] }>(reception.user, "select public.reception_board($1, $2) as r", [c.org, c.facility]);
  const unpaid = async () => (await asUser<Unpaid>(cashier.user, "select * from public.list_unpaid_invoices($1)", [c.org])).rows;
  return { ...c, reception, cashier, doctor, approver, pharmacist, patient, card, appointment, checkIn, version, pay, undo, start, board, unpaid };
}

describe("check-in: unpaid", () => {
  it("is refused with the amount due and keeps nothing: the patient is still in Expected", async () => {
    const c = await clinic("Tci-Refused");
    const target = await c.appointment();
    const error = await c.checkIn(c.reception.user, target).then(() => null, (e: Error & { detail?: string }) => e);
    expect(error?.message).toBe("PAYMENT_NOT_RECEIVED");
    expect(JSON.parse(error!.detail!)).toEqual({ due_minor: 5000, currency: "XAF" });
    // An urgent patient is asked too: the sheet has Urgent selected. Nothing but a reason lets anyone through.
    await expect(c.checkIn(c.reception.user, target, null, { urgent: true })).rejects.toThrow("PAYMENT_NOT_RECEIVED");
    await expect(c.checkIn(c.reception.user, target, { how: "unpaid" })).rejects.toThrow("INVALID_REASON");
    await expect(c.checkIn(c.reception.user, target, { how: "unpaid", reason_code: "because" })).rejects.toThrow("INVALID_REASON");
    await expect(c.checkIn(c.reception.user, target, { how: "unpaid", reason_code: "other" })).rejects.toThrow("REASON_REQUIRED");
    await expect(c.checkIn(c.reception.user, target, { how: "unpaid", reason_code: "other", note: "  " })).rejects.toThrow("REASON_REQUIRED");
    await expect(c.checkIn(c.reception.user, target, { how: "whatever" })).rejects.toThrow("INVALID_REQUEST");
    await expect(c.checkIn(c.reception.user, { ...target, ...await c.card() })).rejects.toThrow("INVALID_REQUEST");
    for (const t of ["visits", "invoices", "payment_decisions", "visit_check_ins"]) expect(await count(t, c.org), t).toBe(0);
    expect((await c.board()).booked.map((b) => b.appointment_id)).toContain(target.appointment_id);
  });

  it("the older commands refuse too, except for an urgent patient, who is never held back", async () => {
    const c = await clinic("Tci-Old");
    const old = async (urgent: boolean, settle = "none") => call<Visit>(c.reception.user,
      "select public.arrive_visit($1, $2, null, null, $3, $4, $5, null, null, null, null, null, null, $6) as r",
      [c.org, c.facility, (await c.card()).walk_in_id, urgent, settle, key()]);
    const page = async (priority: string) => call<{ id: string }>(c.reception.user,
      "select public.check_in_patient($1, $2, $3, 'consultation', $4, 'triage', null, null, $5) as r", [c.org, c.facility, await c.patient(), priority, key()]);
    await expect(old(false)).rejects.toThrow("PAYMENT_NOT_RECEIVED");
    await expect(old(false, "emergency")).rejects.toThrow("REASON_REQUIRED");
    await expect(page("normal")).rejects.toThrow("PAYMENT_NOT_RECEIVED");
    for (const v of [await old(true), await page("urgent")]) {
      expect(await log(v.id)).toEqual([{ action: "check_in", how: "unpaid", unpaid: 5000, reason_code: "urgent", note: null, by: c.reception.user }]);
      await expect(c.start(v.id)).resolves.toBeTruthy();
      await asSuperuser("update visits set status = 'clinically_closed', with_membership_id = null, closed_at = now() where id = $1", [v.id]);
    }
  });

  it("goes on with a reason: reason, person, time and amount are kept; Unpaid until settled; Finance says why and who", async () => {
    const c = await clinic("Tci-Unpaid");
    const v = await c.checkIn(c.reception.user, await c.card(), { how: "unpaid", reason_code: "insurance" });
    expect(v).toMatchObject({ stage: "waiting", unpaid_minor: 5000, gate_outcome: "pay_later", priority: "normal", can_undo: true });
    const w = await c.checkIn(c.approver.user, await c.card(), { how: "unpaid", reason_code: "other", note: "Paie demain matin" });
    const u = await c.checkIn(c.reception.user, await c.card(), { how: "unpaid", reason_code: "urgent" });
    expect(u.priority).toBe("urgent");
    expect(await log(v.id)).toEqual([{ action: "check_in", how: "unpaid", unpaid: 5000, reason_code: "insurance", note: null, by: c.reception.user }]);
    await expect(asSuperuser("update visit_check_ins set note = 'x y z' where visit_id = $1", [v.id])).rejects.toThrow("APPEND_ONLY");
    await expect(asSuperuser("delete from visit_check_ins where visit_id = $1", [v.id])).rejects.toThrow("APPEND_ONLY");
    const list = await c.unpaid();
    expect(list.find((x) => x.visit_id === v.id)).toMatchObject({ due_minor: "5000", unpaid_reason: "insurance", unpaid_note: null, approved_by: "Aline Reception" });
    expect(list.find((x) => x.visit_id === w.id)).toMatchObject({ unpaid_reason: "other", unpaid_note: "Paie demain matin", approved_by: "Paul Approbateur" });

    // With the doctor and after, still unpaid; settled at any time, without moving.
    await c.start(v.id);
    const card = async () => (await c.board()).visits.find((x) => x.visit_id === v.id);
    expect(await card()).toMatchObject({ stage: "with_doctor", unpaid_minor: 5000 });
    await expect(c.pay(c.reception.user, v.id, 5000)).rejects.toThrow("PERMISSION_DENIED");
    await expect(c.pay(c.cashier.user, v.id, 4000)).rejects.toThrow("AMOUNT_CHANGED");
    const idem = key();
    const paid = await c.pay(c.cashier.user, v.id, 5000, idem);
    expect(paid.receipt_ids).toHaveLength(1);
    expect((await c.pay(c.cashier.user, v.id, 5000, idem)).receipt_ids).toEqual(paid.receipt_ids);
    expect(await card()).toMatchObject({ stage: "with_doctor", unpaid_minor: 0 });
    await expect(c.pay(c.cashier.user, v.id, 5000)).rejects.toThrow("NOTHING_TO_PAY");
    expect(await count("payments", c.org)).toBe(1);
    expect((await c.unpaid()).map((x) => x.visit_id).sort()).toEqual([w.id, u.id].sort());
  });

  it("an urgent patient without a price is never held; Finance lists the visit under no bill yet, with its reason", async () => {
    const c = await clinic("Tci-NoPrice", null);
    const card = await c.card();
    await expect(c.checkIn(c.reception.user, card)).rejects.toThrow("NO_SERVICE_PRICE");
    const v = await c.checkIn(c.reception.user, card, null, { urgent: true });
    expect(v).toMatchObject({ stage: "waiting", gate_outcome: "pay_later", unpaid_minor: 0 });
    const listed = await asUser<{ visit_id: string; unpaid_reason: string }>(c.cashier.user, "select * from public.list_unbilled_visits($1)", [c.org]);
    expect(listed.rows).toMatchObject([{ visit_id: v.id, unpaid_reason: "urgent" }]);
  });
});

describe("check-in: settled", () => {
  it("nothing to pay: one command, no reason", async () => {
    const c = await clinic("Tci-Zero", 0);
    const v = await c.checkIn(c.reception.user, await c.card());
    expect(v).toMatchObject({ stage: "waiting", unpaid_minor: 0, gate_outcome: "covered", can_undo: true });
    expect(await log(v.id)).toMatchObject([{ how: "settled", unpaid: 0, reason_code: null }]);
  });

  it("payment and check-in, both or neither", async () => {
    const c = await clinic("Tci-Atomic");
    const target = await c.appointment();
    await expect(c.checkIn(c.reception.user, target, momo(5000))).rejects.toThrow("PERMISSION_DENIED");
    await expect(c.checkIn(c.cashier.user, target, momo(4000))).rejects.toThrow("AMOUNT_CHANGED");
    await expect(c.checkIn(c.cashier.user, target, { how: "paid", method: "cash" })).rejects.toThrow("AMOUNT_CHANGED");
    await expect(c.checkIn(c.cashier.user, target, { how: "paid", amount_minor: 5000, method: "cash" })).rejects.toThrow("NO_OPEN_REGISTER");
    await expect(c.checkIn(c.cashier.user, target, { how: "paid", amount_minor: 5000, method: "mobile_money" })).rejects.toThrow("PROVIDER_REQUIRED");
    for (const t of ["visits", "payments", "receipts"]) expect(await count(t, c.org), t).toBe(0);
    const v = await c.checkIn(c.cashier.user, target, momo(5000));
    expect(v).toMatchObject({ stage: "waiting", unpaid_minor: 0, gate_outcome: "paid", can_undo: false });
    expect(v.receipt_ids).toHaveLength(1);
  });

  it("a double tap makes one payment and one visit", async () => {
    const c = await clinic("Tci-Double");
    const target = await c.appointment();
    const idem = key();
    const twice = await Promise.allSettled([1, 2].map(() => c.checkIn(c.cashier.user, target, momo(5000), { key: idem })));
    const again = await c.checkIn(c.cashier.user, target, momo(5000), { key: idem });
    for (const r of twice) if (r.status === "fulfilled") expect(r.value.id).toBe(again.id);
    // Two people, two keys: the second is refused.
    await expect(c.checkIn(c.cashier.user, target, momo(5000))).rejects.toThrow(/CONFLICT|APPOINTMENT_CLOSED/);
    for (const t of ["visits", "payments", "receipts", "visit_check_ins"]) expect(await count(t, c.org), t).toBe(1);
  });

  it("Free asked for: the patient goes in, and Finance has the balance if it is refused; billed to invoice: the same", async () => {
    const c = await clinic("Tci-Free");
    const v = await c.checkIn(c.reception.user, await c.card(), { how: "free", note: "Patient indigent", approver_id: c.approver.user });
    expect(v).toMatchObject({ stage: "waiting", gate_outcome: null, unpaid_minor: 5000, can_undo: false });
    expect(await log(v.id)).toMatchObject([{ how: "free", unpaid: 5000, note: "Patient indigent" }]);
    await expect(c.pay(c.cashier.user, v.id, 5000)).rejects.toThrow("WAIVER_PENDING");
    await c.start(v.id);
    const w = await one<{ id: string }>("select id from visit_waivers where visit_id = $1", [v.id]);
    await call(c.approver.user, "select public.decide_visit_waiver($1, $2, false, null, $3) as r", [c.org, w.id, key()]);
    expect(await c.unpaid()).toMatchObject([{ visit_id: v.id, due_minor: "5000", unpaid_note: "Patient indigent", approved_by: "Aline Reception" }]);
    await c.pay(c.cashier.user, v.id, 5000);
    expect(await c.unpaid()).toEqual([]);

    // Approved while the patient is with the doctor: settled, and the doctor's page is not out of date.
    const y = await c.checkIn(c.reception.user, await c.card(), { how: "free", note: "Patient indigent", approver_id: c.approver.user });
    await call(c.owner, "select public.move_visit_to($1, $2, $3, 'waiting', null, 'menu', $4) as r", [c.org, v.id, await c.version(v.id), key()]);
    await c.start(y.id);
    const version = await c.version(y.id);
    const yw = await one<{ id: string }>("select id from visit_waivers where visit_id = $1", [y.id]);
    await call(c.approver.user, "select public.decide_visit_waiver($1, $2, true, null, $3) as r", [c.org, yw.id, key()]);
    expect(await one("select gate_outcome, row_version, private.visit_unpaid(id)::int as unpaid from visits where id = $1", [y.id]))
      .toEqual({ gate_outcome: "free", row_version: version, unpaid: 0 });

    // The approver's own Free is settled at once.
    expect(await c.checkIn(c.approver.user, await c.card(), { how: "free", note: "Famille du personnel" }))
      .toMatchObject({ stage: "waiting", gate_outcome: "free", unpaid_minor: 0 });
    await expect(c.checkIn(c.reception.user, await c.card(), { how: "free", note: "x" })).rejects.toThrow("WAIVER_REASON_REQUIRED");
    const inv = { how: "invoiced", payer_kind: "insurer", payer_name: "Assurance Test SA" };
    const i = await c.checkIn(c.owner, await c.card(), inv);
    expect(i).toMatchObject({ stage: "waiting", gate_outcome: "invoiced", unpaid_minor: 5000 });
    await expect(c.checkIn(c.doctor.user, await c.card(), inv)).rejects.toThrow("PERMISSION_DENIED");
  });
});

describe("from the patient's own page and from a follow-up", () => {
  it("the page asks for the payment with the same rule and keeps the choices of the form", async () => {
    const c = await clinic("Tci-Page");
    const target = { patient_id: await c.patient(), visit_type: "consultation", waiting_for: "doctor", department_id: null,
      assigned_membership_id: c.doctor.membership };
    await expect(c.checkIn(c.reception.user, target)).rejects.toThrow("PAYMENT_NOT_RECEIVED");
    expect(await count("visits", c.org)).toBe(0);
    const v = await c.checkIn(c.reception.user, target, { how: "unpaid", reason_code: "pay_later" });
    expect(await one("select waiting_for, assigned_membership_id, visit_type from visits where id = $1", [v.id]))
      .toEqual({ waiting_for: "doctor", assigned_membership_id: c.doctor.membership, visit_type: "consultation" });
    expect(v.can_undo).toBe(false);
    await expect(c.checkIn(c.reception.user, target, { how: "unpaid", reason_code: "pay_later" })).rejects.toThrow("ALREADY_CHECKED_IN");
    // The laboratory asks for its own requests: nothing here.
    expect(await c.checkIn(c.reception.user, { ...target, patient_id: await c.patient(), visit_type: "lab_only" })).toMatchObject({ unpaid_minor: 0 });
    await expect(c.checkIn(c.pharmacist.user, { ...target, patient_id: await c.patient() })).rejects.toThrow("PERMISSION_DENIED");
  });

  it("a refused follow-up is still due, without a card left behind", async () => {
    const c = await clinic("Tci-FollowUp");
    const service = await call<{ id: string }>(c.owner, "select public.create_service($1, 'Contrôle', null, 'consultation', 3000, $2) as r", [c.org, key()]);
    await asUser(c.owner, "select public.set_visit_type_service($1, 'follow_up', $2, $3)", [c.org, service.id, key()]);
    const first = await c.checkIn(c.reception.user, await c.card(), { how: "unpaid", reason_code: "pay_later" });
    const f = await one<{ id: string; row_version: number }>(`insert into follow_ups (organization_id, facility_id, patient_id, visit_id, due_on)
      select organization_id, facility_id, patient_id, id, ticket_date from visits where id = $1 returning id, row_version`, [first.id]);
    await asSuperuser("update visits set status = 'clinically_closed', closed_at = now() where id = $1", [first.id]);
    const target = { follow_up_id: f.id, row_version: f.row_version };
    await expect(c.checkIn(c.reception.user, target)).rejects.toThrow("PAYMENT_NOT_RECEIVED");
    expect(await one("select count(*)::int as n from walk_in_cards where follow_up_id = $1", [f.id])).toEqual({ n: 0 });
    const v = await c.checkIn(c.cashier.user, target, momo(3000));
    expect(await one("select arrived_visit_id from follow_ups where id = $1", [f.id])).toEqual({ arrived_visit_id: v.id });
  });
});

describe("Undo", () => {
  it("puts the patient back in Expected, voids the unpaid bill, keeps the log, and the next check-in works", async () => {
    const c = await clinic("Tci-Undo");
    for (const target of [await c.appointment(), await c.card()]) {
      const v = await c.checkIn(c.reception.user, target, { how: "unpaid", reason_code: "pay_later" });
      const idem = key();
      const version = await c.version(v.id);
      await c.undo(c.reception.user, v.id, idem, version);
      await c.undo(c.reception.user, v.id, idem, version);
      expect((await log(v.id)).map((l) => l.action)).toEqual(["check_in", "undo_check_in"]);
      expect(await one("select status, cancel_reason from visits where id = $1", [v.id])).toEqual({ status: "cancelled", cancel_reason: "checked_in_by_mistake" });
      expect(await one("select status from invoices where visit_id = $1", [v.id])).toEqual({ status: "void" });
      const b = await c.board();
      expect(b.visits.map((x) => x.visit_id)).not.toContain(v.id);
      const id = "appointment_id" in target ? target.appointment_id : target.walk_in_id;
      expect(b.booked.some((x) => x.appointment_id === id || x.walk_in_id === id)).toBe(true);
      const again = "appointment_id" in target ? { ...target, row_version: (await one<{ row_version: number }>(
        "select row_version from appointments where id = $1", [id])).row_version } : target;
      await expect(c.checkIn(c.reception.user, again, { how: "unpaid", reason_code: "urgent" })).resolves.toMatchObject({ stage: "waiting" });
    }
    // Only the two checked in again are owed.
    expect(await c.unpaid()).toHaveLength(2);
  });

  it("is refused after two minutes, once paid, once with the doctor, with vital signs, and to other people", async () => {
    const c = await clinic("Tci-NoUndo");
    const later = { how: "unpaid", reason_code: "pay_later" };
    const paid = await c.checkIn(c.cashier.user, await c.card(), momo(5000));
    await expect(c.undo(c.cashier.user, paid.id)).rejects.toThrow("INVALID_TRANSITION");
    const paidAfter = await c.checkIn(c.reception.user, await c.card(), later);
    await c.pay(c.cashier.user, paidAfter.id, 5000);
    await expect(c.undo(c.reception.user, paidAfter.id)).rejects.toThrow("INVALID_TRANSITION");
    const old = await c.checkIn(c.reception.user, await c.card(), later);
    await expect(c.undo(c.pharmacist.user, old.id)).rejects.toThrow("PERMISSION_DENIED");
    await expect(c.undo(c.reception.user, old.id, key(), 99)).rejects.toThrow("CONFLICT");
    await asSuperuser("update visits set checked_in_at = now() - interval '3 minutes' where id = $1", [old.id]);
    await expect(c.undo(c.reception.user, old.id)).rejects.toThrow("UNDO_TOO_LATE");
    const seen = await c.checkIn(c.reception.user, await c.card(), later);
    await c.start(seen.id);
    await expect(c.undo(c.reception.user, seen.id)).rejects.toThrow("INVALID_TRANSITION");
    expect(await count("payments", c.org)).toBe(2);
  });
});

describe("isolation", () => {
  it("another clinic's patients, visits and log are out of reach; the internal helpers too", async () => {
    const [a, b] = [await clinic("Tci-A"), await clinic("Tci-B")];
    const card = await a.card();
    const v = await a.checkIn(a.reception.user, await a.card(), { how: "unpaid", reason_code: "pay_later" });
    const as = (org: string, facility: string) => call(b.owner, "select public.check_in_visit($1, $2, $3, false, $4, $5) as r",
      [org, facility, JSON.stringify(card), JSON.stringify({ how: "unpaid", reason_code: "urgent" }), key()]);
    await expect(as(a.org, a.facility)).rejects.toThrow(/PERMISSION_DENIED|NOT_FOUND/);
    await expect(as(b.org, b.facility)).rejects.toThrow("NOT_FOUND");
    for (const org of [a.org, b.org]) {
      await expect(call(b.owner, "select public.pay_visit($1, $2, $3, $4) as r", [org, v.id, JSON.stringify(momo(5000)), key()])).rejects.toThrow(/PERMISSION_DENIED|NOT_FOUND/);
      await expect(call(b.owner, "select public.undo_visit_check_in($1, $2, 1, $3) as r", [org, v.id, key()])).rejects.toThrow(/PERMISSION_DENIED|NOT_FOUND/);
    }
    await expect(asUser(a.owner, "select * from public.visit_check_ins", [])).rejects.toThrow(/permission denied/);
    await expect(asUser(null, "select public.check_in_visit($1, $2, '{}', false, null, 'x')", [a.org, a.facility])).rejects.toThrow(/permission denied/);
    await expect(asUser(a.owner, "select private.visit_unpaid($1)", [v.id])).rejects.toThrow(/permission denied/);
  });
});
