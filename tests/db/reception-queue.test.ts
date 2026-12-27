import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asServiceRole, asSuperuser, asUser, createClinic, key, passGate, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// The reception queue (docs/feature-specs/reception-queue.md): payment is the arrival, Start, End visit with its tags,
// the board, and the end-of-day job. Synthetic people only.
interface Board {
  today: string;
  booked: { appointment_id: string | null; walk_in_id?: string | null; row_version: number; family_name: string; fee_minor: number; pay_first: boolean;
    incomplete: boolean; doctor_name: string }[];
  visits: { visit_id: string; family_name: string; column: string; after_lab: boolean; after_pharmacy: boolean;
    pay_tag: string | null; waiting_for: string; assigned_name: string | null; row_version: number }[];
}

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const board = (user: string, org: string, facility: string) =>
  call<Board>(user, "select public.reception_board($1, $2) as r", [org, facility]);
const patient = (user: string, org: string, facility: string, family: string) =>
  call<{ patient_id: string }>(user,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $4) as r",
    [org, facility, family, key()]).then((r) => r.patient_id);
const version = (visit: string) =>
  asSuperuser<{ row_version: number }>("select row_version from visits where id = $1", [visit]).then((r) => r.rows[0]!.row_version);

interface Arrival {
  appointment?: { id: string; version: number }; patient?: string; walkIn?: string; urgent?: boolean;
  settle: "pay" | "bill" | "waive" | "emergency" | "none"; method?: string; payerKind?: string; payerName?: string | null;
  waiveReason?: string; approver?: string;
}
const addWalkIn = (user: string, org: string, facility: string, patientId: string) =>
  call<{ walk_in_id: string }>(user, "select public.add_walk_in_card($1, $2, $3, $4) as r", [org, facility, patientId, key()])
    .then((r) => r.walk_in_id);
// A walk-in (patient) first gets a card on "Booked", then Next is the arrival.
const arrive = async (user: string, org: string, facility: string, a: Arrival) => {
  const walkIn = a.walkIn ?? (a.patient ? await addWalkIn(user, org, facility, a.patient) : null);
  return call<{ id: string; status: string; waiting_for: string; flow: { pay_tag: string | null }; appointment_id: string | null;
    line_number: number; pay_choice: string; stage: string; gate_outcome: string | null }>(user,
    "select public.arrive_visit($1, $2, $3, $4, $5, $6, $7, $8, null, null, $9, $10, null, $11, $12, $13) as r",
    [org, facility, a.appointment?.id ?? null, a.appointment?.version ?? null, walkIn, a.urgent ?? false, a.settle,
      a.method ?? (a.settle === "pay" ? "cash" : null), a.payerKind ?? null, a.payerName ?? null, key(),
      a.waiveReason ?? null, a.approver ?? null]);
};
const settle = (user: string, org: string, visit: string, how: "bill" | "free", payerKind: string | null = null,
  payerName: string | null = null) =>
  call<{ pay_choice: string; flow: { pay_tag: string | null } }>(user,
    "select public.settle_visit($1, $2, $3, $4, $5, null, $6) as r", [org, visit, how, payerKind, payerName, key()]);
const start = async (user: string, org: string, visit: string) =>
  call<{ status: string; flow: { journey: string } }>(user, "select public.start_visit($1, $2, $3, $4) as r",
    [org, visit, await passGate(visit).then(() => version(visit)), key()]);
const end = async (user: string, org: string, visit: string, o: { lab?: boolean; pharmacy?: boolean; followUp?: string | null } = {}) =>
  call<{ after_lab: boolean; after_pharmacy: boolean; left_queue_at: string | null; follow_up: { membership_id: string } | null }>(
    user, "select public.end_visit($1, $2, $3, 'home', $4, $5, $6, $7, $8) as r",
    [org, visit, await version(visit), o.lab ?? false, o.pharmacy ?? false, o.followUp ?? null,
      o.followUp ? "Contrôle" : null, key()]);
