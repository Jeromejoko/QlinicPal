import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Group 4: working hours (03.01), calendar (03.02), booking (03.03), moving and cancelling (03.04). Synthetic people only.
interface Appointment { id: string; status: string; starts_at: string; ends_at: string; membership_id: string; row_version: number;
  reschedule_count: number; visit_id: string | null; fits: boolean }
interface Block { day: number; start: string; end: string }

const register = (user: string, org: string, facility: string, family: string) =>
  asUser<{ r: { patient_id: string } }>(user,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $4) as r",
    [org, facility, family, key()]).then((r) => r.rows[0]!.r.patient_id);
const ALL_WEEK = (start: string, end: string): Block[] => [1, 2, 3, 4, 5, 6, 7].map((day) => ({ day, start, end }));
// Reception flow A: the length is the clinic's; the helper sets it first so these tests keep their per-call length.
const setSchedule = async (user: string, org: string, facility: string, member: string, version: number | null, slot: number, blocks: unknown) =>
  (await asSuperuser("update organizations set appointment_slot_minutes = $2 where id = $1 and $2 in (15, 20, 30, 45, 60)", [org, slot]),
  asUser<{ r: { row_version: number; outside_count: number; blocks: Block[] } }>(user,
    "select public.set_clinician_schedule($1, $2, $3, $4, $5, $6, $7) as r",
    [org, facility, member, version, slot, JSON.stringify(blocks), key()]).then((r) => r.rows[0]!.r));
const free = (user: string, org: string, facility: string, member: string, date: string) =>
  asUser<{ t: Date }>(user, "select t from public.list_free_slots($1, $2, $3, $4) t", [org, facility, member, date])
    .then((r) => r.rows.map((x) => x.t.toISOString()));
const book = (user: string, org: string, facility: string, patient: string, member: string, startsAt: string, type = "consultation",
  note: string | null = null, idem = key()) =>
  asUser<{ r: Appointment }>(user, "select public.book_appointment($1, $2, $3, $4, $5, $6, $7, $8) as r",
    [org, facility, patient, member, startsAt, type, note, idem]).then((r) => r.rows[0]!.r);
const reschedule = (user: string, org: string, a: Appointment, member: string, startsAt: string) =>
  asUser<{ r: Appointment }>(user, "select public.reschedule_appointment($1, $2, $3, $4, $5, $6) as r",
    [org, a.id, a.row_version, member, startsAt, key()]).then((r) => r.rows[0]!.r);
const cancel = (user: string, org: string, a: Appointment, reason = "patient_request") =>
  asUser<{ r: Appointment }>(user, "select public.cancel_appointment($1, $2, $3, $4, $5) as r",
    [org, a.id, a.row_version, reason, key()]).then((r) => r.rows[0]!.r);
const noShow = (user: string, org: string, a: Appointment) =>
  asUser<{ r: Appointment }>(user, "select public.mark_no_show($1, $2, $3, $4) as r", [org, a.id, a.row_version, key()])
    .then((r) => r.rows[0]!.r);
const arrive = (user: string, org: string, a: Appointment, priority = "normal") =>
  asUser<{ r: Appointment & { visit: { id: string; ticket_number: number; assigned_membership_id: string; visit_type: string } } }>(user,
    "select public.check_in_appointment($1, $2, $3, $4, 'doctor', null, $5) as r", [org, a.id, a.row_version, priority, key()])
    .then((r) => r.rows[0]!.r);
const calendar = (user: string, org: string, facility: string, date: string) =>
  asUser<{ r: { has_schedules: boolean; clinicians: { membership_id: string; blocks: unknown[]; free: string[]; off: string | null }[];
    appointments: (Appointment & { family_name: string; phone: string | null })[] } }>(user,
    "select public.get_day_calendar($1, $2, $3) as r", [org, facility, date]).then((r) => r.rows[0]!.r);

/** A local date at the site, n days from today, as YYYY-MM-DD. */
const day = (n: number) => asSuperuser<{ d: string }>(
  "select to_char((now() at time zone 'Africa/Douala')::date + $1::int, 'YYYY-MM-DD') as d", [n]).then((r) => r.rows[0]!.d);
