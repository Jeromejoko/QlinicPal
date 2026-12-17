import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asServiceRole, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// 11.03 part 3: reminders sent by hand (wa.me) or by phone, undo, the owner's sending log, the monthly count.
// Synthetic people and numbers only.
interface Item { id: string; type: string; channel: string; status: string; first_name: string; phone: string | null;
  language: string; done_by: string | null; error_code: string | null; patient_number: string }
interface ToSend { clinic_name: string; site_phone: string | null; timezone: string; due: Item[]; done: Item[] }
interface Log { today: Record<string, number>; month: Record<string, number>; delivery_rate: number | null;
  failures: { type: string; channel: string; error_code: string }[] }

const day = (n: number) => asSuperuser<{ d: string }>(
  "select to_char((now() at time zone 'Africa/Douala')::date + $1::int, 'YYYY-MM-DD') as d", [n]).then((r) => r.rows[0]!.d);
const at = (date: string, time: string) => new Date(`${date}T${time}:00+01:00`).toISOString();

const register = (user: string, org: string, facility: string, family: string, given: string) =>
  asUser<{ r: { patient_id: string } }>(user,
    "select public.register_patient($1, $2, $3, $4, 'female', null, 30, '+237699000123', null, null, null, null, null, '[]', $5) as r",
    [org, facility, family, given, key()]).then((r) => r.rows[0]!.r.patient_id);
const version = (patient: string) =>
  asSuperuser<{ v: number }>("select row_version as v from patients where id = $1", [patient]).then((r) => r.rows[0]!.v);
const consent = async (user: string, org: string, patient: string, values: [string, string | null, string | null, string | null]) =>
  asUser(user, "select public.set_patient_message_consent($1, $2, $3, $4, $5, $6, $7, $8)",
    [org, patient, await version(patient), ...values, key()]);
const book = (user: string, org: string, facility: string, patient: string, member: string, startsAt: string) =>
  asUser<{ r: { id: string; row_version: number } }>(user,
    "select public.book_appointment($1, $2, $3, $4, $5, 'consultation', null, $6) as r",
    [org, facility, patient, member, startsAt, key()]).then((r) => r.rows[0]!.r);

const toSend = (user: string, c: Clinic, facility = c.facility) =>
  asUser<{ r: ToSend }>(user, "select public.list_messages_to_send($1, $2) as r", [c.org, facility]).then((r) => r.rows[0]!.r);
const mark = (user: string, c: Clinic, id: string, outcome: string, idem = key()) =>
  asUser<{ r: { id: string; status: string } }>(user, "select public.mark_message_sent($1, $2, $3, $4) as r",
    [c.org, id, outcome, idem]).then((r) => r.rows[0]!.r);
const undo = (user: string, c: Clinic, id: string) =>
  asUser<{ r: { id: string; status: string } }>(user, "select public.undo_message_sent($1, $2, $3) as r", [c.org, id, key()])
    .then((r) => r.rows[0]!.r);
const log = (user: string, c: Clinic) =>
  asUser<{ r: Log }>(user, "select public.get_message_log($1) as r", [c.org]).then((r) => r.rows[0]!.r);
/** Makes an appointment's planned reminders due now (their time has come). */
const makeDue = (appointment: string) =>
  asSuperuser("update notifications set scheduled_at = now() - interval '1 minute' where appointment_id = $1 and status = 'scheduled'",
    [appointment]);

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Dr Daniel");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carl Cashier");
  const admin = await addStaff(c.owner, c.org, ["clinic_admin"], "Ada Admin");
  await asUser(reception.user, "select public.set_clinician_schedule($1, $2, $3, null, 20, $4, $5)",
    [c.org, c.facility, doctor.membership,
     JSON.stringify([1, 2, 3, 4, 5, 6, 7].map((d) => ({ day: d, start: "07:00", end: "12:00" }))), key()]);
  await asSuperuser("update facilities set phone = '+237233000111' where id = $1", [c.facility]);
  const a = await register(reception.user, c.org, c.facility, "Ngo Testa", "Hélène Synthia");
  const b = await register(reception.user, c.org, c.facility, "Mbarga", "Paul");
  await consent(reception.user, c.org, a, ["yes", "whatsapp", "+237677001122", "fr"]);
  await consent(reception.user, c.org, b, ["yes", "none", null, "en"]);
  return { ...c, reception, doctor, cashier, admin, a, b };
}
type Clinic = Awaited<ReturnType<typeof clinic>>;

