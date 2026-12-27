import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, makeLabTestFree, passGate, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Queue moves (docs/feature-specs/03.08b-queue-moves.md): Move back and Move to… (menu and drag), the history of every
// move, the busy-doctor message, stale and "to close" flags (never a silent close), the Pay tag, one ticket format on
// every path, and names stored without "Dr". Synthetic people and prices only.
interface Card { visit_id: string; row_version: number; column: string; service_label: string; bill_tag: string;
  stale: boolean; to_close: boolean; with_membership_id: string | null; with_name: string | null }
interface Board { visits: Card[]; done: Card[]; stale_hours: number }
interface Move { from: string; to: string; via: string; by: string | null; at: string }

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const board = (user: string, org: string, facility: string) =>
  call<Board>(user, "select public.reception_board($1, $2) as r", [org, facility]);
const version = (visit: string) =>
  asSuperuser<{ row_version: number }>("select row_version from visits where id = $1", [visit]).then((r) => r.rows[0]!.row_version);
const LABEL = /^[A-Z]{1,3}-\d{3,}$/;

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carine Caisse");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Dr Daniel Tchoua");
  const doctor2 = await addStaff(c.owner, c.org, ["doctor"], "Dr. Dora Ngo");
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  const consult = await call<{ id: string }>(c.owner,
    "select public.create_service($1, 'Consultation générale', null, 'consultation', 5000, $2) as r", [c.org, key()]);
  await asUser(c.owner, "select public.set_visit_type_service($1, 'consultation', $2, $3)", [c.org, consult.id, key()]);
  const patient = (family: string) => call<{ patient_id: string }>(reception.user,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 41, null, null, null, null, null, null, '[]', $4) as r",
    [c.org, c.facility, family, key()]).then((r) => r.patient_id);
  const arrive = async (family: string, appointment: { id: string; version: number } | null = null) => {
    const card = appointment ? null : await call<{ walk_in_id: string }>(reception.user,
      "select public.add_walk_in_card($1, $2, $3, $4) as r", [c.org, c.facility, await patient(family), key()]);
    return call<{ id: string; service_label: string }>(reception.user,
      "select public.arrive_visit($1, $2, $3, $4, $5, false, 'none', null, null, null, null, null, null, $6) as r",
      [c.org, c.facility, appointment?.id ?? null, appointment?.version ?? null, card?.walk_in_id ?? null, key()]);
  };
  const moveTo = async (user: string, visit: string, to: string, via = "menu", doctorMembership: string | null = null) =>
    call<{ column: string; status: string }>(user, "select public.move_visit_to($1, $2, $3, $4, $5, $6, $7) as r",
      [c.org, visit, await passGate(visit).then(() => version(visit)), to, doctorMembership, via, key()]);
  const moves = (user: string, visit: string) =>
    call<Move[]>(user, "select public.list_visit_moves($1, $2) as r", [c.org, visit]);
  const card = async (visit: string) => {
    const b = await board(reception.user, c.org, c.facility);
    return [...b.visits, ...b.done].find((v) => v.visit_id === visit)!;
  };
  return { ...c, reception, cashier, doctor, doctor2, lab, patient, arrive, moveTo, moves, card };
}