/** The UTC instant of a local time on a local date at the site (Africa/Douala is UTC+1, no summer time). */
const at = (date: string, time: string) => new Date(`${date}T${time}:00+01:00`).toISOString();

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nadia Nurse");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Dr Daniel");
  const doctor2 = await addStaff(c.owner, c.org, ["doctor"], "Dr Eve");
  const a = await register(reception.user, c.org, c.facility, "Alpha");
  const b = await register(reception.user, c.org, c.facility, "Bravo");
  return { ...c, reception, nurse, doctor, doctor2, a, b };
}
/** Dr Daniel works every day 08:00-12:00 with 20-minute appointments. */
async function withHours(label: string) {
  const c = await clinic(label);
  await setSchedule(c.reception.user, c.org, c.facility, c.doctor.membership, null, 20, ALL_WEEK("08:00", "12:00"));
  await setSchedule(c.reception.user, c.org, c.facility, c.doctor2.membership, null, 30, ALL_WEEK("08:00", "12:00"));
  return c;
}

describe("working hours and days off (03.01)", () => {
  it("are checked and replaced as a whole week; free times follow them", async () => {
    const c = await clinic("Appt-Hours");
    const set = (version: number | null, slot: number, blocks: unknown) =>
      setSchedule(c.reception.user, c.org, c.facility, c.doctor.membership, version, slot, blocks);
    await expect(set(null, 20, [{ day: 1, start: "12:00", end: "08:00" }])).rejects.toThrow("INVALID_SCHEDULE");
    await expect(set(null, 20, [{ day: 8, start: "08:00", end: "12:00" }])).rejects.toThrow("INVALID_SCHEDULE");
    await expect(set(null, 20, [{ day: 1, start: "08:03", end: "12:00" }])).rejects.toThrow("INVALID_SCHEDULE");
    await expect(set(null, 7, [{ day: 1, start: "08:00", end: "12:00" }])).rejects.toThrow("INVALID_SLOT_LENGTH");
    await expect(set(null, 20, [{ day: 1, start: "08:00", end: "12:00" }, { day: 1, start: "11:00", end: "13:00" }]))
      .rejects.toThrow("SCHEDULE_OVERLAP");
    await expect(setSchedule(c.reception.user, c.org, c.facility, c.reception.membership, null, 20, []))
      .rejects.toThrow("UNKNOWN_CLINICIAN");
    const s = await set(null, 20, ALL_WEEK("08:00", "12:00"));
    expect(s.row_version).toBe(1);
    await expect(set(null, 20, [])).rejects.toThrow("CONFLICT");
    const d = await day(3);
    expect(await free(c.reception.user, c.org, c.facility, c.doctor.membership, d)).toHaveLength(12);
    await set(1, 30, [...ALL_WEEK("08:00", "10:00"), ...ALL_WEEK("14:00", "15:00")]);
    const slots = await free(c.reception.user, c.org, c.facility, c.doctor.membership, d);
    expect(slots).toEqual([at(d, "08:00"), at(d, "08:30"), at(d, "09:00"), at(d, "09:30"), at(d, "14:00"), at(d, "14:30")]);

    // The same person cannot work the same hours at a second site.
    const site2 = (await asSuperuser<{ id: string }>(
      "insert into facilities (organization_id, name, code) values ($1, 'Annexe Bonaberi', 'BNB') returning id", [c.org])).rows[0]!.id;
    await expect(setSchedule(c.reception.user, c.org, site2, c.doctor.membership, null, 20, [{ day: 1, start: "09:00", end: "11:00" }]))
      .rejects.toThrow("SCHEDULE_OVERLAP");
    await setSchedule(c.reception.user, c.org, site2, c.doctor.membership, null, 20, [{ day: 1, start: "10:00", end: "12:00" }]);
  });

  it("a day off removes free times; booked appointments stay and are counted", async () => {
    const c = await withHours("Appt-Off");
    const d = await day(4);
    const appt = await book(c.reception.user, c.org, c.facility, c.a, c.doctor.membership, at(d, "09:00"));
    const off = await asUser<{ r: { id: string; affected_count: number } }>(c.reception.user,
      "select public.add_time_off($1, $2, $3, $4, $5, 'training', $6) as r", [c.org, c.facility, c.doctor.membership, d, d, key()]);
    expect(off.rows[0]!.r.affected_count).toBe(1);
    expect(await free(c.reception.user, c.org, c.facility, c.doctor.membership, d)).toEqual([]);
    await expect(book(c.reception.user, c.org, c.facility, c.b, c.doctor.membership, at(d, "10:00"))).rejects.toThrow("CLINICIAN_OFF");
    const cal = await calendar(c.reception.user, c.org, c.facility, d);
    expect(cal.clinicians.find((x) => x.membership_id === c.doctor.membership)!.off).toBe("training");
    expect(cal.appointments.find((x) => x.id === appt.id)).toMatchObject({ status: "booked", fits: false });
    await expect(asUser(c.reception.user, "select public.add_time_off($1, $2, $3, $4, $5, 'leave', $6)",
      [c.org, c.facility, c.doctor.membership, await day(5), await day(4), key()])).rejects.toThrow("INVALID_DATES");
    await asUser(c.reception.user, "select public.remove_time_off($1, $2, $3, $4)", [c.org, c.facility, off.rows[0]!.r.id, key()]);
    expect(await free(c.reception.user, c.org, c.facility, c.doctor.membership, d)).toHaveLength(11);
  });
});

