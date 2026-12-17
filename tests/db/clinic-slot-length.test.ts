import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Reception flow A (docs/feature-specs/reception-booking.md): one appointment length for the whole clinic.
// Synthetic people only.
type Block = { day: number; start: string; end: string };
const ALL_WEEK = (start: string, end: string): Block[] => [1, 2, 3, 4, 5, 6, 7].map((day) => ({ day, start, end }));
const day = (n: number) => asSuperuser<{ d: string }>(
  "select to_char((now() at time zone 'Africa/Douala')::date + $1::int, 'YYYY-MM-DD') as d", [n]).then((r) => r.rows[0]!.d);
const at = (date: string, time: string) => new Date(`${date}T${time}:00+01:00`).toISOString();
const setSlot = (user: string, org: string, minutes: number, idem = key()) =>
  asUser<{ r: { slot_minutes: number; outside_count: number } }>(user, "select public.set_appointment_slot_minutes($1, $2, $3) as r",
    [org, minutes, idem]).then((r) => r.rows[0]!.r);
const setSchedule = (user: string, org: string, facility: string, member: string, version: number | null, slot: number, blocks: Block[]) =>
  asUser<{ r: { row_version: number; slot_minutes: number } }>(user, "select public.set_clinician_schedule($1, $2, $3, $4, $5, $6, $7) as r",
    [org, facility, member, version, slot, JSON.stringify(blocks), key()]).then((r) => r.rows[0]!.r);
const free = (user: string, org: string, facility: string, member: string, date: string) =>
  asUser<{ t: Date }>(user, "select t from public.list_free_slots($1, $2, $3, $4) t", [org, facility, member, date])
    .then((r) => r.rows.map((x) => x.t.toISOString()));
const slotOf = (org: string) =>
  asSuperuser<{ m: number }>("select appointment_slot_minutes as m from organizations where id = $1", [org]).then((r) => r.rows[0]!.m);

async function clinic(label: string) {
  const c = await createClinic(label);
  await asSuperuser("update facilities set timezone = 'Africa/Douala' where id = $1", [c.facility]);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Dr Daniel");
  return { ...c, reception, doctor };
}

