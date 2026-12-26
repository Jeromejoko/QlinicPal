import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// TD-292, TD-293 (docs/feature-specs/td-291-293-messaging.md): "To ask again" in the segment filters, and who may
// send a message to one patient. Synthetic people only; random numbers so reruns never clash.
const phone = () => `+2376${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
interface Estimate { matched: number; recipients: number }

async function clinic(label: string) {
  const c = await createClinic(label);
  const staff = async (role: string) => (await addStaff(c.owner, c.org, [role], `${role} ${label}`)).user;
  const reception = await staff("receptionist");
  const register = async (family: string) => (await call<{ patient_id: string }>(reception,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, $4, null, null, null, null, null, '[]', $5) as r",
    [c.org, c.facility, family, phone(), key()])).patient_id;
  const version = (id: string) => asSuperuser<{ v: number }>("select row_version as v from patients where id = $1", [id])
    .then((r) => r.rows[0]!.v);
  const agree = async (id: string) => call(reception, "select public.set_patient_messaging($1, $2, $3, 'yes', 'none', null, 'fr', $4) as r",
    [c.org, id, await version(id), key()]);
  const preview = (user: string, filter: unknown) => call<Estimate>(user, "select public.preview_news($1, $2) as r", [c.org, filter]);
  const send = (user: string, filter: unknown, expected: number, segment: string | null = null) =>
    call<{ id: string; recipients: number }>(user, "select public.send_news($1, $2, $3, 'Rappel : vaccination samedi.', $4, $5) as r",
      [c.org, filter, segment, expected, key()]);
  return { ...c, staff, reception, register, agree, preview, send };
}

describe("TD-293: a message to one patient", () => {
  it("is for the owner, the clinic admin and reception; the role list says so", async () => {
    const roles = await asSuperuser<{ key: string }>(
      `select r.key from role_permissions rp join roles r on r.id = rp.role_id
       where rp.permission_key = 'patient.message' and r.organization_id is null order by r.key`);
    expect(roles.rows.map((r) => r.key)).toEqual(["clinic_admin", "owner", "receptionist"]);
  });

  it("reception sends to one patient who agreed, and it is listed on that patient", async () => {
    const c = await clinic("Msg-One");
    const id = await c.register("Ndi");
    await c.agree(id);
    expect(await c.preview(c.reception, { patient_id: id })).toMatchObject({ matched: 1, recipients: 1 });
    const sent = await c.send(c.reception, { patient_id: id }, 1);
    expect(sent.recipients).toBe(1);
    const messages = await call<{ kind: string; body: string }[]>(c.reception, "select public.list_patient_messages($1, $2) as r", [c.org, id]);
    expect(messages).toMatchObject([{ kind: "news", body: "Rappel : vaccination samedi." }]);
    // Counts only in the audit, as for any send.
    const audit = await asSuperuser<{ summary: Record<string, unknown> }>(
      "select summary from audit_events where organization_id = $1 and action = 'news.send'", [c.org]);
    expect(audit.rows).toHaveLength(1);
    expect(JSON.stringify(audit.rows[0]!.summary)).not.toContain("vaccination");
  });

  it("reception may not send to a group, a saved segment or a narrowed filter, nor see the sends; others may not send at all", async () => {
    const c = await clinic("Msg-Group");
    const id = await c.register("Fon");
    await c.agree(id);
    for (const filter of [{}, { sex: "female" }, { patient_id: id, sex: "female" }, { patient_id: id, messages: "ask_again" }]) {
      await expect(c.preview(c.reception, filter), JSON.stringify(filter)).rejects.toThrow("PERMISSION_DENIED");
      await expect(c.send(c.reception, filter, 1), JSON.stringify(filter)).rejects.toThrow("PERMISSION_DENIED");
    }
    const segment = await call<{ id: string }>(c.owner, "select public.save_patient_segment($1, 'Femmes', $2, $3) as r",
      [c.org, { sex: "female" }, key()]);
    await expect(c.send(c.reception, { patient_id: id }, 1, segment.id)).rejects.toThrow("PERMISSION_DENIED");
    await expect(asUser(c.reception, "select public.list_news_broadcasts($1)", [c.org])).rejects.toThrow("PERMISSION_DENIED");
    for (const role of ["nurse", "doctor", "cashier", "lab_technician"]) {
      const user = await c.staff(role);
      await expect(c.preview(user, { patient_id: id }), role).rejects.toThrow("PERMISSION_DENIED");
    }
    // The clinic admin still sends to groups (segments rights), and to one patient.
    const admin = await c.staff("clinic_admin");
    expect(await c.preview(admin, { patient_id: id })).toMatchObject({ recipients: 1 });
    expect(await c.preview(admin, {})).toMatchObject({ recipients: 1 });
  });

  it("another clinic's reception reaches no one with this clinic's patient id", async () => {
    const c = await clinic("Msg-Iso");
    const id = await c.register("Iso");
    await c.agree(id);
    const other = await clinic("Msg-IsoOther");
    expect(await call<Estimate>(other.reception, "select public.preview_news($1, $2) as r", [other.org, { patient_id: id }]))
      .toMatchObject({ matched: 0, recipients: 0 });
    await expect(asUser(other.reception, "select public.send_news($1, $2, null, 'x', 0, $3)", [other.org, { patient_id: id }, key()]))
      .rejects.toThrow("INVALID_REQUEST");
    await expect(asUser(other.reception, "select public.preview_news($1, $2)", [c.org, { patient_id: id }])).rejects.toThrow("PERMISSION_DENIED");
  });
});

describe("TD-292: To ask again", () => {
  it("lists the patients the record asks again: reminders-only (v1) or clinic messages only; never STOP, no or both", async () => {
    const c = await clinic("Msg-Ask");
    const set = (id: string, sql: string) => asSuperuser(`update patients set ${sql} where id = $1`, [id]);
    const remindersOnly = await c.register("RemindersOnly");
    await set(remindersOnly, `message_consent = 'yes', message_channel = 'none', message_language = 'fr', message_consent_at = now(),
      message_consent_version = 'v1'`);
    const newsOnly = await c.register("NewsOnly");
    await set(newsOnly, "news_consent = 'yes', news_consent_at = now(), news_consent_source = 'staff'");
    const both = await c.register("Both");
    await c.agree(both);
    await c.register("NotAsked");
    const said = await c.register("SaidNo");
    await set(said, `message_consent = 'no', message_consent_at = now(), message_consent_version = 'v1',
      news_consent = 'yes', news_consent_at = now(), news_consent_source = 'staff'`);
    const stopped = await c.register("Stopped");
    await set(stopped, `message_consent = 'yes', message_channel = 'none', message_language = 'fr', message_consent_at = now(),
      message_consent_version = 'v1', news_consent = 'no', news_consent_at = now(), news_consent_source = 'stop_reply'`);

    // Two to ask again; only the clinic-messages-only one can already receive clinic messages.
    expect(await c.preview(c.owner, { messages: "ask_again" })).toMatchObject({ matched: 2, recipients: 1 });
    expect(await c.preview(c.owner, { messages: "ask_again", patient_id: remindersOnly })).toMatchObject({ matched: 1 });
    expect(await c.preview(c.owner, { messages: "ask_again", patient_id: both })).toMatchObject({ matched: 0 });
    // Once asked again, the patient leaves the list.
    await c.agree(remindersOnly);
    expect(await c.preview(c.owner, { messages: "ask_again" })).toMatchObject({ matched: 1 });
    await expect(c.preview(c.owner, { messages: "not_asked" })).rejects.toThrow("INVALID_REQUEST");
  });
});