describe("booking, moving and cancelling (03.02-03.04)", () => {
  it("books only free times in working hours; no double booking of a doctor or a patient", async () => {
    const c = await withHours("Appt-Book");
    const d = await day(2);
    const idem = key();
    const a = await book(c.reception.user, c.org, c.facility, c.a, c.doctor.membership, at(d, "08:20"), "follow_up", "  Vient avec sa mère ", idem);
    expect(a).toMatchObject({ status: "booked", ends_at: expect.any(String), fits: true });
    expect(new Date(a.ends_at).toISOString()).toBe(at(d, "08:40"));
    // A retry with the same key gives the same appointment.
    expect((await book(c.reception.user, c.org, c.facility, c.a, c.doctor.membership, at(d, "08:20"), "follow_up", "  Vient avec sa mère ", idem)).id).toBe(a.id);
    await expect(book(c.reception.user, c.org, c.facility, c.b, c.doctor.membership, at(d, "08:20"))).rejects.toThrow("SLOT_TAKEN");
    await expect(book(c.reception.user, c.org, c.facility, c.b, c.doctor.membership, at(d, "08:30"))).rejects.toThrow("OUTSIDE_SCHEDULE");
    await expect(book(c.reception.user, c.org, c.facility, c.b, c.doctor.membership, at(d, "12:00"))).rejects.toThrow("OUTSIDE_SCHEDULE");
    // Dr Eve's 08:00-08:30 overlaps Alpha's 08:20-08:40 with Dr Daniel.
    await expect(book(c.reception.user, c.org, c.facility, c.a, c.doctor2.membership, at(d, "08:00"))).rejects.toThrow("PATIENT_BUSY");
    await expect(book(c.reception.user, c.org, c.facility, c.a, c.nurse.membership, at(d, "08:00"))).rejects.toThrow("OUTSIDE_SCHEDULE");
    await expect(book(c.reception.user, c.org, c.facility, c.a, c.reception.membership, at(d, "08:00"))).rejects.toThrow("UNKNOWN_CLINICIAN");
    await expect(book(c.reception.user, c.org, c.facility, c.b, c.doctor.membership, at(await day(-1), "08:00"))).rejects.toThrow("IN_THE_PAST");
    await expect(book(c.reception.user, c.org, c.facility, c.b, c.doctor.membership, at(await day(200), "08:00"))).rejects.toThrow("TOO_FAR_AHEAD");
    await expect(book(c.reception.user, c.org, c.facility, c.b, c.doctor.membership, at(d, "09:00"), "emergency")).rejects.toThrow("INVALID_VISIT_TYPE");
    await expect(book(c.reception.user, c.org, c.facility, c.b, c.doctor.membership, at(d, "09:00"), "consultation", "x".repeat(201)))
      .rejects.toThrow("NOTE_TOO_LONG");

    const cal = await calendar(c.nurse.user, c.org, c.facility, d);
    expect(cal.has_schedules).toBe(true);
    expect(cal.clinicians.map((x) => x.membership_id).sort()).toEqual([c.doctor.membership, c.doctor2.membership].sort());
    const daniel = cal.clinicians.find((x) => x.membership_id === c.doctor.membership)!;
    expect(daniel.free).toHaveLength(11);
    expect(cal.appointments).toEqual([expect.objectContaining({ id: a.id, family_name: "Alpha", note: "Vient avec sa mère" })]);
    // Audit: numbers and times, never names or the note.
    const audit = await asSuperuser<{ summary: Record<string, unknown> }>(
      "select summary from audit_events where entity_id = $1 and action = 'appointment.book'", [a.id]);
    expect(JSON.stringify(audit.rows[0]!.summary)).not.toMatch(/Alpha|mère/);
  });

  it("moving keeps one appointment and frees the old time; cancel and did-not-come", async () => {
    const c = await withHours("Appt-Move");
    const d = await day(3);
    let a = await book(c.reception.user, c.org, c.facility, c.a, c.doctor.membership, at(d, "09:00"));
    await expect(reschedule(c.reception.user, c.org, { ...a, row_version: 9 }, c.doctor.membership, at(d, "10:00"))).rejects.toThrow("CONFLICT");
    a = await reschedule(c.reception.user, c.org, a, c.doctor2.membership, at(d, "10:30"));
    expect(a).toMatchObject({ membership_id: c.doctor2.membership, reschedule_count: 1 });
    expect(await free(c.reception.user, c.org, c.facility, c.doctor.membership, d)).toContain(at(d, "09:00"));
    expect(await free(c.reception.user, c.org, c.facility, c.doctor2.membership, d)).not.toContain(at(d, "10:30"));
    // Moving within its own time is not a clash with itself.
    a = await reschedule(c.reception.user, c.org, a, c.doctor2.membership, at(d, "11:00"));
    const b = await book(c.reception.user, c.org, c.facility, c.b, c.doctor2.membership, at(d, "08:00"));
    await expect(reschedule(c.reception.user, c.org, a, c.doctor2.membership, at(d, "08:00"))).rejects.toThrow("SLOT_TAKEN");
    a = await cancel(c.reception.user, c.org, a, "clinic_request");
    expect(a.status).toBe("cancelled");
    await expect(cancel(c.reception.user, c.org, a)).rejects.toThrow("APPOINTMENT_CLOSED");
    await expect(reschedule(c.reception.user, c.org, a, c.doctor.membership, at(d, "08:00"))).rejects.toThrow("APPOINTMENT_CLOSED");
    expect(await free(c.reception.user, c.org, c.facility, c.doctor2.membership, d)).toContain(at(d, "11:00"));
    await expect(asUser(c.reception.user, "select public.cancel_appointment($1, $2, $3, 'bored', $4)", [c.org, b.id, b.row_version, key()]))
      .rejects.toThrow("INVALID_REQUEST");
    await expect(noShow(c.reception.user, c.org, b)).rejects.toThrow("TOO_EARLY");
    // An appointment whose time has passed (made directly, as booking in the past is refused).
    await asSuperuser("update appointments set starts_at = now() - interval '2 hours', ends_at = now() - interval '100 minutes' where id = $1", [b.id]);
    expect((await noShow(c.reception.user, c.org, b)).status).toBe("no_show");
    const events = await asSuperuser<{ event: string }>(
      "select event from appointment_events where appointment_id = $1 order by id", [a.id]);
    expect(events.rows.map((e) => e.event)).toEqual(["booked", "rescheduled", "rescheduled", "cancelled"]);
    await expect(asSuperuser("delete from appointment_events where appointment_id = $1", [a.id])).rejects.toThrow("APPEND_ONLY");
  });

  it("arrival opens a visit assigned to the booked doctor; only on the day; walk-ins and emergencies are never blocked", async () => {
    const c = await withHours("Appt-Arrive");
    const d = await day(1);
    const later = await book(c.reception.user, c.org, c.facility, c.b, c.doctor.membership, at(d, "08:00"));
    await expect(arrive(c.reception.user, c.org, later)).rejects.toThrow("NOT_TODAY");
    // Today's appointment (placed directly, as the free times of today depend on the clock).
    const today = (await asSuperuser<{ id: string; row_version: number }>(
      `insert into appointments (organization_id, facility_id, patient_id, membership_id, starts_at, ends_at, appointment_type)
       values ($1, $2, $3, $4, date_trunc('minute', now()), date_trunc('minute', now()) + interval '20 minutes', 'follow_up')
       returning id, row_version`, [c.org, c.facility, c.a, c.doctor.membership])).rows[0]!;
    const r = await arrive(c.reception.user, c.org, { id: today.id, row_version: today.row_version } as Appointment);
    expect(r).toMatchObject({ status: "checked_in", visit_id: r.visit.id });
    expect(r.visit).toMatchObject({ assigned_membership_id: c.doctor.membership, visit_type: "follow_up", ticket_number: 1 });
    const v = await asSuperuser<{ appointment_id: string }>("select appointment_id from visits where id = $1", [r.visit.id]);
    expect(v.rows[0]!.appointment_id).toBe(today.id);
    // Bravo, booked for tomorrow, walks in today as an emergency: nothing stops it.
    const walkIn = await asUser<{ r: { ticket_number: number } }>(c.reception.user,
      "select public.check_in_patient($1, $2, $3, 'emergency', 'urgent', 'doctor', null, null, $4) as r", [c.org, c.facility, c.b, key()]);
    expect(walkIn.rows[0]!.r.ticket_number).toBe(2);
    // A patient's own list shows both.
    const list = await asUser<{ r: { id: string; status: string; clinician_name: string }[] }>(c.nurse.user,
      "select public.list_patient_appointments($1, $2) as r", [c.org, c.b]);
    expect(list.rows[0]!.r).toEqual([expect.objectContaining({ id: later.id, status: "booked", clinician_name: "Dr Daniel" })]);
  });

  it("a merged patient's appointments move to the record that is kept", async () => {
    const c = await withHours("Appt-Merge");
    const a = await book(c.reception.user, c.org, c.facility, c.b, c.doctor.membership, at(await day(2), "08:00"));
    const v = (id: string) => asSuperuser<{ row_version: number }>("select row_version from patients where id = $1", [id]).then((r) => r.rows[0]!.row_version);
    await asUser(c.owner, "select public.merge_patients($1, $2, $3, $4, $5, 'Doublon créé à l''accueil', $6)",
      [c.org, c.a, await v(c.a), c.b, await v(c.b), key()]);
    const moved = await asSuperuser<{ patient_id: string }>("select patient_id from appointments where id = $1", [a.id]);
    expect(moved.rows[0]!.patient_id).toBe(c.a);
    await expect(book(c.reception.user, c.org, c.facility, c.b, c.doctor.membership, at(await day(2), "09:00"))).rejects.toThrow("PATIENT_MERGED");
  });

  it("roles: the owner books too (ADR 0006); the clinic admin books too (task 23); cashier and lab see nothing; other sites and clinics are refused", async () => {
    const c = await withHours("Appt-Roles");
    const d = await day(2);
    const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carl Cashier");
    const admin = await addStaff(c.owner, c.org, ["clinic_admin"], "Ada Admin");
    const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Lab");
    expect((await calendar(c.owner, c.org, c.facility, d)).clinicians).toHaveLength(2);
    expect((await book(c.owner, c.org, c.facility, c.a, c.doctor.membership, at(d, "09:00"))).status).toBe("booked");
    expect((await calendar(admin.user, c.org, c.facility, d)).clinicians).toHaveLength(2);
    expect((await book(admin.user, c.org, c.facility, c.b, c.doctor.membership, at(d, "10:00"))).status).toBe("booked");
    for (const who of [cashier, lab]) {
      await expect(calendar(who.user, c.org, c.facility, d)).rejects.toThrow("PERMISSION_DENIED");
      await expect(book(who.user, c.org, c.facility, c.a, c.doctor.membership, at(d, "08:00"))).rejects.toThrow("PERMISSION_DENIED");
      await expect(setSchedule(who.user, c.org, c.facility, c.doctor.membership, 1, 20, [])).rejects.toThrow("PERMISSION_DENIED");
    }
    const a = await book(c.doctor.user, c.org, c.facility, c.a, c.doctor.membership, at(d, "08:00"));
    await asSuperuser("update memberships set all_facilities = false where id = $1", [c.reception.membership]);
    await expect(calendar(c.reception.user, c.org, c.facility, d)).rejects.toThrow("PERMISSION_DENIED");
    await expect(cancel(c.reception.user, c.org, a)).rejects.toThrow("PERMISSION_DENIED");
    const other = await clinic("Appt-Roles-B");
    await expect(calendar(other.reception.user, c.org, c.facility, d)).rejects.toThrow("PERMISSION_DENIED");
    await expect(cancel(other.reception.user, other.org, a)).rejects.toThrow("NOT_FOUND");
    await expect(book(other.reception.user, other.org, other.facility, c.a, other.doctor.membership, at(d, "08:00"))).rejects.toThrow();
    for (const table of ["appointments", "clinician_schedules", "clinician_time_off", "appointment_events"]) {
      await expect(asUser(c.doctor.user, `select * from ${table}`)).rejects.toThrow(/permission denied/);
    }
    const chain = await asSuperuser<{ ok: boolean }>("select private.verify_audit_chain($1) as ok", [c.org]);
    expect(chain.rows[0]!.ok).toBe(true);
  });
});

