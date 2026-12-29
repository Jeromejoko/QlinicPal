import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, checkInLab, createClinic, key, pool } from "./helpers";

/*
 * ADR 0018 / docs/feature-specs/06.05-lab-check-in.md: payment is checked once, at check-in, by the server. Paid or nothing to
 * pay goes on; unpaid needs the payment or a reason. Undo, the log, Finance, permissions and isolation. Synthetic data only.
 */
afterAll(async () => {
  await pool.end();
});

type Order = { id: string; visit_id: string; row_version: number; board_stage: string; pay_first: boolean; unpaid_minor: number;
  in_clinic: boolean; usual_reason: string | null; gate_outcome: string | null; receipt_ids?: string[]; checked_in_at: string | null;
  items: { id: string; status: string; row_version: number }[] };

async function call<T>(user: string, sql: string, params: unknown[]): Promise<T> {
  return (await asUser<{ r: T }>(user, sql, params)).rows[0]!.r;
}

async function clinic(name: string) {
  const c = await createClinic(name);
  const staff = (roles: string[], who: string) => addStaff(c.owner, c.org, roles, who);
  const [reception, cashier, lab, labCash, approver] = [await staff(["receptionist"], "Aline Reception"),
    await staff(["cashier"], "Carine Caisse"), await staff(["lab_technician"], "Luc Labo"),
    await staff(["lab_technician", "lab_payments"], "Lina Labo Caisse"), await staff(["receptionist", "discount_approver"], "Paul Approbateur")];
  const priced = async (test: string, amount: number | null) => {
    const service = amount === null ? null : (await call<{ id: string }>(c.owner,
      "select public.create_service($1, $2, null, 'laboratory', $3, $4) as r", [c.org, test, amount, key()])).id;
    return (await call<{ id: string }>(lab.user, "select public.create_lab_test($1, $2, $3) as r", [c.org, JSON.stringify({ name: test,
      section: "haematology", sample_type: "blood", service_id: service,
      parameters: [{ key: "v", name: test, kind: "number", unit: "g/dL", decimals: 1 }] }), key()])).id;
  };
  const hb = await priced("Hémoglobine", 3000);
  const gratis = await priced("Dépistage", 0);
  const noPrice = await priced("Sérologie", null);
  let n = 0;
  const walkIn = (tests: string[], urgent = false, name = `Fictif${++n}`) => call<Order>(lab.user,
    "select public.create_walk_in_lab_request($1, $2, null, $3, $4, null, $5, true, $6) as r", [c.org, c.facility,
      JSON.stringify({ family_name: name, given_names: "Synthia", sex: "female", estimated_age_years: 30 + n }), tests, urgent, key()]);
  const read = async (id: string) => (await call<{ orders: Order[] }>(lab.user, "select public.list_lab_worklist($1, $2) as r",
    [c.org, c.facility])).orders.find((o) => o.id === id)!;
  const pay = (user: string, id: string, amount: number, idem = key()) => call<Order>(user,
    "select public.pay_lab_order($1, $2, $3, $4) as r", [c.org, id, JSON.stringify(momo(amount)), idem]);
  const collect = (id: string) => read(id).then((o) => call<Order>(lab.user, "select public.collect_lab_samples($1, $2, $3, $4) as r",
    [c.org, id, o.items.map((i) => i.id), key()]));
  const undo = async (user: string, id: string, step: string, idem = key()) => call<Order>(user,
    "select public.undo_lab_step($1, $2, $3, $4, $5) as r", [c.org, id, (await one<{ row_version: number }>(
      "select row_version from lab_orders where id = $1", [id])).row_version, step, idem]);
  const unpaid = async (user = cashier.user) => (await asUser<Unpaid>(user, "select * from public.list_unpaid_invoices($1)", [c.org])).rows;
  return { ...c, reception, cashier, lab, labCash, approver, hb, gratis, noPrice, walkIn, read, pay, collect, undo, unpaid };
}
type Unpaid = { invoice_id: string; due_minor: string; gate_outcome: string | null; unpaid_reason: string | null; unpaid_note: string | null;
  approved_by: string | null; family_name: string };