describe("Move back and Move to…", () => {
  it("moves between Waiting, With doctor and After consultation, from the menu or a drop, and writes each move", async () => {
    const c = await clinic("Qm-Moves");
    const a = await c.arrive("Alpha");
    // Waiting → With doctor (the desk names the doctor), then back, by drag.
    expect(await c.moveTo(c.reception.user, a.id, "with_doctor", "menu", c.doctor.membership)).toMatchObject({ column: "with_doctor" });
    expect(await c.card(a.id)).toMatchObject({ column: "with_doctor", with_membership_id: c.doctor.membership, with_name: "Daniel Tchoua" });
    expect(await c.moveTo(c.reception.user, a.id, "waiting", "drag")).toMatchObject({ column: "waiting", status: "checked_in" });
    // The doctor is remembered: Move to With doctor again needs no name.
    await c.moveTo(c.reception.user, a.id, "with_doctor", "drag");
    expect((await c.card(a.id)).with_membership_id).toBe(c.doctor.membership);

    // Send on → After consultation; Move back takes the consultation up again with the doctor who ended it.
    await call(c.doctor.user, "select public.send_visit_on($1, $2, $3, 'home', 'cashier', null, null, null, $4) as r",
      [c.org, a.id, await version(a.id), key()]);
    expect((await c.card(a.id)).column).toBe("after");
    expect(await c.moveTo(c.doctor.user, a.id, "with_doctor")).toMatchObject({ column: "with_doctor", status: "in_care" });
    const row = await asSuperuser<{ outcome: string | null; with_membership_id: string }>(
      "select outcome, with_membership_id from visits where id = $1", [a.id]);
    expect(row.rows[0]).toEqual({ outcome: null, with_membership_id: c.doctor.membership });

    const history = await c.moves(c.reception.user, a.id);
    expect(history.map((m) => [m.from, m.to, m.via])).toEqual([
      ["booked", "checked_in", "button"],
      ["checked_in", "with_doctor", "menu"],
      ["with_doctor", "waiting", "drag"],
      ["waiting", "with_doctor", "drag"],
      ["with_doctor", "after", "button"],
      ["after", "with_doctor", "menu"],
    ]);
    expect(history.map((m) => m.by)).toEqual(["Aline Reception", "Aline Reception", "Aline Reception", "Aline Reception",
      "Daniel Tchoua", "Daniel Tchoua"]);
    expect(history.every((m) => m.at)).toBe(true);
    // History is append-only and carries no clinical content.
    await expect(asSuperuser("delete from queue_events where visit_id = $1 and event = 'moved'", [a.id])).rejects.toThrow("APPEND_ONLY");
  });

  it("refuses Done, Checked in, service walk-ins, stale versions and people who may not move", async () => {
    const c = await clinic("Qm-Refuse");
    const a = await c.arrive("Alpha");
    await expect(c.moveTo(c.reception.user, a.id, "booked")).rejects.toThrow("ALREADY_CHECKED_IN_VISIT");
    await expect(c.moveTo(c.reception.user, a.id, "after")).rejects.toThrow("INVALID_TRANSITION");
    await expect(c.moveTo(c.reception.user, a.id, "waiting", "keyboard")).rejects.toThrow("INVALID_REQUEST");
    await expect(asUser(c.reception.user, "select public.move_visit_to($1, $2, $3, 'with_doctor', $4, 'menu', $5)",
      [c.org, a.id, (await version(a.id)) - 1, c.doctor.membership, key()])).rejects.toThrow("CONFLICT");
    // No doctor known and none named.
    await expect(c.moveTo(c.reception.user, a.id, "with_doctor")).rejects.toThrow("DOCTOR_REQUIRED");
    // The lab works the board but may not call a patient in.
    await expect(c.moveTo(c.lab.user, a.id, "with_doctor", "menu", c.doctor.membership)).rejects.toThrow("PERMISSION_DENIED");

    // After consultation → back: a clinician or the queue manager, not the desk.
    await c.moveTo(c.doctor.user, a.id, "with_doctor");
    await call(c.doctor.user, "select public.send_visit_on($1, $2, $3, 'home', 'cashier', null, null, null, $4) as r",
      [c.org, a.id, await version(a.id), key()]);
    await expect(c.moveTo(c.lab.user, a.id, "waiting")).rejects.toThrow("PERMISSION_DENIED");

    // Done: never moved back.
    await call(c.reception.user, "select public.patient_left($1, $2, $3, 'referred', $4) as r",
      [c.org, a.id, await version(a.id), key()]);
    expect((await c.card(a.id)).column).toBe("done");
    await expect(c.moveTo(c.owner, a.id, "waiting")).rejects.toThrow("VISIT_DONE");

    // A lab walk-in cannot go to the doctor's columns.
    const l = await call<{ id: string }>(c.reception.user, "select public.check_in_service($1, $2, $3, 'lab', false, $4) as r",
      [c.org, c.facility, await c.patient("Lima"), key()]);
    await expect(c.moveTo(c.reception.user, l.id, "waiting")).rejects.toThrow("NOT_A_CONSULTATION");
  });
});

