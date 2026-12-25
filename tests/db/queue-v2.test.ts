import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asServiceRole, asSuperuser, asUser, createClinic, key, pool, makeLabTestFree } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Queue v2 (docs/feature-specs/queue-v2.md): one visit status for Today and the queue, "after the doctor", leaving the
// queue, the nightly close, and the payment timing rule. Synthetic people only.
interface QueueRow { visit_id: string; family_name: string; journey: string; earlier: boolean; lab_order_id: string | null;
  rx_note_id: string | null; pay_tag: string | null; due_minor: string; payment_required: boolean; row_version: number }
interface BoardRow { kind: string; visit_id: string | null; family_name: string; journey: string; to_pay: boolean }
interface Invoice { id: string; row_version: number; status?: string; total_minor?: number; paid_minor?: number }

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const queue = (user: string, org: string, facility: string) =>
  asUser<QueueRow>(user, "select * from public.list_queue($1, $2)", [org, facility]).then((r) => r.rows);
const board = (user: string, org: string, facility: string) =>
  call<{ list: BoardRow[] }>(user, "select public.today_board($1, $2) as r", [org, facility]);
const patient = (user: string, org: string, facility: string, family: string) =>
  call<{ patient_id: string }>(user,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $4) as r",
    [org, facility, family, key()]).then((r) => r.patient_id);
const checkIn = (user: string, org: string, facility: string, p: string, o: { kind?: string; waiting?: string; urgent?: boolean } = {}) =>
  call<{ id: string }>(user, "select public.check_in_patient($1, $2, $3, $4, $5, $6, null, null, $7) as r",
    [org, facility, p, o.kind ?? "consultation", o.urgent ? "urgent" : "normal", o.waiting ?? "doctor", key()]).then((v) => v.id);
const version = (visit: string) =>
  asSuperuser<{ row_version: number }>("select row_version from visits where id = $1", [visit]).then((r) => r.rows[0]!.row_version);
const move = async (user: string, org: string, visit: string, action: string) =>
  asUser(user, "select public.move_visit($1, $2, $3, $4, null, $5)", [org, visit, await version(visit), action, key()]);
const closeVisit = async (user: string, org: string, visit: string) =>
  asUser(user, "select public.close_visit($1, $2, $3, 'home', null, null, null, $4)", [org, visit, await version(visit), key()]);
const leave = async (user: string, org: string, visit: string, reason = "left") =>
  call<{ left_queue_at: string }>(user, "select public.leave_queue($1, $2, $3, $4, $5) as r",
    [org, visit, await version(visit), reason, key()]);
const visitRow = (visit: string) =>
  asSuperuser<{ status: string; outcome: string | null; left_queue_at: string | null; closed_by: string | null;
    cancel_reason: string | null; left_reason: string | null }>(
    "select status, outcome, left_queue_at, closed_by, cancel_reason, left_reason from visits where id = $1", [visit]).then((r) => r.rows[0]!);

async function clinic(label: string, timing: "before_doctor" | "after_visit" = "after_visit") {
  const c = await createClinic(label);
  await asSuperuser("update public.organizations set payment_timing = $2 where id = $1", [c.org, timing]);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carine Caisse");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Daniel Owona");
  // One patient per doctor in the room (queue fixes): patients seen at the same time need several doctors.
  const doctor2 = await addStaff(c.owner, c.org, ["doctor"], "Dora Ngo");
  const doctor3 = await addStaff(c.owner, c.org, ["doctor"], "Denis Ewane");
  const doctor4 = await addStaff(c.owner, c.org, ["doctor"], "Diane Kum");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nadia Nurse");
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  const service = await call<{ id: string }>(c.owner,
    "select public.create_service($1, 'Consultation', null, 'consultation', 5000, $2) as r", [c.org, key()]);
  return { ...c, reception, cashier, doctor, doctor2, doctor3, doctor4, nurse, lab, service: service.id };
}
type Clinic = Awaited<ReturnType<typeof clinic>>;

