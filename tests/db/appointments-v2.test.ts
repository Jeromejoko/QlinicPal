import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Appointments v2 (docs/feature-specs/appointments-v2.md): opening hours, the short-notice reminder rule, walk-ins in
// the calendar range. Synthetic people only.
type Block = { day: number; start: string; end: string };
const week = (start: string, end: string, days = [1, 2, 3, 4, 5]): Block[] => days.map((day) => ({ day, start, end }));
const facilityVersion = (facility: string) =>
  asSuperuser<{ v: number }>("select row_version as v from facilities where id = $1", [facility]).then((r) => r.rows[0]!.v);
const openingOf = (facility: string) =>
  asSuperuser<{ h: Block[] | null }>("select opening_hours as h from facilities where id = $1", [facility]).then((r) => r.rows[0]!.h);
const setHours = (user: string, org: string, facility: string, member: string, blocks: Block[], version: number | null = null) =>
  asUser<{ r: { row_version: number } }>(user, "select public.set_clinician_schedule($1, $2, $3, $4, 20, $5, $6) as r",
    [org, facility, member, version, JSON.stringify(blocks), key()]).then((r) => r.rows[0]!.r);
const setOpening = async (user: string, org: string, facility: string, hours: unknown) =>
  asUser<{ r: { opening_hours: Block[]; row_version: number } }>(user, "select public.set_opening_hours($1, $2, $3, $4, $5) as r",
    [org, facility, await facilityVersion(facility), JSON.stringify(hours), key()]).then((r) => r.rows[0]!.r);

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Dr Daniel");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nadia Nurse");
  return { ...c, reception, doctor, nurse };
}

describe("opening hours per site", () => {
  it("the owner sets them; reception may not; bad lists are refused", async () => {
    const c = await clinic("Opening-Set");
    const saved = await setOpening(c.owner, c.org, c.facility, [{ day: 3, start: "08:00", end: "17:00" }, { day: 1, start: "07:30", end: "18:00" }]);
    expect(saved.opening_hours).toEqual([{ day: 1, start: "07:30", end: "18:00" }, { day: 3, start: "08:00", end: "17:00" }]);
    expect(await openingOf(c.facility)).toEqual(saved.opening_hours);
    const audit = await asSuperuser("select 1 from audit_events where organization_id = $1 and action = 'facility.opening_hours'", [c.org]);
    expect(audit.rowCount).toBe(1);

    await expect(setOpening(c.reception.user, c.org, c.facility, week("08:00", "17:00"))).rejects.toThrow(/PERMISSION_DENIED/);
    for (const bad of [[], [{ day: 8, start: "08:00", end: "17:00" }], [{ day: 1, start: "17:00", end: "08:00" }],
      [{ day: 1, start: "08:00", end: "12:00" }, { day: 1, start: "13:00", end: "17:00" }], [{ day: 1, start: "8h", end: "17:00" }]]) {
      await expect(setOpening(c.owner, c.org, c.facility, bad)).rejects.toThrow(/INVALID_OPENING_HOURS/);
    }
    // Another clinic's owner cannot touch this site.
    const other = await createClinic("Opening-Other");
    await expect(asUser(other.owner, "select public.set_opening_hours($1, $2, $3, $4, $5)",
      [c.org, c.facility, await facilityVersion(c.facility), JSON.stringify(week("08:00", "17:00")), key()])).rejects.toThrow();
  });

  it("staff hours must fall inside the site's opening hours", async () => {
    const c = await clinic("Opening-Inside");
    await setOpening(c.owner, c.org, c.facility, week("08:00", "16:00"));
    // Inside: fine, also on the edges.
    const ok = await setHours(c.reception.user, c.org, c.facility, c.doctor.membership, week("08:00", "16:00", [1, 2]));
    // Too early, too late, or on a closed day (Saturday): refused.
    for (const bad of [week("07:30", "12:00", [1]), week("14:00", "16:30", [2]), week("09:00", "12:00", [6])]) {
      await expect(setHours(c.reception.user, c.org, c.facility, c.doctor.membership, bad, ok.row_version))
        .rejects.toThrow(/HOURS_OUTSIDE_OPENING/);
    }
    // The check holds whatever writes the row.
    await expect(asSuperuser("update clinician_schedules set blocks = $1 where membership_id = $2",
      [JSON.stringify(week("06:00", "12:00", [1])), c.doctor.membership])).rejects.toThrow(/HOURS_OUTSIDE_OPENING/);
    // Opening hours cannot shrink under someone's hours.
    await expect(setOpening(c.owner, c.org, c.facility, week("09:00", "16:00"))).rejects.toThrow(/STAFF_OUTSIDE_OPENING/);
    await expect(setOpening(c.owner, c.org, c.facility, week("08:00", "16:00", [1, 3, 4, 5]))).rejects.toThrow(/STAFF_OUTSIDE_OPENING/);
    expect(await openingOf(c.facility)).toEqual(week("08:00", "16:00"));
  });

  it("without opening hours, staff hours are not limited", async () => {
    const c = await clinic("Opening-None");
    expect(await openingOf(c.facility)).toBeNull();
    await setHours(c.reception.user, c.org, c.facility, c.doctor.membership, week("06:00", "22:00", [1, 6, 7]));
  });

  it("data migration: existing sites get opening hours that hold all their staff hours, staff hours untouched", async () => {
    const c = await clinic("Opening-Migrate");
    await setHours(c.reception.user, c.org, c.facility, c.doctor.membership,
      [{ day: 1, start: "08:00", end: "12:00" }, { day: 1, start: "14:00", end: "17:00" }, { day: 3, start: "09:00", end: "13:00" }]);
    await setHours(c.reception.user, c.org, c.facility, c.nurse.membership,
      [{ day: 1, start: "07:30", end: "11:00" }, { day: 6, start: "08:00", end: "24:00" }]);
    const before = await asSuperuser<{ blocks: Block[] }>("select blocks from clinician_schedules where facility_id = $1 order by membership_id", [c.facility]);

    // The same statement the migration ran, for this site.
    await asSuperuser(`update facilities f set opening_hours = private.opening_hours_from_staff(f.id)
      where f.id = $1 and f.opening_hours is null and private.opening_hours_from_staff(f.id) is not null`, [c.facility]);
    expect(await openingOf(c.facility)).toEqual([
      { day: 1, start: "07:30", end: "17:00" }, { day: 3, start: "09:00", end: "13:00" }, { day: 6, start: "08:00", end: "24:00" }]);
    const after = await asSuperuser<{ blocks: Block[] }>("select blocks from clinician_schedules where facility_id = $1 order by membership_id", [c.facility]);
    expect(after.rows).toEqual(before.rows);
    // Every existing schedule fits: saving it again is accepted.
    const v = await asSuperuser<{ v: number; blocks: Block[] }>("select row_version as v, blocks from clinician_schedules where membership_id = $1",
      [c.nurse.membership]);
    await setHours(c.reception.user, c.org, c.facility, c.nurse.membership, v.rows[0]!.blocks, v.rows[0]!.v);

    // A site where nobody has hours stays "not set".
    const empty = await createClinic("Opening-Empty");
    expect((await asSuperuser<{ h: unknown }>("select private.opening_hours_from_staff($1) as h", [empty.facility])).rows[0]!.h).toBeNull();
  });
});

