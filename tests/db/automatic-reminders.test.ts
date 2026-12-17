import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asServiceRole, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

/** The test database keeps rows between runs; provider message ids must be new each run. */
const RUN = randomUUID().slice(0, 8);

afterAll(async () => {
  await pool.end();
});

// Backlog task 18: reminders sent automatically, WhatsApp first, SMS if WhatsApp fails. Synthetic people and numbers.
interface Job { message_id: string; notification_id: string; type: string; channel: string; phone: string; language: string;
  first_name: string; clinic_name: string; site_phone: string | null; timezone: string; target_at: string }

const day = (n: number) => asSuperuser<{ d: string }>(
  "select to_char((now() at time zone 'Africa/Douala')::date + $1::int, 'YYYY-MM-DD') as d", [n]).then((r) => r.rows[0]!.d);
const at = (date: string, time: string) => new Date(`${date}T${time}:00+01:00`).toISOString();
const claim = (limit = 50) => asServiceRole<{ r: Job[] }>("select public.claim_due_reminders($1) as r", [limit]).then((r) => r.rows[0]!.r);
const finish = (id: string, providerId: string | null, error: string | null) =>
  asServiceRole("select public.finish_message($1, 'fake', $2, $3)", [id, providerId, error]);
const report = (providerId: string, status: string) =>
  asServiceRole("select public.record_message_status('fake', $1, $2, null)", [providerId, status]);
const notification = (id: string) => asSuperuser<{ status: string; error_code: string | null; attempts: number }>(
  "select status, error_code, attempts from notifications where id = $1", [id]).then((r) => r.rows[0]!);
const autoOn = (user: string, org: string, on = true) =>
  asUser<{ r: { auto_send: boolean } }>(user, "select public.set_auto_reminders($1, $2, $3) as r", [org, on, key()]).then((r) => r.rows[0]!.r);
/** Only this clinic's jobs: the claim serves every clinic, and other test files run alongside. */
const mine = (jobs: Job[], clinicName: string) => jobs.filter((j) => j.clinic_name === clinicName);

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Dr Daniel");
  await asUser(reception.user, "select public.set_clinician_schedule($1, $2, $3, null, 20, $4, $5)",
    [c.org, c.facility, doctor.membership,
     JSON.stringify([1, 2, 3, 4, 5, 6, 7].map((d) => ({ day: d, start: "07:00", end: "12:00" }))), key()]);
  await asSuperuser("update facilities set phone = '+237233000111' where id = $1", [c.facility]);
  const register = (family: string, given: string, phone: string) =>
    asUser<{ r: { patient_id: string } }>(reception.user,
      "select public.register_patient($1, $2, $3, $4, 'female', null, 30, $5, null, null, null, null, null, '[]', $6) as r",
      [c.org, c.facility, family, given, phone, key()]).then((r) => r.rows[0]!.r.patient_id);
  const consent = async (patient: string, values: [string, string | null, string | null, string | null]) => {
    const v = await asSuperuser<{ v: number }>("select row_version as v from patients where id = $1", [patient]);
    await asUser(reception.user, "select public.set_patient_message_consent($1, $2, $3, $4, $5, $6, $7, $8)",
      [c.org, patient, v.rows[0]!.v, ...values, key()]);
  };
  const book = (patient: string, startsAt: string) =>
    asUser<{ r: { id: string } }>(reception.user, "select public.book_appointment($1, $2, $3, $4, $5, 'consultation', null, $6) as r",
      [c.org, c.facility, patient, doctor.membership, startsAt, key()]).then((r) => r.rows[0]!.r);
  const name = await asSuperuser<{ name: string }>("select name from organizations where id = $1", [c.org]).then((r) => r.rows[0]!.name);
  return { ...c, name, reception, register, consent, book };
}