/** An issued consultation bill for a visit; paid when asked. */
async function bill(c: Clinic, visit: string, pay: boolean): Promise<Invoice> {
  let inv = await call<Invoice>(c.cashier.user, "select public.start_invoice($1, $2, $3) as r", [c.org, visit, key()]);
  inv = await call<Invoice>(c.cashier.user, "select public.add_invoice_item($1, $2, $3, $4, 1, $5) as r",
    [c.org, inv.id, inv.row_version, c.service, key()]);
  inv = await call<Invoice>(c.cashier.user, "select public.issue_invoice($1, $2, $3, $4) as r", [c.org, inv.id, inv.row_version, key()]);
  if (pay) {
    await call(c.cashier.user, "select public.record_payment($1, $2, $3, $4, $5) as r",
      [c.org, inv.id, inv.row_version, JSON.stringify([{ method: "cash", amount_minor: 5000 }]), key()]);
  }
  return inv;
}

describe("one visit status for Today and the queue", () => {
  it("each visit has the same status on both screens; payment is never a status", async () => {
    const c = await clinic("Queue-Status");
    const reg = (name: string) => patient(c.reception.user, c.org, c.facility, name);
    const nurseWait = await checkIn(c.reception.user, c.org, c.facility, await reg("Alpha"), { waiting: "triage" });
    const doctorWait = await checkIn(c.reception.user, c.org, c.facility, await reg("Bravo"));
    await bill(c, doctorWait, false);  // unpaid, still "waiting for the doctor"
    const seen = await checkIn(c.reception.user, c.org, c.facility, await reg("Charlie"));
    await move(c.doctor.user, c.org, seen, "call");
    const after = await checkIn(c.reception.user, c.org, c.facility, await reg("Delta"));
    await move(c.doctor2.user, c.org, after, "call");
    await bill(c, after, false);  // ended by the doctor, the bill still to pay: after the doctor
    await closeVisit(c.doctor2.user, c.org, after);
    const done = await checkIn(c.reception.user, c.org, c.facility, await reg("Echo"));
    await move(c.doctor2.user, c.org, done, "call");
    await bill(c, done, true);  // 03.08c: ended and paid, nothing ordered: Done by itself
    await closeVisit(c.doctor2.user, c.org, done);
    const test = await call<{ id: string }>(c.lab.user, "select public.create_lab_test($1, $2, $3) as r",
      [c.org, JSON.stringify({ name: "Test A", section: "other", sample_type: "urine", parameters: [{ key: "x", name: "X", kind: "text" }] }),
        key()]);
    await makeLabTestFree(test.id);
    // A walk-in opened at the lab waits for the lab (lab redesign).
    const labOnly = await checkIn(c.reception.user, c.org, c.facility, await reg("Foxtrot"), { kind: "lab_only", waiting: "triage" });
    await asSuperuser("update visits set waiting_for = 'lab' where id = $1", [labOnly]);
    const order = await call<{ id: string }>(c.lab.user,
      "select public.create_lab_order($1, $2, 'walk_in', null, null, false, $3, $4) as r", [c.org, labOnly, [test.id], key()]);

    const q = await queue(c.reception.user, c.org, c.facility);
    const b = await board(c.reception.user, c.org, c.facility);
    const fromQueue = Object.fromEntries(q.map((r) => [r.family_name, r.journey]));
    const fromToday = Object.fromEntries(b.list.filter((r) => r.kind === "visit" && r.journey !== "done")
      .map((r) => [r.family_name, r.journey]));
    expect(fromQueue).toEqual({ Alpha: "waiting_nurse", Bravo: "waiting_doctor", Charlie: "being_seen", Delta: "after_doctor",
      Foxtrot: "after_doctor" });
    expect(fromToday).toEqual(fromQueue);
    expect(Object.values(fromToday)).not.toContain("pay");
    // Payment comes as a badge: Bravo is unpaid but waits for the doctor.
    expect(q.find((r) => r.family_name === "Bravo")).toMatchObject({ pay_tag: "to_pay", due_minor: "5000" });
    expect(q.find((r) => r.family_name === "Delta")).toMatchObject({ pay_tag: "to_pay", lab_order_id: null });
    expect(q.find((r) => r.family_name === "Foxtrot")).toMatchObject({ lab_order_id: order.id });
    expect(q.every((r) => r.earlier === false)).toBe(true);
    expect(q.find((r) => r.visit_id === nurseWait)!.journey).toBe("waiting_nurse");
  });

  it("an after-the-doctor patient leaves the queue once paid, or when reception says so; reopening brings them back", async () => {
    const c = await clinic("Queue-Leave");
    const delta = await checkIn(c.reception.user, c.org, c.facility, await patient(c.reception.user, c.org, c.facility, "Delta"));
    await move(c.doctor.user, c.org, delta, "call");
    const inv = await bill(c, delta, false);
    await closeVisit(c.doctor.user, c.org, delta);
    expect((await queue(c.reception.user, c.org, c.facility)).map((r) => r.journey)).toEqual(["after_doctor"]);

    // Not for a lab technician, not for another clinic, not with a bad reason, not on an open visit.
    await expect(leave(c.lab.user, c.org, delta)).rejects.toThrow(/PERMISSION_DENIED/);
    const other = await createClinic("Queue-Leave-Other");
    await expect(asUser(other.owner, "select public.leave_queue($1, $2, $3, 'left', $4)", [c.org, delta, await version(delta), key()]))
      .rejects.toThrow(/PERMISSION_DENIED|NOT_FOUND/);
    await expect(leave(c.reception.user, c.org, delta, "bored")).rejects.toThrow(/INVALID_REQUEST/);
    const open = await checkIn(c.reception.user, c.org, c.facility, await patient(c.reception.user, c.org, c.facility, "Golf"));
    await expect(leave(c.reception.user, c.org, open)).rejects.toThrow(/INVALID_TRANSITION/);

    // "Close visit, bill unpaid": off the queue, the bill untouched and still due in Finance.
    const left = await leave(c.reception.user, c.org, delta, "unpaid");
    expect(left.left_queue_at).toBeTruthy();
    expect((await queue(c.reception.user, c.org, c.facility)).map((r) => r.family_name)).toEqual(["Golf"]);
    const after = await asSuperuser<{ status: string; paid_minor: number; total_minor: number }>(
      "select status, paid_minor::int as paid_minor, total_minor::int as total_minor from invoices where id = $1", [inv.id]);
    expect(after.rows[0]).toMatchObject({ status: "issued", paid_minor: 0, total_minor: 5000 });
    expect((await board(c.reception.user, c.org, c.facility)).list.find((r) => r.family_name === "Delta")!.journey).toBe("done");
    const audit = await asSuperuser("select 1 from audit_events where organization_id = $1 and action = 'visit.left_queue'", [c.org]);
    expect(audit.rowCount).toBe(1);
    await expect(leave(c.reception.user, c.org, delta)).rejects.toThrow(/INVALID_TRANSITION/);

    // The doctor reopens the visit the same day: back in care, back in the queue.
    await asUser(c.doctor.user, "select public.reopen_visit($1, $2, $3, $4)", [c.org, delta, await version(delta), key()]);
    expect((await visitRow(delta)).left_queue_at).toBeNull();
    expect((await queue(c.reception.user, c.org, c.facility)).find((r) => r.family_name === "Delta")!.journey).toBe("being_seen");

    // 03.08c: stays after the doctor while the bill is due, and leaves by itself once paid (nothing ordered).
    const hotel = await checkIn(c.reception.user, c.org, c.facility, await patient(c.reception.user, c.org, c.facility, "Hotel"));
    await move(c.doctor2.user, c.org, hotel, "call");
    const hb = await bill(c, hotel, false);
    await closeVisit(c.doctor2.user, c.org, hotel);
    expect((await queue(c.reception.user, c.org, c.facility)).some((r) => r.family_name === "Hotel")).toBe(true);
    await call(c.cashier.user, "select public.record_payment($1, $2, $3, $4, $5) as r",
      [c.org, hb.id, hb.row_version, JSON.stringify([{ method: "cash", amount_minor: 5000 }]), key()]);
    expect((await queue(c.reception.user, c.org, c.facility)).some((r) => r.family_name === "Hotel")).toBe(false);
  });
});

