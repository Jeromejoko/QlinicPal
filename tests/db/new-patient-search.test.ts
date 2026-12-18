import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Part D (docs/feature-specs/new-patient-search.md): confirm an appointment, and find appointments to come by phone,
// name or patient number. Synthetic people only.
const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Daniel Owona");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carine Caisse");
  const patient = (family: string, phone: string | null = null) =>
    call<{ patient_id: string; patient_number: string }>(reception.user,
      "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, $4, null, null, null, null, null, '[]', $5) as r",
      [c.org, c.facility, family, phone, key()]);
  // Written directly: booking rules are tested elsewhere.
  const book = async (patientId: string, days: number, status = "booked") => {
    const { rows } = await asSuperuser<{ id: string }>(
      `insert into appointments (organization_id, facility_id, patient_id, membership_id, starts_at, ends_at, appointment_type, status,
         cancel_reason)
       values ($1, $2, $3, $4, now() + make_interval(days => $5), now() + make_interval(days => $5) + interval '20 minutes',
               'consultation', $6, case when $6 = 'cancelled' then 'patient_request' end) returning id`,
      [c.org, c.facility, patientId, doctor.membership, days, status]);
    return rows[0]!.id;
  };
  const version = async (id: string) =>
    (await asSuperuser<{ v: number }>("select row_version as v from appointments where id = $1", [id])).rows[0]!.v;
  const search = (user: string, query: string, org = c.org) =>
    call<{ patient_id: string; patient_number: string; appointments: { id: string; clinician_name: string; confirmed_at: string | null }[] }[]>(
      user, "select public.search_upcoming_appointments($1, $2) as r", [org, query]);
  return { ...c, reception, doctor, cashier, patient, book, version, search };
}

const CONFIRM = "select public.confirm_appointment($1, $2, $3, $4) as r";

describe("appointment search", () => {
  it("finds a patient by phone, number or name, with their appointments to come only", async () => {
    const c = await clinic("Find-Search");
    const alpha = await c.patient("Alpha", "+237699001122");
    const bravo = await c.patient("Bravo", "+237677000000");
    const next = await c.book(alpha.patient_id, 2);
    const later = await c.book(alpha.patient_id, 9);
    await c.book(alpha.patient_id, -2);
    await c.book(alpha.patient_id, 3, "cancelled");

    const byPhone = await c.search(c.reception.user, "+237699001122");
    expect(byPhone).toHaveLength(1);
    expect(byPhone[0]!.patient_id).toBe(alpha.patient_id);
    expect(byPhone[0]!.appointments.map((a) => a.id)).toEqual([next, later]);
    expect(byPhone[0]!.appointments[0]!.clinician_name).toBe("Daniel Owona");
    expect((await c.search(c.reception.user, "699 00 11 22"))[0]!.patient_id).toBe(alpha.patient_id);
    expect((await c.search(c.reception.user, alpha.patient_number))[0]!.patient_id).toBe(alpha.patient_id);

    // A patient without anything to come is still found (to book them), after those with appointments.
    const both = await c.search(c.reception.user, "Synthia");
    expect(both.map((p) => p.patient_id)).toEqual([alpha.patient_id, bravo.patient_id]);
    expect(both[1]!.appointments).toEqual([]);
    expect(await c.search(c.reception.user, "Nobody")).toEqual([]);
    await expect(c.search(c.reception.user, "a")).rejects.toThrow("INVALID_REQUEST");
  });

  it("is for those who see appointments; another clinic's patients are never found", async () => {
    const c = await clinic("Find-Rights");
    const other = await clinic("Find-Other");
    await c.patient("Alpha", "+237699001133");
    await expect(c.search(c.cashier.user, "Alpha")).rejects.toThrow("PERMISSION_DENIED");
    await expect(c.search(other.reception.user, "Alpha")).rejects.toThrow("PERMISSION_DENIED");
    expect(await other.search(other.reception.user, "+237699001133")).toEqual([]);
  });
});

describe("confirm an appointment", () => {
  it("records who confirmed, once; a moved appointment is no longer confirmed", async () => {
    const c = await clinic("Find-Confirm");
    const alpha = await c.patient("Alpha", "+237699001144");
    const id = await c.book(alpha.patient_id, 2);
    const done = await call<{ confirmed_at: string | null; row_version: number }>(c.reception.user, CONFIRM,
      [c.org, id, await c.version(id), key()]);
    expect(done.confirmed_at).not.toBeNull();
    // Again for the same time: nothing changes.
    const again = await call<{ row_version: number }>(c.reception.user, CONFIRM, [c.org, id, done.row_version, key()]);
    expect(again.row_version).toBe(done.row_version);
    const events = await asSuperuser<{ event: string }>("select event from appointment_events where appointment_id = $1", [id]);
    expect(events.rows.map((e) => e.event)).toEqual(["confirmed"]);
    const audit = await asSuperuser<{ n: number }>(
      "select count(*)::int as n from audit_events where entity_id = $1 and action = 'appointment.confirm'", [id]);
    expect(audit.rows[0]!.n).toBe(1);
    expect((await c.search(c.reception.user, "+237699001144"))[0]!.appointments[0]!.confirmed_at).not.toBeNull();

    // Moved to another time: shown as booked again.
    await asSuperuser("update appointments set starts_at = starts_at + interval '1 day', ends_at = ends_at + interval '1 day' where id = $1", [id]);
    expect((await c.search(c.reception.user, "+237699001144"))[0]!.appointments[0]!.confirmed_at).toBeNull();
  });

  it("only booked appointments from today on, by those who manage appointments, with the right version", async () => {
    const c = await clinic("Find-Confirm-Rules");
    const other = await clinic("Find-Confirm-Other");
    const alpha = await c.patient("Alpha");
    const past = await c.book(alpha.patient_id, -2);
    const cancelled = await c.book(alpha.patient_id, 2, "cancelled");
    const next = await c.book(alpha.patient_id, 3);
    await expect(call(c.reception.user, CONFIRM, [c.org, past, await c.version(past), key()])).rejects.toThrow("APPOINTMENT_CLOSED");
    await expect(call(c.reception.user, CONFIRM, [c.org, cancelled, await c.version(cancelled), key()]))
      .rejects.toThrow("APPOINTMENT_CLOSED");
    await expect(call(c.reception.user, CONFIRM, [c.org, next, (await c.version(next)) + 1, key()])).rejects.toThrow("CONFLICT");
    await expect(call(c.cashier.user, CONFIRM, [c.org, next, await c.version(next), key()])).rejects.toThrow("PERMISSION_DENIED");
    await expect(call(other.reception.user, CONFIRM, [c.org, next, await c.version(next), key()])).rejects.toThrow("PERMISSION_DENIED");
    await expect(call(other.reception.user, CONFIRM, [other.org, next, await c.version(next), key()])).rejects.toThrow();
  });
});
