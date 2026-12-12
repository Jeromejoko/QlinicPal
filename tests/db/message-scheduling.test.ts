import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asServiceRole, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// 11.03 part 2: planned reminders (notifications) and the rules that plan, move and cancel them. Synthetic people only.
interface Row { type: string; channel: string; sender: string | null; status: string; scheduled_at: Date; expires_at: Date;
  target_at: Date; cancel_reason: string | null; patient_id: string }
interface Appointment { id: string; status: string; starts_at: string; row_version: number }
interface FollowUp { id: string; row_version: number; due_on: string; appointment_id: string | null }
interface Listed { type: string; channel: string; sender: string | null; status: string; cancel_reason: string | null;
  target_at: string; scheduled_at: string; timezone: string }

/** A local date at the site, n days from today, as YYYY-MM-DD. */
const day = (n: number) => asSuperuser<{ d: string }>(
  "select to_char((now() at time zone 'Africa/Douala')::date + $1::int, 'YYYY-MM-DD') as d", [n]).then((r) => r.rows[0]!.d);
/** The UTC instant of a local time on a local date at the site (Africa/Douala is UTC+1, no summer time). */
const at = (date: string, time: string) => new Date(`${date}T${time}:00+01:00`).toISOString();
const iso = (d: Date) => d.toISOString();

const register = (user: string, org: string, facility: string, family: string) =>
  asUser<{ r: { patient_id: string } }>(user,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $4) as r",
    [org, facility, family, key()]).then((r) => r.rows[0]!.r.patient_id);
const version = (patient: string) =>
  asSuperuser<{ v: number }>("select row_version as v from patients where id = $1", [patient]).then((r) => r.rows[0]!.v);
const consent = async (user: string, org: string, patient: string, values: [string, string | null, string | null, string | null]) =>
  asUser(user, "select public.set_patient_message_consent($1, $2, $3, $4, $5, $6, $7, $8)",
    [org, patient, await version(patient), ...values, key()]);
const WHATSAPP: [string, string, string, string] = ["yes", "whatsapp", "+237677001122", "fr"];
const book = (user: string, org: string, facility: string, patient: string, member: string, startsAt: string) =>
  asUser<{ r: Appointment }>(user, "select public.book_appointment($1, $2, $3, $4, $5, 'consultation', null, $6) as r",
    [org, facility, patient, member, startsAt, key()]).then((r) => r.rows[0]!.r);
const reschedule = (user: string, org: string, a: Appointment, member: string, startsAt: string) =>
  asUser<{ r: Appointment }>(user, "select public.reschedule_appointment($1, $2, $3, $4, $5, $6) as r",
    [org, a.id, a.row_version, member, startsAt, key()]).then((r) => r.rows[0]!.r);
const cancel = (user: string, org: string, a: Appointment) =>
  asUser<{ r: Appointment }>(user, "select public.cancel_appointment($1, $2, $3, 'patient_request', $4) as r",
    [org, a.id, a.row_version, key()]).then((r) => r.rows[0]!.r);
const settings = (user: string, org: string, values: [boolean, boolean, boolean, boolean, string]) =>
  asSuperuser<{ v: number }>("select row_version as v from organizations where id = $1", [org]).then((r) =>
    asUser(user, "select public.update_message_settings($1, $2, $3, $4, $5, $6, $7, $8)", [org, r.rows[0]!.v, ...values, key()]));

/** Every reminder of an appointment or follow-up, oldest plan first. */
const rows = (column: "appointment_id" | "follow_up_id", id: string) => asSuperuser<Row>(
  `select type, channel, sender, status, scheduled_at, expires_at, target_at, cancel_reason, patient_id from notifications
    where ${column} = $1 order by created_at, type`, [id]).then((r) => r.rows);
const planned = async (column: "appointment_id" | "follow_up_id", id: string) =>
  (await rows(column, id)).filter((r) => r.status === "scheduled")
    .map((r) => ({ type: r.type, channel: r.channel, sender: r.sender, at: iso(r.scheduled_at) }))
    .sort((a, b) => a.type.localeCompare(b.type));
