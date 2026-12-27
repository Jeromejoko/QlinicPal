import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, passGate, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// A simpler queue board (docs/feature-specs/03.08c-queue-simplify.md): Checked in and Waiting for doctor as two
// columns, one column per visit and one card per patient, tickets unique per site, day and prefix, Done by itself once
// orders are fulfilled and the bill is settled, and earlier days' visits off today's board. Synthetic data only.
interface Card { visit_id: string; row_version: number; column: string; service_label: string; family_name: string }
interface Booked { appointment_id: string | null; walk_in_id: string | null; family_name: string }
interface Earlier { visit_id: string; row_version: number; column: string; service_label: string; ticket_date: string }
interface Board { visits: Card[]; done: Card[]; booked: Booked[]; earlier: Earlier[] }

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const version = (visit: string) =>
  asSuperuser<{ row_version: number }>("select row_version from visits where id = $1", [visit]).then((r) => r.rows[0]!.row_version);

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carine Caisse");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Daniel Tchoua");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nadia Nurse");
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  const consult = await call<{ id: string }>(c.owner,
    "select public.create_service($1, 'Consultation générale', null, 'consultation', 5000, $2) as r", [c.org, key()]);
  await asUser(c.owner, "select public.set_visit_type_service($1, 'consultation', $2, $3)", [c.org, consult.id, key()]);
  const patient = (family: string) => call<{ patient_id: string }>(reception.user,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 41, null, null, null, null, null, null, '[]', $4) as r",
    [c.org, c.facility, family, key()]).then((r) => r.patient_id);
  const walkIn = async (patientId: string) => call<{ walk_in_id: string }>(reception.user,
    "select public.add_walk_in_card($1, $2, $3, $4) as r", [c.org, c.facility, patientId, key()]);
  const arrive = async (family: string, urgent = false) => {
    const card = await walkIn(await patient(family));
    return call<{ id: string; service_label: string; waiting_for: string }>(reception.user,
      "select public.arrive_visit($1, $2, null, null, $3, $4, 'none', null, null, null, null, null, null, $5) as r",
      [c.org, c.facility, card.walk_in_id, urgent, key()]);
  };
  const lab1 = async (family: string) => call<{ id: string; service_label: string }>(reception.user,
    "select public.check_in_service($1, $2, $3, 'lab', false, $4) as r", [c.org, c.facility, await patient(family), key()]);
  const board = () => call<Board>(reception.user, "select public.reception_board($1, $2) as r", [c.org, c.facility]);
  const moveTo = async (user: string, visit: string, to: string, doctorMembership: string | null = null) =>
    call<{ column: string }>(user, "select public.move_visit_to($1, $2, $3, $4, $5, 'drag', $6) as r",
      [c.org, visit, await passGate(visit).then(() => version(visit)), to, doctorMembership, key()]);
  const pay = (visit: string) => call(cashier.user,
    "select public.take_visit_payment($1, $2, 'mobile_money', 'mtn', 'MM-TEST-1', $3) as r", [c.org, visit, key()]);
  return { ...c, reception, cashier, doctor, nurse, lab, patient, walkIn, arrive, lab1, board, moveTo, pay };
}

describe("Checked in and Waiting for doctor", () => {
  it("arrivals wait in Checked in (urgent ones in the doctor's line); moves between the two are written to the history", async () => {
    const c = await clinic("Qs3-Columns");
    const a = await c.arrive("Alpha");
    const u = await c.arrive("Urgent", true);
    expect(a.waiting_for).toBe("triage");
    expect(u.waiting_for).toBe("doctor");
    let b = await c.board();
    expect(Object.fromEntries(b.visits.map((v) => [v.family_name, v.column]))).toEqual({ Alpha: "checked_in", Urgent: "waiting" });

    expect(await c.moveTo(c.nurse.user, a.id, "waiting")).toMatchObject({ column: "waiting" });
    expect(await c.moveTo(c.reception.user, a.id, "checked_in")).toMatchObject({ column: "checked_in" });
    // Called in straight from Checked in.
    expect(await c.moveTo(c.reception.user, a.id, "with_doctor", c.doctor.membership)).toMatchObject({ column: "with_doctor" });
    b = await c.board();
    expect(b.visits.find((v) => v.visit_id === a.id)!.column).toBe("with_doctor");
    const moves = await call<{ from: string; to: string }[]>(c.reception.user, "select public.list_visit_moves($1, $2) as r",
      [c.org, a.id]);
    expect(moves.map((m) => [m.from, m.to])).toEqual([["booked", "checked_in"], ["checked_in", "waiting"],
      ["waiting", "checked_in"], ["checked_in", "with_doctor"]]);
    // A lab walk-in never goes to the doctor's columns.
    const l = await c.lab1("Lima");
    await expect(c.moveTo(c.reception.user, l.id, "checked_in")).rejects.toThrow("NOT_A_CONSULTATION");
  });
});

