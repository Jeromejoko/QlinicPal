import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asServiceRole, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// 11.03 part 1: patient message consent, clinic message settings, the per-clinic sender. Synthetic patients only.
interface Messages { consent: string | null; channel: string | null; whatsapp_phone: string | null; language: string | null;
  recorded_by: string | null; text_version: string | null }
interface Saved { row_version: number; changed_fields: string[]; record: { messages: Messages; row_version: number } }

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  const admin = await addStaff(c.owner, c.org, ["clinic_admin"], "Ada Admin");
  const patient = await call<{ patient_id: string }>(reception.user,
    `select public.register_patient($1, $2, 'Ndongo', 'Clarisse Test', 'female', '1990-03-04', null,
       '+237699000111', null, null, null, 'fr', null, '[]', $3) as r`, [c.org, c.facility, key()]).then((r) => r.patient_id);
  return { ...c, reception, lab, admin, patient };
}
type Clinic = Awaited<ReturnType<typeof clinic>>;

const version = async (c: Clinic) =>
  (await asSuperuser<{ v: number }>("select row_version as v from patients where id = $1", [c.patient])).rows[0]!.v;
const consent = async (user: string, c: Clinic, values: [string, string | null, string | null, string | null], idem = key()) =>
  call<Saved>(user, "select public.set_patient_messaging($1, $2, $3, $4, $5, $6, $7, $8) as r",
    [c.org, c.patient, await version(c), ...values, idem]);
const history = (c: Clinic) => asSuperuser<{ consent: string; channel: string | null; whatsapp_phone: string | null;
  text_version: string; sender_kind: string }>(
  // TD-291: the one answer (set_patient_messaging) also records clinic messages ("news"); these tests follow reminders.
  "select consent, channel, whatsapp_phone, text_version, sender_kind from patient_message_consents where patient_id = $1 and kind = 'reminders' order by recorded_at",
  [c.patient]).then((r) => r.rows);
const settings = (user: string, c: Clinic, values: [boolean, boolean, boolean, boolean, string], rowVersion?: number) =>
  asSuperuser<{ v: number }>("select row_version as v from organizations where id = $1", [c.org]).then((r) =>
    call<{ row_version: number }>(user, "select public.update_message_settings($1, $2, $3, $4, $5, $6, $7, $8) as r",
      [c.org, rowVersion ?? r.rows[0]!.v, ...values, key()]));
const setSender = (c: Clinic, kind: string, status = "active", name: string | null = "Clinique Lumière") =>
  asServiceRole<{ r: Record<string, string> }>("select public.set_message_sender($1, $2, $3, $4, $5, $6, $7) as r",
    [c.org, kind, kind === "own" ? "1098765432101" : null, kind === "own" ? "2233445566778" : null, name, status,
     kind === "own" ? "5b1e0c1a-9f6e-4d2a-8d5c-0e7f3a2b1c4d" : null]).then((r) => r.rows[0]!.r);
const pick = (c: Clinic) =>
  asSuperuser<{ r: Record<string, string> }>("select private.pick_sender($1) as r", [c.org]).then((r) => r.rows[0]!.r);