const momo = (amount: number) => ({ amount_minor: amount, method: "mobile_money", provider: "mtn", reference: "MM-TEST-1" });
const one = async <T extends object>(sql: string, params: unknown[]) => (await asSuperuser<T & Record<string, unknown>>(sql, params)).rows[0]! as T;
const count = (table: string, org: string) => one<{ n: number }>(`select count(*)::int as n from ${table} where organization_id = $1`, [org])
  .then((r) => r.n);
const log = async (id: string) => (await asSuperuser(
  "select action, unpaid_minor::int as unpaid, reason_code, note, actor_user_id as by from lab_check_ins where order_id = $1 order by occurred_at", [id])).rows;

describe("check-in: paid or nothing to pay", () => {
  it("a paid request waits at Requested, then one command moves it to Take sample", async () => {
    const c = await clinic("Ci-Paid");
    const o = await c.walkIn([c.hb]);
    expect(await c.read(o.id)).toMatchObject({ board_stage: "requested", unpaid_minor: 3000, in_clinic: true, checked_in_at: null });
    await c.pay(c.labCash.user, o.id, 3000);
    expect(await c.read(o.id)).toMatchObject({ board_stage: "requested", unpaid_minor: 0, gate_outcome: "paid" });
    const done = await checkInLab<Order>(c.lab.user, c.org, o.id);
    expect(done).toMatchObject({ board_stage: "take_sample", unpaid_minor: 0, pay_first: false, receipt_ids: [] });
    expect(await log(o.id)).toEqual([{ action: "check_in", unpaid: 0, reason_code: null, note: null, by: c.lab.user }]);
    expect((await c.collect(o.id)).board_stage).toBe("enter_result");
  });

  it("nothing to pay (a test at 0): straight to Take sample, no reason asked", async () => {
    const c = await clinic("Ci-Zero");
    const o = await c.walkIn([c.gratis]);
    expect(await c.read(o.id)).toMatchObject({ board_stage: "requested", unpaid_minor: 0 });
    expect(await checkInLab(c.lab.user, c.org, o.id)).toMatchObject({ board_stage: "take_sample" });
  });
});