const clearTag = (user: string, org: string, visit: string, tag: string) =>
  call<{ left_queue_at: string | null }>(user, "select public.clear_visit_tag($1, $2, $3, $4) as r", [org, visit, tag, key()]);

async function clinic(label: string, timing: "before_doctor" | "after_visit" = "before_doctor") {
  const c = await createClinic(label);
  await asSuperuser("update public.organizations set payment_timing = $2 where id = $1", [c.org, timing]);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carine Caisse");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Daniel Owona");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nadia Nurse");
  const admin = await addStaff(c.owner, c.org, ["clinic_admin"], "Ada Admin");
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  const pharmacist = await addStaff(c.owner, c.org, ["pharmacist"], "Paul Pharma");
  const service = await call<{ id: string }>(c.owner,
    "select public.create_service($1, 'Consultation générale', null, 'consultation', 5000, $2) as r", [c.org, key()]);
  for (const type of ["consultation", "follow_up"]) {
    await asUser(c.owner, "select public.set_visit_type_service($1, $2, $3, $4)", [c.org, type, service.id, key()]);
  }
  // An appointment today (or another day) with the doctor, written directly: booking rules are tested elsewhere.
  const book = async (family: string, dayOffset = 0) => {
    const p = await patient(reception.user, c.org, c.facility, family);
    const { rows } = await asSuperuser<{ id: string; row_version: number }>(
      `insert into appointments (organization_id, facility_id, patient_id, membership_id, starts_at, ends_at, appointment_type)
       values ($1, $2, $3, $4, now() + make_interval(days => $5), now() + make_interval(days => $5) + interval '20 minutes',
               'consultation') returning id, row_version`,
      [c.org, c.facility, p, doctor.membership, dayOffset]);
    return { id: rows[0]!.id, version: rows[0]!.row_version, patient: p };
  };
  const openRegister = () => asUser(cashier.user, "select public.open_cash_session($1, $2, 10000, null, $3)", [c.org, c.facility, key()]);
  return { ...c, reception, cashier, doctor, nurse, admin, lab, pharmacist, book, openRegister };
}