describe("one reminder for a short-notice booking", () => {
  const NOW = "2027-03-10T10:00:00+01:00";
  const plan = (startsAt: string, bookedAt: string | null, channel = "whatsapp", confirmation = true) =>
    asSuperuser<{ type: string }>(
      "select * from private.appointment_message_plan($1, $2, 'Africa/Douala', $3, $4, true, true, '18:00'::time, $5)",
      [startsAt, NOW, channel, confirmation, bookedAt]).then((r) => r.rows.map((x) => x.type).sort());

  it("booked less than 24 h ahead: the confirmation only", async () => {
    // Tomorrow 09:00, booked now (23 h ahead).
    expect(await plan("2027-03-11T09:00:00+01:00", NOW)).toEqual(["appointment_confirmation"]);
    // Same day, 5 h ahead.
    expect(await plan("2027-03-10T15:00:00+01:00", NOW)).toEqual(["appointment_confirmation"]);
  });

  it("booked 24 h or more ahead: confirmation, evening-before and hour-before as before", async () => {
    expect(await plan("2027-03-11T11:00:00+01:00", NOW))
      .toEqual(["appointment_confirmation", "appointment_day_before", "appointment_hour_before"]);
  });

  it("old appointments (no booking time) keep the old rules; without a confirmation the reminders stay; calls unchanged", async () => {
    expect(await plan("2027-03-11T09:00:00+01:00", null))
      .toEqual(["appointment_confirmation", "appointment_day_before", "appointment_hour_before"]);
    expect(await plan("2027-03-11T09:00:00+01:00", NOW, "whatsapp", false)).toEqual(["appointment_day_before", "appointment_hour_before"]);
    expect(await plan("2027-03-11T09:00:00+01:00", NOW, "call")).toEqual(["appointment_day_before"]);
  });

  it("through booking: a short-notice appointment gets one message; existing duplicates are left alone", async () => {
    const c = await clinic("Short-Notice");
    await setHours(c.reception.user, c.org, c.facility, c.doctor.membership, week("00:00", "24:00", [1, 2, 3, 4, 5, 6, 7]));
    const patient = (await asUser<{ r: { patient_id: string } }>(c.reception.user,
      "select public.register_patient($1, $2, 'Shortnotice', 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $3) as r",
      [c.org, c.facility, key()])).rows[0]!.r.patient_id;
    const pv = (await asSuperuser<{ v: number }>("select row_version as v from patients where id = $1", [patient])).rows[0]!.v;
    await asUser(c.reception.user, "select public.set_patient_message_consent($1, $2, $3, 'yes', 'whatsapp', '+237677001122', 'fr', $4)",
      [c.org, patient, pv, key()]);
    // Six hours from now, on a 20-minute boundary.
    const soon = (await asSuperuser<{ t: string }>(
      "select to_char(date_bin('20 minutes', now() + interval '6 hours', '2000-01-01') at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') as t")).rows[0]!.t;
    const a = (await asUser<{ r: { id: string } }>(c.reception.user,
      "select public.book_appointment($1, $2, $3, $4, $5, 'consultation', null, $6) as r",
      [c.org, c.facility, patient, c.doctor.membership, soon, key()])).rows[0]!.r;
    const types = async () => (await asSuperuser<{ type: string }>(
      "select type from notifications where appointment_id = $1 and status = 'scheduled' order by type", [a.id])).rows.map((r) => r.type);
    expect(await types()).toEqual(["appointment_confirmation"]);

    // An appointment from before this change (no booking time) with both messages planned: a re-plan leaves them.
    await asSuperuser("update appointments set booked_at = null where id = $1", [a.id]);
    await asSuperuser(`insert into notifications (organization_id, facility_id, patient_id, type, appointment_id, target_at, channel,
        sender, scheduled_at, expires_at)
      select organization_id, facility_id, patient_id, 'appointment_day_before', id, starts_at, 'whatsapp', 'platform', now(), starts_at
      from appointments where id = $1`, [a.id]);
    await asSuperuser("select private.sync_appointment_messages($1, false)", [a.id]);
    // Without a booking time the old rules apply (20270122000001, rule 4): they also plan the hour-before reminder,
    // unless that hour falls in quiet hours (before 07:00 or from 21:00, Douala). That depends on when the test runs.
    const hourBefore = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Douala", hour: "2-digit", hourCycle: "h23" })
      .format(new Date(Date.parse(soon) - 3600_000)));
    expect(await types()).toEqual(["appointment_confirmation", "appointment_day_before",
      ...(hourBefore >= 7 && hourBefore < 21 ? ["appointment_hour_before"] : [])]);
  });
});