describe("check-in: unpaid", () => {
  it("is refused without a payment or a reason, and the request stays at Requested", async () => {
    const c = await clinic("Ci-Refused");
    const o = await c.walkIn([c.hb]);
    await expect(checkInLab(c.lab.user, c.org, o.id)).rejects.toThrow("PAYMENT_NOT_RECEIVED");
    await expect(checkInLab(c.lab.user, c.org, o.id, { reason: "because" })).rejects.toThrow("INVALID_REASON");
    await expect(checkInLab(c.lab.user, c.org, o.id, { reason: "other" })).rejects.toThrow("REASON_REQUIRED");
    await expect(checkInLab(c.lab.user, c.org, o.id, { reason: "other", note: "  " })).rejects.toThrow("REASON_REQUIRED");
    await expect(checkInLab(c.labCash.user, c.org, o.id, { reason: "urgent", payment: momo(3000) })).rejects.toThrow("INVALID_REQUEST");
    // Urgent is not an exception on the server: it needs its reason like any other, which the sheet preselects.
    const u = await c.walkIn([c.hb], true);
    await expect(checkInLab(c.lab.user, c.org, u.id)).rejects.toThrow("PAYMENT_NOT_RECEIVED");
    for (const id of [o.id, u.id]) {
      expect(await c.read(id)).toMatchObject({ board_stage: "requested", unpaid_minor: 3000, gate_outcome: null });
      expect(await log(id)).toEqual([]);
    }
    expect(await count("payment_decisions", c.org)).toBe(0);
  });

  it("goes on with a reason: reason, person, time and amount are kept; it stays Unpaid until settled; Finance says why and who", async () => {
    const c = await clinic("Ci-Unpaid");
    const o = await c.walkIn([c.hb], true, "Alpha");
    const other = await c.walkIn([c.hb], false, "Bravo");
    expect(await checkInLab(c.lab.user, c.org, o.id, { reason: "urgent" })).toMatchObject({ board_stage: "take_sample", unpaid_minor: 3000 });
    await checkInLab(c.reception.user, c.org, other.id, { reason: "other", note: "Paie demain matin" });
    expect(await log(o.id)).toEqual([{ action: "check_in", unpaid: 3000, reason_code: "urgent", note: null, by: c.lab.user }]);
    expect(await one("select outcome, reason_code, amount_minor::int as amount, decided_by from payment_decisions where lab_order_id = $1", [o.id]))
      .toEqual({ outcome: "pay_later", reason_code: "urgent", amount: 3000, decided_by: c.lab.user });

    const list = await c.unpaid();
    expect(list.find((x) => x.family_name.toLowerCase() === "alpha")).toMatchObject({ due_minor: "3000", unpaid_reason: "urgent", unpaid_note: null, approved_by: "Luc Labo" });
    expect(list.find((x) => x.family_name.toLowerCase() === "bravo")).toMatchObject({ due_minor: "3000", unpaid_reason: "other", unpaid_note: "Paie demain matin",
      approved_by: "Aline Reception" });

    // Still unpaid at the next steps; settled at any time, without moving.
    expect(await c.collect(o.id)).toMatchObject({ board_stage: "enter_result", unpaid_minor: 3000 });
    await expect(c.pay(c.labCash.user, o.id, 2000)).rejects.toThrow("AMOUNT_CHANGED");
    expect(await c.pay(c.labCash.user, o.id, 3000)).toMatchObject({ board_stage: "enter_result", unpaid_minor: 0 });
    await expect(c.pay(c.labCash.user, o.id, 3000)).rejects.toThrow("NOTHING_TO_PAY");
    expect((await c.unpaid()).map((x) => x.family_name.toLowerCase())).toEqual(["bravo"]);
  });

  it("part-paid is still unpaid: the reason or the rest", async () => {
    const c = await clinic("Ci-Part");
    const part = async () => {
      const o = await c.walkIn([c.hb]);
      const i = await one<{ id: string; row_version: number }>("select id, row_version from invoices where visit_id = $1", [o.visit_id]);
      const issued = await call<{ row_version: number }>(c.cashier.user, "select public.issue_invoice($1, $2, $3, $4) as r",
        [c.org, i.id, i.row_version, key()]);
      await call(c.cashier.user, "select public.record_payment($1, $2, $3, $4, $5) as r",
        [c.org, i.id, issued.row_version, JSON.stringify([momo(1000)]), key()]);
      return o;
    };
    const a = await part();
    expect(await c.read(a.id)).toMatchObject({ board_stage: "requested", unpaid_minor: 2000 });
    await expect(checkInLab(c.lab.user, c.org, a.id)).rejects.toThrow("PAYMENT_NOT_RECEIVED");
    expect(await checkInLab(c.labCash.user, c.org, a.id, { payment: momo(2000) })).toMatchObject({ board_stage: "take_sample", unpaid_minor: 0 });
    const b = await part();
    await checkInLab(c.lab.user, c.org, b.id, { reason: "pay_later" });
    expect((await log(b.id))[0]).toMatchObject({ unpaid: 2000, reason_code: "pay_later" });
  });

  it("an urgent test without a price is never held; Finance lists its visit under no bill yet", async () => {
    const c = await clinic("Ci-NoPrice");
    const o = await c.walkIn([c.noPrice], true, "Charlie");
    expect(await checkInLab(c.lab.user, c.org, o.id)).toMatchObject({ board_stage: "take_sample" });
    const listed = await asUser<{ visit_id: string }>(c.cashier.user, "select * from public.list_unbilled_visits($1)", [c.org]);
    expect(listed.rows.map((r) => r.visit_id)).toEqual([o.visit_id]);
  });

  it("a bill sent to an insurer asks once, with Insurance suggested; a Free still waiting for its answer does not stop the test", async () => {
    const c = await clinic("Ci-Decided");
    const o = await c.walkIn([c.hb], false, "Delta");
    await call(c.reception.user, `select public.record_payment_decision($1, null, $2, 'invoiced', null, null, null, null, null, null,
      'insurer', 'Assurance Test SA', null, $3) as r`, [c.org, o.id, key()]);
    expect(await c.read(o.id)).toMatchObject({ board_stage: "requested", unpaid_minor: 3000, usual_reason: "insurance" });
    await expect(checkInLab(c.lab.user, c.org, o.id)).rejects.toThrow("PAYMENT_NOT_RECEIVED");
    await checkInLab(c.lab.user, c.org, o.id, { reason: "insurance" });
    expect(await count("payment_decisions", c.org)).toBe(1);
    expect(await c.unpaid()).toMatchObject([{ gate_outcome: "invoiced", unpaid_reason: "insurance", approved_by: "Luc Labo" }]);

    const f = await c.walkIn([c.hb], true, "Echo");
    const ask = await call<{ waiver_id: string }>(c.lab.user, `select public.record_payment_decision($1, null, $2, 'free', null, null, null, null,
      'Dépistage offert', $3, null, null, null, $4) as r`, [c.org, f.id, c.approver.user, key()]);
    expect(await checkInLab(c.lab.user, c.org, f.id, { reason: "urgent" })).toMatchObject({ board_stage: "take_sample", unpaid_minor: 3000 });
    // Every unpaid balance is in Finance, this one too.
    expect((await c.unpaid()).map((x) => x.unpaid_reason).sort()).toEqual(["insurance", "urgent"]);
    await call(c.approver.user, "select public.decide_visit_waiver($1, $2, true, null, $3) as r", [c.org, ask.waiver_id, key()]);
    expect(await c.read(f.id)).toMatchObject({ board_stage: "take_sample", unpaid_minor: 0, gate_outcome: "free" });
  });
});

