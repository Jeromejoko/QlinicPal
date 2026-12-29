// Close consultation, follow-ups and the backlog lists (docs/feature-specs/03.08d-payment-gate-and-boards.md, pull
// request 2): the doctor's Close sends the consultation to Done at once and may open a lab request and a follow-up; a
// follow-up has a day (optional) and a time (optional); "Lab results needed" links it to the lab request and never
// blocks; a follow-up goes through the payment gate. Synthetic data only.
import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, checkInLab, createClinic, key, passLabGate, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

type Item = { id: string; status: string; row_version: number; test_name: string };
type Order = { id: string; row_version: number; board_stage: string; items: Item[] };
type FollowUp = { id: string; row_version: number; due_on: string | null; when: string; status: string;
  membership_id: string | null; appointment_id: string | null; lab_results_needed: boolean; lab_order_id: string | null;
  lab_results: string | null };
type Closed = { stage: string; left_queue_at: string | null; outcome: string; after_lab_label: string | null;
  lab_orders: { id: string; board_stage: string }[]; follow_up: FollowUp | null };
type Backlog = { board: string; items: (FollowUp & { kind: string; day: string | null; overdue: boolean; family_name?: string;
  appointment_type?: string; board_stage?: string })[]; due_today: (FollowUp & { kind: string })[]; count: number };

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const one = <T>(sql: string, args: unknown[]) => asSuperuser<T & Record<string, unknown>>(sql, args).then((r) => r.rows[0]!);
const visitRow = (id: string) => one<{ status: string; row_version: number; stage: string; left_queue_at: string | null;
  visit_type: string; assigned_membership_id: string | null; gate_outcome: string | null; board: string }>(
  `select v.status, v.row_version, private.visit_stage(v) as stage, v.left_queue_at, v.visit_type, v.assigned_membership_id,
          v.gate_outcome, private.visit_board(v) as board from visits v where v.id = $1`, [id]);
const followUp = (id: string) => one<{ j: FollowUp }>("select private.follow_up_json(f) as j from follow_ups f where f.id = $1", [id])
  .then((r) => r.j);

const HB = { name: "Hémoglobine", section: "haematology", sample_type: "blood",
  parameters: [{ key: "hb", name: "Hb", kind: "number", unit: "g/dL", decimals: 1, ranges: [{ low: 11.5, high: 16.5 }] }] };