describe("calendar range for the grid (backlog task 16)", () => {
  it("lists a site's appointments over days, with cancelled ones and the visit's status, for one clinician or all", async () => {
    const c = await withHours("Appt-Range");
    const d1 = await day(1);
    const d2 = await day(2);
    const kept = await book(c.reception.user, c.org, c.facility, c.a, c.doctor.membership, at(d1, "08:00"));
    const dropped = await book(c.reception.user, c.org, c.facility, c.b, c.doctor.membership, at(d1, "08:20"));
    await cancel(c.reception.user, c.org, dropped);
    await book(c.reception.user, c.org, c.facility, c.b, c.doctor2.membership, at(d2, "09:00"));
    type Range = { timezone: string; appointments: { id: string; status: string; family_name: string; clinician_name: string;
      visit_status: string | null }[] };
    const range = (user: string, from: string, to: string, member: string | null = null) =>
      asUser<{ r: Range }>(user, "select public.list_calendar_range($1, $2, $3, $4, $5) as r",
        [c.org, c.facility, from, to, member]).then((r) => r.rows[0]!.r);

    const both = await range(c.nurse.user, d1, d2);
    expect(both.timezone).toBe("Africa/Douala");
    expect(both.appointments.map((a) => [a.family_name, a.status, a.clinician_name])).toEqual([
      ["Alpha", "booked", "Dr Daniel"], ["Bravo", "cancelled", "Dr Daniel"], ["Bravo", "booked", "Dr Eve"]]);
    expect((await range(c.reception.user, d1, d2, c.doctor2.membership)).appointments).toHaveLength(1);
    expect((await range(c.reception.user, d2, d2, c.doctor.membership)).appointments).toHaveLength(0);
    expect(both.appointments[0]!.visit_status).toBeNull();

    await expect(range(c.reception.user, d2, d1)).rejects.toThrow("INVALID_DATES");
    await expect(range(c.reception.user, d1, await day(60))).rejects.toThrow("INVALID_DATES");
    const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carl Caisse");
    await expect(range(cashier.user, d1, d2)).rejects.toThrow("PERMISSION_DENIED");
    const other = await createClinic("Appt-Range-Other");
    await expect(asUser(other.owner, "select public.list_calendar_range($1, $2, $3, $4, null)", [c.org, c.facility, d1, d2]))
      .rejects.toThrow(/PERMISSION_DENIED|NOT_FOUND/);
    expect(kept.status).toBe("booked");
  });
});
