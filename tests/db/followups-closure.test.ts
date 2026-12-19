import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Group 5: follow-ups (03.11), visit closure (03.12), visit history (02.11). Synthetic people only.
interface Visit { id: string; status: string; row_version: number; outcome: string | null; with_membership_id: string | null }
interface FollowUp { id: string; status: string; row_version: number; due_on: string; appointment_id: string | null;
  membership_id: string | null; close_reason: string | null }

const register = (user: string, org: string, facility: string, family: string) =>
  asUser<{ r: { patient_id: string } }>(user,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $4) as r",
    [org, facility, family, key()]).then((r) => r.rows[0]!.r.patient_id);
const checkIn = (user: string, org: string, facility: string, patient: string, type = "consultation", waitingFor = "doctor") =>
  asUser<{ r: Visit }>(user, "select public.check_in_patient($1, $2, $3, $4, 'normal', $5, null, null, $6) as r",
    [org, facility, patient, type, waitingFor, key()]).then((r) => r.rows[0]!.r);
const call = (user: string, org: string, v: Visit) =>
  asUser<{ r: Visit }>(user, "select public.move_visit($1, $2, $3, 'call', null, $4) as r", [org, v.id, v.row_version, key()])
    .then((r) => r.rows[0]!.r);
const close = (user: string, org: string, v: Visit, outcome: string | null = "home",
  f: { on?: string | null; member?: string | null; note?: string | null } = {}, idem = key()) =>
  asUser<{ r: Visit & { follow_up: FollowUp | null } }>(user, "select public.close_visit($1, $2, $3, $4, $5, $6, $7, $8) as r",
    [org, v.id, v.row_version, outcome, f.on ?? null, f.member ?? null, f.note ?? null, idem]).then((r) => r.rows[0]!.r);
/** The visit as stored now: a closed visit that is settled leaves the queue on its own (03.08c), which bumps its version. */
const reload = <T extends Visit>(v: T) => asSuperuser<{ row_version: number }>("select row_version from visits where id = $1", [v.id])
  .then((r) => ({ ...v, row_version: r.rows[0]!.row_version }));
const reopen = (user: string, org: string, v: Visit) =>
  asUser<{ r: Visit }>(user, "select public.reopen_visit($1, $2, $3, $4) as r", [org, v.id, v.row_version, key()])
    .then((r) => r.rows[0]!.r);
const followUps = (user: string, org: string, facility: string) =>
  asUser<{ r: (FollowUp & { family_name: string; asked_by: string })[] }>(user, "select public.list_follow_ups($1, $2) as r",
    [org, facility]).then((r) => r.rows[0]!.r);
const bookFollowUp = (user: string, org: string, f: FollowUp, member: string, startsAt: string) =>
  asUser<{ r: FollowUp & { appointment: { id: string; row_version: number; appointment_type: string } } }>(user,
    "select public.book_follow_up($1, $2, $3, $4, $5, $6) as r", [org, f.id, f.row_version, member, startsAt, key()])
    .then((r) => r.rows[0]!.r);
const closeFollowUp = (user: string, org: string, f: FollowUp, reason: string | null) =>
  asUser<{ r: FollowUp }>(user, "select public.close_follow_up($1, $2, $3, $4, $5) as r", [org, f.id, f.row_version, reason, key()])
    .then((r) => r.rows[0]!.r);
const history = (user: string, org: string, patient: string) =>
  asUser<{ r: (Visit & { can_reopen: boolean; follow_ups: FollowUp[]; closed_by_name: string | null })[] }>(user,
    "select public.list_patient_visits($1, $2) as r", [org, patient]).then((r) => r.rows[0]!.r);

/** A local date at the site, n days from today, as YYYY-MM-DD. */
const day = (n: number) => asSuperuser<{ d: string }>(
  "select to_char((now() at time zone 'Africa/Douala')::date + $1::int, 'YYYY-MM-DD') as d", [n]).then((r) => r.rows[0]!.d);
const at = (date: string, time: string) => new Date(`${date}T${time}:00+01:00`).toISOString();

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nadia Nurse");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Dr Daniel");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carl Cashier");
  const a = await register(reception.user, c.org, c.facility, "Alpha");
  const b = await register(reception.user, c.org, c.facility, "Bravo");
  await asUser(reception.user, "select public.set_clinician_schedule($1, $2, $3, null, 20, $4, $5)",
    [c.org, c.facility, doctor.membership, JSON.stringify([1, 2, 3, 4, 5, 6, 7].map((d) => ({ day: d, start: "08:00", end: "12:00" }))), key()]);
  return { ...c, reception, nurse, doctor, cashier, a, b };
}
/** A patient in care with the doctor. */
async function withDoctor(c: Awaited<ReturnType<typeof clinic>>, patient: string) {
  return call(c.doctor.user, c.org, await checkIn(c.reception.user, c.org, c.facility, patient));
}

