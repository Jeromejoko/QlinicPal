import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Queue board buttons (docs/feature-specs/queue-board-buttons.md): Send to doctor by the desk, the nurse or the doctor,
// the time vital signs were taken, and the note a cancel for "Other" needs. Synthetic people only.
interface BoardVisit { visit_id: string; column: string; has_vitals: boolean; vitals_at: string | null; with_name: string | null }

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const board = (user: string, org: string, facility: string) =>
  call<{ visits: BoardVisit[] }>(user, "select public.reception_board($1, $2) as r", [org, facility]);
const patient = (user: string, org: string, facility: string, family: string) =>
  call<{ patient_id: string }>(user,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $4) as r",
    [org, facility, family, key()]).then((r) => r.patient_id);
const version = (visit: string) =>
  asSuperuser<{ row_version: number }>("select row_version from visits where id = $1", [visit]).then((r) => r.rows[0]!.row_version);
const send = async (user: string, org: string, visit: string) =>
  call<{ status: string; with_membership_id: string }>(user, "select public.start_visit($1, $2, $3, $4) as r",
    [org, visit, await version(visit), key()]);

async function clinic(label: string) {
  const c = await createClinic(label);
  await asSuperuser("update public.organizations set payment_timing = 'after_visit' where id = $1", [c.org]);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Daniel Owona");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nadia Nurse");
  const pharmacist = await addStaff(c.owner, c.org, ["pharmacist"], "Paul Pharma");
  // A booked patient arrives (Unpaid): waiting for the doctor of the appointment.
  const arrive = async (family: string) => {
    const p = await patient(reception.user, c.org, c.facility, family);
    const { rows } = await asSuperuser<{ id: string; row_version: number }>(
      `insert into appointments (organization_id, facility_id, patient_id, membership_id, starts_at, ends_at, appointment_type)
       values ($1, $2, $3, $4, now(), now() + interval '20 minutes', 'consultation') returning id, row_version`,
      [c.org, c.facility, p, doctor.membership]);
    const v = await call<{ id: string }>(reception.user,
      "select public.arrive_visit($1, $2, $3, $4, null, false, 'none', null, null, null, null, null, null, $5) as r",
      [c.org, c.facility, rows[0]!.id, rows[0]!.row_version, key()]);
    return v.id;
  };
  return { ...c, reception, doctor, nurse, pharmacist, arrive };
}

describe("Send to doctor", () => {
  it("the desk sends to the booked doctor, without vital signs; the nurse may too; a doctor takes the patient", async () => {
    const c = await clinic("Qb-Send");
    const a = await c.arrive("Alpha");
    const b = await c.arrive("Bravo");
    const d = await c.arrive("Charlie");

    await expect(send(c.pharmacist.user, c.org, a)).rejects.toThrow("PERMISSION_DENIED");
    const sent = await send(c.reception.user, c.org, a);
    expect(sent).toMatchObject({ status: "in_care", with_membership_id: c.doctor.membership });
    const ev = await asSuperuser<{ details: { vitals: boolean; sent: boolean } }>(
      "select details from queue_events where visit_id = $1 and event = 'called'", [a]);
    expect(ev.rows[0]!.details).toMatchObject({ vitals: false, sent: true });

    // One patient at a time in the doctor's room (queue fixes): the next one waits until the doctor ends the first.
    await expect(send(c.nurse.user, c.org, b)).rejects.toThrow("DOCTOR_BUSY");
    let rows = (await board(c.reception.user, c.org, c.facility)).visits;
    expect(rows.map((r) => r.column)).toEqual(["with_doctor", "checked_in", "checked_in"]); // 03.08c: arrivals wait in Checked in
    expect(rows[0]!.with_name).toBe("Daniel Owona");
    // Twice is refused: the patient is already with the doctor.
    await expect(send(c.reception.user, c.org, a)).rejects.toThrow("INVALID_TRANSITION");
    const end = async (visit: string) => asUser(c.doctor.user,
      "select public.finish_visit($1, $2, $3, 'home', false, false, null, null, null, null, $4)", [c.org, visit, await version(visit), key()]);
    await end(a);

    expect(await send(c.nurse.user, c.org, b)).toMatchObject({ status: "in_care", with_membership_id: c.doctor.membership });
    await end(b);
    expect(await send(c.doctor.user, c.org, d)).toMatchObject({ with_membership_id: c.doctor.membership });
    const audit = await asSuperuser<{ details: { sent: boolean } }>(
      "select summary as details from audit_events where entity_id = $1 and action = 'visit.called'", [d]);
    expect(audit.rows[0]!.details.sent).toBe(false);
    rows = (await board(c.reception.user, c.org, c.facility)).visits;
    expect(rows.map((r) => r.column)).toEqual(["with_doctor"]);
  });

  it("the board says when vital signs were taken; struck-out ones do not count", async () => {
    const c = await clinic("Qb-Vitals");
    const v = await c.arrive("Delta");
    expect((await board(c.reception.user, c.org, c.facility)).visits[0]).toMatchObject({ has_vitals: false, vitals_at: null });
    await asUser(c.nurse.user, "select public.record_vital_signs($1, $2, $3, null, $4)",
      [c.org, v, JSON.stringify({ temperature: 37.1, pulse: 80 }), key()]);
    const row = (await board(c.reception.user, c.org, c.facility)).visits[0]!;
    expect(row.has_vitals).toBe(true);
    const saved = await asSuperuser<{ at: string }>("select max(recorded_at) as at from vital_signs where visit_id = $1", [v]);
    expect(new Date(row.vitals_at!).getTime()).toBe(new Date(saved.rows[0]!.at).getTime());
    await asSuperuser("update vital_signs set struck_at = now(), struck_by = recorded_by, struck_reason = 'Erreur' where visit_id = $1", [v]);
    expect((await board(c.reception.user, c.org, c.facility)).visits[0]).toMatchObject({ has_vitals: false, vitals_at: null });
  });
});