describe("take payment and check in, in one step", () => {
  it("both or neither: a refused payment leaves the request at Requested and nothing paid", async () => {
    const c = await clinic("Ci-Atomic");
    const o = await c.walkIn([c.hb]);
    await expect(checkInLab(c.lab.user, c.org, o.id, { payment: momo(3000) })).rejects.toThrow("PERMISSION_DENIED");
    await expect(checkInLab(c.labCash.user, c.org, o.id, { payment: momo(2500) })).rejects.toThrow("AMOUNT_CHANGED");
    await expect(checkInLab(c.labCash.user, c.org, o.id, { payment: { amount_minor: 3000, method: "cash" } })).rejects.toThrow("NO_OPEN_REGISTER");
    await expect(checkInLab(c.labCash.user, c.org, o.id, { payment: { amount_minor: 3000, method: "mobile_money" } })).rejects.toThrow();
    await expect(checkInLab(c.labCash.user, c.org, o.id, { payment: momo(3000), version: 99 })).rejects.toThrow("CONFLICT");
    expect(await c.read(o.id)).toMatchObject({ board_stage: "requested", unpaid_minor: 3000 });
    expect(await count("payments", c.org)).toBe(0);
    const done = await checkInLab<Order>(c.labCash.user, c.org, o.id, { payment: momo(3000) });
    expect(done).toMatchObject({ board_stage: "take_sample", unpaid_minor: 0, gate_outcome: "paid" });
    expect(done.receipt_ids).toHaveLength(1);
  });

  it("a double tap makes one payment and one move", async () => {
    const c = await clinic("Ci-Double");
    const o = await c.walkIn([c.hb]);
    const tap = { payment: momo(3000), idempotencyKey: key(), version: (await c.read(o.id)).row_version };
    const [a, b] = await Promise.allSettled([checkInLab(c.labCash.user, c.org, o.id, tap), checkInLab(c.labCash.user, c.org, o.id, tap)]);
    expect([a.status, b.status]).toContain("fulfilled");
    // Two people at once, each with their own tap: the second is told it already moved.
    await expect(checkInLab(c.labCash.user, c.org, o.id, { ...tap, idempotencyKey: key() })).rejects.toThrow("CONFLICT");
    await expect(checkInLab(c.lab.user, c.org, o.id)).rejects.toThrow("INVALID_TRANSITION");
    expect(await count("payments", c.org)).toBe(1);
    expect(await log(o.id)).toHaveLength(1);

    const two = await c.walkIn([c.hb]);
    const version = (await c.read(two.id)).row_version;
    const r = await Promise.allSettled([1, 2, 3].map(() => checkInLab(c.labCash.user, c.org, two.id, { payment: momo(3000), version })));
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await count("payments", c.org)).toBe(2);
    expect(await log(two.id)).toHaveLength(1);

    const idem = key();
    const three = await c.walkIn([c.hb]);
    await c.pay(c.labCash.user, three.id, 3000, idem);
    await c.pay(c.labCash.user, three.id, 3000, idem);
    expect(await count("payments", c.org)).toBe(3);
  });
});