describe("ending a visit (03.12)", () => {
  it("needs an outcome and the right person; nurses end nurse-only visits", async () => {
    const c = await clinic("Close-Rules");
    const v = await withDoctor(c, c.a);
    await expect(asUser(c.doctor.user, "select public.move_visit($1, $2, $3, 'close', null, $4)", [c.org, v.id, v.row_version, key()]))
      .rejects.toThrow("OUTCOME_REQUIRED");
    await expect(close(c.doctor.user, c.org, v, null)).rejects.toThrow("INVALID_OUTCOME");
    await expect(close(c.doctor.user, c.org, v, "cured")).rejects.toThrow("INVALID_OUTCOME");
    await expect(close(c.nurse.user, c.org, v)).rejects.toThrow("PERMISSION_DENIED");
    await expect(close(c.reception.user, c.org, v)).rejects.toThrow("PERMISSION_DENIED");
    await expect(close(c.doctor.user, c.org, { ...v, row_version: 1 })).rejects.toThrow("CONFLICT");
    const idem = key();
    const done = await close(c.doctor.user, c.org, v, "referred", {}, idem);
    expect(done).toMatchObject({ status: "clinically_closed", outcome: "referred", with_membership_id: null, follow_up: null });
    expect((await close(c.doctor.user, c.org, v, "referred", {}, idem)).row_version).toBe(done.row_version);
    const events = await asSuperuser<{ event: string; details: { outcome: string } }>(
      "select event, details from queue_events where visit_id = $1 and event <> 'moved' and details->>'auto' is null order by id desc limit 1", [v.id]);
    expect(events.rows[0]).toMatchObject({ event: "closed", details: { outcome: "referred" } });

    // A consultation at the nurse step cannot be ended there; a procedure can, by the nurse.
    const consult = await call(c.nurse.user, c.org, await checkIn(c.reception.user, c.org, c.facility, c.b, "consultation", "triage"));
    await expect(close(c.nurse.user, c.org, consult)).rejects.toThrow("INVALID_TRANSITION");
    await asUser(c.nurse.user, "select public.move_visit($1, $2, $3, 'send_to_doctor', null, $4)", [c.org, consult.id, consult.row_version, key()]);
    const two = await register(c.reception.user, c.org, c.facility, "Charlie");
    const proc = await call(c.nurse.user, c.org, await checkIn(c.reception.user, c.org, c.facility, two, "procedure", "triage"));
    expect((await close(c.nurse.user, c.org, proc, "home")).status).toBe("clinically_closed");
    // A visit still waiting cannot be ended.
    const three = await register(c.reception.user, c.org, c.facility, "Echo");
    const waiting = await checkIn(c.reception.user, c.org, c.facility, three);
    await expect(close(c.doctor.user, c.org, waiting)).rejects.toThrow("INVALID_TRANSITION");
  });

  it("can ask for a follow-up, with its checks", async () => {
    const c = await clinic("Close-FollowUp");
    const v = await withDoctor(c, c.a);
    await expect(close(c.doctor.user, c.org, v, "home", { on: await day(0) })).rejects.toThrow("INVALID_FOLLOW_UP_DATE");
    await expect(close(c.doctor.user, c.org, v, "home", { on: await day(400) })).rejects.toThrow("INVALID_FOLLOW_UP_DATE");
    await expect(close(c.doctor.user, c.org, v, "home", { on: await day(7), member: c.cashier.membership })).rejects.toThrow("UNKNOWN_CLINICIAN");
    await expect(close(c.doctor.user, c.org, v, "home", { on: await day(7), note: "x".repeat(201) })).rejects.toThrow("NOTE_TOO_LONG");
    const done = await close(c.doctor.user, c.org, v, "home", { on: await day(7), member: c.doctor.membership, note: "Rappeler le matin" });
    expect(done.follow_up).toMatchObject({ status: "to_book", due_on: await day(7), membership_id: c.doctor.membership });
    const list = await followUps(c.reception.user, c.org, c.facility);
    expect(list).toEqual([expect.objectContaining({ id: done.follow_up!.id, family_name: "Alpha", asked_by: "Daniel" })]);
    const audit = await asSuperuser<{ summary: Record<string, unknown> }>(
      "select summary from audit_events where entity_id = $1 and action = 'visit.closed'", [v.id]);
    expect(audit.rows[0]!.summary).toMatchObject({ outcome: "home", follow_up_on: await day(7) });
    expect(JSON.stringify(audit.rows)).not.toContain("Rappeler");
  });

  it("closes a visit left open from an earlier day, never today's", async () => {
    const c = await clinic("Close-LeftOpen");
    const v = await withDoctor(c, c.a);
    await expect(close(c.reception.user, c.org, v, "left_open")).rejects.toThrow("NOT_LEFT_OPEN");
    await asSuperuser("update visits set ticket_date = ticket_date - 1 where id = $1", [v.id]);
    await expect(close(c.cashier.user, c.org, v, "left_open")).rejects.toThrow("PERMISSION_DENIED");
    await expect(close(c.reception.user, c.org, v, "left_open", { on: await day(7) })).rejects.toThrow("INVALID_REQUEST");
    const done = await close(c.reception.user, c.org, v, "left_open");
    expect(done).toMatchObject({ status: "clinically_closed", outcome: "left_open" });
    // The owner can close one too, and nobody reopens it.
    const w = await checkIn(c.reception.user, c.org, c.facility, c.b);
    await asSuperuser("update visits set ticket_date = ticket_date - 2 where id = $1", [w.id]);
    expect((await close(c.owner, c.org, w, "left_open")).outcome).toBe("left_open");
    await expect(reopen(c.reception.user, c.org, done)).rejects.toThrow("PERMISSION_DENIED");
    await expect(reopen(c.doctor.user, c.org, done)).rejects.toThrow("INVALID_TRANSITION");
  });
});