describe("patient message consent (11.03)", () => {
  it("a receptionist records WhatsApp consent; the record, the history and the audit log show it", async () => {
    const c = await clinic("Consent-A");
    const fresh = await call<{ messages: Messages }>(c.reception.user, "select public.open_patient_record($1, $2) as r", [c.org, c.patient]);
    expect(fresh.messages.consent).toBeNull(); // not asked yet

    const saved = await consent(c.reception.user, c, ["yes", "whatsapp", "+237677001122", "fr"]);
    expect(saved.changed_fields).toEqual(["message_consent", "message_channel", "whatsapp_phone", "message_language", "news_consent"]);
    expect(saved.record.messages).toMatchObject({ consent: "yes", channel: "whatsapp", whatsapp_phone: "+237677001122",
      language: "fr", recorded_by: "Aline Reception", text_version: "v2" });
    expect(await history(c)).toEqual([{ consent: "yes", channel: "whatsapp", whatsapp_phone: "+237677001122",
      text_version: "v2", sender_kind: "platform" }]);

    // The audit names the changed fields, never the number.
    const audit = await asSuperuser<{ summary: { section: string; fields: string[] } }>(
      "select summary from audit_events where organization_id = $1 and action = 'patient.update' order by seq desc limit 1", [c.org]);
    expect(audit.rows[0]!.summary).toMatchObject({ section: "messages",
      fields: ["message_consent", "message_channel", "whatsapp_phone", "message_language", "news_consent"] });
    expect(JSON.stringify(audit.rows[0]!.summary)).not.toContain("677001122");

    // A revision keeps the previous state, as for other patient details.
    const revisions = await asSuperuser<{ n: number }>(
      "select count(*)::int as n from patient_revisions where patient_id = $1 and section = 'messages'", [c.patient]);
    expect(revisions.rows[0]!.n).toBe(1);

    // The same values again: nothing changes, no new history row, same version.
    const before = await version(c);
    const again = await consent(c.reception.user, c, ["yes", "whatsapp", "+237677001122", "fr"]);
    expect(again.changed_fields).toEqual([]);
    expect(await version(c)).toBe(before);
    expect(await history(c)).toHaveLength(1);

    // Retry with the same request key returns the first answer.
    const k = key();
    const v = await version(c);
    const first = await call<Saved>(c.reception.user, "select public.set_patient_messaging($1, $2, $3, 'yes', 'none', null, 'en', $4) as r",
      [c.org, c.patient, v, k]);
    const repeat = await call<Saved>(c.reception.user, "select public.set_patient_messaging($1, $2, $3, 'yes', 'none', null, 'en', $4) as r",
      [c.org, c.patient, v, k]);
    expect(repeat).toEqual(first);
    expect(first.record.messages).toMatchObject({ consent: "yes", channel: "none", whatsapp_phone: null, language: "en" });
    expect(await history(c)).toHaveLength(2);
  });

  it("refuses numbers that are not Cameroon mobiles and incomplete answers; no clears the channel and number", async () => {
    const c = await clinic("Consent-B");
    for (const phone of ["+237222123456", "+2348031234567", "+23767700112", "677001122", null]) {
      await expect(consent(c.reception.user, c, ["yes", "whatsapp", phone, "fr"]), String(phone)).rejects.toThrow(/INVALID_PHONE/);
    }
    await expect(consent(c.reception.user, c, ["yes", null, null, "fr"])).rejects.toThrow(/INVALID_REQUEST/);
    await expect(consent(c.reception.user, c, ["yes", "sms", null, "fr"])).rejects.toThrow(/INVALID_REQUEST/);
    await expect(consent(c.reception.user, c, ["yes", "none", null, null])).rejects.toThrow(/INVALID_LOCALE/);
    await expect(consent(c.reception.user, c, ["maybe", null, null, "fr"])).rejects.toThrow(/INVALID_REQUEST/);
    expect(await history(c)).toEqual([]);

    await consent(c.reception.user, c, ["yes", "whatsapp", "+237677001122", "en"]);
    const no = await consent(c.reception.user, c, ["no", "whatsapp", "+237677001122", null]);
    expect(no.record.messages).toMatchObject({ consent: "no", channel: null, whatsapp_phone: null, language: "en" });
    expect((await history(c)).map((h) => [h.consent, h.channel, h.whatsapp_phone])).toEqual([
      ["yes", "whatsapp", "+237677001122"], ["no", null, null]]);

    // A stale version is refused; the table itself refuses an inconsistent row and any change to the history.
    await expect(call(c.reception.user, "select public.set_patient_messaging($1, $2, 1, 'yes', 'none', null, 'fr', $3) as r",
      [c.org, c.patient, key()])).rejects.toThrow(/CONFLICT/);
    await expect(asSuperuser("update patients set message_consent = 'yes' where id = $1", [c.patient])).rejects.toThrow(/message_consent_complete/);
    await expect(asSuperuser("update patient_message_consents set consent = 'yes' where patient_id = $1", [c.patient])).rejects.toThrow();
    await expect(asSuperuser("delete from patient_message_consents where patient_id = $1", [c.patient])).rejects.toThrow();
  });

  it("only people who change patient details may set consent; other clinics are refused; readers see the history", async () => {
    const c = await clinic("Consent-C");
    const other = await clinic("Consent-C2");
    await expect(consent(c.lab.user, c, ["yes", "none", null, "fr"])).rejects.toThrow(/PERMISSION_DENIED/);
    await expect(consent(other.owner, c, ["yes", "none", null, "fr"])).rejects.toThrow(/PERMISSION_DENIED|NOT_FOUND/);
    await expect(call(c.reception.user, "select public.set_patient_messaging($1, $2, 1, 'yes', 'none', null, 'fr', $3) as r",
      [c.org, other.patient, key()])).rejects.toThrow(/NOT_FOUND/);

    await consent(c.reception.user, c, ["yes", "whatsapp", "+237690000222", "fr"]);
    const list = await call<{ kind: string; consent: string; sender_kind: string; recorded_by: string }[]>(c.reception.user,
      "select public.list_patient_message_consents($1, $2) as r", [c.org, c.patient]);
    expect(list.filter((x) => x.kind === "reminders")).toMatchObject([{ consent: "yes", sender_kind: "platform", recorded_by: "Aline Reception" }]);
    await expect(call(c.lab.user, "select public.list_patient_message_consents($1, $2) as r", [c.org, c.patient]))
      .rejects.toThrow(/PERMISSION_DENIED/);
    await expect(call(other.owner, "select public.list_patient_message_consents($1, $2) as r", [c.org, c.patient]))
      .rejects.toThrow(/PERMISSION_DENIED/);
    // Table reads follow patient.read: the lab technician and the other clinic see no row.
    const seen = (user: string) => asUser<{ n: number }>(user,
      "select count(*)::int as n from patient_message_consents where organization_id = $1", [c.org]).then((r) => r.rows[0]!.n);
    expect(await seen(c.reception.user)).toBe(2); // reminders and clinic messages
    expect(await seen(c.lab.user)).toBe(0);
    expect(await seen(other.owner)).toBe(0);
    // A merged record cannot be changed.
    await asSuperuser("update patients set status = 'merged' where id = $1", [c.patient]);
    await expect(consent(c.reception.user, c, ["no", null, null, null])).rejects.toThrow(/PATIENT_MERGED/);
  });
});