describe("undo", () => {
  it("a check-in goes back to Requested and is asked again; the payment stays; each undo is logged", async () => {
    const c = await clinic("Ci-Undo");
    const o = await c.walkIn([c.hb]);
    await checkInLab(c.lab.user, c.org, o.id, { reason: "pay_later" });
    const idem = key();
    expect(await c.undo(c.lab.user, o.id, "check_in", idem)).toMatchObject({ board_stage: "requested", unpaid_minor: 3000 });
    await expect(checkInLab(c.lab.user, c.org, o.id)).rejects.toThrow("PAYMENT_NOT_RECEIVED");
    await checkInLab(c.labCash.user, c.org, o.id, { payment: momo(3000) });
    await c.undo(c.lab.user, o.id, "check_in");
    expect(await count("payments", c.org)).toBe(1);
    // Paid now: one command, no reason.
    expect(await checkInLab(c.lab.user, c.org, o.id)).toMatchObject({ board_stage: "take_sample", unpaid_minor: 0 });
    expect((await log(o.id)).map((x) => x.action)).toEqual(["check_in", "undo_check_in", "check_in", "undo_check_in", "check_in"]);
    const audits = await asSuperuser<{ action: string }>("select action from audit_events where organization_id = $1 and action like 'lab.%' order by id", [c.org]);
    expect(audits.rows.filter((a) => a.action === "lab.undo")).toHaveLength(2);
    expect(audits.rows.filter((a) => a.action === "lab.check_in")).toHaveLength(3);
  });

  it("samples just taken go back to Take sample; not after a result, not after two minutes", async () => {
    const c = await clinic("Ci-Undo-Sample");
    const o = await c.walkIn([c.hb]);
    await checkInLab(c.lab.user, c.org, o.id, { reason: "urgent" });
    await c.collect(o.id);
    await expect(c.undo(c.lab.user, o.id, "check_in")).rejects.toThrow("INVALID_TRANSITION");
    await expect(c.undo(c.reception.user, o.id, "sample")).rejects.toThrow("PERMISSION_DENIED");
    const back = await c.undo(c.lab.user, o.id, "sample");
    expect(back).toMatchObject({ board_stage: "take_sample" });
    expect(back.items.map((i) => i.status)).toEqual(["requested"]);
    expect((await log(o.id)).map((x) => x.action)).toEqual(["check_in", "undo_sample"]);
    // The first sample's number is kept, refused; the next one has its own.
    await c.collect(o.id);
    expect((await one<{ n: number }>("select count(*)::int as n from lab_specimens where order_id = $1", [o.id])).n).toBe(2);
    const item = (await c.read(o.id)).items[0]!;
    await call(c.lab.user, "select public.enter_lab_result($1, $2, $3, $4, null, null, $5) as r",
      [c.org, item.id, item.row_version, JSON.stringify({ v: 13 }), key()]);
    await expect(c.undo(c.lab.user, o.id, "sample")).rejects.toThrow("INVALID_TRANSITION");

    const late = await c.walkIn([c.hb]);
    await checkInLab(c.lab.user, c.org, late.id, { reason: "urgent" });
    await asSuperuser(`with w as (select set_config('app.lab_check_in_write', 'on', true) as x)
      update lab_orders o set checked_in_at = now() - interval '3 minutes' from w where o.id = $1 and w.x = 'on'`, [late.id]);
    await expect(c.undo(c.lab.user, late.id, "check_in")).rejects.toThrow("UNDO_TOO_LATE");
    await expect(c.undo(c.lab.user, late.id, "result")).rejects.toThrow("INVALID_REQUEST");
  });
});