async function clinic(label: string, followUpPrice = 3000) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carine Caisse");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nadia Nurse");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Daniel Tchoua");
  const doctor2 = await addStaff(c.owner, c.org, ["doctor"], "Dora Mbarga");
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  const lab2 = await addStaff(c.owner, c.org, ["lab_technician"], "Lise Labo");
  for (const d of [doctor, doctor2]) {
    await asUser(reception.user, "select public.set_clinician_schedule($1, $2, $3, null, 20, $4, $5)",
      [c.org, c.facility, d.membership, JSON.stringify([1, 2, 3, 4, 5, 6, 7].map((day) => ({ day, start: "00:00", end: "24:00" }))), key()]);
  }
  for (const [type, price] of [["consultation", 5000], ["follow_up", followUpPrice]] as const) {
    const s = await call<{ id: string }>(c.owner, "select public.create_service($1, $2, null, 'consultation', $3, $4) as r",
      [c.org, type === "consultation" ? "Consultation générale" : "Consultation de contrôle", price, key()]);
    await asUser(c.owner, "select public.set_visit_type_service($1, $2, $3, $4)", [c.org, type, s.id, key()]);
  }
  const service = await call<{ id: string }>(c.owner,
    "select public.create_service($1, 'Hémoglobine', null, 'laboratory', 3000, $2) as r", [c.org, key()]);
  const hb = (await call<{ id: string }>(lab.user, "select public.create_lab_test($1, $2, $3) as r",
    [c.org, JSON.stringify({ ...HB, service_id: service.id }), key()])).id;
  const patient = (family: string) => call<{ patient_id: string }>(reception.user,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 41, null, null, null, null, null, null, '[]', $4) as r",
    [c.org, c.facility, family, key()]).then((r) => r.patient_id);
  const arriveCard = (card: string, settle = "emergency") => call<{ id: string; stage: string; gate_outcome: string | null }>(
    reception.user, "select public.arrive_visit($1, $2, null, null, $3, false, $4, null, null, null, null, null, null, $5, $6) as r",
    [c.org, c.facility, card, settle, key(), settle === "emergency" ? "Contrôle tensionnel" : null]);
  // Checked in as Emergency, pay later (the bill stays due in Finance), then taken by the doctor.
  const seen = async (family: string, by = doctor) => {
    const card = await call<{ walk_in_id: string }>(reception.user, "select public.add_walk_in_card($1, $2, $3, $4) as r",
      [c.org, c.facility, await patient(family), key()]);
    const v = await arriveCard(card.walk_in_id);
    await call(by.user, "select public.start_visit($1, $2, $3, $4) as r", [c.org, v.id, (await visitRow(v.id)).row_version, key()]);
    return v.id;
  };
  // Paid at check-in with Mobile Money: a test asked later is a new bill, so it waits at To pay.
  const seenPaid = async (family: string, by = doctor) => {
    const card = await call<{ walk_in_id: string }>(reception.user, "select public.add_walk_in_card($1, $2, $3, $4) as r",
      [c.org, c.facility, await patient(family), key()]);
    const v = await arriveCard(card.walk_in_id, "none");
    await call(cashier.user, `select public.record_payment_decision($1, $2, null, 'paid', 5000, 'mobile_money', 'mtn', 'MM-TEST-1',
      null, null, null, null, null, $3) as r`, [c.org, v.id, key()]);
    await call(by.user, "select public.start_visit($1, $2, $3, $4) as r", [c.org, v.id, (await visitRow(v.id)).row_version, key()]);
    return v.id;
  };
  const close = async (visit: string, o: { lab?: unknown; followUp?: unknown; user?: string; outcome?: string } = {}) =>
    call<Closed>(o.user ?? doctor.user, "select public.close_consultation($1, $2, $3, $4, $5, $6, $7) as r",
      [c.org, visit, (await visitRow(visit)).row_version, o.outcome ?? "home",
        o.lab === undefined ? null : JSON.stringify(o.lab), o.followUp === undefined ? null : JSON.stringify(o.followUp), key()]);
  const backlog = (board: string, user = reception.user) =>
    call<Backlog>(user, "select public.list_backlog($1, $2, $3) as r", [c.org, c.facility, board]);
  const day = (offset: number) => one<{ d: string }>(
    "select to_char((now() at time zone f.timezone)::date + $2::int, 'YYYY-MM-DD') as d from facilities f where f.id = $1",
    [c.facility, offset]).then((r) => r.d);
  const at10 = (offset: number) => one<{ t: string }>(
    `select to_char((((now() at time zone f.timezone)::date + $2::int) + time '10:00') at time zone f.timezone at time zone 'UTC',
                    'YYYY-MM-DD"T"HH24:MI:SS"Z"') as t from facilities f where f.id = $1`, [c.facility, offset]).then((r) => r.t);
  const detail = (id: string) => call<Order>(lab.user, "select public.get_lab_order($1, $2) as r", [c.org, id]);
  return { ...c, reception, cashier, nurse, doctor, doctor2, lab, lab2, hb, patient, arriveCard, seen, seenPaid, close, backlog, day,
    at10, detail };
}

