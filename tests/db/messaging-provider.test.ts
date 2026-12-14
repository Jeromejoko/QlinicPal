import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asServiceRole, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

/** The test database keeps rows between runs; provider message ids must be new each run. */
const RUN = randomUUID().slice(0, 8);

afterAll(async () => {
  await pool.end();
});

// Backlog task 17: messaging settings, the message log, test messages, provider answers and delivery reports.
// Synthetic people and numbers only.
interface Messaging { sms_sender_name: string | null; whatsapp_sender: string | null; monthly_budget_minor: number | null;
  row_version: number; prices: { sms: number; whatsapp: number }; month: { spent_minor: number; count: number; left_minor: number | null } }
interface Begun { id: string; status: string; error_code: string | null; sms_sender_name: string | null; whatsapp_sender: string | null;
  clinic_name: string; repeated?: boolean }
interface LogRow { id: string; channel: string; template: string; to: string; status: string; error_code: string | null;
  cost_minor: number; patient_number: string | null; patient_name: string | null; sent_by: string | null }
interface Log { total: { count: number; cost_minor: number; sent: number; delivered: number; failed: number }; rows: LogRow[] }

const get = (user: string, org: string) =>
  asUser<{ r: Messaging }>(user, "select public.get_messaging($1) as r", [org]).then((r) => r.rows[0]!.r);
const save = (user: string, org: string, version: number, name: string | null, wa: string | null, budget: number | null, idem = key()) =>
  asUser<{ r: { row_version: number } }>(user, "select public.save_messaging_settings($1, $2, $3, $4, $5, $6) as r",
    [org, version, name, wa, budget, idem]).then((r) => r.rows[0]!.r);
const begin = (user: string, org: string, channel: string, phone: string, idem = key()) =>
  asUser<{ r: Begun }>(user, "select public.begin_test_message($1, $2, $3, $4) as r", [org, channel, phone, idem])
    .then((r) => r.rows[0]!.r);
const finish = (id: string, providerId: string | null, error: string | null) =>
  asServiceRole<{ r: { status: string } }>("select public.finish_message($1, 'fake', $2, $3) as r", [id, providerId, error])
    .then((r) => r.rows[0]!.r);
const report = (providerId: string, status: string, error: string | null = null) =>
  asServiceRole<{ r: { changed: boolean } }>("select public.record_message_status('fake', $1, $2, $3) as r", [providerId, status, error])
    .then((r) => r.rows[0]!.r);
const log = (user: string, org: string, channel: string | null = null) =>
  asUser<{ r: Log }>(user, "select public.list_message_log($1, current_date - 1, current_date + 1, $2) as r", [org, channel])
    .then((r) => r.rows[0]!.r);

