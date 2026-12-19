import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Synthetic people only.
const register = (user: string, org: string, facility: string, family: string) =>
  asUser<{ r: { patient_id: string; patient_number: string } }>(user,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $4) as r",
    [org, facility, family, key()]).then((r) => r.rows[0]!.r);

interface CheckIn { type?: string; priority?: string; waitingFor?: string; department?: string | null; assigned?: string | null; facility?: string }
interface Visit { id: string; ticket_number: number; status: string; waiting_for: string; priority: string; row_version: number;
  with_membership_id: string | null }
const checkIn = (user: string, org: string, facility: string, patient: string, c: CheckIn = {}, idem = key()) =>
  asUser<{ r: Visit }>(user, "select public.check_in_patient($1, $2, $3, $4, $5, $6, $7, $8, $9) as r",
    [org, c.facility ?? facility, patient, c.type ?? "consultation", c.priority ?? "normal", c.waitingFor ?? "triage",
     c.department ?? null, c.assigned ?? null, idem]).then((r) => r.rows[0]!.r);
const move = (user: string, org: string, visit: Visit, action: string, reason: string | null = null) =>
  asUser<{ r: Visit }>(user, "select public.move_visit($1, $2, $3, $4, $5, $6) as r",
    [org, visit.id, visit.row_version, action, reason, key()]).then((r) => r.rows[0]!.r);
// 03.12: ending a visit needs an outcome.
const close = (user: string, org: string, visit: Visit, outcome = "home") =>
  asUser<{ r: Visit }>(user, "select public.close_visit($1, $2, $3, $4, null, null, null, $5) as r",
    [org, visit.id, visit.row_version, outcome, key()]).then((r) => r.rows[0]!.r);
const queue = (user: string, org: string, facility: string) =>
  asUser<{ family_name: string; ticket_number: number; status: string; waiting_for: string; priority: string;
    with_name: string | null; assigned_name: string | null; department_name: string | null }>(user,
    "select * from public.list_queue($1, $2)", [org, facility]).then((r) => r.rows);

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nadia Nurse");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Dr Daniel");
  const a = await register(reception.user, c.org, c.facility, "Alpha");
  const b = await register(reception.user, c.org, c.facility, "Bravo");
  const d = await register(reception.user, c.org, c.facility, "Delta");
  return { ...c, reception, nurse, doctor, patients: { a: a.patient_id, b: b.patient_id, d: d.patient_id } };
}