describe("one patient per doctor", () => {
  it("blocks a second patient for the same doctor on every move, with the doctor and the patient in the detail", async () => {
    const c = await clinic("Qm-Busy");
    const a = await c.arrive("Alpha");
    const b = await c.arrive("Bravo");
    await c.moveTo(c.doctor.user, a.id, "with_doctor");
    const busy = (p: () => Promise<unknown>) => p().then(() => null, (e: { message: string; detail?: string }) => e);
    for (const attempt of [
      () => c.moveTo(c.reception.user, b.id, "with_doctor", "drag", c.doctor.membership),
      () => c.moveTo(c.doctor.user, b.id, "with_doctor", "menu"),
      () => version(b.id).then((v) => asUser(c.reception.user, "select public.start_visit($1, $2, $3, $4, $5)",
        [c.org, b.id, v, key(), c.doctor.membership])),
    ]) {
      const e = await busy(attempt);
      expect(e?.message).toContain("DOCTOR_BUSY");
      expect(JSON.parse(e!.detail!)).toEqual({ doctor: "Daniel Tchoua", ticket: "C-001", patient: "Alpha Synthia" });
    }
    // Even a direct update hits the rule.
    const m = await asSuperuser<{ id: string }>("select id from memberships where id = $1", [c.doctor.membership]);
    await expect(asSuperuser("update visits set status = 'in_care', waiting_for = 'doctor', with_membership_id = $2 where id = $1",
      [b.id, m.rows[0]!.id])).rejects.toThrow("DOCTOR_BUSY");
    // Another doctor is free.
    expect(await c.moveTo(c.reception.user, b.id, "with_doctor", "menu", c.doctor2.membership)).toMatchObject({ column: "with_doctor" });
    const room = await asSuperuser<{ n: string }>(
      "select count(*) as n from visits where with_membership_id = $1 and status = 'in_care' and waiting_for = 'doctor'",
      [c.doctor.membership]);
    expect(room.rows[0]!.n).toBe("1");
  });
});

describe("stale visits and the end of the day", () => {
  it("flags a long stay with the doctor (setting in hours) and keeps earlier days' visits on the board, flagged", async () => {
    const c = await clinic("Qm-Stale");
    const a = await c.arrive("Alpha");
    await c.moveTo(c.doctor.user, a.id, "with_doctor");
    expect(await c.card(a.id)).toMatchObject({ stale: false, to_close: false });
    await asSuperuser("update visits set called_at = now() - interval '3 hours' where id = $1", [a.id]);
    expect((await c.card(a.id)).stale).toBe(true);
    expect((await board(c.reception.user, c.org, c.facility)).stale_hours).toBe(2);

    const orgVersion = async () => (await asSuperuser<{ row_version: number }>(
      "select row_version from organizations where id = $1", [c.org])).rows[0]!.row_version;
    await expect(asUser(c.reception.user, "select public.set_queue_stale_hours($1, $2, 4, $3)", [c.org, await orgVersion(), key()]))
      .rejects.toThrow("PERMISSION_DENIED");
    await expect(asUser(c.owner, "select public.set_queue_stale_hours($1, $2, 30, $3)", [c.org, await orgVersion(), key()]))
      .rejects.toThrow("INVALID_REQUEST");
    await asUser(c.owner, "select public.set_queue_stale_hours($1, $2, 4, $3)", [c.org, await orgVersion(), key()]);
    expect((await c.card(a.id)).stale).toBe(false);

    // 03.08c: a visit from yesterday is off today's board, listed under "earlier". UAT-17 (22 December 2026): the
    // end-of-day job marks it "Left without being seen"; a visit still with the doctor stays to close.
    const b = await c.arrive("Bravo");
    await asSuperuser("update visits set ticket_date = ticket_date - 1 where id = $1", [b.id]);
    expect(await c.card(b.id)).toBeUndefined();
    const earlier = async () => (await call<{ earlier: { visit_id: string; column: string }[] }>(c.reception.user,
      "select public.reception_board($1, $2) as r", [c.org, c.facility])).earlier;
    expect(await earlier()).toEqual([expect.objectContaining({ visit_id: b.id, column: "checked_in" })]);
    await asSuperuser("update visits set ticket_date = ticket_date - 1 where id = $1", [a.id]);
    expect((await earlier()).map((e) => e.visit_id).sort()).toEqual([a.id, b.id].sort());
    await asSuperuser("select public.close_stale_visits()");
    expect((await earlier()).map((e) => e.visit_id)).toEqual([a.id]);
    const bravo = await asSuperuser<{ status: string; cancel_reason: string }>("select status, cancel_reason from visits where id = $1", [b.id]);
    expect(bravo.rows[0]).toEqual({ status: "cancelled", cancel_reason: "left_without_being_seen" });
  });
});