const cancelled = async (column: "appointment_id" | "follow_up_id", id: string) =>
  (await rows(column, id)).filter((r) => r.status === "cancelled").map((r) => [r.type, r.cancel_reason])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Dr Daniel");
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  await asUser(reception.user, "select public.set_clinician_schedule($1, $2, $3, null, 20, $4, $5)",
    [c.org, c.facility, doctor.membership,
     JSON.stringify([1, 2, 3, 4, 5, 6, 7].map((d) => ({ day: d, start: "07:00", end: "12:00" }))), key()]);
  const a = await register(reception.user, c.org, c.facility, "Alpha");
  return { ...c, reception, doctor, lab, a };
}
type Clinic = Awaited<ReturnType<typeof clinic>>;
const bookA = (c: Clinic, startsAt: string, patient = c.a) => book(c.reception.user, c.org, c.facility, patient, c.doctor.membership, startsAt);

describe("the reminder rules, with a fixed 'now' (11.03 rules 2-5)", () => {
  // Wednesday 10 March 2027, 10:00 at the site.
  const NOW = "2027-03-10T10:00:00+01:00";
  const plan = (startsAt: string, channel = "whatsapp", now = NOW, options: [boolean, boolean, boolean, string] = [true, true, true, "18:00"]) =>
    asSuperuser<{ type: string; scheduled_at: Date; expires_at: Date }>(
      "select * from private.appointment_message_plan($1, $2, 'Africa/Douala', $3, $4, $5, $6, $7::time)",
      [startsAt, now, channel, ...options]).then((r) => r.rows.map((x) => [x.type, iso(x.scheduled_at)]));
  const recall = (due: string, now = NOW) =>
    asSuperuser<{ scheduled_at: Date; expires_at: Date }>("select * from private.recall_message_plan($1, $2, 'Africa/Douala')", [due, now])
      .then((r) => r.rows.map((x) => [iso(x.scheduled_at), iso(x.expires_at)]));

  it("plans a confirmation now, the evening before and one hour before", async () => {
    expect(await plan(at("2027-03-13", "09:00"))).toEqual([
      ["appointment_confirmation", at("2027-03-10", "10:00")],
      ["appointment_day_before", at("2027-03-12", "18:00")],
      ["appointment_hour_before", at("2027-03-13", "08:00")]]);
    // The clinic's evening time and switches are followed.
    expect(await plan(at("2027-03-13", "09:00"), "whatsapp", NOW, [false, true, false, "19:30"]))
      .toEqual([["appointment_day_before", at("2027-03-12", "19:30")]]);
  });

  it("skips what has passed, what is too close and quiet hours", async () => {
    // Today 12:00, booked at 10:00: only the confirmation (less than 3 hours ahead; the evening before has passed).
    expect(await plan(at("2027-03-10", "12:00"))).toEqual([["appointment_confirmation", at("2027-03-10", "10:00")]]);
    // Today 13:00: 3 hours ahead, so one hour before at 12:00.
    expect(await plan(at("2027-03-10", "13:00"))).toEqual([
      ["appointment_confirmation", at("2027-03-10", "10:00")], ["appointment_hour_before", at("2027-03-10", "12:00")]]);
    // 07:30 appointment: one hour before is 06:30, in quiet hours.
    expect(await plan(at("2027-03-13", "07:30"))).toEqual([
      ["appointment_confirmation", at("2027-03-10", "10:00")], ["appointment_day_before", at("2027-03-12", "18:00")]]);
    // Booked at 22:00 for tomorrow 08:00: the evening has passed; 07:00 is allowed.
    expect(await plan(at("2027-03-11", "08:00"), "whatsapp", "2027-03-10T22:00:00+01:00")).toEqual([
      ["appointment_confirmation", at("2027-03-10", "22:00")], ["appointment_hour_before", at("2027-03-11", "07:00")]]);
    // Nothing for the past.
    expect(await plan(at("2027-03-10", "09:00"))).toEqual([]);
  });

  it("a patient without WhatsApp goes on the call list the day before, from 08:00", async () => {
    expect(await plan(at("2027-03-13", "09:00"), "call")).toEqual([["appointment_day_before", at("2027-03-12", "08:00")]]);
    expect(await plan(at("2027-03-11", "09:00"), "call")).toEqual([["appointment_day_before", at("2027-03-10", "10:00")]]);
    expect(await plan(at("2027-03-10", "15:00"), "call")).toEqual([]);
    expect(await plan(at("2027-03-13", "09:00"), "call", NOW, [true, false, true, "18:00"])).toEqual([]);
  });

  it("recalls at 09:00 seven days before, else tomorrow; none under 2 days; ends with the follow-up date", async () => {
    expect(await recall("2027-03-30")).toEqual([[at("2027-03-23", "09:00"), at("2027-03-31", "00:00")]]);
    expect(await recall("2027-03-14")).toEqual([[at("2027-03-11", "09:00"), at("2027-03-15", "00:00")]]);
    expect(await recall("2027-03-12")).toEqual([[at("2027-03-11", "09:00"), at("2027-03-13", "00:00")]]);
    expect(await recall("2027-03-11")).toEqual([]);
  });
});