describe("messaging provider layer (backlog task 17)", () => {
  it("the owner sets the sender name, WhatsApp number and budget; others cannot", async () => {
    const c = await createClinic("Msg-A");
    const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
    const other = await createClinic("Msg-A2");

    const empty = await get(c.owner, c.org);
    expect(empty).toMatchObject({ sms_sender_name: null, whatsapp_sender: null, monthly_budget_minor: null, row_version: 0,
      prices: { sms: 100, whatsapp: 20 }, month: { spent_minor: 0, count: 0, left_minor: null } });

    const idem = key();
    const saved = await save(c.owner, c.org, 0, " Espoir ", "+237 677 00 11 22", 5000, idem);
    expect(saved).toEqual({ row_version: 1 });
    expect(await save(c.owner, c.org, 0, " Espoir ", "+237 677 00 11 22", 5000, idem)).toEqual(saved); // retry
    expect(await get(c.owner, c.org)).toMatchObject({ sms_sender_name: "Espoir", whatsapp_sender: "+237677001122",
      monthly_budget_minor: 5000, row_version: 1, month: { left_minor: 5000 } });
    await expect(save(c.owner, c.org, 0, "Espoir", null, null)).rejects.toThrow(/CONFLICT/);

    for (const [name, wa, budget] of [["AB", null, null], ["TooLongName12", null, null], ["12345", null, null],
      ["Esp@ir", null, null], [null, "0677001122", null], [null, null, -1]] as const) {
      await expect(save(c.owner, c.org, 1, name, wa, budget)).rejects.toThrow(/INVALID_REQUEST/);
    }
    await expect(get(reception.user, c.org)).rejects.toThrow(/PERMISSION_DENIED/);
    await expect(save(reception.user, c.org, 1, "Espoir", null, null)).rejects.toThrow(/PERMISSION_DENIED/);
    await expect(get(other.owner, c.org)).rejects.toThrow(/PERMISSION_DENIED/);
    // Nobody reads or writes the tables directly.
    await expect(asUser(c.owner, "select * from public.messaging_settings")).rejects.toThrow(/permission denied/);
    await expect(asUser(c.owner, "select * from public.message_log")).rejects.toThrow(/permission denied/);

    const audit = await asSuperuser<{ details: { changes: Record<string, unknown> } }>(
      "select summary as details from audit_events where organization_id = $1 and action = 'clinic.messaging_settings'", [c.org]);
    expect(Object.keys(audit.rows[0]!.details.changes).sort()).toEqual(["monthly_budget_minor", "sms_sender_name", "whatsapp_sender"]);
  });

  it("a test message is logged with a hidden number and its cost, then follows the delivery reports", async () => {
    const c = await createClinic("Msg-B");
    const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
    await save(c.owner, c.org, 0, "Espoir", null, null);

    const idem = key();
    const begun = await begin(c.owner, c.org, "whatsapp", "+237677001122", idem);
    expect(begun).toMatchObject({ status: "queued", error_code: null, sms_sender_name: "Espoir", whatsapp_sender: null });
    await expect(begin(reception.user, c.org, "sms", "+237677001122")).rejects.toThrow(/PERMISSION_DENIED/);
    await expect(begin(c.owner, c.org, "sms", "677001122")).rejects.toThrow(/INVALID_REQUEST/);
    await expect(begin(c.owner, c.org, "fax", "+237677001122")).rejects.toThrow(/INVALID_REQUEST/);

    // Only the server functions report what the provider said.
    await expect(asUser(c.owner, "select public.finish_message($1, 'fake', 'X1', null)", [begun.id])).rejects.toThrow(/permission denied/);
    await expect(asUser(c.owner, "select public.record_message_status('fake', 'X1', 'read', null)")).rejects.toThrow(/permission denied/);
    expect(await finish(begun.id, `FAKE-B1-${RUN}`, null)).toEqual({ id: begun.id, status: "sent" });
    await expect(finish(begun.id, `FAKE-B1-${RUN}`, null)).rejects.toThrow(/INVALID_TRANSITION/);
    // A retry of the same request says what happened instead of sending twice.
    expect(await begin(c.owner, c.org, "whatsapp", "+237677001122", idem)).toMatchObject({ id: begun.id, status: "sent", repeated: true });

    expect(await report(`FAKE-B1-${RUN}`, "delivered")).toEqual({ changed: true });
    expect(await report(`FAKE-B1-${RUN}`, "read")).toEqual({ changed: true });
    expect(await report(`FAKE-B1-${RUN}`, "delivered")).toEqual({ changed: false }); // never backwards
    expect(await report("FAKE-UNKNOWN", "read")).toEqual({ changed: false });

    const l = await log(c.owner, c.org);
    expect(l.total).toEqual({ count: 1, cost_minor: 20, sent: 1, delivered: 1, failed: 0 });
    expect(l.rows[0]).toMatchObject({ channel: "whatsapp", template: "test", to: "+2376******22", status: "read",
      cost_minor: 20, patient_number: null, sent_by: expect.any(String) });
    expect(JSON.stringify(l)).not.toContain("677001122");
    const audit = await asSuperuser<{ details: Record<string, unknown> }>(
      "select summary as details from audit_events where organization_id = $1 and action = 'message.test'", [c.org]);
    expect(audit.rows[0]!.details).toEqual({ channel: "whatsapp", to: "+2376******22" });
  });

  it("a failed send costs nothing, and the monthly budget stops sending", async () => {
    const c = await createClinic("Msg-C");
    await save(c.owner, c.org, 0, null, null, 210);
    const failed = await begin(c.owner, c.org, "sms", "+237677001122");
    expect(await finish(failed.id, null, "30003")).toEqual({ id: failed.id, status: "failed" });

    const first = await begin(c.owner, c.org, "sms", "+237677001122");
    await finish(first.id, `FAKE-C1-${RUN}`, null);
    const second = await begin(c.owner, c.org, "sms", "+237677001122");
    await finish(second.id, `FAKE-C2-${RUN}`, null);
    // 200 of 210 spent: one more SMS (100) would go over.
    const over = await begin(c.owner, c.org, "sms", "+237677001122");
    expect(over).toMatchObject({ status: "failed", error_code: "BUDGET_EXCEEDED" });
    // A WhatsApp message (20) would too.
    expect((await begin(c.owner, c.org, "whatsapp", "+237677001122")).error_code).toBe("BUDGET_EXCEEDED");
    expect((await get(c.owner, c.org)).month).toEqual({ spent_minor: 200, count: 2, left_minor: 10 });

    const l = await log(c.owner, c.org, "sms");
    expect(l.total).toEqual({ count: 4, cost_minor: 200, sent: 2, delivered: 0, failed: 2 });
    expect(l.rows.map((r) => r.error_code).filter(Boolean).sort()).toEqual(["30003", "BUDGET_EXCEEDED"]);
    await expect(asUser(c.owner, "select public.list_message_log($1, current_date, current_date - 1, null)", [c.org]))
      .rejects.toThrow(/INVALID_DATES/);
  });

  it("a reminder sent through the provider updates its reminder and names the patient for those who may read patients", async () => {
    const c = await createClinic("Msg-D");
    const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
    const admin = await addStaff(c.owner, c.org, ["clinic_admin"], "Ada Admin");
    const patient = await asUser<{ r: { patient_id: string } }>(reception.user,
      "select public.register_patient($1, $2, 'Ngo Testa', 'Hélène', 'female', null, 30, '+237699000123', null, null, null, null, null, '[]', $3) as r",
      [c.org, c.facility, key()]).then((r) => r.rows[0]!.r.patient_id);
    const begun = await asSuperuser<{ r: Begun }>(
      "select private.begin_message($1, $2, $3, null, 'sms', 'appointment_day_before', '+237699000123', null) as r",
      [c.org, c.facility, patient]).then((r) => r.rows[0]!.r);
    await finish(begun.id, `FAKE-D1-${RUN}`, null);
    await report(`FAKE-D1-${RUN}`, "undelivered", "30005");

    const asOwner = await log(c.owner, c.org);
    expect(asOwner.rows[0]).toMatchObject({ template: "appointment_day_before", status: "undelivered", error_code: "30005",
      patient_number: expect.any(String), sent_by: null });
    const asAdmin = await log(admin.user, c.org);
    expect(asAdmin.rows[0]!.patient_number).toBe(asOwner.rows[0]!.patient_number);
    // The clinic admin reads patients since task 23, so the name shows.
    expect(asAdmin.rows[0]!.patient_name).toEqual(expect.any(String));
  });
});
