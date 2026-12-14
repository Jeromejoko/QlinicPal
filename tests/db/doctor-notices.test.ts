import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asServiceRole, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

const RUN = randomUUID().slice(0, 8);

afterAll(async () => {
  await pool.end();
});

// Backlog task 19: the doctor's bell (their day and same-day changes) and the optional morning WhatsApp summary.
// Synthetic people and numbers only.
interface Notice { id: number; event: string; patient_name: string | null; by: string | null; removed: boolean; new: boolean }
interface Notices { clinician: boolean; appointments: { patient_name: string | null }[]; notices: Notice[]; unseen: number;
  latest_id: number | null; morning_summary: boolean }
interface Summary { message_id: string; phone: string; language: string; name: string; clinic_name: string; count: number;
  first_at: string; last_at: string }

const day = (n: number) => asSuperuser<{ d: string }>(
  "select to_char((now() at time zone 'Africa/Douala')::date + $1::int, 'YYYY-MM-DD') as d", [n]).then((r) => r.rows[0]!.d);
const at = (date: string, time: string) => new Date(`${date}T${time}:00+01:00`).toISOString();
const notices = (user: string, org: string, facility: string) =>
  asUser<{ r: Notices }>(user, "select public.list_my_notices($1, $2) as r", [org, facility]).then((r) => r.rows[0]!.r);
const claim = () => asServiceRole<{ r: Summary[] }>("select public.claim_day_summaries(200) as r").then((r) => r.rows[0]!.r);

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Dr Daniel Synth");
  const other = await addStaff(c.owner, c.org, ["doctor"], "Dr Other Synth");
  for (const d of [doctor, other]) {
    await asUser(reception.user, "select public.set_clinician_schedule($1, $2, $3, null, 20, $4, $5)",
      [c.org, c.facility, d.membership,
       JSON.stringify([1, 2, 3, 4, 5, 6, 7].map((n) => ({ day: n, start: "07:00", end: "12:00" }))), key()]);
  }
  const patient = await asUser<{ r: { patient_id: string } }>(reception.user,
    "select public.register_patient($1, $2, 'Ngo Testa', 'Hélène', 'female', null, 30, '+237699000123', null, null, null, null, null, '[]', $3) as r",
    [c.org, c.facility, key()]).then((r) => r.rows[0]!.r.patient_id);
  /** Booked for tomorrow (bookings in the past are refused), then put on today as if booked for later today. */
  const bookToday = async (who: { user: string }, membership: string, time = "09:00") => {
    const a = await asUser<{ r: { id: string; row_version: number } }>(who.user,
      "select public.book_appointment($1, $2, $3, $4, $5, 'consultation', null, $6) as r",
      [c.org, c.facility, patient, membership, at(await day(1), time), key()]).then((r) => r.rows[0]!.r);
    await asSuperuser("update appointments set starts_at = starts_at - interval '1 day', ends_at = ends_at - interval '1 day' where id = $1", [a.id]);
    return a;
  };
  const name = await asSuperuser<{ name: string }>("select name from organizations where id = $1", [c.org]).then((r) => r.rows[0]!.name);
  return { ...c, name, reception, doctor, other, patient, bookToday };
}