describe("appointment reminders follow the booking (11.03)", () => {
  it("booking plans them; moving re-plans with a new confirmation; cancelling and no-show cancel them", async () => {
    const c = await clinic("Notif-Book");
    await consent(c.reception.user, c.org, c.a, WHATSAPP);
    const d3 = await day(3);
    const appt = await bookA(c, at(d3, "09:00"));
    const first = await rows("appointment_id", appt.id);
    expect(first.map((r) => [r.type, r.channel, r.sender, r.status])).toEqual([
      ["appointment_confirmation", "whatsapp", "platform", "scheduled"],
      ["appointment_day_before", "whatsapp", "platform", "scheduled"],
      ["appointment_hour_before", "whatsapp", "platform", "scheduled"]]);
    expect(first.map((r) => iso(r.target_at))).toEqual([at(d3, "09:00"), at(d3, "09:00"), at(d3, "09:00")]);
    expect(iso(first[1]!.scheduled_at)).toBe(at(await day(2), "18:00"));
    expect(iso(first[2]!.scheduled_at)).toBe(at(d3, "08:00"));

    // Moved: the old ones are cancelled, a new set (with a new confirmation) is planned.
    const d4 = await day(4);
    const moved = await reschedule(c.reception.user, c.org, appt, c.doctor.membership, at(d4, "10:00"));
    expect(await cancelled("appointment_id", appt.id)).toEqual([
      ["appointment_confirmation", "appointment_moved"], ["appointment_day_before", "appointment_moved"],
      ["appointment_hour_before", "appointment_moved"]]);
    const now = await planned("appointment_id", appt.id);
    expect(now.map((r) => [r.type, r.at]).slice(1)).toEqual([
      ["appointment_day_before", at(await day(3), "18:00")], ["appointment_hour_before", at(d4, "09:00")]]);
    expect(now[0]!.type).toBe("appointment_confirmation");

    await cancel(c.reception.user, c.org, moved);
    expect(await planned("appointment_id", appt.id)).toEqual([]);
    expect((await cancelled("appointment_id", appt.id)).filter((r) => r[1] === "appointment_cancelled")).toHaveLength(3);

    // No-show (set directly here: the command needs a past appointment).
    const other = await bookA(c, at(d3, "10:00"));
    await asSuperuser("update appointments set status = 'no_show' where id = $1", [other.id]);
    expect(await cancelled("appointment_id", other.id)).toEqual([
      ["appointment_confirmation", "appointment_no_show"], ["appointment_day_before", "appointment_no_show"],
      ["appointment_hour_before", "appointment_no_show"]]);
  });

  it("nothing is planned without consent; a sent reminder is never planned twice", async () => {
    const c = await clinic("Notif-None");
    const d3 = await day(3);
    const appt = await bookA(c, at(d3, "09:00"));
    expect(await rows("appointment_id", appt.id)).toEqual([]); // not asked yet
    await consent(c.reception.user, c.org, c.a, ["no", null, null, null]);
    expect(await rows("appointment_id", appt.id)).toEqual([]);

    // Consent given later: reminders, but no confirmation for an old booking.
    await consent(c.reception.user, c.org, c.a, WHATSAPP);
    expect((await planned("appointment_id", appt.id)).map((r) => r.type)).toEqual(["appointment_day_before", "appointment_hour_before"]);

    // A reminder already sent stays; turning settings off and on does not plan it again.
    await asSuperuser("update notifications set status = 'sent', sent_at = now() where appointment_id = $1 and type = 'appointment_day_before'",
      [appt.id]);
    await settings(c.owner, c.org, [true, false, true, true, "18:00"]);
    await settings(c.owner, c.org, [true, true, true, true, "18:00"]);
    expect((await rows("appointment_id", appt.id)).map((r) => [r.type, r.status])).toEqual([
      ["appointment_day_before", "sent"], ["appointment_hour_before", "scheduled"]]);
  });

  it("opting out cancels; WhatsApp to no WhatsApp moves to the call list; back again", async () => {
    const c = await clinic("Notif-Opt");
    await consent(c.reception.user, c.org, c.a, WHATSAPP);
    const appt = await bookA(c, at(await day(3), "09:00"));

    await consent(c.reception.user, c.org, c.a, ["no", null, null, null]);
    expect(await planned("appointment_id", appt.id)).toEqual([]);
    expect((await cancelled("appointment_id", appt.id)).map((r) => r[1])).toEqual(["opted_out", "opted_out", "opted_out"]);

    await consent(c.reception.user, c.org, c.a, ["yes", "none", null, "fr"]);
    expect(await planned("appointment_id", appt.id)).toEqual([
      { type: "appointment_day_before", channel: "call", sender: null, at: at(await day(2), "08:00") }]);

    await consent(c.reception.user, c.org, c.a, WHATSAPP);
    expect((await planned("appointment_id", appt.id)).map((r) => [r.type, r.channel])).toEqual([
      ["appointment_day_before", "whatsapp"], ["appointment_hour_before", "whatsapp"]]);
    expect((await cancelled("appointment_id", appt.id)).filter((r) => r[1] === "consent_changed")).toEqual([
      ["appointment_day_before", "consent_changed"]]);
  });

  it("clinic settings switch reminders off and move the evening time", async () => {
    const c = await clinic("Notif-Settings");
    await consent(c.reception.user, c.org, c.a, WHATSAPP);
    const appt = await bookA(c, at(await day(3), "09:00"));
    await settings(c.owner, c.org, [true, true, false, true, "19:30"]);
    expect((await planned("appointment_id", appt.id)).filter((r) => r.type !== "appointment_confirmation")).toEqual([
      { type: "appointment_day_before", channel: "whatsapp", sender: "platform", at: at(await day(2), "19:30") }]);
    expect(await cancelled("appointment_id", appt.id)).toEqual([["appointment_hour_before", "settings_changed"]]);

    // A reminder already due but not sent yet stays when the rules run again, and keeps its time; switched off, it goes.
    await asSuperuser("update notifications set scheduled_at = now() - interval '5 minutes' where appointment_id = $1 and status = 'scheduled' and type = 'appointment_day_before'",
      [appt.id]);
    const due = (await rows("appointment_id", appt.id)).find((r) => r.status === "scheduled" && r.type === "appointment_day_before")!;
    await settings(c.owner, c.org, [true, true, false, true, "18:00"]);
    const still = (await rows("appointment_id", appt.id)).find((r) => r.status === "scheduled" && r.type === "appointment_day_before")!;
    expect(iso(still.scheduled_at)).toBe(iso(due.scheduled_at));
    await settings(c.owner, c.org, [true, false, false, true, "18:00"]);
    expect((await planned("appointment_id", appt.id)).map((r) => r.type)).toEqual(["appointment_confirmation"]);
    await settings(c.owner, c.org, [true, true, false, true, "19:30"]);

    // Confirmation off: a new booking gets none.
    await settings(c.owner, c.org, [false, true, false, true, "19:30"]);
    const next = await bookA(c, at(await day(5), "09:00"));
    expect((await planned("appointment_id", next.id)).map((r) => r.type)).toEqual(["appointment_day_before"]);
  });

  it("uses the clinic's own sender once it is active; the QlinicPal number otherwise", async () => {
    const c = await clinic("Notif-Sender");
    await consent(c.reception.user, c.org, c.a, WHATSAPP);
    const own = (status: string) => asServiceRole("select public.set_message_sender($1, 'own', '1098765432101', '2233445566778', 'Clinique Lumière', $2, null)",
      [c.org, status]);
    await own("pending");
    const pending = await bookA(c, at(await day(3), "09:00"));
    expect(new Set((await planned("appointment_id", pending.id)).map((r) => r.sender))).toEqual(new Set(["platform"]));
    await own("active");
    const active = await bookA(c, at(await day(4), "09:00"));
    expect(new Set((await planned("appointment_id", active.id)).map((r) => r.sender))).toEqual(new Set(["clinic"]));
  });

  it("a merged patient's reminders move to the record that is kept", async () => {
    const c = await clinic("Notif-Merge");
    const keep = await register(c.reception.user, c.org, c.facility, "Mbarga");
    await consent(c.reception.user, c.org, c.a, WHATSAPP);
    await consent(c.reception.user, c.org, keep, ["yes", "none", null, "fr"]);
    const appt = await bookA(c, at(await day(3), "09:00"));
    await asUser(c.doctor.user, "select public.merge_patients($1, $2, $3, $4, $5, 'Même personne', $6)",
      [c.org, keep, await version(keep), c.a, await version(c.a), key()]);
    expect((await cancelled("appointment_id", appt.id)).map((r) => r[1])).toEqual(["patient_merged", "patient_merged", "patient_merged"]);
    const now = (await rows("appointment_id", appt.id)).filter((r) => r.status === "scheduled");
    expect(now.map((r) => [r.type, r.channel, r.patient_id])).toEqual([["appointment_day_before", "call", keep]]);
  });
});