describe("reminders to send (11.03 part 3)", () => {
  it("lists what is due with the first name, number and language; sending marks it, retries are safe", async () => {
    const c = await clinic("Send-A");
    const appt = await book(c.reception.user, c.org, c.facility, c.a, c.doctor.membership, at(await day(3), "09:00"));
    const call = await book(c.reception.user, c.org, c.facility, c.b, c.doctor.membership, at(await day(3), "10:00"));

    // Only the confirmation is due now; the others wait for their time.
    let list = await toSend(c.reception.user, c);
    expect(list).toMatchObject({ clinic_name: expect.any(String), site_phone: "+237233000111", timezone: "Africa/Douala",
      auto_send: false });
    expect(list.due.map((i) => [i.type, i.channel, i.first_name, i.phone, i.language])).toEqual([
      ["appointment_confirmation", "whatsapp", "Hélène", "+237677001122", "fr"]]);
    expect(Object.keys(list.due[0]!)).not.toContain("note"); // nothing medical

    await makeDue(appt.id);
    await makeDue(call.id);
    list = await toSend(c.reception.user, c);
    expect(list.due.map((i) => [i.type, i.channel])).toEqual([
      ["appointment_confirmation", "whatsapp"], ["appointment_day_before", "whatsapp"], ["appointment_hour_before", "whatsapp"],
      ["appointment_day_before", "call"]]);
    expect(list.due[3]).toMatchObject({ first_name: "Paul", phone: "+237699000123", language: "en" });

    const confirmation = list.due[0]!;
    const idem = key();
    const sent = await mark(c.reception.user, c, confirmation.id, "sent", idem);
    expect(sent).toEqual({ id: confirmation.id, status: "sent" });
    expect(await mark(c.reception.user, c, confirmation.id, "sent", idem)).toEqual(sent); // retry
    await expect(mark(c.reception.user, c, confirmation.id, "sent")).rejects.toThrow(/CONFLICT/); // already done
    const row = await asSuperuser<{ sender: string; sent_at: Date | null; sent_by: string }>(
      "select sender, sent_at, sent_by from notifications where id = $1", [confirmation.id]);
    expect(row.rows[0]).toMatchObject({ sender: "manual", sent_at: expect.any(Date), sent_by: c.reception.user });

    // The call list: reached, or no answer (a failure); WhatsApp has no "no answer".
    const callItem = list.due[3]!;
    await expect(mark(c.reception.user, c, list.due[1]!.id, "no_answer")).rejects.toThrow(/INVALID_REQUEST/);
    await expect(mark(c.reception.user, c, callItem.id, "maybe")).rejects.toThrow(/INVALID_REQUEST/);
    expect((await mark(c.reception.user, c, callItem.id, "no_answer")).status).toBe("failed");

    list = await toSend(c.reception.user, c);
    expect(list.due.map((i) => i.type)).toEqual(["appointment_day_before", "appointment_hour_before"]);
    expect(list.done.map((i) => [i.type, i.channel, i.status, i.done_by, i.error_code])).toEqual([
      ["appointment_day_before", "call", "failed", "Aline Reception", "no_answer"],
      ["appointment_confirmation", "whatsapp", "sent", "Aline Reception", null]]);

    // The audit names what was done, never a number or text.
    const audit = await asSuperuser<{ action: string; summary: unknown }>(
      "select action, summary from audit_events where organization_id = $1 and action like 'notification.%' order by seq", [c.org]);
    expect(audit.rows).toEqual([
      { action: "notification.sent", summary: { type: "appointment_confirmation", channel: "whatsapp", outcome: "sent" } },
      { action: "notification.sent", summary: { type: "appointment_day_before", channel: "call", outcome: "no_answer" } }]);
  });

  it("refuses what is not due, cancelled or expired, and other sites, clinics and roles", async () => {
    const c = await clinic("Send-B");
    const other = await clinic("Send-B2");
    const appt = await book(c.reception.user, c.org, c.facility, c.a, c.doctor.membership, at(await day(3), "09:00"));
    const ids = await asSuperuser<{ id: string; type: string }>("select id, type from notifications where appointment_id = $1", [appt.id])
      .then((r) => Object.fromEntries(r.rows.map((x) => [x.type, x.id])));
    await expect(mark(c.reception.user, c, ids.appointment_day_before!, "sent")).rejects.toThrow(/CONFLICT/); // not yet due
    await asSuperuser("update notifications set scheduled_at = now() - interval '2 hours', expires_at = now() - interval '1 hour' where id = $1",
      [ids.appointment_hour_before]);
    await expect(mark(c.reception.user, c, ids.appointment_hour_before!, "sent")).rejects.toThrow(/CONFLICT/); // expired

    await expect(mark(c.cashier.user, c, ids.appointment_confirmation!, "sent")).rejects.toThrow(/PERMISSION_DENIED/);
    await expect(toSend(c.cashier.user, c)).rejects.toThrow(/PERMISSION_DENIED/);
    await expect(toSend(other.owner, c)).rejects.toThrow(/PERMISSION_DENIED/);
    await expect(mark(other.reception.user, { ...c, org: other.org }, ids.appointment_confirmation!, "sent")).rejects.toThrow(/NOT_FOUND/);
    expect((await toSend(other.reception.user, other)).due).toEqual([]);

    // A second site: its reception does not see or send the first site's reminders.
    const site2 = (await asSuperuser<{ id: string }>(
      "insert into facilities (organization_id, name, code) values ($1, 'Annexe Bonaberi', 'BNB') returning id", [c.org])).rows[0]!.id;
    const elsewhere = await addStaff(c.owner, c.org, ["receptionist"], "Rita Annexe");
    await asSuperuser("update memberships set all_facilities = false where id = $1", [elsewhere.membership]);
    await asSuperuser("insert into membership_facilities (organization_id, membership_id, facility_id) values ($1, $2, $3)",
      [c.org, elsewhere.membership, site2]);
    await expect(toSend(elsewhere.user, c)).rejects.toThrow(/PERMISSION_DENIED/);
    await expect(mark(elsewhere.user, c, ids.appointment_confirmation!, "sent")).rejects.toThrow(/PERMISSION_DENIED/);
    expect((await toSend(elsewhere.user, c, site2)).due).toEqual([]);

    // Cancelled with the appointment: nothing left to send.
    await asUser(c.reception.user, "select public.cancel_appointment($1, $2, $3, 'patient_request', $4)", [c.org, appt.id, appt.row_version, key()]);
    await expect(mark(c.reception.user, c, ids.appointment_confirmation!, "sent")).rejects.toThrow(/CONFLICT/);
    expect((await toSend(c.reception.user, c)).due).toEqual([]);
  });

  it("undo brings a reminder back the same day, and re-checks it against the rules", async () => {
    const c = await clinic("Send-C");
    const appt = await book(c.reception.user, c.org, c.facility, c.a, c.doctor.membership, at(await day(3), "09:00"));
    await makeDue(appt.id);
    const due = (await toSend(c.reception.user, c)).due;
    const dayBefore = due.find((i) => i.type === "appointment_day_before")!;
    const hourBefore = due.find((i) => i.type === "appointment_hour_before")!;
    await mark(c.reception.user, c, dayBefore.id, "sent");
    expect(await undo(c.doctor.user, c, dayBefore.id)).toEqual({ id: dayBefore.id, status: "scheduled" });
    const back = await asSuperuser<{ status: string; sender: string; sent_by: string | null }>(
      "select status, sender, sent_by from notifications where id = $1", [dayBefore.id]);
    expect(back.rows[0]).toEqual({ status: "scheduled", sender: "platform", sent_by: null });
    await expect(undo(c.reception.user, c, dayBefore.id)).rejects.toThrow(/CONFLICT/); // nothing to undo

    // Marked yesterday: too late to undo.
    await mark(c.reception.user, c, dayBefore.id, "sent");
    await asSuperuser("update notifications set updated_at = now() - interval '1 day' where id = $1", [dayBefore.id]);
    await expect(undo(c.reception.user, c, dayBefore.id)).rejects.toThrow(/CONFLICT/);

    // Sent, then the appointment is cancelled: undo puts it back and the rules cancel it at once.
    await mark(c.reception.user, c, hourBefore.id, "sent");
    const current = await asSuperuser<{ row_version: number }>("select row_version from appointments where id = $1", [appt.id]);
    await asUser(c.reception.user, "select public.cancel_appointment($1, $2, $3, 'patient_request', $4)",
      [c.org, appt.id, current.rows[0]!.row_version, key()]);
    expect(await undo(c.reception.user, c, hourBefore.id)).toEqual({ id: hourBefore.id, status: "cancelled" });
    await expect(undo(c.cashier.user, c, dayBefore.id)).rejects.toThrow(/PERMISSION_DENIED/);
  });

  it("undo is refused when the appointment moved and a newer reminder was planned", async () => {
    const c = await clinic("Send-D");
    const appt = await book(c.reception.user, c.org, c.facility, c.a, c.doctor.membership, at(await day(3), "09:00"));
    const confirmation = (await toSend(c.reception.user, c)).due[0]!;
    await mark(c.reception.user, c, confirmation.id, "sent");
    await asUser(c.reception.user, "select public.reschedule_appointment($1, $2, $3, $4, $5, $6)",
      [c.org, appt.id, appt.row_version, c.doctor.membership, at(await day(4), "09:00"), key()]);
    await expect(undo(c.reception.user, c, confirmation.id)).rejects.toThrow(/CONFLICT/);
  });
});