describe("payment is the arrival", () => {
  it("lists today's booked appointments with the fee, and Take payment moves the patient to waiting for the doctor", async () => {
    const c = await clinic("Rq-Pay");
    const a = await c.book("Alpha");
    await c.book("Later", 1);
    const before = await board(c.reception.user, c.org, c.facility);
    expect(before.booked).toHaveLength(1);
    expect(before.booked[0]).toMatchObject({ appointment_id: a.id, family_name: "Alpha", fee_minor: 5000, pay_first: true,
      incomplete: true, doctor_name: "Daniel Owona" });
    expect(before.visits).toEqual([]);

    // The receptionist cannot take money (Pay now is the cashier's).
    await expect(arrive(c.reception.user, c.org, c.facility, { appointment: a, settle: "pay" })).rejects.toThrow("PERMISSION_DENIED");
    expect((await asSuperuser("select 1 from visits where patient_id = $1", [a.patient])).rowCount).toBe(0);

    await c.openRegister();
    const v = await arrive(c.cashier.user, c.org, c.facility, { appointment: a, settle: "pay" });
    // 03.08c: arrivals wait in Checked in (for the nurse) before the doctor's line.
    expect(v).toMatchObject({ status: "checked_in", waiting_for: "triage", appointment_id: a.id, flow: { pay_tag: "paid" } });
    const appt = await asSuperuser<{ status: string; visit_id: string }>("select status, visit_id from appointments where id = $1", [a.id]);
    expect(appt.rows[0]).toEqual({ status: "checked_in", visit_id: v.id });
    const after = await board(c.reception.user, c.org, c.facility);
    expect(after.booked).toEqual([]);
    expect(after.visits).toMatchObject([{ visit_id: v.id, column: "checked_in", pay_tag: "paid", assigned_name: "Daniel Owona" }]);
    const audit = await asSuperuser<{ action: string }>(
      "select action from audit_events where organization_id = $1 and action in ('visit.check_in', 'appointment.check_in', 'receipt.create') order by id",
      [c.org]);
    expect(audit.rows.map((r) => r.action)).toEqual(expect.arrayContaining(["visit.check_in", "appointment.check_in"]));

    // Paying twice for the same appointment is refused: it is no longer booked.
    await expect(arrive(c.cashier.user, c.org, c.facility, { appointment: a, settle: "pay" })).rejects.toThrow("CONFLICT");
  });

  it("bills to an insurer or an invoice (anyone at the desk), and lets urgent patients in unpaid", async () => {
    const c = await clinic("Rq-Bill");
    const a = await c.book("Bravo");
    await expect(arrive(c.lab.user, c.org, c.facility, { appointment: a, settle: "bill", payerKind: "insurer",
      payerName: "Assurance Test" })).rejects.toThrow("PERMISSION_DENIED");
    await expect(arrive(c.reception.user, c.org, c.facility, { appointment: a, settle: "bill", payerKind: "insurer" }))
      .rejects.toThrow("PAYER_NAME_REQUIRED");
    const billed = await arrive(c.reception.user, c.org, c.facility, { appointment: a, settle: "bill", payerKind: "insurer",
      payerName: "Assurance Test" });
    expect(billed.flow.pay_tag).toBe("invoiced");
    const bill = await asSuperuser<{ payer_kind: string; payer_name: string }>(
      "select payer_kind, payer_name from invoices where visit_id = $1", [billed.id]);
    expect(bill.rows[0]).toEqual({ payer_kind: "insurer", payer_name: "Assurance Test" });

    // Emergency care is never held: an urgent walk-in comes in as Emergency, pay later (03.08d), the bill open in Finance.
    const p = await patient(c.reception.user, c.org, c.facility, "Urgent");
    const u = await arrive(c.reception.user, c.org, c.facility, { patient: p, urgent: true, settle: "emergency",
      waiveReason: "Douleur thoracique" });
    expect(u).toMatchObject({ waiting_for: "doctor", stage: "waiting", gate_outcome: "pay_later", flow: { pay_tag: "invoiced" } });
    expect((await start(c.doctor.user, c.org, u.id)).status).toBe("in_care");
  });

  it("lets anyone at the desk mark the arrival when nothing is due first; refuses a day that is not today", async () => {
    const c = await clinic("Rq-After", "after_visit");
    const p = await patient(c.reception.user, c.org, c.facility, "Charlie");
    const quote = await call<{ fee_minor: number; pay_first: boolean; incomplete: boolean; already_in: boolean }>(c.reception.user,
      "select public.arrival_quote($1, $2, null, $3) as r", [c.org, c.facility, p]);
    expect(quote).toMatchObject({ fee_minor: 5000, pay_first: false, incomplete: true, already_in: false });
    const v = await arrive(c.reception.user, c.org, c.facility, { patient: p, settle: "none" });
    expect(v.flow.pay_tag).toBe("to_pay");
    await expect(arrive(c.reception.user, c.org, c.facility, { patient: p, settle: "none" })).rejects.toThrow("ALREADY_CHECKED_IN");
    // The cashier may let in a patient with nothing to settle first, too.
    const q = await patient(c.reception.user, c.org, c.facility, "Delta");
    expect((await arrive(c.cashier.user, c.org, c.facility, { patient: q, settle: "none" })).status).toBe("checked_in");
    // Not a desk person.
    const r = await patient(c.reception.user, c.org, c.facility, "Echo");
    await expect(arrive(c.lab.user, c.org, c.facility, { patient: r, settle: "none" })).rejects.toThrow("PERMISSION_DENIED");

    const tomorrow = await c.book("Foxtrot", 1);
    await expect(arrive(c.reception.user, c.org, c.facility, { appointment: tomorrow, settle: "none" })).rejects.toThrow("NOT_TODAY");
    await expect(arrive(c.reception.user, c.org, c.facility, { settle: "none" })).rejects.toThrow("INVALID_REQUEST");

    const other = await createClinic("Rq-Other");
    await expect(arrive(other.owner, c.org, c.facility, { patient: r, settle: "none" })).rejects.toThrow("PERMISSION_DENIED");
    await expect(board(other.owner, c.org, c.facility)).rejects.toThrow("PERMISSION_DENIED");
  });
});