describe("after the doctor: medicine to give out", () => {
  it("a signed prescription not given out keeps the patient in the queue with the prescription to dispense", async () => {
    const c = await clinic("Queue-Rx");
    const v = await checkIn(c.reception.user, c.org, c.facility, await patient(c.reception.user, c.org, c.facility, "India"));
    await move(c.doctor.user, c.org, v, "call");
    const started = await call<{ id: string; row_version: number }>(c.doctor.user,
      "select public.start_note($1, $2, 'consultation', $3) as r", [c.org, v, key()]);
    await call(c.doctor.user, "select public.sign_note($1, $2, $3, $4, $5) as r", [c.org, started.id, started.row_version,
      JSON.stringify({ complaint: "Fièvre", diagnoses: [{ code: null, label: "Fièvre isolée", certainty: "confirmed" }],
        prescriptions: [{ medicine: "Paracétamol 500 mg", dose: "1 comprimé", frequency: "3 fois par jour", duration_days: 3,
          quantity: "9" }] }), key()]);
    await closeVisit(c.doctor.user, c.org, v);
    const row = (await queue(c.reception.user, c.org, c.facility))[0]!;
    expect(row).toMatchObject({ journey: "after_doctor", rx_note_id: started.id, pay_tag: null });
    expect((await board(c.reception.user, c.org, c.facility)).list[0]!.journey).toBe("after_doctor");
  });
});