describe("the sending log and the monthly count (11.03 part 3)", () => {
  it("owners and admins read counts and failures without names; others are refused", async () => {
    const c = await clinic("Log-A");
    const other = await clinic("Log-B");
    const empty = await log(c.owner, c);
    expect(empty).toEqual({ today: { whatsapp: 0, called: 0, failed: 0, missed: 0, waiting: 0 },
      month: { manual: 0, platform: 0, clinic: 0, called: 0, failed: 0 }, delivery_rate: null, failures: [] });

    const appt = await book(c.reception.user, c.org, c.facility, c.a, c.doctor.membership, at(await day(3), "09:00"));
    const call = await book(c.reception.user, c.org, c.facility, c.b, c.doctor.membership, at(await day(3), "10:00"));
    await makeDue(appt.id);
    await makeDue(call.id);
    const due = (await toSend(c.reception.user, c)).due;
    await mark(c.reception.user, c, due[0]!.id, "sent");
    await mark(c.reception.user, c, due[3]!.id, "no_answer");
    // One reminder missed today (its time is over, never sent).
    await asSuperuser("update notifications set expires_at = now() - interval '1 minute' where id = $1", [due[2]!.id]);

    const seen = await log(c.admin.user, c);
    expect(seen.today).toEqual({ whatsapp: 1, called: 0, failed: 1, missed: 1, waiting: 1 });
    expect(seen.month).toEqual({ manual: 1, platform: 0, clinic: 0, called: 0, failed: 1 });
    expect(seen.delivery_rate).toBeNull(); // no automatic sending yet
    expect(seen.failures).toEqual([expect.objectContaining({ type: "appointment_day_before", channel: "call", error_code: "no_answer" })]);
    expect(JSON.stringify(seen)).not.toMatch(/Hélène|Paul|677001122|699000123/);

    // Delivery rate: once automatic sending reports deliveries (part 4).
    await asSuperuser(`update notifications set status = 'delivered', sender = 'platform', sent_at = now(), delivered_at = now()
      where id = $1`, [due[1]!.id]);
    expect((await log(c.owner, c)).delivery_rate).toBe(100);

    await expect(log(c.reception.user, c)).rejects.toThrow(/PERMISSION_DENIED/);
    await expect(log(other.owner, c)).rejects.toThrow(/PERMISSION_DENIED/);
    expect((await log(other.owner, other)).month.manual).toBe(0);

    // The monthly count per clinic: the service key only.
    const month = await day(0);
    const usage = await asServiceRole<{ r: { organization_id: string; manual: number; platform: number; called: number }[] }>(
      "select public.message_usage_summary($1) as r", [month]).then((r) => r.rows[0]!.r);
    expect(usage.find((u) => u.organization_id === c.org)).toMatchObject({ manual: 1, platform: 1, called: 0 });
    await expect(asUser(c.owner, "select public.message_usage_summary($1)", [month])).rejects.toThrow(/permission denied/);
  });
});