describe("Cancel with a reason", () => {
  it("'Other' needs a note, kept on the appointment's history and not in the audit", async () => {
    const c = await clinic("Qb-Cancel");
    const p = await patient(c.reception.user, c.org, c.facility, "Echo");
    const { rows } = await asSuperuser<{ id: string; row_version: number }>(
      `insert into appointments (organization_id, facility_id, patient_id, membership_id, starts_at, ends_at, appointment_type)
       values ($1, $2, $3, $4, now() + interval '2 days', now() + interval '2 days 20 minutes', 'consultation') returning id, row_version`,
      [c.org, c.facility, p, c.doctor.membership]);
    const a = rows[0]!;
    const cancel = (reason: string, note: string | null) =>
      call<{ status: string }>(c.reception.user, "select public.cancel_appointment($1, $2, $3, $4, $5, null, $6) as r",
        [c.org, a.id, a.row_version, reason, key(), note]);
    await expect(cancel("other", null)).rejects.toThrow("REASON_REQUIRED");
    await expect(cancel("other", "   ")).rejects.toThrow("REASON_REQUIRED");
    await expect(cancel("other", "x".repeat(301))).rejects.toThrow("INVALID_REQUEST");
    expect(await cancel("other", "Voyage imprévu")).toMatchObject({ status: "cancelled" });
    const ev = await asSuperuser<{ details: { reason: string; note: string } }>(
      "select details from appointment_events where appointment_id = $1 and event = 'cancelled'", [a.id]);
    expect(ev.rows[0]!.details).toMatchObject({ reason: "other", note: "Voyage imprévu" });
    const audit = await asSuperuser<{ details: Record<string, unknown> }>(
      "select summary as details from audit_events where entity_id = $1 and action = 'appointment.cancel'", [a.id]);
    expect(audit.rows[0]!.details).toMatchObject({ has_note: true });
    expect(JSON.stringify(audit.rows[0]!.details)).not.toContain("Voyage");
  });

  it("other reasons need no note (the old five-argument call still works)", async () => {
    const c = await clinic("Qb-Cancel2");
    const p = await patient(c.reception.user, c.org, c.facility, "Foxtrot");
    const { rows } = await asSuperuser<{ id: string; row_version: number }>(
      `insert into appointments (organization_id, facility_id, patient_id, membership_id, starts_at, ends_at, appointment_type)
       values ($1, $2, $3, $4, now() + interval '2 days', now() + interval '2 days 20 minutes', 'consultation') returning id, row_version`,
      [c.org, c.facility, p, c.doctor.membership]);
    expect(await call<{ status: string }>(c.reception.user, "select public.cancel_appointment($1, $2, $3, 'clinic_request', $4) as r",
      [c.org, rows[0]!.id, rows[0]!.row_version, key()])).toMatchObject({ status: "cancelled" });
  });
});
