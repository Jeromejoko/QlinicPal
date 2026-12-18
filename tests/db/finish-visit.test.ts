import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Finish visit (docs/feature-specs/finish-visit.md): the Lab and Pharmacy numbers after the doctor, a follow-up booked
// at a real time, and "Lab & meds" Done only once the tests are finished and the medicine given out. Synthetic people only.
interface Finished {
  status: string; after_lab: boolean; after_pharmacy: boolean; after_lab_label: string | null; after_pharmacy_label: string | null;
  left_queue_at: string | null; follow_up: { id: string; due_on: string; appointment_id: string | null; membership_id: string } | null;
  appointment: { id: string; appointment_type: string; membership_id: string; starts_at: string } | null;
}
interface BoardVisit { visit_id: string; column: string; after_lab_label: string | null; after_pharmacy_label: string | null;
  lab_done: boolean; meds_done: boolean }

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const version = async (visit: string) =>
  (await asSuperuser<{ v: number }>("select row_version as v from visits where id = $1", [visit])).rows[0]!.v;
const HB = { name: "Hémoglobine", section: "haematology", sample_type: "blood",
  parameters: [{ key: "hb", name: "Hb", kind: "number", unit: "g/dL", decimals: 1, ranges: [{ low: 11.5, high: 16.5 }] }] };
const NOTE = { complaint: "Fièvre", diagnoses: [{ code: null, label: "Fièvre isolée", certainty: "confirmed" }],
  prescriptions: [{ medicine: "Vitamine C", dose: "1 comprimé", frequency: "1 fois par jour" }] };

async function clinic(label: string) {
  const c = await createClinic(label);
  await asSuperuser("update public.organizations set payment_timing = 'after_visit' where id = $1", [c.org]);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Daniel Owona");
  const doctor2 = await addStaff(c.owner, c.org, ["doctor"], "Dora Ngo");
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  const pharmacist = await addStaff(c.owner, c.org, ["pharmacist", "inventory_officer"], "Paul Pharma");
  for (const d of [doctor, doctor2]) {
    await asUser(reception.user, "select public.set_clinician_schedule($1, $2, $3, null, 20, $4, $5)",
      [c.org, c.facility, d.membership, JSON.stringify([1, 2, 3, 4, 5, 6, 7].map((day) => ({ day, start: "00:00", end: "24:00" }))), key()]);
  }
  const hb = await call<{ id: string }>(lab.user, "select public.create_lab_test($1, $2, $3) as r", [c.org, JSON.stringify(HB), key()]);
  const pharmacy = await call<{ id: string }>(pharmacist.user,
    "select public.save_stock_location($1, $2, null, null, 'Pharmacie', 'pharmacy', null, false, $3) as r", [c.org, c.facility, key()]);
  // A consultation walk-in: Booked card, Check in (Unpaid), then the doctor takes them.
  const seen = async (family: string) => {
    const p = await call<{ patient_id: string }>(reception.user,
      "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $4) as r",
      [c.org, c.facility, family, key()]).then((r) => r.patient_id);
    const card = await call<{ walk_in_id: string }>(reception.user, "select public.add_walk_in_card($1, $2, $3, $4) as r",
      [c.org, c.facility, p, key()]);
    const v = await call<{ id: string }>(reception.user,
      "select public.arrive_visit($1, $2, null, null, $3, false, 'none', null, null, null, null, null, null, $4) as r",
      [c.org, c.facility, card.walk_in_id, key()]);
    await asUser(doctor.user, "select public.start_visit($1, $2, $3, $4)", [c.org, v.id, await version(v.id), key()]);
    return v.id;
  };
  const order = (visit: string) => call<{ id: string }>(doctor.user,
    "select public.create_lab_order($1, $2, 'walk_in', null, null, false, $3, $4) as r", [c.org, visit, [hb.id], key()]);
  const prescribe = async (visit: string) => {
    const n = await call<{ id: string; row_version: number }>(doctor.user, "select public.start_note($1, $2, 'consultation', $3) as r",
      [c.org, visit, key()]);
    return call<{ id: string }>(doctor.user, "select public.sign_note($1, $2, $3, $4, $5) as r",
      [c.org, n.id, n.row_version, JSON.stringify(NOTE), key()]).then((r) => r.id);
  };
  // Tomorrow at 10:00 at the site.
  const tomorrow10 = (await asSuperuser<{ t: string }>(
    `select to_char((((now() at time zone f.timezone)::date + 1) + time '10:00') at time zone f.timezone at time zone 'UTC',
                    'YYYY-MM-DD"T"HH24:MI:SS"Z"') as t from facilities f where f.id = $1`, [c.facility])).rows[0]!.t;
  return { ...c, reception, doctor, doctor2, lab, pharmacist, pharmacy: pharmacy.id, seen, order, prescribe, tomorrow10 };
}