describe("automatic reminders (backlog task 18)", () => {
  it("sends nothing until the owner switches it on; then the booking confirmation goes by WhatsApp", async () => {
    const c = await clinic("Auto-A");
    const a = await c.register("Ngo Testa", "Hélène Synthia", "+237699000123");
    await c.consent(a, ["yes", "whatsapp", "+237677001122", "fr"]);
    await c.book(a, at(await day(3), "09:00"));
    expect(mine(await claim(), c.name)).toEqual([]); // off by default

    await expect(asUser(c.reception.user, "select public.set_auto_reminders($1, true, $2)", [c.org, key()])).rejects.toThrow(/PERMISSION_DENIED/);
    expect(await autoOn(c.owner, c.org)).toEqual({ auto_send: true });
    expect((await asUser<{ r: { auto_send: boolean } }>(c.owner, "select public.get_messaging($1) as r", [c.org])).rows[0]!.r.auto_send).toBe(true);
    await expect(asUser(c.owner, "select public.claim_due_reminders(10)")).rejects.toThrow(/permission denied/);

    const jobs = mine(await claim(), c.name);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ type: "appointment_confirmation", channel: "whatsapp", phone: "+237677001122", language: "fr",
      first_name: "Hélène", site_phone: "+237233000111", timezone: "Africa/Douala" });
    expect(Object.keys(jobs[0]!)).not.toContain("note"); // nothing medical
    // Handed out once: a second run does not send it again while it is being sent.
    expect(mine(await claim(), c.name)).toEqual([]);

    await finish(jobs[0]!.message_id, `FAKE-A1-${RUN}`, null);
    expect(await notification(jobs[0]!.notification_id)).toMatchObject({ status: "sent", attempts: 1 });
    await report(`FAKE-A1-${RUN}`, "delivered");
    expect((await notification(jobs[0]!.notification_id)).status).toBe("delivered");
    const log = await asUser<{ r: { rows: { template: string; patient_name: string | null; cost_minor: number }[] } }>(c.owner,
      "select public.list_message_log($1, current_date - 1, current_date + 1, null) as r", [c.org]);
    expect(log.rows[0]!.r.rows[0]).toMatchObject({ template: "appointment_confirmation", cost_minor: 20 });

    const audit = await asSuperuser("select 1 from audit_events where organization_id = $1 and action = 'clinic.auto_reminders'", [c.org]);
    expect(audit.rowCount).toBe(1);
  });

  it("falls back to SMS once when WhatsApp fails, and a late WhatsApp report does not undo the SMS", async () => {
    const c = await clinic("Auto-B");
    const a = await c.register("Ngo Testa", "Hélène", "+237699000123");
    await c.consent(a, ["yes", "whatsapp", "+237677001122", "en"]);
    await autoOn(c.owner, c.org);
    await c.book(a, at(await day(3), "09:00"));

    const [wa] = mine(await claim(), c.name);
    await finish(wa!.message_id, null, "63003"); // not a WhatsApp number
    expect((await notification(wa!.notification_id)).status).toBe("failed");

    const [sms] = mine(await claim(), c.name);
    expect(sms).toMatchObject({ notification_id: wa!.notification_id, channel: "sms", phone: "+237699000123", language: "en" });
    await finish(sms!.message_id, `FAKE-B2-${RUN}`, null);
    expect(await notification(wa!.notification_id)).toMatchObject({ status: "sent", attempts: 2 });
    expect(mine(await claim(), c.name)).toEqual([]); // no third try

    // WhatsApp sent, then reported undelivered: SMS next time.
    const b = await c.register("Mbarga", "Paul", "+237699000456");
    await c.consent(b, ["yes", "whatsapp", "+237677003344", "fr"]);
    await c.book(b, at(await day(4), "10:00"));
    const [wa2] = mine(await claim(), c.name);
    await finish(wa2!.message_id, `FAKE-B3-${RUN}`, null);
    await report(`FAKE-B3-${RUN}`, "undelivered");
    const [sms2] = mine(await claim(), c.name);
    expect(sms2).toMatchObject({ channel: "sms", phone: "+237699000456" });
    await finish(sms2!.message_id, `FAKE-B4-${RUN}`, null);
    await report(`FAKE-B3-${RUN}`, "failed"); // nothing changes: undelivered is already final
    await report(`FAKE-B4-${RUN}`, "delivered");
    expect((await notification(sms2!.notification_id)).status).toBe("delivered");
  });

  it("patients without WhatsApp get an SMS instead of a call; or no budget: left for the manual list", async () => {
    const c = await clinic("Auto-C");
    await autoOn(c.owner, c.org);
    const noWa = await c.register("Ndi", "Marie", "+237699000789");
    await c.consent(noWa, ["yes", "none", null, "fr"]);
    const appt = await c.book(noWa, at(await day(3), "09:00"));
    await asSuperuser("update notifications set scheduled_at = now() - interval '1 minute' where appointment_id = $1 and status = 'scheduled'",
      [appt.id]);
    const jobs = mine(await claim(), c.name);
    expect(jobs.map((j) => [j.type, j.channel, j.phone])).toEqual([["appointment_day_before", "sms", "+237699000789"]]);
    await finish(jobs[0]!.message_id, `FAKE-C1-${RUN}`, null);

    const later = await c.register("Fon", "Eric", "+237699000999");
    await c.consent(later, ["yes", "whatsapp", "+237677005566", "fr"]);
    await c.book(later, at(await day(5), "09:00"));
    // Budget used up (100 FCFA spent, limit 30): not sent, not logged again and again; it stays due for the manual list.
    const version = await asSuperuser<{ v: number }>("select row_version as v from messaging_settings where organization_id = $1", [c.org]);
    await asUser(c.owner, "select public.save_messaging_settings($1, $2, null, null, 30, $3)", [c.org, version.rows[0]!.v, key()]);
    expect(mine(await claim(), c.name)).toEqual([]);
    expect(mine(await claim(), c.name)).toEqual([]);
    const due = await asUser<{ r: { due: { type: string }[]; auto_send: boolean } }>(c.reception.user,
      "select public.list_messages_to_send($1, $2) as r", [c.org, c.facility]);
    expect(due.rows[0]!.r.due.map((d) => d.type)).toContain("appointment_confirmation");
    // Reception flow C: reception, who cannot read the settings, learns that sending is automatic (the tab is hidden).
    expect(due.rows[0]!.r.auto_send).toBe(true);
    const failedLogs = await asSuperuser("select 1 from message_log where organization_id = $1 and error_code = 'BUDGET_EXCEEDED'", [c.org]);
    expect(failedLogs.rowCount).toBe(0);
  });

  it("an interrupted attempt is retried after 15 minutes", async () => {
    const c = await clinic("Auto-D");
    await autoOn(c.owner, c.org);
    const a = await c.register("Ngo Testa", "Hélène", "+237699000123");
    await c.consent(a, ["yes", "whatsapp", "+237677001122", "fr"]);
    await c.book(a, at(await day(3), "09:00"));
    const [first] = mine(await claim(), c.name);
    await asSuperuser("update message_log set created_at = now() - interval '16 minutes' where id = $1", [first!.message_id]);
    const [retry] = mine(await claim(), c.name);
    // The interrupted attempt is logged as failed (no cost) and the reminder is tried again the same way.
    expect(retry).toMatchObject({ notification_id: first!.notification_id, channel: "whatsapp" });
    const old = await asSuperuser<{ status: string; error_code: string; cost_minor: string }>(
      "select status, error_code, cost_minor from message_log where id = $1", [first!.message_id]);
    expect(old.rows[0]).toEqual({ status: "failed", error_code: "TIMEOUT", cost_minor: "0" });
  });
});