describe("Close consultation", () => {
  it("sends the consultation to Done at once, opens the lab request as its own ticket, and logs the move", async () => {
    const c = await clinic("Close-Done");
    const v = await c.seen("Abena");
    const closed = await c.close(v, { lab: { test_ids: [c.hb], urgent: false } });
    // Done at once, although the bill is still due (Emergency, pay later): it stays open in Finance.
    expect(closed).toMatchObject({ stage: "done", outcome: "home" });
    expect(closed.left_queue_at).not.toBeNull();
    // The lab and the pharmacy see the ticket by the visit's own number (one number per visit, 03.08c).
    expect(closed.after_lab_label).toBe("C-001");
    expect(closed.lab_orders).toHaveLength(1);
    const due = await one<{ n: string }>("select count(*) as n from invoices where visit_id = $1 and status in ('issued', 'partially_paid')",
      [v]);
    expect(Number(due.n)).toBeGreaterThan(0);
    // The lab request is on the Laboratory board, on its own, at Requested. Its consultation was Pay later: that reason is suggested.
    const w = await call<{ orders: { id: string; board_stage: string }[] }>(c.lab.user,
      "select public.list_lab_worklist($1, $2) as r", [c.org, c.facility]);
    expect(w.orders.find((o) => o.id === closed.lab_orders[0]!.id))
      .toMatchObject({ board_stage: "requested", service_label: "C-001", for_doctor: true,
        gate_outcome: "pay_later", usual_reason: "pay_later", unpaid_minor: 3000 });
    // With doctor → Done is logged, with who.
    const moves = await asSuperuser<{ from_stage: string; to_stage: string; actor_user_id: string }>(
      "select from_stage, to_stage, actor_user_id from stage_moves where visit_id = $1 and lab_order_id is null order by occurred_at",
      [v]);
    expect(moves.rows.at(-1)).toMatchObject({ from_stage: "with_doctor", to_stage: "done", actor_user_id: c.doctor.user });
    const audits = await asSuperuser<{ action: string }>("select action from audit_events where entity_id = $1", [v]);
    expect(audits.rows.map((a) => a.action)).toContain("visit.close_consultation");
  });

  it("only the doctor, only With doctor, only consultations; a stale version is refused", async () => {
    const c = await clinic("Close-Rules");
    const v = await c.seen("Bella");
    await expect(c.close(v, { user: c.nurse.user })).rejects.toThrow("PERMISSION_DENIED");
    await expect(c.close(v, { user: c.reception.user })).rejects.toThrow("PERMISSION_DENIED");
    await expect(c.close(v, { outcome: "nowhere" })).rejects.toThrow("INVALID_OUTCOME");
    await expect(call(c.doctor.user, "select public.close_consultation($1, $2, 1, 'home', null, null, $3) as r", [c.org, v, key()]))
      .rejects.toThrow("CONFLICT");
    // Lab results needed with no lab request: refused, and nothing is closed.
    await expect(c.close(v, { followUp: { on: await c.day(7), lab_results_needed: true } })).rejects.toThrow("LAB_ORDER_REQUIRED");
    expect((await visitRow(v)).stage).toBe("with_doctor");
    await expect(c.close(v, { followUp: { on: await c.day(0) } })).rejects.toThrow("INVALID_FOLLOW_UP_DATE");
    await c.close(v);
    await expect(c.close(v)).rejects.toThrow("INVALID_TRANSITION");
    // Waiting for the doctor: not yet.
    const card = await call<{ walk_in_id: string }>(c.reception.user, "select public.add_walk_in_card($1, $2, $3, $4) as r",
      [c.org, c.facility, await c.patient("Waiting"), key()]);
    const w = await c.arriveCard(card.walk_in_id);
    await expect(c.close(w.id)).rejects.toThrow("INVALID_TRANSITION");
    // A lab walk-in is not a consultation.
    const p = await c.patient("LabOnly");
    const lw = await call<{ visit_id: string }>(c.lab.user,
      "select public.create_walk_in_lab_request($1, $2, $3, null, $4, null, false, false, $5) as r",
      [c.org, c.facility, p, [c.hb], key()]);
    await expect(call(c.doctor.user, "select public.close_consultation($1, $2, $3, 'home', null, null, $4) as r",
      [c.org, lw.visit_id, (await visitRow(lw.visit_id)).row_version, key()])).rejects.toThrow("NOT_A_CONSULTATION");
    // Another clinic's visit reads as not found.
    const other = await clinic("Close-Other");
    await expect(call(other.doctor.user, "select public.close_consultation($1, $2, 1, 'home', null, null, $3) as r",
      [other.org, v, key()])).rejects.toThrow("NOT_FOUND");
  });

  it("Step back from Done: the doctor takes back a consultation closed today; the follow-up not booked is withdrawn", async () => {
    const c = await clinic("Close-Back");
    const v = await c.seen("Clara");
    const closed = await c.close(v, { followUp: {} });
    expect(closed.follow_up).toMatchObject({ when: "to_schedule", status: "to_book" });
    const back = async (reason: string | null) => call<{ stage: string }>(c.doctor.user,
      "select public.step_back($1, $2, null, $3, $4, $5) as r", [c.org, v, (await visitRow(v)).row_version, reason, key()]);
    await expect(back(null)).rejects.toThrow("REASON_REQUIRED");
    expect((await back("Fermé par erreur")).stage).toBe("with_doctor");
    expect(await visitRow(v)).toMatchObject({ status: "in_care", left_queue_at: null });
    expect((await followUp(closed.follow_up!.id)).status).toBe("closed");
  });
});