type C = Awaited<ReturnType<typeof clinic>>;
const finish = async (user: string, c: C, visit: string,
  o: { lab?: boolean; pharmacy?: boolean; on?: string | null; at?: string | null; member?: string | null } = {}) =>
  call<Finished>(user, "select public.finish_visit($1, $2, $3, 'home', $4, $5, $6, $7, $8, $9, $10) as r",
    [c.org, visit, await version(visit), o.lab ?? false, o.pharmacy ?? false, o.on ?? null, o.at ?? null, o.member ?? null,
      o.at || o.on ? "Contrôle" : null, key()]);
const done = async (user: string, c: C, visit: string) =>
  call<{ left_queue_at: string | null }>(user, "select public.complete_after_visit($1, $2, $3, $4) as r",
    [c.org, visit, await version(visit), key()]);
const boardVisit = (c: C, visit: string) =>
  call<{ visits: BoardVisit[] }>(c.reception.user, "select public.reception_board($1, $2) as r", [c.org, c.facility])
    .then((b) => b.visits.find((v) => v.visit_id === visit));

describe("finish visit", () => {
  it("keeps the visit's ticket for Lab and Pharmacy (queue fixes), and books the follow-up at a real time", async () => {
    const c = await clinic("Fv-Numbers");
    // A lab walk-in has L-001 today; the consultation keeps its own C-001 all through the visit (no second number).
    const walkIn = await call<{ patient_id: string }>(c.reception.user,
      "select public.register_patient($1, $2, 'Lima', 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $3) as r",
      [c.org, c.facility, key()]).then((r) => r.patient_id);
    await asUser(c.reception.user, "select public.check_in_service($1, $2, $3, 'lab', false, $4)", [c.org, c.facility, walkIn, key()]);

    const v = await c.seen("Alpha");
    await c.order(v);
    await c.prescribe(v);
    // Only the doctor ends a consultation.
    await expect(finish(c.reception.user, c, v, { lab: true })).rejects.toThrow("PERMISSION_DENIED");
    // A follow-up time outside the doctor's day, or a date that does not match the time, is refused.
    await expect(finish(c.doctor.user, c, v, { at: c.tomorrow10, on: "2000-01-01" })).rejects.toThrow("INVALID_FOLLOW_UP_DATE");

    const f = await finish(c.doctor.user, c, v, { lab: true, pharmacy: true, at: c.tomorrow10, member: c.doctor2.membership });
    expect(f).toMatchObject({ status: "clinically_closed", after_lab: true, after_pharmacy: true, after_lab_label: "C-001",
      after_pharmacy_label: "C-001", left_queue_at: null });
    expect(f.appointment).toMatchObject({ appointment_type: "follow_up", membership_id: c.doctor2.membership });
    expect(new Date(f.appointment!.starts_at).toISOString()).toBe(c.tomorrow10.replace("Z", ".000Z"));
    expect(f.follow_up).toMatchObject({ appointment_id: f.appointment!.id, membership_id: c.doctor2.membership });
    const ev = await asSuperuser<{ event: string }>("select event from appointment_events where appointment_id = $1", [f.appointment!.id]);
    expect(ev.rows.map((r) => r.event)).toEqual(["booked"]);
    const audit = await asSuperuser<{ action: string; summary: Record<string, unknown> }>(
      "select action, summary from audit_events where organization_id = $1 and action = 'visit.finish'", [c.org]);
    expect(audit.rows[0]!.summary).toMatchObject({ lab: "C-001", pharmacy: "C-001", follow_up_booked: true });

    // The lab's order and the pharmacy's prescription carry the visit's ticket.
    const work = await call<{ orders: { service_label: string | null }[] }>(c.lab.user,
      "select public.list_lab_worklist($1, $2) as r", [c.org, c.facility]);
    expect(work.orders.map((o) => o.service_label)).toEqual(["C-001"]);
    const rx = await call<{ service_label: string | null }[]>(c.pharmacist.user, "select public.list_pharmacy_queue($1, $2) as r",
      [c.org, c.facility]);
    expect(rx.map((r) => r.service_label)).toEqual(["C-001"]);
  });

  it("a date only leaves a follow-up to book; no tags means the card leaves the board", async () => {
    const c = await clinic("Fv-DateOnly");
    const v = await c.seen("Bravo");
    const f = await finish(c.doctor.user, c, v, { on: c.tomorrow10.slice(0, 10) });
    expect(f.appointment).toBeNull();
    expect(f.follow_up).toMatchObject({ appointment_id: null, membership_id: c.doctor.membership });
    expect(f.after_lab_label).toBeNull();
    expect(f.left_queue_at).not.toBeNull();
    // A busy slot is refused and nothing is ended. (One patient at a time in the doctor's room.)
    const w = await c.seen("Charlie");
    await finish(c.doctor.user, c, w, { at: c.tomorrow10 });
    const other = await c.seen("Delta");
    await expect(finish(c.doctor.user, c, other, { at: c.tomorrow10 })).rejects.toThrow("SLOT_TAKEN");
    expect((await asSuperuser<{ status: string }>("select status from visits where id = $1", [other])).rows[0]!.status).toBe("in_care");
  });
});

