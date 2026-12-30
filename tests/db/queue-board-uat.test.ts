import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, passGate, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// UAT batch 1, queue board (docs/feature-specs/uat-batch1-queue-board.md): a doctor's own visits left open are marked and
// counted (UAT-18), and Today's "Waiting now" is the board's Checked in column (UAT-23). Synthetic people and prices only.
interface Earlier { visit_id: string; column: string; mine: boolean; with_name: string | null }

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const version = (visit: string) =>
  asSuperuser<{ row_version: number }>("select row_version from visits where id = $1", [visit]).then((r) => r.rows[0]!.row_version);

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Dr Daniel Tchoua");
  const doctor2 = await addStaff(c.owner, c.org, ["doctor"], "Dora Ngo");
  const consult = await call<{ id: string }>(c.owner,
    "select public.create_service($1, 'Consultation générale', null, 'consultation', 5000, $2) as r", [c.org, key()]);
  await asUser(c.owner, "select public.set_visit_type_service($1, 'consultation', $2, $3)", [c.org, consult.id, key()]);
  const arrive = async (family: string) => {
    const p = await call<{ patient_id: string }>(reception.user,
      "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 41, null, null, null, null, null, null, '[]', $4) as r",
      [c.org, c.facility, family, key()]);
    const card = await call<{ walk_in_id: string }>(reception.user,
      "select public.add_walk_in_card($1, $2, $3, $4) as r", [c.org, c.facility, p.patient_id, key()]);
    return call<{ id: string }>(reception.user,
      "select test_support.arrive_visit($1, $2, null, null, $3, false, 'none', null, null, null, null, null, null, $4) as r",
      [c.org, c.facility, card.walk_in_id, key()]).then((v) => v.id);
  };
  const callIn = async (visit: string, membership: string) =>
    call(reception.user, "select public.move_visit_to($1, $2, $3, 'with_doctor', $4, 'menu', $5) as r",
      [c.org, visit, await passGate(visit).then(() => version(visit)), membership, key()]);
  const earlier = (user: string) => call<{ earlier: Earlier[] }>(user, "select public.reception_board($1, $2) as r",
    [c.org, c.facility]).then((b) => b.earlier);
  const close = async (user: string, visit: string) =>
    call<{ column: string }>(user, "select public.close_earlier_visit($1, $2, $3, $4) as r", [c.org, visit, await version(visit), key()]);
  const yesterday = (visit: string) => asSuperuser("update visits set ticket_date = ticket_date - 1 where id = $1", [visit]);
  return { ...c, reception, doctor, doctor2, arrive, callIn, earlier, close, yesterday };
}

describe("Visits to close (UAT-18)", () => {
  it("marks the doctor's own consultations left open, counts them on Today and lets the doctor close them", async () => {
    const c = await clinic("Qb-Mine");
    const mine = await c.arrive("Alpha");
    await c.callIn(mine, c.doctor.membership);
    const theirs = await c.arrive("Bravo");
    await c.callIn(theirs, c.doctor2.membership);
    const waiting = await c.arrive("Charlie");
    for (const v of [mine, theirs, waiting]) await c.yesterday(v);

    const list = await c.earlier(c.doctor.user);
    expect(list.find((e) => e.visit_id === mine)).toMatchObject({ column: "with_doctor", mine: true, with_name: "Daniel Tchoua" });
    expect(list.find((e) => e.visit_id === theirs)).toMatchObject({ mine: false, with_name: "Dora Ngo" });
    expect(list.find((e) => e.visit_id === waiting)).toMatchObject({ column: "checked_in", mine: false, with_name: null });

    // Today's tile for the doctor: their own visits to close.
    const today = await call<{ my_to_close?: number }>(c.doctor.user, "select public.today_board($1, $2) as r", [c.org, c.facility]);
    expect(today.my_to_close).toBe(1);

    expect(await c.close(c.doctor.user, mine)).toMatchObject({ column: "done" });
    const row = await asSuperuser<{ status: string; outcome: string; closed_by: string }>(
      "select status, outcome, closed_by from visits where id = $1", [mine]);
    expect(row.rows[0]).toEqual({ status: "clinically_closed", outcome: "left_open", closed_by: c.doctor.user });
    const audit = await asSuperuser<{ by: string }>(
      "select summary->>'by' as by from audit_events where entity_id = $1 and action = 'visit.close_earlier'", [mine]);
    expect(audit.rows).toEqual([{ by: "doctor" }]);

    // The desk still closes any of them; the audit says who.
    expect(await c.close(c.reception.user, theirs)).toMatchObject({ column: "done" });
    const desk = await asSuperuser<{ by: string }>(
      "select summary->>'by' as by from audit_events where entity_id = $1 and action = 'visit.close_earlier'", [theirs]);
    expect(desk.rows).toEqual([{ by: "desk" }]);
    expect((await c.earlier(c.reception.user)).map((e) => e.visit_id)).toEqual([waiting]);
    // Another clinic's doctor cannot.
    const other = await clinic("Qb-Mine-Other");
    await expect(asUser(other.doctor.user, "select public.close_earlier_visit($1, $2, $3, $4)",
      [c.org, waiting, await version(waiting), key()])).rejects.toThrow("PERMISSION_DENIED");
    await expect(asUser(other.doctor.user, "select public.close_earlier_visit($1, $2, $3, $4)",
      [other.org, waiting, await version(waiting), key()])).rejects.toThrow("NOT_FOUND");
  });
});

describe("Waiting now (UAT-23)", () => {
  it("counts the board's Checked in column: arrived and not yet with the doctor", async () => {
    const c = await clinic("Qb-Waiting");
    await c.arrive("Alpha");
    await c.arrive("Bravo");
    const seen = await c.arrive("Charlie");
    await c.callIn(seen, c.doctor.membership);
    const old = await c.arrive("Delta");
    await c.yesterday(old);
    const today = await call<{ waiting: { count: number } }>(c.reception.user, "select public.today_board($1, $2) as r",
      [c.org, c.facility]);
    expect(today.waiting.count).toBe(2);
    const board = await call<{ visits: { column: string }[] }>(c.reception.user, "select public.reception_board($1, $2) as r",
      [c.org, c.facility]);
    expect(board.visits.filter((v) => v.column === "checked_in" || v.column === "waiting")).toHaveLength(2);
    // The reception has no "my visits to close" tile.
    expect(today).not.toHaveProperty("my_to_close");
  });
});