describe("arrival controls: Next, line numbers, Free, Unpaid, walk-in cards", () => {
  it("numbers the line per doctor and day, in arrival order", async () => {
    const c = await clinic("Rq-Line", "after_visit");
    const doctor2 = await addStaff(c.owner, c.org, ["doctor"], "Dora Ngo");
    const a1 = await c.book("Line-A");
    const a2 = await c.book("Line-B");
    const other = await c.book("Line-C");
    await asSuperuser("update appointments set membership_id = $2 where id = $1", [other.id, doctor2.membership]);
    const v1 = await arrive(c.reception.user, c.org, c.facility, { appointment: a1, settle: "none" });
    const v3 = await arrive(c.reception.user, c.org, c.facility, { appointment: other, settle: "none" });
    const v2 = await arrive(c.reception.user, c.org, c.facility, { appointment: a2, settle: "none" });
    const w = await arrive(c.reception.user, c.org, c.facility,
      { patient: await patient(c.reception.user, c.org, c.facility, "Line-D"), settle: "none" });
    expect([v1.line_number, v2.line_number, v3.line_number, w.line_number]).toEqual([1, 2, 1, 1]);
    const b = await board(c.reception.user, c.org, c.facility);
    expect(b.visits.filter((v) => v.assigned_name === "Daniel Owona").map((v) => v.family_name)).toEqual(["Line-A", "Line-B"]);
    const appt = await asSuperuser<{ status: string }>("select status from appointments where id = $1", [a1.id]);
    expect(appt.rows[0]!.status).toBe("checked_in");
  });

  it("Waive asks a named approver (reason required, audited); Unpaid makes a Finance debt at once", async () => {
    const c = await clinic("Rq-Free");
    // "Free" is gone: a waiver needs a reason and someone else who may approve discounts.
    await expect(arrive(c.reception.user, c.org, c.facility,
      { patient: await patient(c.reception.user, c.org, c.facility, "Free-0"), settle: "free" as "none" }))
      .rejects.toThrow("INVALID_REQUEST");
    const free = await arrive(c.reception.user, c.org, c.facility,
      { patient: await patient(c.reception.user, c.org, c.facility, "Free-A"), settle: "waive",
        waiveReason: "Indigent patient", approver: c.owner });
    expect(free).toMatchObject({ pay_choice: "waived" });
    const pending = await asSuperuser<{ status: string; reason: string }>(
      "select status, reason from visit_waivers where visit_id = $1", [free.id]);
    expect(pending.rows[0]).toEqual({ status: "pending", reason: "Indigent patient" });
    const audit = await asSuperuser<{ action: string }>(
      "select action from audit_events where entity_id = $1 order by id", [free.id]);
    expect(audit.rows.map((r) => r.action)).toEqual(expect.arrayContaining(["visit.waiver_request", "visit.arrived"]));

    const unpaid = await arrive(c.reception.user, c.org, c.facility,
      { patient: await patient(c.reception.user, c.org, c.facility, "Unpaid-B"), settle: "none" });
    expect(unpaid).toMatchObject({ pay_choice: "unpaid", flow: { pay_tag: "to_pay" } });
    const debt = await asSuperuser<{ status: string }>("select status from invoices where visit_id = $1", [unpaid.id]);
    expect(debt.rows[0]!.status).toBe("issued");
    // settle_visit no longer waives: that is request_visit_waiver, with a reason and an approver.
    await expect(settle(c.lab.user, c.org, unpaid.id, "free")).rejects.toThrow("PERMISSION_DENIED");
    await expect(settle(c.reception.user, c.org, unpaid.id, "free")).rejects.toThrow("INVALID_REQUEST");

    // Or settled later as an invoice.
    const later = await arrive(c.reception.user, c.org, c.facility,
      { patient: await patient(c.reception.user, c.org, c.facility, "Later-C"), settle: "none" });
    expect(await settle(c.reception.user, c.org, later.id, "bill", "insurer", "Assurance Test"))
      .toMatchObject({ pay_choice: "invoiced", flow: { pay_tag: "invoiced" } });
  });

  it("puts walk-ins on Booked until Next; one card per patient; removable before Next", async () => {
    const c = await clinic("Rq-Walk");
    const p = await patient(c.reception.user, c.org, c.facility, "Walk-A");
    await expect(addWalkIn(c.lab.user, c.org, c.facility, p)).rejects.toThrow("PERMISSION_DENIED");
    const card = await addWalkIn(c.reception.user, c.org, c.facility, p);
    expect(await addWalkIn(c.cashier.user, c.org, c.facility, p)).toBe(card);  // the same card, from any desk
    const b = await board(c.nurse.user, c.org, c.facility);
    expect(b.booked).toMatchObject([{ walk_in_id: card, appointment_id: null, family_name: "Walk-A", fee_minor: 5000 }]);
    // Removed before Next.
    await call(c.reception.user, "select public.remove_walk_in_card($1, $2, $3) as r", [c.org, card, key()]);
    expect((await board(c.reception.user, c.org, c.facility)).booked).toEqual([]);
    await expect(arrive(c.reception.user, c.org, c.facility, { walkIn: card, settle: "none" })).rejects.toThrow("INVALID_TRANSITION");

    // Next: the card becomes the visit and leaves Booked; another clinic sees nothing.
    const again = await addWalkIn(c.reception.user, c.org, c.facility, p);
    expect(again).not.toBe(card);
    const v = await arrive(c.reception.user, c.org, c.facility, { walkIn: again, settle: "none" });
    const linked = await asSuperuser<{ visit_id: string }>("select visit_id from walk_in_cards where id = $1", [again]);
    expect(linked.rows[0]!.visit_id).toBe(v.id);
    expect((await board(c.reception.user, c.org, c.facility)).booked).toEqual([]);
    await expect(addWalkIn(c.reception.user, c.org, c.facility, p)).rejects.toThrow("ALREADY_CHECKED_IN");
    const other = await createClinic("Rq-Walk-Other");
    await expect(addWalkIn(other.owner, c.org, c.facility, p)).rejects.toThrow("PERMISSION_DENIED");
    await expect(call(other.owner, "select public.remove_walk_in_card($1, $2, $3) as r", [c.org, again, key()]))
      .rejects.toThrow("PERMISSION_DENIED");
    // The table itself is closed to the browser.
    await expect(asUser(c.owner, "select * from walk_in_cards")).rejects.toThrow("permission denied");
  });
});