describe("the Pay tag", () => {
  it("comes from the visit's bill", async () => {
    const c = await clinic("Qm-Pay");
    const a = await c.arrive("Alpha");
    expect((await c.card(a.id)).bill_tag).toBe("unpaid");
    await call(c.cashier.user, "select public.take_visit_payment($1, $2, 'mobile_money', 'mtn', 'MM-TEST-1', $3) as r",
      [c.org, a.id, key()]);
    expect((await c.card(a.id)).bill_tag).toBe("paid");

    const b = await c.arrive("Bravo");
    await call(c.reception.user, "select public.request_visit_waiver($1, $2, 'Indigent', $3, $4) as r",
      [c.org, b.id, c.owner, key()]);
    expect((await c.card(b.id)).bill_tag).toBe("waiver_pending");

    // Nothing billed (a clinic without a price for the lab walk-in at check-in).
    const l = await call<{ id: string }>(c.reception.user, "select public.check_in_service($1, $2, $3, 'lab', false, $4) as r",
      [c.org, c.facility, await c.patient("Lima"), key()]);
    expect((await c.card(l.id)).bill_tag).toBe("none");
  });
});

describe("one ticket format", () => {
  it("every way of making a visit gives a service ticket, never a plain number", async () => {
    const c = await clinic("Qm-Tickets");
    const labels: string[] = [];
    labels.push((await c.arrive("Alpha")).service_label);
    // An appointment arriving.
    const p = await c.patient("Bravo");
    const appt = await asSuperuser<{ id: string; row_version: number }>(
      `insert into appointments (organization_id, facility_id, patient_id, membership_id, starts_at, ends_at, appointment_type)
       values ($1, $2, $3, $4, now(), now() + interval '20 minutes', 'consultation') returning id, row_version`,
      [c.org, c.facility, p, c.doctor.membership]);
    labels.push((await c.arrive("Bravo", { id: appt.rows[0]!.id, version: appt.rows[0]!.row_version })).service_label);
    // Lab and pharmacy walk-ins.
    for (const s of ["lab", "pharmacy"]) {
      labels.push((await call<{ service_label: string }>(c.reception.user,
        "select public.check_in_service($1, $2, $3, $4, false, $5) as r", [c.org, c.facility, await c.patient(`S-${s}`), s, key()]))
        .service_label);
    }
    // The older check-in command and the lab's own walk-in request.
    const old = await call<{ id: string }>(c.owner,
      "select public.check_in_patient($1, $2, $3, 'consultation', 'normal', 'doctor', null, null, $4) as r",
      [c.org, c.facility, await c.patient("Old"), key()]);
    const test = await call<{ id: string }>(c.lab.user, "select public.create_lab_test($1, $2, $3) as r",
      [c.org, JSON.stringify({ name: "Test A", section: "other", sample_type: "urine", parameters: [{ key: "x", name: "X", kind: "text" }] }),
        key()]);
    await makeLabTestFree(test.id);
    const labReq = await call<{ visit_id: string }>(c.lab.user,
      "select public.create_walk_in_lab_request($1, $2, $3, null, $4, 'Dr Externe', false, false, $5) as r",
      [c.org, c.facility, await c.patient("LabReq"), [test.id], key()]);
    for (const id of [old.id, labReq.visit_id]) labels.push((await c.card(id)).service_label);

    expect(labels.every((l) => LABEL.test(l))).toBe(true);
    expect(labels.slice(0, 4)).toEqual(["C-001", "C-002", "L-001", "P-001"]);
    // The columns are required: no visit can be stored with a plain number only.
    const cols = await asSuperuser<{ column_name: string; is_nullable: string }>(
      `select column_name, is_nullable from information_schema.columns
       where table_schema = 'public' and table_name = 'visits' and column_name in ('service_prefix', 'service_number')`);
    expect(cols.rows.every((r) => r.is_nullable === "NO")).toBe(true);
  });
});

describe("names without a title", () => {
  it("stores the name without Dr, so the screen never shows Dr Dr", async () => {
    const c = await clinic("Qm-Names");
    const name = async (user: string) =>
      (await asSuperuser<{ full_name: string }>("select full_name from profiles where id = $1", [user])).rows[0]!.full_name;
    expect(await name(c.doctor.user)).toBe("Daniel Tchoua");
    expect(await name(c.doctor2.user)).toBe("Dora Ngo");
    for (const [input, stored] of [["Docteur Awa Bella", "Awa Bella"], ["dr  dr. Paul Eto", "Paul Eto"],
      ["Drogba Eto", "Drogba Eto"], ["Dr", "Dr"]]) {
      await asSuperuser("update profiles set full_name = $2 where id = $1", [c.doctor.user, input]);
      expect(await name(c.doctor.user)).toBe(stored);
    }
    const all = await asSuperuser<{ n: string }>("select count(*) as n from profiles where full_name ~* '^\\s*dr\\.?\\s+dr\\b'");
    expect(all.rows[0]!.n).toBe("0");
  });
});