describe("Lab & meds", () => {
  it("Done only once the tests are finished and the medicine given out", async () => {
    const c = await clinic("Fv-Done");
    const v = await c.seen("Echo");
    const order = await c.order(v);
    const note = await c.prescribe(v);
    await finish(c.doctor.user, c, v, { lab: true, pharmacy: true });
    expect(await boardVisit(c, v)).toMatchObject({ column: "after", after_lab_label: "C-001", after_pharmacy_label: "C-001",
      lab_done: false, meds_done: false });
    await expect(done(c.reception.user, c, v)).rejects.toThrow("NOT_COMPLETE");
    await expect(call(c.lab.user, "select public.clear_visit_tag($1, $2, 'lab', $3) as r", [c.org, v, key()]))
      .rejects.toThrow("NOT_COMPLETE");

    // The lab validates (the lab's own steps are tested elsewhere): Lab is complete, Meds not yet.
    type Item = { id: string; row_version: number };
    const detail = (r: { items: Item[] }) => r.items[0]!;
    let d = await call<{ items: Item[] }>(c.lab.user, "select public.collect_lab_samples($1, $2, $3, $4) as r",
      [c.org, order.id, [(await call<{ items: Item[] }>(c.lab.user, "select public.get_lab_order($1, $2) as r", [c.org, order.id])).items[0]!.id], key()]);
    d = await call(c.lab.user, "select public.enter_lab_result($1, $2, $3, $4, null, null, $5) as r",
      [c.org, detail(d).id, detail(d).row_version, JSON.stringify({ hb: 13.2 }), key()]);
    await asUser(c.lab.user, "select public.validate_lab_result($1, $2, $3, $4)", [c.org, detail(d).id, detail(d).row_version, key()]);
    expect(await boardVisit(c, v)).toMatchObject({ lab_done: true, meds_done: false });
    await expect(done(c.reception.user, c, v)).rejects.toThrow("NOT_COMPLETE");

    // The pharmacy closes the prescription (the patient declined the medicine).
    await asUser(c.pharmacist.user, "select public.dispense_prescription($1, $2, $3, $4, null, $5)",
      [c.org, note, c.pharmacy, JSON.stringify([{ index: 0, outcome: "declined" }]), key()]);
    expect(await boardVisit(c, v)).toMatchObject({ lab_done: true, meds_done: true });
    // Someone outside the board may not; the desk may.
    const outsider = await addStaff(c.owner, c.org, ["inventory_officer"], "Ivan Magasin");
    await expect(done(outsider.user, c, v)).rejects.toThrow("PERMISSION_DENIED");
    expect((await done(c.reception.user, c, v)).left_queue_at).not.toBeNull();
    expect(await boardVisit(c, v)).toBeUndefined();
    await expect(done(c.reception.user, c, v)).rejects.toThrow("INVALID_TRANSITION");
    const audit = await asSuperuser("select 1 from audit_events where organization_id = $1 and action = 'visit.after_done'", [c.org]);
    expect(audit.rowCount).toBe(1);
  });
});