describe("Start, End visit and the after-visit tags", () => {
  it("starts without vital signs, ends with Lab, Pharmacy and a follow-up; each desk clears its own tag once complete", async () => {
    const c = await clinic("Rq-Flow", "after_visit");
    const p = await patient(c.reception.user, c.org, c.facility, "Golf");
    const v = await arrive(c.reception.user, c.org, c.facility, { patient: p, settle: "none" });
    // The lab desk does not send patients to the doctor (queue-board-buttons.md: desk, nurse or doctor).
    await expect(start(c.lab.user, c.org, v.id)).rejects.toThrow("PERMISSION_DENIED");
    const started = await start(c.doctor.user, c.org, v.id);
    expect(started.status).toBe("in_care");
    expect((await board(c.doctor.user, c.org, c.facility)).visits[0]).toMatchObject({ column: "with_doctor" });

    await expect(end(c.reception.user, c.org, v.id, { lab: true })).rejects.toThrow("PERMISSION_DENIED");
    const followUp = (await asSuperuser<{ d: string }>("select (current_date + 14)::text as d")).rows[0]!.d;
    const ended = await end(c.doctor.user, c.org, v.id, { lab: true, pharmacy: true, followUp });
    expect(ended).toMatchObject({ after_lab: true, after_pharmacy: true, left_queue_at: null,
      follow_up: { membership_id: c.doctor.membership } });
    const f = await asSuperuser<{ due_on: string; note: string }>("select due_on::text, note from follow_ups where visit_id = $1", [v.id]);
    expect(f.rows[0]).toEqual({ due_on: followUp, note: "Contrôle" });
    expect((await board(c.lab.user, c.org, c.facility)).visits[0]).toMatchObject({ column: "after", after_lab: true,
      after_pharmacy: true });

    // Each desk clears its own tag only.
    await expect(clearTag(c.reception.user, c.org, v.id, "lab")).rejects.toThrow("PERMISSION_DENIED");
    await expect(clearTag(c.pharmacist.user, c.org, v.id, "lab")).rejects.toThrow("PERMISSION_DENIED");
    // finish-visit.md: a tag is cleared only once its work is complete (no tests asked, no prescription here); the
    // whole flow with real tests and medicine is in finish-visit.test.ts.
    await expect(clearTag(c.lab.user, c.org, v.id, "lab")).rejects.toThrow("NOT_COMPLETE");
    await expect(clearTag(c.pharmacist.user, c.org, v.id, "pharmacy")).rejects.toThrow("NOT_COMPLETE");
    // 03.08c: billed to the insurer (settled) and nothing actually ordered: Done by itself.
    await settle(c.reception.user, c.org, v.id, "bill", "insurer", "Assurance Test");
    expect((await board(c.reception.user, c.org, c.facility)).visits).toEqual([]);
    const events = await asSuperuser<{ event: string }>("select event from queue_events where visit_id = $1 and event <> 'moved' order by id", [v.id]);
    expect(events.rows.map((e) => e.event)).toEqual(["checked_in", "called", "closed", "closed"]);
  });

  it("leaves the board at once with no tag when paid; an unpaid visit is seen, then stays until settled", async () => {
    const c = await clinic("Rq-NoTag");
    const p = await patient(c.reception.user, c.org, c.facility, "Hotel");
    await c.openRegister();
    const v = await arrive(c.cashier.user, c.org, c.facility, { patient: p, settle: "pay" });
    await start(c.doctor.user, c.org, v.id);
    expect((await end(c.doctor.user, c.org, v.id)).left_queue_at).not.toBeNull();
    expect((await board(c.reception.user, c.org, c.facility)).visits).toEqual([]);

    // Unpaid never holds the doctor; once ended, the card stays on "After consultation" (stop: cashier) until the
    // payment is settled, then it goes to Done by itself (03.08c).
    const q = await patient(c.reception.user, c.org, c.facility, "India");
    const w = await arrive(c.reception.user, c.org, c.facility, { patient: q, settle: "none" });
    expect(w).toMatchObject({ pay_choice: "unpaid", flow: { pay_tag: "to_pay" } });
    await start(c.doctor.user, c.org, w.id);
    expect((await end(c.doctor.user, c.org, w.id)).left_queue_at).toBeNull();
    expect((await board(c.reception.user, c.org, c.facility)).visits).toMatchObject([{ visit_id: w.id, column: "after",
      pay_tag: "to_pay", next_stop: "cashier", settled: false }]);
    await expect(call(c.reception.user, "select public.complete_after_visit($1, $2, $3, $4) as r",
      [c.org, w.id, await version(w.id), key()])).rejects.toThrow("NOT_SETTLED");
    await call(c.cashier.user, "select public.take_visit_payment($1, $2, 'cash', null, null, $3) as r", [c.org, w.id, key()]);
    expect((await board(c.reception.user, c.org, c.facility)).visits).toEqual([]);
  });
});