describe("reopening (03.12)", () => {
  it("works the same day for the person who ended it, and withdraws unbooked follow-ups", async () => {
    const c = await clinic("Reopen");
    const v = await withDoctor(c, c.a);
    const done = await reload(await close(c.doctor.user, c.org, v, "home", { on: await day(14) }));
    const doctor2 = await addStaff(c.owner, c.org, ["doctor"], "Dr Eve");
    await expect(reopen(doctor2.user, c.org, done)).rejects.toThrow("PERMISSION_DENIED");
    expect((await history(c.doctor.user, c.org, c.a))[0]).toMatchObject({ can_reopen: true, closed_by_name: "Daniel" });
    expect((await history(doctor2.user, c.org, c.a))[0]!.can_reopen).toBe(false);

    const back = await reopen(c.doctor.user, c.org, done);
    expect(back).toMatchObject({ status: "in_care", outcome: null, with_membership_id: c.doctor.membership });
    const f = await asSuperuser<{ close_reason: string }>("select close_reason from follow_ups where visit_id = $1", [v.id]);
    expect(f.rows[0]!.close_reason).toBe("visit_reopened");
    expect(await followUps(c.reception.user, c.org, c.facility)).toEqual([]);
    const events = await asSuperuser<{ event: string }>("select event from queue_events where visit_id = $1 and event <> 'moved' order by id", [v.id]);
    expect(events.rows.map((e) => e.event).slice(-2)).toEqual(["closed", "reopened"]);

    // Ended yesterday: too late.
    const again = await reload(await close(c.doctor.user, c.org, back, "home"));
    await asSuperuser("update visits set closed_at = closed_at - interval '1 day' where id = $1", [v.id]);
    await expect(reopen(c.doctor.user, c.org, again)).rejects.toThrow("REOPEN_TOO_LATE");
  });

  it("is refused if the patient already has another visit open", async () => {
    const c = await clinic("Reopen-Busy");
    const done = await reload(await close(c.doctor.user, c.org, await withDoctor(c, c.a), "home"));
    await checkIn(c.reception.user, c.org, c.facility, c.a);
    await expect(reopen(c.doctor.user, c.org, done)).rejects.toThrow("ALREADY_CHECKED_IN");
  });
});