describe("follow-up recalls (11.03 rule 5)", () => {
  async function followUp(c: Clinic, dueOn: string) {
    const visit = await asUser<{ r: { id: string; row_version: number } }>(c.reception.user,
      "select public.check_in_patient($1, $2, $3, 'consultation', 'normal', 'doctor', null, null, $4) as r",
      [c.org, c.facility, c.a, key()]).then((r) => r.rows[0]!.r);
    const called = await asUser<{ r: { id: string; row_version: number } }>(c.doctor.user,
      "select public.move_visit($1, $2, $3, 'call', null, $4) as r", [c.org, visit.id, visit.row_version, key()]).then((r) => r.rows[0]!.r);
    return asUser<{ r: { follow_up: FollowUp } }>(c.doctor.user, "select public.close_visit($1, $2, $3, 'home', $4, null, null, $5) as r",
      [c.org, called.id, called.row_version, dueOn, key()]).then((r) => r.rows[0]!.r.follow_up);
  }
  const current = (id: string) => asSuperuser<FollowUp>("select id, row_version, due_on, appointment_id from follow_ups where id = $1", [id])
    .then((r) => r.rows[0]!);

  it("plans a recall; booking it cancels it, a cancelled booking brings it back, closing ends it", async () => {
    const c = await clinic("Notif-Recall");
    await consent(c.reception.user, c.org, c.a, WHATSAPP);
    const f = await followUp(c, await day(30));
    const recall = (await rows("follow_up_id", f.id))[0]!;
    expect(recall).toMatchObject({ type: "follow_up_recall", channel: "whatsapp", sender: "platform", status: "scheduled" });
    expect(iso(recall.scheduled_at)).toBe(at(await day(23), "09:00"));
    expect(iso(recall.expires_at)).toBe(at(await day(31), "00:00"));
    expect(iso(recall.target_at)).toBe(at(await day(30), "00:00"));

    const booked = await asUser<{ r: { appointment: Appointment } }>(c.reception.user,
      "select public.book_follow_up($1, $2, $3, $4, $5, $6) as r",
      [c.org, f.id, (await current(f.id)).row_version, c.doctor.membership, at(await day(30), "09:00"), key()]).then((r) => r.rows[0]!.r);
    expect(await planned("follow_up_id", f.id)).toEqual([]);
    expect(await cancelled("follow_up_id", f.id)).toEqual([["follow_up_recall", "follow_up_booked"]]);

    const appt = await asSuperuser<Appointment>("select id, status, starts_at, row_version from appointments where id = $1",
      [booked.appointment.id]).then((r) => r.rows[0]!);
    await cancel(c.reception.user, c.org, appt);
    expect((await planned("follow_up_id", f.id)).map((r) => r.type)).toEqual(["follow_up_recall"]);

    // A recall already due stays as it is when the rules run again (they would now plan it for tomorrow).
    await asSuperuser("update notifications set scheduled_at = now() - interval '1 hour' where follow_up_id = $1 and status = 'scheduled'", [f.id]);
    const dueAt = (await planned("follow_up_id", f.id))[0]!.at;
    await settings(c.owner, c.org, [true, true, true, true, "19:00"]);
    expect((await planned("follow_up_id", f.id)).map((r) => r.at)).toEqual([dueAt]);

    await asUser(c.reception.user, "select public.close_follow_up($1, $2, $3, 'not_needed', $4)",
      [c.org, f.id, (await current(f.id)).row_version, key()]);
    expect(await planned("follow_up_id", f.id)).toEqual([]);
    expect((await cancelled("follow_up_id", f.id)).map((r) => r[1])).toEqual(["follow_up_booked", "follow_up_closed"]);
  });

  it("no recall when switched off, under 2 days away or without WhatsApp consent; call list otherwise", async () => {
    const c = await clinic("Notif-Recall-Off");
    const soon = await followUp(c, await day(1));
    await consent(c.reception.user, c.org, c.a, ["yes", "none", null, "en"]);
    expect(await rows("follow_up_id", soon.id)).toEqual([]);
    const later = await followUp(c, await day(14));
    expect(await planned("follow_up_id", later.id)).toEqual([
      { type: "follow_up_recall", channel: "call", sender: null, at: at(await day(7), "09:00") }]);
    await settings(c.owner, c.org, [true, true, true, false, "18:00"]);
    expect(await cancelled("follow_up_id", later.id)).toEqual([["follow_up_recall", "settings_changed"]]);
  });
});