describe("clinic message settings (11.03)", () => {
  it("are on by default; the owner and clinic admin change them; bad times and other roles are refused", async () => {
    const c = await clinic("Settings-A");
    const read = () => asUser<Record<string, unknown>>(c.reception.user,
      `select message_confirmation, message_day_before, message_hour_before, message_recall,
              to_char(message_evening_time, 'HH24:MI') as evening from organizations where id = $1`, [c.org]).then((r) => r.rows[0]);
    expect(await read()).toEqual({ message_confirmation: true, message_day_before: true, message_hour_before: true,
      message_recall: true, evening: "18:00" });

    await settings(c.owner, c, [true, true, false, true, "19:00"]);
    expect(await read()).toMatchObject({ message_hour_before: false, evening: "19:00" });
    const audit = await asSuperuser<{ summary: unknown }>(
      "select summary from audit_events where organization_id = $1 and action = 'clinic.message_settings' order by seq desc limit 1", [c.org]);
    expect(audit.rows[0]!.summary).toEqual({ changes: { hour_before: { from: true, to: false }, evening_time: { from: "18:00", to: "19:00" } } });

    await settings(c.admin.user, c, [true, true, true, false, "20:30"]);
    expect(await read()).toMatchObject({ message_hour_before: true, message_recall: false, evening: "20:30" });

    for (const time of ["21:00", "18:15", "11:30", "7pm", ""]) {
      await expect(settings(c.owner, c, [true, true, true, true, time]), time).rejects.toThrow(/INVALID_REQUEST/);
    }
    await expect(settings(c.owner, c, [true, true, true, true, "18:00"], 1)).rejects.toThrow(/CONFLICT/);
    await expect(settings(c.reception.user, c, [true, true, true, true, "18:00"])).rejects.toThrow(/PERMISSION_DENIED/);
    const other = await clinic("Settings-B");
    await expect(settings(other.owner, c, [true, true, true, true, "18:00"])).rejects.toThrow(/PERMISSION_DENIED/);
    await expect(asSuperuser("update organizations set message_evening_time = '22:00' where id = $1", [c.org]))
      .rejects.toThrow(/message_evening_time/);
  });
});