describe("follow-ups", () => {
  it("a day and a time: an appointment of type follow-up with that doctor, in the backlog until its day", async () => {
    const c = await clinic("FollowUp-Time");
    const v = await c.seen("Dina");
    const at = await c.at10(3);
    const closed = await c.close(v, { followUp: { at, note: "Contrôle tension" } });
    expect(closed.follow_up).toMatchObject({ when: "time", status: "booked", due_on: await c.day(3),
      membership_id: c.doctor.membership });
    const a = await one<{ appointment_type: string; membership_id: string; starts_at: Date }>(
      "select appointment_type, membership_id, starts_at from appointments where id = $1", [closed.follow_up!.appointment_id]);
    expect(a).toMatchObject({ appointment_type: "follow_up", membership_id: c.doctor.membership });
    const b = await c.backlog("follow_up");
    expect(b.items).toMatchObject([{ kind: "follow_up", id: closed.follow_up!.id, when: "time", day: await c.day(3), overdue: false }]);
    expect(b.due_today).toEqual([]);
    // Another doctor, by name; a time and a different day do not agree.
    const v2 = await c.seen("Dina2", c.doctor2);
    await expect(c.close(v2, { followUp: { at, on: await c.day(4) } })).rejects.toThrow("INVALID_FOLLOW_UP_DATE");
    const other = await c.close(v2, { followUp: { at: await c.at10(5), membership_id: c.doctor.membership } });
    expect(other.follow_up!.membership_id).toBe(c.doctor.membership);
  });

  it("a day, no time: on its day it is Expected on the Follow-up board, is checked in as a follow-up and goes through the gate", async () => {
    const c = await clinic("FollowUp-Day");
    const v = await c.seen("Esther");
    const closed = await c.close(v, { followUp: { on: await c.day(2) } });
    const f = closed.follow_up!;
    expect(f).toMatchObject({ when: "day", status: "to_book", due_on: await c.day(2), appointment_id: null });
    expect((await c.backlog("follow_up")).items.map((x) => x.id)).toEqual([f.id]);
    // Not before its day.
    await expect(call(c.reception.user, "select public.add_follow_up_card($1, $2, $3, $4) as r",
      [c.org, f.id, f.row_version, key()])).rejects.toThrow("NOT_TODAY");
    // Its day comes (the date is moved for the test).
    await asSuperuser("update follow_ups set due_on = (now() at time zone 'Africa/Douala')::date where id = $1", [f.id]);
    const b = await c.backlog("follow_up");
    expect(b.items).toEqual([]);
    expect(b.due_today).toMatchObject([{ id: f.id, when: "day" }]);
    const fresh = await followUp(f.id);
    await expect(call(c.lab.user, "select public.add_follow_up_card($1, $2, $3, $4) as r", [c.org, f.id, fresh.row_version, key()]))
      .rejects.toThrow("PERMISSION_DENIED");
    const card = await call<{ walk_in_id: string }>(c.reception.user, "select public.add_follow_up_card($1, $2, $3, $4) as r",
      [c.org, f.id, fresh.row_version, key()]);
    expect((await c.backlog("follow_up")).due_today).toEqual([]);
    // On the board's Expected column as a follow-up with its doctor and its price, not as a consultation.
    const board = await call<{ booked: Record<string, unknown>[] }>(c.reception.user,
      "select public.reception_board($1, $2) as r", [c.org, c.facility]);
    expect(board.booked.find((x) => x.walk_in_id === card.walk_in_id)).toMatchObject({ appointment_type: "follow_up",
      follow_up_id: f.id, membership_id: c.doctor.membership, fee_minor: 3000, lab_results: null });
    // Checked in: a follow-up visit with its doctor, at Payment (the follow-up costs 3000), then the gate as for anyone.
    const arrived = await c.arriveCard(card.walk_in_id, "none");
    expect(arrived).toMatchObject({ stage: "payment", gate_outcome: null });
    expect(await visitRow(arrived.id)).toMatchObject({ visit_type: "follow_up", board: "follow_up",
      assigned_membership_id: c.doctor.membership });
    expect((await followUp(f.id)).status).toBe("done");
    const later = await call<{ visits: Record<string, unknown>[] }>(c.reception.user,
      "select public.reception_board($1, $2) as r", [c.org, c.facility]);
    expect(later.visits.find((x) => x.visit_id === arrived.id)).toMatchObject({ follow_up_id: f.id });
    await expect(call(c.doctor.user, "select public.start_visit($1, $2, $3, $4) as r",
      [c.org, arrived.id, (await visitRow(arrived.id)).row_version, key()])).rejects.toThrow("PAYMENT_REQUIRED");
  });

  it("a follow-up that costs nothing passes the gate by itself as Already covered", async () => {
    const c = await clinic("FollowUp-Free", 0);
    const v = await c.seen("Fanta");
    const closed = await c.close(v, { followUp: { on: await c.day(1) } });
    await asSuperuser("update follow_ups set due_on = (now() at time zone 'Africa/Douala')::date where id = $1", [closed.follow_up!.id]);
    const card = await call<{ walk_in_id: string }>(c.reception.user, "select public.add_follow_up_card($1, $2, $3, $4) as r",
      [c.org, closed.follow_up!.id, (await followUp(closed.follow_up!.id)).row_version, key()]);
    const arrived = await c.arriveCard(card.walk_in_id, "none");
    expect(arrived).toMatchObject({ stage: "waiting", gate_outcome: "covered" });
  });

  it("no day: To schedule in the backlog; scheduled later with a day, then a time", async () => {
    const c = await clinic("FollowUp-Schedule");
    const v = await c.seen("Grace");
    const f = (await c.close(v, { followUp: { note: "Revoir après traitement" } })).follow_up!;
    expect(f).toMatchObject({ when: "to_schedule", due_on: null, status: "to_book" });
    expect((await c.backlog("follow_up")).items).toMatchObject([{ id: f.id, when: "to_schedule", day: null }]);
    // No recall message for a follow-up with no day.
    expect(Number((await one<{ n: string }>("select count(*) as n from notifications where follow_up_id = $1", [f.id])).n)).toBe(0);
    const schedule = async (on: string | null, at: string | null, user = c.reception.user) =>
      call<FollowUp>(user, "select public.schedule_follow_up($1, $2, $3, $4, $5, null, $6) as r",
        [c.org, f.id, (await followUp(f.id)).row_version, on, at, key()]);
    await expect(schedule(null, null)).rejects.toThrow("INVALID_FOLLOW_UP_DATE");
    await expect(schedule(await c.day(1), null, c.lab.user)).rejects.toThrow("PERMISSION_DENIED");
    expect(await schedule(await c.day(6), null)).toMatchObject({ when: "day", due_on: await c.day(6) });
    expect(await schedule(null, await c.at10(6))).toMatchObject({ when: "time", status: "booked" });
    await expect(schedule(await c.day(7), null)).rejects.toThrow("FOLLOW_UP_CLOSED");
    expect((await c.backlog("follow_up")).items).toMatchObject([{ id: f.id, when: "time" }]);
  });

  it("Lab results needed: linked to the lab request, Results not ready then ready, never blocking", async () => {
    const c = await clinic("FollowUp-Lab");
    const v = await c.seen("Hawa");
    const closed = await c.close(v, { lab: { test_ids: [c.hb], urgent: false },
      followUp: { on: await c.day(5), lab_results_needed: true } });
    const f = closed.follow_up!;
    expect(f).toMatchObject({ lab_results_needed: true, lab_order_id: closed.lab_orders[0]!.id, lab_results: "not_ready" });
    // It can be scheduled and checked in while the results are not ready: nothing waits for them.
    expect((await c.backlog("follow_up")).items[0]).toMatchObject({ lab_results: "not_ready" });
    // The lab works the request: passed with the consultation's Pay later, sample, result, check by a colleague.
    const id = closed.lab_orders[0]!.id;
    await passLabGate(id);
    let d = await call<Order>(c.lab.user, "select public.collect_lab_samples($1, $2, $3, $4) as r",
      [c.org, id, (await c.detail(id)).items.map((i) => i.id), key()]);
    d = await call<Order>(c.lab.user, "select public.enter_lab_result($1, $2, $3, $4, null, null, $5) as r",
      [c.org, d.items[0]!.id, d.items[0]!.row_version, JSON.stringify({ hb: 13.2 }), key()]);
    await call<Order>(c.lab2.user, "select public.validate_lab_result($1, $2, $3, $4) as r",
      [c.org, d.items[0]!.id, d.items[0]!.row_version, key()]);
    expect((await followUp(f.id)).lab_results).toBe("ready");
  });
});