describe("reading reminders and keeping them (11.03)", () => {
  it("those who read patients see a patient's reminders; others and other clinics are refused; never deleted", async () => {
    const c = await clinic("Notif-Read");
    const other = await clinic("Notif-Read-2");
    await consent(c.reception.user, c.org, c.a, WHATSAPP);
    const appt = await bookA(c, at(await day(3), "09:00"));
    const list = (user: string, org = c.org, patient = c.a) =>
      asUser<{ r: Listed[] }>(user, "select public.list_patient_notifications($1, $2) as r", [org, patient]).then((r) => r.rows[0]!.r);

    const seen = await list(c.reception.user);
    expect(seen.map((n) => [n.type, n.status, n.timezone])).toEqual([
      ["appointment_hour_before", "scheduled", "Africa/Douala"], ["appointment_day_before", "scheduled", "Africa/Douala"],
      ["appointment_confirmation", "scheduled", "Africa/Douala"]]);
    expect(Object.keys(seen[0]!).sort()).toEqual(["cancel_reason", "cancelled_at", "channel", "id", "scheduled_at", "sender", "sent_at",
      "sent_by", "status", "target_at", "timezone", "type"]);
    expect(await list(c.doctor.user)).toHaveLength(3);
    await expect(list(c.lab.user)).rejects.toThrow(/PERMISSION_DENIED/);
    await expect(list(other.owner)).rejects.toThrow(/PERMISSION_DENIED/);
    await expect(list(other.owner, other.org, c.a)).rejects.toThrow(/NOT_FOUND/);
    expect(await list(other.reception.user, other.org, other.a)).toEqual([]);

    // Direct reads follow the same rule.
    const direct = (user: string) => asUser<{ n: number }>(user, "select count(*)::int as n from notifications", []).then((r) => r.rows[0]!.n);
    expect(await direct(c.reception.user)).toBe(3);
    expect(await direct(c.lab.user)).toBe(0);
    expect(await direct(other.owner)).toBe(0);
    await expect(asUser(c.owner, "update notifications set status = 'cancelled'", [])).rejects.toThrow(/permission denied/);

    // A planned reminder whose time is over reads as expired.
    await asSuperuser("update notifications set scheduled_at = now() - interval '2 hours', expires_at = now() - interval '1 hour' where appointment_id = $1 and type = 'appointment_confirmation'",
      [appt.id]);
    expect((await list(c.reception.user)).find((n) => n.type === "appointment_confirmation")!.status).toBe("expired");

    await expect(asSuperuser("delete from notifications where appointment_id = $1", [appt.id])).rejects.toThrow(/FORBIDDEN/);
    // A row with a channel or sender that does not fit is refused.
    await expect(asSuperuser("update notifications set sender = 'platform', channel = 'call' where appointment_id = $1", [appt.id]))
      .rejects.toThrow(/check/);
  });
});