describe("visits from earlier days", () => {
  it("show apart; the nightly job closes them (UAT-17, UAT-19) except a visit still with the doctor; bills stay due", async () => {
    const c = await clinic("Queue-Nightly");
    const reg = (name: string) => patient(c.reception.user, c.org, c.facility, name);
    const yesterdayWaiting = await checkIn(c.reception.user, c.org, c.facility, await reg("Kilo"));
    const inv = await bill(c, yesterdayWaiting, false);
    const yesterdayInCare = await checkIn(c.reception.user, c.org, c.facility, await reg("Lima"));
    await move(c.doctor.user, c.org, yesterdayInCare, "call");
    const yesterdayAfter = await checkIn(c.reception.user, c.org, c.facility, await reg("Mike"));
    await move(c.doctor2.user, c.org, yesterdayAfter, "call");
    await bill(c, yesterdayAfter, false);
    await closeVisit(c.doctor2.user, c.org, yesterdayAfter);
    for (const v of [yesterdayWaiting, yesterdayInCare, yesterdayAfter]) {
      await asSuperuser("update visits set ticket_date = ticket_date - 1, checked_in_at = checked_in_at - interval '1 day' where id = $1", [v]);
    }
    const today = await checkIn(c.reception.user, c.org, c.facility, await reg("November"));

    const before = await queue(c.reception.user, c.org, c.facility);
    expect(before.filter((r) => r.earlier).map((r) => r.family_name).sort()).toEqual(["Kilo", "Lima", "Mike"]);
    expect(before.filter((r) => !r.earlier).map((r) => r.family_name)).toEqual(["November"]);
    // Today's board never lists them.
    expect((await board(c.reception.user, c.org, c.facility)).list.filter((r) => r.kind === "visit").map((r) => r.family_name))
      .toEqual(["November"]);

    // Only the service key runs the job.
    await expect(asUser(c.owner, "select public.close_stale_visits()")).rejects.toThrow(/permission denied/);
    // UAT-17 / UAT-19 (22 December 2026): still waiting → left without being seen; after the doctor → closed, bill
    // due; still with the doctor → left for the doctor to close.
    const run = await asServiceRole<{ r: { closed: number; left_queue: number; to_close: number } }>(
      "select public.close_stale_visits() as r");
    // The job runs over every clinic in the database, so its counts are at least this clinic's.
    expect(run.rows[0]!.r.closed).toBeGreaterThanOrEqual(1);
    expect(run.rows[0]!.r.left_queue).toBeGreaterThanOrEqual(1);
    expect(run.rows[0]!.r.to_close).toBeGreaterThanOrEqual(1);

    expect(await visitRow(yesterdayWaiting)).toMatchObject({ status: "cancelled", cancel_reason: "left_without_being_seen",
      left_reason: "left_before_seen" });
    expect(await visitRow(yesterdayInCare)).toMatchObject({ status: "in_care", outcome: null, left_queue_at: null });
    expect(await visitRow(yesterdayAfter)).toMatchObject({ status: "clinically_closed", outcome: "home", left_reason: "finished" });
    expect((await visitRow(today)).status).toBe("checked_in");
    expect((await queue(c.reception.user, c.org, c.facility)).filter((r) => r.earlier).map((r) => r.family_name))
      .toEqual(["Lima"]);
    // The bills are still due in Finance: the waiting patient's as it was, the seen patient's issued.
    const i = await asSuperuser<{ status: string; paid_minor: number }>("select status, paid_minor::int as paid_minor from invoices where id = $1", [inv.id]);
    expect(i.rows[0]).toEqual({ status: "issued", paid_minor: 0 });
    const after = await asSuperuser<{ status: string }>("select status from invoices where visit_id = $1 and total_minor > 0", [yesterdayAfter]);
    expect(after.rows.map((r) => r.status)).not.toContain("draft");
    const audit = await asSuperuser("select 1 from audit_events where organization_id = $1 and action = 'visit.close_earlier' and summary->>'by' = 'end_of_day'",
      [c.org]);
    expect(audit.rowCount).toBe(2);
    // A second run changes nothing here.
    await asServiceRole("select public.close_stale_visits()");
    const audit2 = await asSuperuser("select 1 from audit_events where organization_id = $1 and action = 'visit.close_earlier'", [c.org]);
    expect(audit2.rowCount).toBe(2);
  });

  it("uses the site's time zone: a visit from today in Douala is not touched", async () => {
    const c = await clinic("Queue-Nightly-Tz");
    // Checked in today at the site: left alone.
    const v = await checkIn(c.reception.user, c.org, c.facility, await patient(c.reception.user, c.org, c.facility, "Oscar"));
    await asServiceRole("select public.close_stale_visits()");
    expect((await visitRow(v)).status).toBe("checked_in");
    // Moved to the previous site day, it is closed: left without being seen (UAT-17).
    await asSuperuser("update visits set ticket_date = (now() at time zone 'Africa/Douala')::date - 1 where id = $1", [v]);
    await asServiceRole("select public.close_stale_visits()");
    expect((await visitRow(v)).status).toBe("cancelled");
  });
});