describe("the end-of-day job", () => {
  it("at closing time: booked appointments did not come; visits stay open", async () => {
    const c = await clinic("Rq-Day", "after_visit");
    // Open from midnight to a few minutes ago today, so the site's day is over (skipped in the first minutes of a day).
    const { rows } = await asSuperuser<{ day: number; end: string | null }>(
      `select extract(isodow from l.t)::int as day,
              case when l.t::time >= '00:15' then to_char(date_trunc('hour', l.t) + floor(extract(minute from l.t) / 5) * interval '5 minutes' - interval '5 minutes', 'HH24:MI') end as end
       from (select now() at time zone f.timezone as t from facilities f where f.id = $1) l`, [c.facility]);
    if (!rows[0]!.end) return;
    const a = await c.book("Juliet");
    const waiting = await arrive(c.reception.user, c.org, c.facility, { patient: await patient(c.reception.user, c.org, c.facility, "Kilo"), settle: "none" });
    const urgent = await arrive(c.reception.user, c.org, c.facility,
      { patient: await patient(c.reception.user, c.org, c.facility, "Lima"), urgent: true, settle: "none" });
    const seen = await arrive(c.reception.user, c.org, c.facility, { patient: await patient(c.reception.user, c.org, c.facility, "Mike"), settle: "none" });
    const tagged = await arrive(c.reception.user, c.org, c.facility, { patient: await patient(c.reception.user, c.org, c.facility, "Nova"), settle: "none" });
    // One patient per doctor: Nova is seen and sent to the lab before Mike goes in.
    await start(c.doctor.user, c.org, tagged.id);
    await end(c.doctor.user, c.org, tagged.id, { lab: true });
    await start(c.doctor.user, c.org, seen.id);

    // Still open: nothing happens.
    await asServiceRole("select public.close_stale_visits()");
    expect((await board(c.reception.user, c.org, c.facility)).booked).toHaveLength(1);

    await asSuperuser("update facilities set opening_hours = $2 where id = $1",
      [c.facility, JSON.stringify([{ day: rows[0]!.day, start: "00:00", end: rows[0]!.end }])]);
    await asServiceRole("select public.close_stale_visits()");
    const appt = await asSuperuser<{ status: string }>("select status from appointments where id = $1", [a.id]);
    expect(appt.rows[0]!.status).toBe("no_show");
    const visits = await asSuperuser<{ id: string; status: string; outcome: string | null; left: boolean }>(
      "select id, status, outcome, left_queue_at is not null as left from visits where organization_id = $1", [c.org]);
    const byId = Object.fromEntries(visits.rows.map((v) => [v.id, v]));
    // Queue moves (03.08b): visits are never closed by the job, only flagged "to close" on the board.
    expect(byId[waiting.id]).toMatchObject({ status: "checked_in", outcome: null, left: false });
    expect(byId[urgent.id]).toMatchObject({ status: "checked_in", left: false });
    expect(byId[seen.id]).toMatchObject({ status: "in_care", left: false });
    expect(byId[tagged.id]).toMatchObject({ status: "clinically_closed", outcome: "home", left: false });
    const events = await asSuperuser("select 1 from appointment_events where appointment_id = $1 and event = 'no_show'", [a.id]);
    expect(events.rowCount).toBe(1);

    // Idempotent.
    const again = await asServiceRole<{ r: { closed: number; no_show: number } }>("select public.close_stale_visits() as r");
    expect(again.rows[0]!.r).toMatchObject({ closed: 0, no_show: 0 });
  });

  it("marks earlier days' booked appointments as did not come, whatever the hours", async () => {
    const c = await clinic("Rq-Past");
    const past = await c.book("Oscar", -2);
    await asServiceRole("select public.close_stale_visits()");
    const appt = await asSuperuser<{ status: string }>("select status from appointments where id = $1", [past.id]);
    expect(appt.rows[0]!.status).toBe("no_show");
  });
});
