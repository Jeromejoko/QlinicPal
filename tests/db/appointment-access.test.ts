import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Future appointments, part 2 (docs/feature-specs/appointment-access.md): the next appointment in search results, and
// the patient's appointments (to come, and past ones). Synthetic people only.
const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Daniel Owona");
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carine Caisse");
  const patient = (family: string) =>
    call<{ patient_id: string }>(reception.user,
      "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $4) as r",
      [c.org, c.facility, family, key()]).then((r) => r.patient_id);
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
  return { ...c, reception, doctor, lab, cashier, patient, book };
}

describe("next appointment in search results", () => {
  it("gives each patient's soonest booked appointment from today on, with the doctor", async () => {
    const c = await clinic("Acc-Next");
    const alpha = await c.patient("Alpha");
    const bravo = await c.patient("Bravo");
    const charlie = await c.patient("Charlie");
    await c.book(alpha, 9);
    const soon = await c.book(alpha, 2);
    await c.book(alpha, 1, "cancelled");
    await c.book(alpha, -3);
    await c.book(bravo, -1);
    const rows = await call<{ patient_id: string; appointment_id: string; clinician_name: string }[]>(c.reception.user,
      "select public.next_appointments($1, $2) as r", [c.org, [alpha, bravo, charlie]]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ patient_id: alpha, appointment_id: soon, clinician_name: "Daniel Owona" });
  });

  it("people who cannot see appointments get nothing; another clinic is refused", async () => {
    const c = await clinic("Acc-Rights");
    const other = await clinic("Acc-Other");
    const alpha = await c.patient("Alpha");
    await c.book(alpha, 2);
    // The cashier finds patients but does not see appointments; the lab does not search patients.
    expect(await call(c.cashier.user, "select public.next_appointments($1, $2) as r", [c.org, [alpha]])).toEqual([]);
    await expect(call(c.lab.user, "select public.next_appointments($1, $2) as r", [c.org, [alpha]])).rejects.toThrow("PERMISSION_DENIED");
    await expect(call(other.reception.user, "select public.next_appointments($1, $2) as r", [c.org, [alpha]]))
      .rejects.toThrow("PERMISSION_DENIED");
    // Asking from one's own clinic for another clinic's patient finds nothing.
    expect(await call(other.reception.user, "select public.next_appointments($1, $2) as r", [other.org, [alpha]])).toEqual([]);
    const many = Array.from({ length: 101 }, () => alpha);
    await expect(call(c.reception.user, "select public.next_appointments($1, $2) as r", [c.org, many])).rejects.toThrow("INVALID_REQUEST");
  });
});

describe("the patient's appointments", () => {
  it("lists all appointments to come and the 20 most recent past ones, beyond a month back", async () => {
    const c = await clinic("Acc-List");
    const alpha = await c.patient("Alpha");
    const next = await c.book(alpha, 2);
    const later = await c.book(alpha, 40);
    const old = await c.book(alpha, -60, "no_show");
    const cancelled = await c.book(alpha, 5, "cancelled");
    for (let i = 0; i < 22; i += 1) await c.book(alpha, -100 - i, "no_show");
    const rows = await call<{ id: string; upcoming: boolean; status: string }[]>(c.reception.user,
      "select public.list_patient_appointments($1, $2) as r", [c.org, alpha]);
    const upcoming = rows.filter((r) => r.upcoming).map((r) => r.id);
    expect(upcoming).toEqual([next, later]);
    const past = rows.filter((r) => !r.upcoming);
    expect(past).toHaveLength(20);
    expect(past.map((r) => r.id)).toEqual(expect.arrayContaining([old, cancelled]));
    await expect(call(c.lab.user, "select public.list_patient_appointments($1, $2) as r", [c.org, alpha]))
      .rejects.toThrow("PERMISSION_DENIED");
  });
});