describe("who may, and other clinics", () => {
  it("whoever could let a request through may check it in, a pharmacist may not; another clinic or site finds nothing", async () => {
    const c = await clinic("Ci-Roles");
    const other = await clinic("Ci-Other");
    const o = await c.walkIn([c.hb]);
    const pharmacist = await addStaff(c.owner, c.org, ["pharmacist"], "Pia Pharma");
    await expect(checkInLab(pharmacist.user, c.org, o.id, { reason: "urgent" })).rejects.toThrow("PERMISSION_DENIED");
    await expect(c.pay(c.lab.user, o.id, 3000)).rejects.toThrow("PERMISSION_DENIED");
    await expect(checkInLab(other.lab.user, c.org, o.id, { reason: "urgent" })).rejects.toThrow(/PERMISSION_DENIED|NOT_A_MEMBER/);
    await expect(checkInLab(other.lab.user, other.org, o.id, { reason: "urgent" })).rejects.toThrow("NOT_FOUND");
    await expect(call(other.labCash.user, "select public.pay_lab_order($1, $2, $3, $4) as r", [other.org, o.id, JSON.stringify(momo(3000)), key()]))
      .rejects.toThrow("NOT_FOUND");
    await expect(call(other.lab.user, "select public.undo_lab_step($1, $2, 1, 'check_in', $3) as r", [other.org, o.id, key()]))
      .rejects.toThrow("NOT_FOUND");
    expect(await checkInLab(c.cashier.user, c.org, o.id, { payment: momo(3000) })).toMatchObject({ board_stage: "take_sample" });
    expect(await other.unpaid()).toEqual([]);
  });

  it("the log is read by nobody directly, never changed, and cannot name another clinic's request", async () => {
    const c = await clinic("Ci-Log");
    const other = await clinic("Ci-Log-Other");
    const o = await c.walkIn([c.hb]);
    await checkInLab(c.lab.user, c.org, o.id, { reason: "urgent" });
    await expect(asUser(c.owner, "select * from lab_check_ins", [])).rejects.toThrow(/permission denied/);
    await expect(asSuperuser("update lab_check_ins set reason_code = 'other' where order_id = $1", [o.id])).rejects.toThrow("APPEND_ONLY");
    await expect(asSuperuser("delete from lab_check_ins where order_id = $1", [o.id])).rejects.toThrow("APPEND_ONLY");
    await expect(asSuperuser(`insert into lab_check_ins (organization_id, facility_id, visit_id, order_id, action, currency, actor_user_id)
      values ($1, $2, $3, $4, 'check_in', 'XAF', $5)`, [other.org, other.facility, o.visit_id, o.id, other.lab.user]))
      .rejects.toThrow(/foreign key/);
  });
});