describe("payment before the doctor (D12)", () => {
  // Queue flow: only money due holds a patient; a bill with nothing on it yet ("Set consultation fee") does not.
  it("with 'before the doctor' every patient with money due waits, urgent ones excepted; with 'after the visit' nobody waits", async () => {
    const c = await clinic("Queue-Pay", "before_doctor");
    const reg = (name: string) => patient(c.reception.user, c.org, c.facility, name);
    const billed = await checkIn(c.reception.user, c.org, c.facility, await reg("Papa"));
    await bill(c, billed, false);
    const notBilled = await checkIn(c.reception.user, c.org, c.facility, await reg("Quebec"));
    const urgent = await checkIn(c.reception.user, c.org, c.facility, await reg("Romeo"), { urgent: true });
    const paid = await checkIn(c.reception.user, c.org, c.facility, await reg("Sierra"));
    await bill(c, paid, true);

    const q = Object.fromEntries((await queue(c.reception.user, c.org, c.facility)).map((r) => [r.family_name, r.payment_required]));
    expect(q).toEqual({ Romeo: false, Papa: true, Quebec: false, Sierra: false });
    await expect(move(c.doctor.user, c.org, billed, "call")).rejects.toThrow(/PAYMENT_REQUIRED/);
    await move(c.doctor.user, c.org, notBilled, "call");
    await move(c.doctor2.user, c.org, urgent, "call");
    await move(c.doctor3.user, c.org, paid, "call");

    await asSuperuser("update public.organizations set payment_timing = 'after_visit' where id = $1", [c.org]);
    expect((await queue(c.reception.user, c.org, c.facility)).every((r) => !r.payment_required)).toBe(true);
    // A doctor who already has a patient in the room cannot take another (queue fixes).
    await expect(move(c.doctor.user, c.org, billed, "call")).rejects.toThrow(/DOCTOR_BUSY/);
    await move(c.doctor4.user, c.org, billed, "call");
  });
});