describe("check-in and the queue (03.05-03.09)", () => {
  it("check-in opens a visit with a daily ticket; the queue puts urgent first, then by arrival", async () => {
    const c = await clinic("Q-Basic");
    const v1 = await checkIn(c.reception.user, c.org, c.facility, c.patients.a);
    const v2 = await checkIn(c.reception.user, c.org, c.facility, c.patients.b, { type: "follow_up", waitingFor: "doctor" });
    const v3 = await checkIn(c.reception.user, c.org, c.facility, c.patients.d, { type: "emergency", priority: "urgent" });
    expect([v1.ticket_number, v2.ticket_number, v3.ticket_number]).toEqual([1, 2, 3]);
    expect(v1).toMatchObject({ status: "checked_in", waiting_for: "triage", priority: "normal", row_version: 1 });
    expect((await queue(c.reception.user, c.org, c.facility)).map((q) => q.family_name)).toEqual(["Delta", "Alpha", "Bravo"]);

    const { rows } = await asSuperuser<{ action: string; summary: Record<string, unknown> }>(
      "select action, summary from audit_events where organization_id = $1 and entity_id = $2", [c.org, v1.id]);
    expect(rows).toEqual([{ action: "visit.check_in", summary: expect.objectContaining({ ticket: 1, visit_type: "consultation" }) }]);
    expect(JSON.stringify(rows)).not.toContain("Alpha");
    const events = await asSuperuser<{ event: string }>("select event from queue_events where visit_id = $1 and event <> 'moved'", [v1.id]);
    expect(events.rows.map((e) => e.event)).toEqual(["checked_in"]);
  });

  it("a patient cannot be checked in twice; a retry with the same key gives the same visit", async () => {
    const c = await clinic("Q-Twice");
    const idem = key();
    const v = await checkIn(c.reception.user, c.org, c.facility, c.patients.a, {}, idem);
    expect((await checkIn(c.reception.user, c.org, c.facility, c.patients.a, {}, idem)).id).toBe(v.id);
    await expect(checkIn(c.reception.user, c.org, c.facility, c.patients.a)).rejects.toThrow("ALREADY_CHECKED_IN");
    // Once the visit ends, the patient can come again.
    await move(c.reception.user, c.org, v, "cancel", "checked_in_by_mistake");
    await expect(checkIn(c.reception.user, c.org, c.facility, c.patients.a)).resolves.toMatchObject({ ticket_number: 2 });
  });

  it("assigns a department and a nurse or doctor of the site, and refuses anyone else", async () => {
    const c = await clinic("Q-Assign");
    const dept = (await asUser<{ r: { department_id: string } }>(c.owner, "select public.create_department($1, $2, $3, $4) as r",
      [c.org, c.facility, "Pédiatrie", key()])).rows[0]!.r.department_id;
    const v = await checkIn(c.reception.user, c.org, c.facility, c.patients.a, { department: dept, assigned: c.doctor.membership });
    expect((await queue(c.nurse.user, c.org, c.facility))[0]).toMatchObject({ department_name: "Pédiatrie", assigned_name: "Daniel" });
    await expect(checkIn(c.reception.user, c.org, c.facility, c.patients.b, { assigned: c.reception.membership })).rejects.toThrow("UNKNOWN_CLINICIAN");
    const other = await clinic("Q-Assign-B");
    await expect(checkIn(c.reception.user, c.org, c.facility, c.patients.b, { assigned: other.doctor.membership })).rejects.toThrow();
    await expect(checkIn(c.reception.user, c.org, c.facility, c.patients.b, { department: "00000000-0000-0000-0000-000000000000" }))
      .rejects.toThrow();

    // Owners may change the assignment and priority, not move patients through the queue.
    const changed = await asUser<{ r: Visit }>(c.owner, "select public.update_visit_assignment($1, $2, $3, 'urgent', null, $4, $5) as r",
      [c.org, v.id, 1, c.nurse.membership, key()]).then((r) => r.rows[0]!.r);
    expect(changed).toMatchObject({ priority: "urgent", row_version: 2 });
    await expect(asUser(c.owner, "select public.update_visit_assignment($1, $2, $3, 'normal', null, null, $4)", [c.org, v.id, 1, key()]))
      .rejects.toThrow("CONFLICT");
    await expect(move(c.owner, c.org, changed, "call")).rejects.toThrow("PERMISSION_DENIED");
  });

  it("follows the visit steps: nurse triage, doctor consultation, closure", async () => {
    const c = await clinic("Q-Flow");
    let v = await checkIn(c.reception.user, c.org, c.facility, c.patients.a);
    // Reception cannot take a patient into care, and a doctor's step cannot happen before triage.
    await expect(move(c.reception.user, c.org, v, "call")).rejects.toThrow("PERMISSION_DENIED");
    await expect(close(c.doctor.user, c.org, v)).rejects.toThrow("INVALID_TRANSITION");
    v = await move(c.nurse.user, c.org, v, "call");
    expect(v).toMatchObject({ status: "in_care", with_membership_id: c.nurse.membership });
    expect((await queue(c.reception.user, c.org, c.facility))[0]).toMatchObject({ status: "in_care", with_name: "Nadia Nurse" });
    await expect(close(c.nurse.user, c.org, v)).rejects.toThrow("INVALID_TRANSITION");
    await expect(move(c.nurse.user, c.org, v, "close")).rejects.toThrow("OUTCOME_REQUIRED");
    v = await move(c.nurse.user, c.org, v, "send_to_doctor");
    expect(v).toMatchObject({ status: "checked_in", waiting_for: "doctor", with_membership_id: null });
    await expect(move(c.nurse.user, c.org, v, "call")).rejects.toThrow("PERMISSION_DENIED");
    // A patient waiting for the doctor who leaves can still be marked as gone.
    expect((await move(c.reception.user, c.org, v, "cancel", "left_without_being_seen")).status).toBe("cancelled");
  });

  it("doctor calls, returns a patient who did not answer, calls again and closes", async () => {
    const c = await clinic("Q-Doctor");
    let v = await checkIn(c.reception.user, c.org, c.facility, c.patients.a, { waitingFor: "doctor" });
    v = await move(c.doctor.user, c.org, v, "call");
    v = await move(c.reception.user, c.org, v, "return");
    expect(v).toMatchObject({ status: "checked_in", waiting_for: "doctor" });
    v = await move(c.doctor.user, c.org, v, "call");
    await expect(move(c.doctor.user, c.org, v, "cancel", "other")).rejects.toThrow("INVALID_TRANSITION");
    v = await close(c.doctor.user, c.org, v);
    expect(v.status).toBe("clinically_closed");
    // Queue flow: ended today, the visit waits in "After the doctor" until someone closes it.
    expect((await queue(c.reception.user, c.org, c.facility)).map((r) => (r as unknown as { journey: string }).journey))
      .toEqual(["after_doctor"]);
    v = await asUser<{ r: typeof v }>(c.reception.user, "select public.advance_visit($1, $2, $3, false, $4) as r",
      [c.org, v.id, v.row_version, key()]).then((r) => r.rows[0]!.r);
    expect(await queue(c.reception.user, c.org, c.facility)).toEqual([]);
    await expect(move(c.doctor.user, c.org, v, "call")).rejects.toThrow("INVALID_TRANSITION");
    const events = await asSuperuser<{ event: string }>("select event from queue_events where visit_id = $1 and event <> 'moved' order by id", [v.id]);
    expect(events.rows.map((e) => e.event)).toEqual(["checked_in", "called", "returned_to_queue", "called", "closed", "left_queue"]);
    // Stale version: refused.
    await expect(asUser(c.doctor.user, "select public.move_visit($1, $2, 1, 'call', null, $3)", [c.org, v.id, key()])).rejects.toThrow("CONFLICT");
  });

  it("cancelling needs a reason and only happens before care", async () => {
    const c = await clinic("Q-Cancel");
    const v = await checkIn(c.reception.user, c.org, c.facility, c.patients.a);
    await expect(move(c.reception.user, c.org, v, "cancel")).rejects.toThrow("INVALID_REQUEST");
    await expect(move(c.reception.user, c.org, v, "cancel", "bored")).rejects.toThrow("INVALID_REQUEST");
    await expect(move(c.reception.user, c.org, v, "teleport")).rejects.toThrow("INVALID_REQUEST");
    expect((await move(c.reception.user, c.org, v, "cancel", "left_without_being_seen")).status).toBe("cancelled");
  });

  it("checks the visit type and the patient", async () => {
    const c = await clinic("Q-Checks");
    await expect(checkIn(c.reception.user, c.org, c.facility, c.patients.a, { type: "massage" })).rejects.toThrow("INVALID_VISIT_TYPE");
    await expect(checkIn(c.reception.user, c.org, c.facility, c.patients.a, { priority: "vip" })).rejects.toThrow("INVALID_REQUEST");
    await expect(checkIn(c.reception.user, c.org, c.facility, "00000000-0000-0000-0000-000000000000")).rejects.toThrow("NOT_FOUND");
    await asSuperuser("update patients set status = 'merged', merged_into_patient_id = $2 where id = $1", [c.patients.a, c.patients.b]);
    await expect(checkIn(c.reception.user, c.org, c.facility, c.patients.a)).rejects.toThrow("PATIENT_MERGED");
  });
});