describe("follow-ups to book (03.11)", () => {
  it("their status follows the appointment; closing needs a reason", async () => {
    const c = await clinic("FollowUp-Status");
    const d = await day(7);
    const done = await close(c.doctor.user, c.org, await withDoctor(c, c.a), "home", { on: d, note: "Contrôle tension" });
    let f = done.follow_up!;
    await expect(bookFollowUp(c.cashier.user, c.org, f, c.doctor.membership, at(d, "08:00"))).rejects.toThrow("PERMISSION_DENIED");
    await expect(bookFollowUp(c.reception.user, c.org, f, c.doctor.membership, at(d, "08:10"))).rejects.toThrow("OUTSIDE_SCHEDULE");
    const booked = await bookFollowUp(c.reception.user, c.org, f, c.doctor.membership, at(d, "08:00"));
    expect(booked).toMatchObject({ status: "booked", appointment: { appointment_type: "follow_up" } });
    expect(await followUps(c.reception.user, c.org, c.facility)).toEqual([]);
    await expect(closeFollowUp(c.reception.user, c.org, booked, "not_needed")).rejects.toThrow("FOLLOW_UP_CLOSED");

    // The appointment is cancelled: back to "to book".
    await asUser(c.reception.user, "select public.cancel_appointment($1, $2, $3, 'patient_request', $4)",
      [c.org, booked.appointment.id, booked.appointment.row_version, key()]);
    const list = await followUps(c.reception.user, c.org, c.facility);
    expect(list).toEqual([expect.objectContaining({ id: f.id, status: "to_book" })]);
    f = list[0]!;
    await expect(closeFollowUp(c.reception.user, c.org, f, null)).rejects.toThrow("INVALID_REQUEST");
    await expect(closeFollowUp(c.cashier.user, c.org, f, "not_needed")).rejects.toThrow("PERMISSION_DENIED");
    const closed = await closeFollowUp(c.doctor.user, c.org, f, "patient_declined");
    expect(closed).toMatchObject({ status: "closed", close_reason: "patient_declined" });
    await expect(bookFollowUp(c.reception.user, c.org, closed, c.doctor.membership, at(d, "08:20"))).rejects.toThrow("FOLLOW_UP_CLOSED");
  });

  it("is done once the patient arrives", async () => {
    const c = await clinic("FollowUp-Done");
    const v = await withDoctor(c, c.a);
    const d = await day(1);
    const f = (await close(c.doctor.user, c.org, v, "home", { on: d })).follow_up!;
    const booked = await bookFollowUp(c.reception.user, c.org, f, c.doctor.membership, at(d, "08:00"));
    // The appointment day comes: move it to now (test only), since arrival is only on the appointment's day.
    await asSuperuser("update appointments set starts_at = now(), ends_at = now() + interval '20 minutes' where id = $1",
      [booked.appointment.id]);
    await asUser(c.reception.user, "select public.check_in_appointment($1, $2, $3, 'normal', 'doctor', null, $4)",
      [c.org, booked.appointment.id, booked.appointment.row_version, key()]);
    const h = await history(c.reception.user, c.org, c.a);
    expect(h).toHaveLength(2);
    expect(h[1]!.follow_ups[0]).toMatchObject({ status: "done" });
  });

  it("history shows visits with outcome and follow-up; a merge moves follow-ups", async () => {
    const c = await clinic("FollowUp-Merge");
    const v = await close(c.doctor.user, c.org, await withDoctor(c, c.b), "transferred", { on: await day(30) });
    const h = await history(c.reception.user, c.org, c.b);
    expect(h).toEqual([expect.objectContaining({ id: v.id, outcome: "transferred", follow_ups: [expect.objectContaining({ status: "to_book" })] })]);
    const ver = (id: string) => asSuperuser<{ row_version: number }>("select row_version from patients where id = $1", [id]).then((r) => r.rows[0]!.row_version);
    await asUser(c.owner, "select public.merge_patients($1, $2, $3, $4, $5, 'Doublon créé à l''accueil', $6)",
      [c.org, c.a, await ver(c.a), c.b, await ver(c.b), key()]);
    const moved = await asSuperuser<{ patient_id: string }>("select patient_id from follow_ups where visit_id = $1", [v.id]);
    expect(moved.rows[0]!.patient_id).toBe(c.a);
  });

  it("roles: other sites and clinics are refused; no direct table access; audit chain intact", async () => {
    const c = await clinic("FollowUp-Roles");
    const f = (await close(c.doctor.user, c.org, await withDoctor(c, c.a), "home", { on: await day(7) })).follow_up!;
    await expect(followUps(c.cashier.user, c.org, c.facility)).rejects.toThrow("PERMISSION_DENIED");
    expect(await followUps(c.owner, c.org, c.facility)).toHaveLength(1);
    const store = await addStaff(c.owner, c.org, ["inventory_officer"], "Ines Inventory");
    await expect(history(store.user, c.org, c.a)).rejects.toThrow("PERMISSION_DENIED");
    const other = await clinic("FollowUp-Roles-B");
    await expect(followUps(other.reception.user, c.org, c.facility)).rejects.toThrow("PERMISSION_DENIED");
    await expect(closeFollowUp(other.reception.user, other.org, f, "not_needed")).rejects.toThrow("NOT_FOUND");
    expect(await history(other.reception.user, other.org, c.a)).toEqual([]);
    await asSuperuser("update memberships set all_facilities = false where id = $1", [c.reception.membership]);
    await expect(followUps(c.reception.user, c.org, c.facility)).rejects.toThrow("PERMISSION_DENIED");
    await expect(closeFollowUp(c.reception.user, c.org, f, "not_needed")).rejects.toThrow("PERMISSION_DENIED");
    expect(await history(c.reception.user, c.org, c.a)).toEqual([]);
    await expect(asUser(c.doctor.user, "select * from follow_ups")).rejects.toThrow(/permission denied/);
    const chain = await asSuperuser<{ ok: boolean }>("select private.verify_audit_chain($1) as ok", [c.org]);
    expect(chain.rows[0]!.ok).toBe(true);
  });
});