describe("one appointment length for the clinic", () => {
  it("new clinics start at 30 minutes", async () => {
    const r = await asSuperuser<{ d: string }>(
      "select column_default as d from information_schema.columns where table_name = 'organizations' and column_name = 'appointment_slot_minutes'");
    expect(r.rows[0]!.d).toBe("30");
  });

  it("the owner sets it; free times follow it; reception, other clinics and odd lengths are refused", async () => {
    const c = await clinic("Slot-Set");
    const idem = key();
    expect(await setSlot(c.owner, c.org, 30, idem)).toEqual({ slot_minutes: 30, outside_count: 0 });
    expect(await setSlot(c.owner, c.org, 30, idem)).toEqual({ slot_minutes: 30, outside_count: 0 });
    expect(await slotOf(c.org)).toBe(30);
    const audit = await asSuperuser("select summary from audit_events where organization_id = $1 and action = 'appointment.slot_length'", [c.org]);
    expect(audit.rows).toEqual([{ summary: { from: 20, to: 30 } }]);

    // Whatever length the caller sends, the person's schedule takes the clinic's.
    const s = await setSchedule(c.reception.user, c.org, c.facility, c.doctor.membership, null, 20, ALL_WEEK("08:00", "10:00"));
    expect(s.slot_minutes).toBe(30);
    const d = await day(3);
    expect(await free(c.reception.user, c.org, c.facility, c.doctor.membership, d))
      .toEqual([at(d, "08:00"), at(d, "08:30"), at(d, "09:00"), at(d, "09:30")]);

    await expect(setSlot(c.reception.user, c.org, 45)).rejects.toThrow(/PERMISSION_DENIED/);
    const other = await createClinic("Slot-Other");
    await expect(setSlot(other.owner, c.org, 45)).rejects.toThrow();
    for (const bad of [0, 25, 90]) await expect(setSlot(c.owner, c.org, bad)).rejects.toThrow(/INVALID_SLOT_LENGTH/);
    expect(await slotOf(c.org)).toBe(30);
  });

  it("is refused when someone's working block is shorter; a block shorter than the length cannot be saved", async () => {
    const c = await clinic("Slot-Short");
    await setSlot(c.owner, c.org, 45);
    const s = await setSchedule(c.reception.user, c.org, c.facility, c.doctor.membership, null, 45, ALL_WEEK("08:00", "08:45"));
    await expect(setSlot(c.owner, c.org, 60)).rejects.toThrow(/SLOT_LONGER_THAN_HOURS/);
    expect(await slotOf(c.org)).toBe(45);
    await expect(setSchedule(c.reception.user, c.org, c.facility, c.doctor.membership, s.row_version, 15, ALL_WEEK("08:00", "08:30")))
      .rejects.toThrow(/INVALID_SCHEDULE/);
  });

  it("booked appointments keep their times; those off the new slots are counted", async () => {
    const c = await clinic("Slot-Booked");
    await setSchedule(c.reception.user, c.org, c.facility, c.doctor.membership, null, 20, ALL_WEEK("08:00", "12:00"));
    const patient = await asUser<{ r: { patient_id: string } }>(c.reception.user,
      "select public.register_patient($1, $2, 'FICTIF', 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $3) as r",
      [c.org, c.facility, key()]).then((r) => r.rows[0]!.r.patient_id);
    const d = await day(2);
    const booked = await asUser<{ r: { id: string; starts_at: string } }>(c.reception.user,
      "select public.book_appointment($1, $2, $3, $4, $5, 'consultation', null, $6) as r",
      [c.org, c.facility, patient, c.doctor.membership, at(d, "08:20"), key()]).then((r) => r.rows[0]!.r);
    expect(await setSlot(c.owner, c.org, 30)).toEqual({ slot_minutes: 30, outside_count: 1 });
    const kept = await asSuperuser<{ s: Date; status: string }>("select starts_at as s, status from appointments where id = $1", [booked.id]);
    expect(kept.rows[0]).toEqual({ s: new Date(at(d, "08:20")), status: "booked" });
    expect(await free(c.reception.user, c.org, c.facility, c.doctor.membership, d)).not.toContain(at(d, "08:00"));
  });
});

describe("Incomplete patients (no address)", () => {
  it("lists only the clinic's own patients with no address; needs patient.read", async () => {
    const c = await clinic("Incomplete");
    const reg = (family: string, address: string | null) => asUser<{ r: { patient_id: string } }>(c.reception.user,
      "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, '+237699000111', null, $4, null, null, null, '[]', $5) as r",
      [c.org, c.facility, family, address, key()]).then((r) => r.rows[0]!.r.patient_id);
    const none = await reg("SANSADRESSE", null);
    const blank = await reg("BLANC", "   ");
    const full = await reg("COMPLET", "Rue Joss, Akwa");
    const other = await createClinic("Incomplete-Other");
    const otherPatient = await asUser<{ r: { patient_id: string } }>(other.owner,
      "select public.register_patient($1, $2, 'AILLEURS', 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $3) as r",
      [other.org, other.facility, key()]).then((r) => r.rows[0]!.r.patient_id);
    const list = (user: string, org: string, ids: string[]) =>
      asUser<{ id: string }>(user, "select id from public.incomplete_patients($1, $2) id", [org, ids]).then((r) => r.rows.map((x) => x.id).sort());
    expect(await list(c.reception.user, c.org, [none, blank, full, otherPatient])).toEqual([none, blank].sort());
    await expect(list(other.owner, c.org, [none])).rejects.toThrow();
    // The lab technician cannot read the patient directory, so cannot ask either.
    const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Lab Tech");
    await expect(list(lab.user, c.org, [none])).rejects.toThrow(/PERMISSION_DENIED/);
    const tooMany = Array.from({ length: 101 }, () => none);
    await expect(list(c.reception.user, c.org, tooMany)).rejects.toThrow(/INVALID_REQUEST/);
  });
});