describe("who can see and run the queue", () => {
  it("roles follow the permission table", async () => {
    const c = await clinic("Q-Roles");
    for (const role of ["cashier", "lab_technician", "inventory_officer"]) {
      const s = await addStaff(c.owner, c.org, [role], role);
      await expect(checkIn(s.user, c.org, c.facility, c.patients.a)).rejects.toThrow("PERMISSION_DENIED");
      await expect(queue(s.user, c.org, c.facility)).rejects.toThrow("PERMISSION_DENIED");
    }
    // ADR 0006: the owner checks patients in too.
    expect((await checkIn(c.owner, c.org, c.facility, c.patients.d)).ticket_number).toBeGreaterThan(0);
    expect(await queue(c.owner, c.org, c.facility)).toHaveLength(1);
    // Task 23: the clinic admin sees the queue and checks patients in.
    const admin = await addStaff(c.owner, c.org, ["clinic_admin"], "Ada Admin");
    expect(await queue(admin.user, c.org, c.facility)).toHaveLength(1);
    for (const s of [c.nurse, c.doctor]) {
      const v = await checkIn(s.user, c.org, c.facility, s === c.nurse ? c.patients.a : c.patients.b);
      expect(v.ticket_number).toBeGreaterThan(0);
    }
  });

  it("staff limited to another site cannot use this site's queue; other clinics see nothing", async () => {
    const c = await clinic("Q-Site");
    await asSuperuser("update memberships set all_facilities = false where id = $1", [c.reception.membership]);
    await expect(checkIn(c.reception.user, c.org, c.facility, c.patients.a)).rejects.toThrow("PERMISSION_DENIED");
    await expect(queue(c.reception.user, c.org, c.facility)).rejects.toThrow("PERMISSION_DENIED");
    const other = await clinic("Q-Site-B");
    const v = await checkIn(c.nurse.user, c.org, c.facility, c.patients.a);
    await expect(queue(other.reception.user, c.org, c.facility)).rejects.toThrow("PERMISSION_DENIED");
    await expect(checkIn(other.reception.user, other.org, other.facility, c.patients.a)).rejects.toThrow("NOT_FOUND");
    await expect(checkIn(other.reception.user, other.org, c.facility, other.patients.a)).rejects.toThrow();
    await expect(move(other.nurse.user, other.org, v, "call")).rejects.toThrow("NOT_FOUND");
    for (const table of ["visits", "queue_events"]) {
      await expect(asUser(c.nurse.user, `select * from ${table}`)).rejects.toThrow(/permission denied/);
    }
    await expect(asSuperuser("delete from queue_events where visit_id = $1", [v.id])).rejects.toThrow("APPEND_ONLY");
  });

  it("the patient's record shows the current visit", async () => {
    const c = await clinic("Q-Record");
    const v = await checkIn(c.reception.user, c.org, c.facility, c.patients.a, { priority: "urgent" });
    const { rows } = await asUser<{ r: { active_visit: Record<string, unknown> | null } }>(c.reception.user,
      "select public.open_patient_record($1, $2) as r", [c.org, c.patients.a]);
    expect(rows[0]!.r.active_visit).toMatchObject({ id: v.id, ticket_number: 1, status: "checked_in", priority: "urgent",
      facility_name: expect.any(String) });
    const none = await asUser<{ r: { active_visit: unknown } }>(c.reception.user, "select public.open_patient_record($1, $2) as r", [c.org, c.patients.b]);
    expect(none.rows[0]!.r.active_visit).toBeNull();
  });

  it("the audit chain stays intact through a whole visit", async () => {
    const c = await clinic("Q-Chain");
    let v = await checkIn(c.reception.user, c.org, c.facility, c.patients.a);
    v = await move(c.nurse.user, c.org, v, "call");
    v = await move(c.nurse.user, c.org, v, "send_to_doctor");
    v = await move(c.doctor.user, c.org, v, "call");
    await close(c.doctor.user, c.org, v);
    const { rows } = await asSuperuser<{ ok: boolean }>("select private.verify_audit_chain($1) as ok", [c.org]);
    expect(rows[0]!.ok).toBe(true);
  });
});