describe("the lab request of a consultation (screen standard, phase 2)", () => {
  type Listed = { orders: (Order & { service_label: string; for_doctor: boolean; delivered_at: string | null })[] };
  const worklist = (c: Awaited<ReturnType<typeof clinic>>) =>
    call<Listed>(c.lab.user, "select public.list_lab_worklist($1, $2) as r", [c.org, c.facility]).then((w) => w.orders);
  const stageOf = (id: string) => one<{ board_stage: string }>("select board_stage from lab_orders where id = $1", [id]).then((r) => r.board_stage);
  const payments = (org: string) => one<{ n: string }>("select count(*) as n from payments where organization_id = $1", [org]).then((r) => Number(r.n));

  it("starts at Requested under the consultation's number; Finance says the bill is for tests; let through, it moves on", async () => {
    const c = await clinic("Std-ToPay");
    const id = (await c.close(await c.seenPaid("Awa"), { lab: { test_ids: [c.hb], urgent: true } })).lab_orders[0]!.id;
    expect(await worklist(c)).toMatchObject([{ id, board_stage: "requested", service_label: "C-001", for_doctor: true }]);
    const unpaid = await asUser<{ bill_for: string[]; due_minor: string }>(c.cashier.user,
      "select bill_for, due_minor from public.list_unpaid_invoices($1)", [c.org]);
    expect(unpaid.rows.map((r) => r.bill_for)).toEqual([["tests"]]);
    // Urgent is never stuck: whoever may check in lets it through with a reason, the bill stays due.
    await checkInLab(c.reception.user, c.org, id, { reason: "urgent" });
    expect(await stageOf(id)).toBe("take_sample");
    expect(await payments(c.org)).toBe(1);
  });

  it("leaves the board when the doctor who asked opens the result; nobody else's opening counts; once only", async () => {
    const c = await clinic("Std-Opened");
    const id = (await c.close(await c.seen("Bih"), { lab: { test_ids: [c.hb], urgent: false } })).lab_orders[0]!.id;
    const open = (user: string, fn = "get_lab_report") => call(user, `select public.${fn}($1, $2) as r`, [c.org, id]);
    // Opened before the result is ready: nothing happens.
    await open(c.doctor.user, "get_lab_order");
    await passLabGate(id);
    let d = await call<Order>(c.lab.user, "select public.collect_lab_samples($1, $2, $3, $4) as r",
      [c.org, id, (await c.detail(id)).items.map((i) => i.id), key()]);
    d = await call<Order>(c.lab.user, "select public.enter_lab_result($1, $2, $3, $4, null, null, $5) as r",
      [c.org, d.items[0]!.id, d.items[0]!.row_version, JSON.stringify({ hb: 13.2 }), key()]);
    await open(c.doctor.user, "get_lab_order");
    expect(await stageOf(id)).toBe("check_result");
    await call(c.lab2.user, "select public.validate_lab_result($1, $2, $3, $4) as r", [c.org, d.items[0]!.id, d.items[0]!.row_version, key()]);
    for (const who of [c.lab.user, c.doctor2.user, c.nurse.user]) await open(who);
    await open(c.lab.user, "get_lab_order");
    expect(await stageOf(id)).toBe("give_result");

    await open(c.doctor.user);
    expect(await stageOf(id)).toBe("done");
    await open(c.doctor.user);
    expect(await worklist(c)).toEqual([]);
    const log = await asSuperuser<{ method: string; delivered_by: string }>("select method, delivered_by from lab_deliveries where order_id = $1", [id]);
    expect(log.rows).toEqual([{ method: "opened", delivered_by: c.doctor.user }]);
    const audit = await asSuperuser<{ summary: { method: string } }>(
      "select summary from audit_events where organization_id = $1 and action = 'patient.lab_deliver'", [c.org]);
    expect(audit.rows.map((r) => r.summary.method)).toEqual(["opened"]);
    // The lab may still hand over the paper.
    await call(c.lab.user, "select public.record_lab_delivery($1, $2, 'given', $3) as r", [c.org, id, key()]);
  });
});