describe("one column per visit, one card per patient", () => {
  it("a patient with an appointment today and an open visit is listed once; every visit is in exactly one list", async () => {
    const c = await clinic("Qs3-Once");
    const p = await c.patient("Achu");
    // An appointment today, then the patient arrives as a walk-in instead (the appointment stays booked).
    await asSuperuser(
      `insert into appointments (organization_id, facility_id, patient_id, membership_id, starts_at, ends_at, appointment_type)
       values ($1, $2, $3, $4, now(), now() + interval '20 minutes', 'consultation')`, [c.org, c.facility, p, c.doctor.membership]);
    let b = await c.board();
    expect(b.booked.map((x) => x.family_name)).toEqual(["Achu"]);
    const card = await c.walkIn(p);
    await call(c.reception.user,
      "select public.arrive_visit($1, $2, null, null, $3, false, 'none', null, null, null, null, null, null, $4) as r",
      [c.org, c.facility, card.walk_in_id, key()]);
    const other = await c.arrive("Bravo");
    await c.moveTo(c.reception.user, other.id, "with_doctor", c.doctor.membership);

    b = await c.board();
    expect(b.booked).toEqual([]);  // Achu is on the board already: not expected again
    const ids = [...b.visits, ...b.done].map((v) => v.visit_id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(b.visits.filter((v) => v.family_name === "Achu")).toHaveLength(1);
  });
});

describe("tickets", () => {
  it("are unique per site, day and prefix, even when the letters are swapped during the day", async () => {
    const c = await clinic("Qs3-Tickets");
    const labels = [(await c.arrive("Alpha")).service_label, (await c.arrive("Bravo")).service_label,
      (await c.lab1("Lima")).service_label];
    expect(labels).toEqual(["C-001", "C-002", "L-001"]);

    // The clinic swaps C and L at noon: consultations now take L, the lab takes C. No number is handed out twice.
    const orgVersion = (await asSuperuser<{ row_version: number }>("select row_version from organizations where id = $1", [c.org]))
      .rows[0]!.row_version;
    await asUser(c.owner, "select public.set_queue_services($1, $2, $3, $4)", [c.org, orgVersion, JSON.stringify([
      { service: "consultation", prefix: "L", enabled: true }, { service: "lab", prefix: "C", enabled: true },
      { service: "pharmacy", prefix: "P", enabled: true }, { service: "imaging", prefix: "I", enabled: true }]), key()]);
    labels.push((await c.arrive("Charlie")).service_label, (await c.lab1("Mike")).service_label);
    expect(labels.slice(3)).toEqual(["L-002", "C-003"]);
    expect(new Set(labels).size).toBe(labels.length);

    // The database refuses a duplicate whatever the path.
    const rows = await asSuperuser<{ id: string }>("select id from visits where organization_id = $1 and service_prefix = 'C' order by service_number", [c.org]);
    await expect(asSuperuser("update visits set service_number = 1 where id = $1", [rows.rows[1]!.id]))
      .rejects.toThrow(/visits_service_prefix_number/);
  });
});

describe("Done by itself", () => {
  it("a consultation with nothing ordered stays After consultation while unpaid, then goes to Done once paid", async () => {
    const c = await clinic("Qs3-Auto");
    const a = await c.arrive("Alpha");
    await c.moveTo(c.reception.user, a.id, "with_doctor", c.doctor.membership);
    await call(c.doctor.user, "select public.send_visit_on($1, $2, $3, 'home', 'done', null, null, null, $4) as r",
      [c.org, a.id, await version(a.id), key()]);
    let b = await c.board();
    expect(b.visits.find((v) => v.visit_id === a.id)).toMatchObject({ column: "after" });
    await c.pay(a.id);
    b = await c.board();
    expect(b.visits.find((v) => v.visit_id === a.id)).toBeUndefined();
    expect(b.done.find((v) => v.visit_id === a.id)).toMatchObject({ column: "done" });
    const ev = await asSuperuser<{ details: { auto: boolean } }>(
      "select details from queue_events where visit_id = $1 and event = 'closed' order by id desc limit 1", [a.id]);
    expect(ev.rows[0]!.details).toEqual({ auto: true });
    const audit = await asSuperuser("select 1 from audit_events where entity_id = $1 and action = 'visit.auto_done'", [a.id]);
    expect(audit.rowCount).toBe(1);
  });

  it("Imaging (nothing to track) is finished by hand, even when paid", async () => {
    const c = await clinic("Qs3-Hold");
    const a = await c.arrive("Alpha");
    await c.moveTo(c.reception.user, a.id, "with_doctor", c.doctor.membership);
    await call(c.doctor.user, "select public.send_visit_on($1, $2, $3, 'home', 'imaging', null, null, null, $4) as r",
      [c.org, a.id, await version(a.id), key()]);
    await c.pay(a.id);
    expect((await c.board()).visits.find((v) => v.visit_id === a.id)).toMatchObject({ column: "after" });
  });
});

describe("earlier days", () => {
  it("are off today's board, listed apart, and closed by someone who manages the queue; bills stay due", async () => {
    const c = await clinic("Qs3-Earlier");
    const waiting = await c.arrive("Kilo");
    const seen = await c.arrive("Lima");
    await c.moveTo(c.reception.user, seen.id, "with_doctor", c.doctor.membership);
    const today = await c.arrive("November");
    for (const v of [waiting.id, seen.id]) {
      await asSuperuser("update visits set ticket_date = ticket_date - 1, checked_in_at = checked_in_at - interval '1 day' where id = $1", [v]);
    }
    let b = await c.board();
    expect(b.visits.map((v) => v.visit_id)).toEqual([today.id]);
    expect(b.earlier.map((e) => [e.visit_id, e.column])).toEqual([[waiting.id, "checked_in"], [seen.id, "with_doctor"]]);

    const close = async (user: string, visit: string) => call<{ column: string; left_reason: string }>(user,
      "select public.close_earlier_visit($1, $2, $3, $4) as r", [c.org, visit, await version(visit), key()]);
    await expect(close(c.lab.user, waiting.id)).rejects.toThrow("PERMISSION_DENIED");
    await expect(close(c.reception.user, today.id)).rejects.toThrow("NOT_EARLIER");
    const other = await createClinic("Qs3-Earlier-Other");
    await expect(asUser(other.owner, "select public.close_earlier_visit($1, $2, $3, $4)",
      [c.org, waiting.id, await version(waiting.id), key()])).rejects.toThrow(/PERMISSION_DENIED|NOT_FOUND/);

    expect(await close(c.reception.user, waiting.id)).toMatchObject({ column: "done", left_reason: "left_before_seen" });
    expect(await close(c.reception.user, seen.id)).toMatchObject({ column: "done", left_reason: "finished" });
    const row = await asSuperuser<{ status: string; outcome: string; with_membership_id: string | null }>(
      "select status, outcome, with_membership_id from visits where id = $1", [seen.id]);
    expect(row.rows[0]).toEqual({ status: "clinically_closed", outcome: "left_open", with_membership_id: null });
    // The bill is issued and still due in Finance.
    const bills = await asSuperuser<{ status: string; due: string }>(
      "select status, (total_minor - paid_minor)::text as due from invoices where visit_id = $1", [seen.id]);
    expect(bills.rows).toEqual([{ status: "issued", due: "5000" }]);
    b = await c.board();
    expect(b.earlier).toEqual([]);
    await expect(close(c.reception.user, seen.id)).rejects.toThrow("VISIT_DONE");
  });
});