describe("walk-ins in the calendar range", () => {
  it("lists visits that did not come from an appointment, by check-in time, filtered by person", async () => {
    const c = await clinic("Walk-Ins");
    const patient = (await asUser<{ r: { patient_id: string } }>(c.reception.user,
      "select public.register_patient($1, $2, 'Walkin', 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $3) as r",
      [c.org, c.facility, key()])).rows[0]!.r.patient_id;
    const today = (await asSuperuser<{ d: string }>("select to_char((now() at time zone 'Africa/Douala')::date, 'YYYY-MM-DD') as d")).rows[0]!.d;
    const visit = (await asSuperuser<{ id: string }>(`insert into visits (organization_id, facility_id, patient_id, ticket_number, ticket_date,
        visit_type, priority, status, waiting_for, assigned_membership_id, created_by)
      select $1, $2, $3, 7, (now() at time zone 'Africa/Douala')::date, 'consultation', 'normal', 'checked_in', 'doctor', $4, $5
      returning id`, [c.org, c.facility, patient, c.doctor.membership, c.reception.user])).rows[0]!.id;
    const range = (user: string, who: string | null) => asUser<{ r: { walk_ins: { visit_id: string; ticket_number: number;
      status: string; membership_id: string; clinician_name: string; family_name: string }[]; opening_hours: unknown } }>(user,
      "select public.list_calendar_range($1, $2, $3, $3, $4) as r", [c.org, c.facility, today, who]).then((r) => r.rows[0]!.r);

    const all = await range(c.reception.user, null);
    expect(all.walk_ins).toEqual([expect.objectContaining({ visit_id: visit, ticket_number: 7, status: "checked_in",
      membership_id: c.doctor.membership, clinician_name: "Dr Daniel", family_name: "Walkin" })]);
    expect(all.opening_hours).toBeNull();
    expect((await range(c.reception.user, c.doctor.membership)).walk_ins).toHaveLength(1);
    expect((await range(c.reception.user, c.nurse.membership)).walk_ins).toHaveLength(0);
    // A cancelled visit is not shown.
    await asSuperuser("update visits set status = 'cancelled', cancelled_at = now(), cancel_reason = 'other' where id = $1", [visit]);
    expect((await range(c.reception.user, null)).walk_ins).toHaveLength(0);
    // Same rights as the calendar: a lab technician may not read it.
    const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
    await expect(range(lab.user, null)).rejects.toThrow(/PERMISSION_DENIED/);
  });
});