describe("backlogs", () => {
  it("consultations to come, lab requests not checked in from earlier days; who may read them; other clinics see nothing", async () => {
    const c = await clinic("Backlog-Lists");
    const p = await c.patient("Ines");
    const at = await c.at10(4);
    const a = await call<{ id: string }>(c.reception.user,
      "select public.book_appointment($1, $2, $3, $4, $5, 'consultation', null, $6) as r",
      [c.org, c.facility, p, c.doctor.membership, at, key()]);
    const items = (await c.backlog("consultation")).items as unknown as Record<string, unknown>[];
    expect(items).toMatchObject([{ kind: "appointment", id: a.id, day: await c.day(4) }]);
    // The card needs the patient and the doctor, not only their ids.
    expect(items[0]!.family_name).toEqual(expect.any(String));
    expect(items[0]!.patient_number).toEqual(expect.any(String));
    expect(items[0]!.doctor_name).toEqual(expect.any(String));
    expect((await c.backlog("follow_up")).items).toEqual([]);

    // A lab request left at Requested yesterday is in the Laboratory backlog; today's is on the board.
    const v = await c.seenPaid("Jade");
    const closed = await c.close(v, { lab: { test_ids: [c.hb], urgent: false } });
    expect((await c.backlog("lab", c.lab.user)).items).toEqual([]);
    await asSuperuser("update lab_orders set created_at = created_at - interval '1 day' where id = $1", [closed.lab_orders[0]!.id]);
    expect((await c.backlog("lab", c.lab.user)).items).toMatchObject([{ kind: "lab_order", id: closed.lab_orders[0]!.id,
      board_stage: "requested" }]);

    await expect(c.backlog("lab", c.reception.user)).rejects.toThrow("PERMISSION_DENIED");
    await expect(c.backlog("pharmacy")).rejects.toThrow("INVALID_REQUEST");
    const other = await clinic("Backlog-Other");
    await expect(call(other.reception.user, "select public.list_backlog($1, $2, 'consultation') as r", [c.org, c.facility]))
      .rejects.toThrow(/PERMISSION_DENIED|NOT_A_MEMBER|FORBIDDEN/);
    expect((await other.backlog("consultation")).items).toEqual([]);
  });

  it("the Laboratory tab counts every request on its board: a doctor's, an earlier day's, never another clinic's", async () => {
    const c = await clinic("Lab-Count");
    const count = (x: typeof c) => call<{ lab_open: number }>(x.reception.user, "select public.reception_board($1, $2) as r", [x.org, x.facility])
      .then((b) => b.lab_open);
    expect(await count(c)).toBe(0);
    const ask = async (family: string) => (await c.close(await c.seen(family), { lab: { test_ids: [c.hb], urgent: false } })).lab_orders[0]!.id;
    const today = await ask("Kemi");
    const earlier = await ask("Lina");
    await asSuperuser("update lab_orders set created_at = created_at - interval '1 day' where id = $1", [earlier]);
    expect(await count(c)).toBe(2);
    const listed = await call<{ orders: Order[] }>(c.lab.user, "select public.list_lab_worklist($1, $2) as r", [c.org, c.facility]);
    expect(listed.orders.map((o) => o.id).sort()).toEqual([today, earlier].sort());
    // A cancelled request leaves the board and the count.
    const o = await c.detail(today);
    await call(c.lab.user, "select public.cancel_lab_order($1, $2, $3, $4, $5) as r", [c.org, o.id, o.row_version, "Demande en double", key()]);
    expect(await count(c)).toBe(1);
    const other = await clinic("Lab-Count-Other");
    expect(await count(other)).toBe(0);
    await expect(call(other.reception.user, "select public.reception_board($1, $2) as r", [c.org, c.facility])).rejects.toThrow();
  });
});