describe("doctor notices (backlog task 19)", () => {
  it("the bell shows today's appointments and same-day changes by others, and counts only the new ones", async () => {
    const c = await clinic("Notice-A");
    // Not a clinician: no bell.
    expect(await notices(c.reception.user, c.org, c.facility)).toEqual({ clinician: false });

    const first = await c.bookToday(c.reception, c.doctor.membership, "09:00");
    await c.bookToday(c.doctor, c.doctor.membership, "10:00"); // booked by the doctor: no notice
    await c.bookToday(c.reception, c.other.membership, "11:00"); // another doctor's
    // Booked for another day: not a same-day change.
    await asUser(c.reception.user, "select public.book_appointment($1, $2, $3, $4, $5, 'consultation', null, $6)",
      [c.org, c.facility, c.patient, c.doctor.membership, at(await day(2), "09:00"), key()]);

    let n = await notices(c.doctor.user, c.org, c.facility);
    expect(n.clinician).toBe(true);
    expect(n.appointments).toHaveLength(2);
    expect(n.appointments[0]!.patient_name).toBe("Hélène Ngo Testa");
    expect(n.notices.map((x) => [x.event, x.by, x.new])).toEqual([["booked", "Aline Reception", true]]);
    expect(n.unseen).toBe(1);

    await asUser(c.doctor.user, "select public.mark_notices_seen($1, $2, $3)", [c.org, c.facility, n.latest_id]);
    n = await notices(c.doctor.user, c.org, c.facility);
    expect(n.unseen).toBe(0);
    expect(n.notices[0]!.new).toBe(false);
    // Seen never goes backwards.
    await asUser(c.doctor.user, "select public.mark_notices_seen($1, $2, 0)", [c.org, c.facility]);
    expect((await notices(c.doctor.user, c.org, c.facility)).unseen).toBe(0);

    // Cancelled by reception, and one moved to the other doctor: two new notices; the move counts as removed.
    const moved = await c.bookToday(c.reception, c.doctor.membership, "11:20");
    await asUser(c.reception.user, "select public.cancel_appointment($1, $2, $3, 'patient_request', $4)",
      [c.org, first.id, first.row_version, key()]);
    // Moved from today to tomorrow (the real command): for this doctor it has left the day.
    const v = await asSuperuser<{ v: number }>("select row_version as v from appointments where id = $1", [moved.id]);
    await asUser(c.reception.user, "select public.reschedule_appointment($1, $2, $3, $4, $5, $6)",
      [c.org, moved.id, v.rows[0]!.v, c.doctor.membership, at(await day(1), "08:00"), key()]);
    n = await notices(c.doctor.user, c.org, c.facility);
    // Cancelled, and moved away (its "booked for today" no longer shows: it is not today any more).
    expect(n.unseen).toBe(2);
    expect(n.notices.filter((x) => x.new).map((x) => x.event).sort()).toEqual(["cancelled", "rescheduled"]);
    const moveNotice = n.notices.find((x) => x.event === "rescheduled");
    expect(moveNotice?.removed).toBe(true);
    // A move onto the other doctor's day (written as the command writes it) is an arrival for them, not removed.
    const later = await c.bookToday(c.reception, c.doctor.membership, "11:40");
    const today = (await asSuperuser<{ s: string }>("select starts_at::text as s from appointments where id = $1", [later.id])).rows[0]!.s;
    await asSuperuser(`insert into appointment_events (organization_id, facility_id, appointment_id, event, actor_user_id, details)
      values ($1, $2, $3, 'rescheduled', $4, jsonb_build_object('from', $5::timestamptz, 'to', $5::timestamptz,
        'from_membership_id', $6::uuid, 'to_membership_id', $7::uuid))`,
      [c.org, c.facility, later.id, c.reception.user, today, c.doctor.membership, c.other.membership]);
    const theirs = await notices(c.other.user, c.org, c.facility);
    expect(theirs.notices.find((x) => x.event === "rescheduled")?.removed).toBe(false);
  });

  it("isolation: another clinic's doctor sees nothing, and cannot mark or read this site", async () => {
    const c = await clinic("Notice-B");
    const d = await clinic("Notice-B2");
    await c.bookToday(c.reception, c.doctor.membership);
    await expect(notices(d.doctor.user, c.org, c.facility)).rejects.toThrow(/PERMISSION_DENIED/);
    await expect(asUser(d.doctor.user, "select public.mark_notices_seen($1, $2, 1)", [c.org, c.facility])).rejects.toThrow(/PERMISSION_DENIED/);
    await expect(asUser(c.reception.user, "select public.mark_notices_seen($1, $2, 1)", [c.org, c.facility])).rejects.toThrow(/PERMISSION_DENIED/);
    await expect(asUser(c.doctor.user, "select public.claim_day_summaries(10)")).rejects.toThrow(/permission denied/);
    await expect(asUser(c.doctor.user, "select * from staff_notice_settings")).rejects.toThrow(/permission denied/);
  });

  it("morning WhatsApp summary: only if the doctor and the clinic switch it on; counts and times, no names; once a day", async () => {
    const c = await clinic("Notice-C");
    await c.bookToday(c.reception, c.doctor.membership, "09:00");
    await c.bookToday(c.reception, c.doctor.membership, "10:40");
    // Summaries go from 07:00 at the site; pick a zone where it is past 07:00 now so the test does not depend on the clock.
    // Opening time is 07:00 at the site; make the test independent of the clock.
    await asSuperuser("update facilities set timezone = $1 where id = $2",
      [(await asSuperuser<{ tz: string }>(
        "select case when (now() at time zone 'Africa/Douala')::time >= '07:00' then 'Africa/Douala' else 'Asia/Tokyo' end as tz")).rows[0]!.tz,
       c.facility]);

    await expect(asUser(c.reception.user, "select public.save_my_day_summary($1, true, '+237677001122', $2)", [c.org, key()]))
      .rejects.toThrow(/PERMISSION_DENIED/);
    await expect(asUser(c.doctor.user, "select public.save_my_day_summary($1, true, null, $2)", [c.org, key()])).rejects.toThrow(/INVALID_PHONE/);
    await asUser(c.doctor.user, "select public.save_my_day_summary($1, true, '+237677001122', $2)", [c.org, key()]);
    expect((await asUser<{ r: { morning_summary: boolean; auto_send: boolean } }>(c.doctor.user,
      "select public.get_my_day_summary($1) as r", [c.org])).rows[0]!.r).toMatchObject({ morning_summary: true, auto_send: false });
    expect((await claim()).filter((j) => j.clinic_name === c.name)).toEqual([]); // clinic has not switched sending on

    await asUser(c.owner, "select public.set_auto_reminders($1, true, $2)", [c.org, key()]);
    const jobs = (await claim()).filter((j) => j.clinic_name === c.name);
    {
      expect(jobs).toHaveLength(1);
      expect(jobs[0]).toMatchObject({ phone: "+237677001122", language: "fr", name: "Dr Daniel Synth", count: 2 });
      expect(JSON.stringify(jobs[0])).not.toContain("Hélène");
      expect((await claim()).filter((j) => j.clinic_name === c.name)).toEqual([]); // once a day
      await asServiceRole("select public.finish_message($1, 'fake', $2, null)", [jobs[0]!.message_id, `FAKE-S1-${RUN}`]);
      const log = await asSuperuser<{ template: string; patient_id: string | null; recipient_membership_id: string; to_masked: string }>(
        "select template, patient_id, recipient_membership_id, to_masked from message_log where id = $1", [jobs[0]!.message_id]);
      expect(log.rows[0]).toMatchObject({ template: "doctor_day_summary", patient_id: null,
        recipient_membership_id: c.doctor.membership, to_masked: "+2376******22" });
    }
    const audit = await asSuperuser("select summary from audit_events where organization_id = $1 and action = 'staff.day_summary'", [c.org]);
    expect(JSON.stringify(audit.rows)).not.toContain("+237677001122");
  });
});