describe("the sender per clinic (11.03)", () => {
  it("is the platform until an own sender is active; only the service key sets it; members see the name only", async () => {
    const c = await clinic("Sender-A");
    const other = await clinic("Sender-B");
    const visible = (user: string, org = c.org) => call<Record<string, unknown>>(user, "select public.get_message_sender($1) as r", [org]);

    expect(await pick(c)).toEqual({ kind: "platform" });
    expect(await visible(c.reception.user)).toEqual({ kind: "platform", display_name: null, own_status: null });

    // Being set up at Meta: still the platform.
    await setSender(c, "own", "pending");
    expect(await pick(c)).toEqual({ kind: "platform" });
    expect(await visible(c.lab.user)).toEqual({ kind: "platform", display_name: "Clinique Lumière", own_status: "pending" });

    // Active: the clinic's own number, with the Vault secret's id (never a key) for the sending function.
    const set = await setSender(c, "own", "active");
    expect(set).toEqual({ kind: "own", phone_number_id: "1098765432101", waba_id: "2233445566778", display_name: "Clinique Lumière" });
    expect(await pick(c)).toMatchObject({ kind: "own", token_secret_id: "5b1e0c1a-9f6e-4d2a-8d5c-0e7f3a2b1c4d" });
    const seen = await visible(c.reception.user);
    expect(seen).toEqual({ kind: "own", display_name: "Clinique Lumière", own_status: "active" });
    expect(JSON.stringify(seen)).not.toMatch(/1098765432101|2233445566778|5b1e0c1a/);
    expect(await pick(other)).toEqual({ kind: "platform" }); // one clinic's sender never serves another

    // A consent recorded now names the clinic's own sender.
    await consent(c.reception.user, c, ["yes", "none", null, "fr"]);
    expect((await history(c))[0]!.sender_kind).toBe("own");

    // Suspended: back to the platform. Platform again: the row goes.
    await setSender(c, "own", "suspended");
    expect(await pick(c)).toEqual({ kind: "platform" });
    await setSender(c, "platform", "active", null);
    expect((await asSuperuser("select 1 from private.message_senders where organization_id = $1", [c.org])).rowCount).toBe(0);
    const audit = await asSuperuser<{ summary: unknown }>(
      "select summary from audit_events where organization_id = $1 and action = 'clinic.message_sender' order by seq", [c.org]);
    expect(audit.rows.map((r) => r.summary)).toEqual([
      { kind: "own", status: "pending", display_name: "Clinique Lumière" },
      { kind: "own", status: "active", display_name: "Clinique Lumière" },
      { kind: "own", status: "suspended", display_name: "Clinique Lumière" },
      { kind: "platform", status: null, display_name: null }]);

    // An own sender needs its ids and a name; bad values are refused.
    await expect(asServiceRole("select public.set_message_sender($1, 'own', null, null, 'X Y', 'active', null)", [c.org])).rejects.toThrow();
    await expect(asServiceRole("select public.set_message_sender($1, 'sms', null, null, null, 'active', null)", [c.org])).rejects.toThrow(/INVALID_REQUEST/);

    // Signed-in people, even the owner, cannot set the sender or read the table; strangers cannot read the setting.
    await expect(call(c.owner, "select public.set_message_sender($1, 'own', '1', '2', 'Moi', 'active', null) as r", [c.org]))
      .rejects.toThrow(/permission denied/);
    await expect(asUser(c.owner, "select * from private.message_senders", [])).rejects.toThrow(/permission denied/);
    await expect(visible(other.owner)).rejects.toThrow(/PERMISSION_DENIED/);
  });
});
