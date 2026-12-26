import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// UAT batch 6 (docs/feature-specs/uat-batch6-patient-record.md): one question about messages, "Send message" to one
// patient, and the messages of a patient. Synthetic people only; random numbers so reruns never clash.
const phone = () => `+2376${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = (await addStaff(c.owner, c.org, ["receptionist"], `Reception ${label}`)).user;
  const register = async (family: string) => (await call<{ patient_id: string }>(reception,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, $4, null, null, null, null, null, '[]', $5) as r",
    [c.org, c.facility, family, phone(), key()])).patient_id;
  const version = (id: string) => asSuperuser<{ v: number }>("select row_version as v from patients where id = $1", [id])
    .then((r) => r.rows[0]!.v);
  return { ...c, reception, register, version };
}

interface Rec { row_version: number; record: { messages: { consent: string | null }; news: { consent: string | null } } }
const answer = async (c: Awaited<ReturnType<typeof clinic>>, user: string, id: string, consent: string, channel: string | null,
  wa: string | null, language: string | null) =>
  call<Rec>(user, "select public.set_patient_messaging($1, $2, $3, $4, $5, $6, $7, $8) as r",
    [c.org, id, await c.version(id), consent, channel, wa, language, key()]);

describe("UAT-33: one question, Can the clinic message you?", () => {
  it("sets both consents with one answer, keeps both in the history under the new text, and changes them together", async () => {
    const c = await clinic("PR-Ask");
    const id = await c.register("Ndi");
    const wa = phone();
    const yes = await answer(c, c.reception, id, "yes", "whatsapp", wa, "fr");
    expect(yes.record.messages.consent).toBe("yes");
    expect(yes.record.news.consent).toBe("yes");
    const p = await asSuperuser<{ message_consent: string; news_consent: string; whatsapp_phone: string; message_consent_version: string }>(
      "select message_consent, news_consent, whatsapp_phone, message_consent_version from patients where id = $1", [id]);
    expect(p.rows[0]).toEqual({ message_consent: "yes", news_consent: "yes", whatsapp_phone: wa, message_consent_version: "v2" });
    const history = await call<{ kind: string; consent: string; text_version: string }[]>(c.owner,
      "select public.list_patient_message_consents($1, $2) as r", [c.org, id]);
    expect(history.map((h) => `${h.kind}:${h.consent}:${h.text_version}`).sort()).toEqual(["news:yes:v2", "reminders:yes:v2"]);

    const no = await answer(c, c.reception, id, "no", null, null, null);
    expect([no.record.messages.consent, no.record.news.consent]).toEqual(["no", "no"]);
    const after = await asSuperuser<{ whatsapp_phone: string | null }>("select whatsapp_phone from patients where id = $1", [id]);
    expect(after.rows[0]!.whatsapp_phone).toBeNull();
    // Audited as a change of the messages section, with field names only.
    const audit = await asSuperuser<{ n: string }>(
      "select count(*) as n from audit_events where entity_id = $1 and action = 'patient.update' and summary->>'section' = 'messages'", [id]);
    expect(Number(audit.rows[0]!.n)).toBe(2);
  });

  it("asks again a patient who agreed under the reminders-only text, and refuses bad answers, the stale version, and other clinics", async () => {
    const c = await clinic("PR-AskOld");
    const id = await c.register("Fon");
    await asSuperuser(`update patients set message_consent = 'yes', message_channel = 'none', message_language = 'fr',
      message_consent_at = now(), message_consent_version = 'v1' where id = $1`, [id]);
    const again = await answer(c, c.reception, id, "yes", "none", null, "fr");
    expect(again.record.news.consent).toBe("yes");
    await expect(answer(c, c.reception, id, "maybe", null, null, null)).rejects.toThrow("INVALID_REQUEST");
    await expect(answer(c, c.reception, id, "yes", "whatsapp", "+237222000000", "fr")).rejects.toThrow("INVALID_PHONE");
    await expect(asUser(c.reception, "select public.set_patient_messaging($1, $2, 1, 'no', null, null, null, $3)", [c.org, id, key()]))
      .rejects.toThrow("CONFLICT");
    const other = await clinic("PR-AskOther");
    await expect(answer(c, other.owner, id, "no", null, null, null)).rejects.toThrow(/PERMISSION_DENIED|NOT_FOUND/);
  });
});

interface Estimate { matched: number; recipients: number }
describe("UAT-32: Send message to one patient, logged on the patient", () => {
  it("reaches only the patient who agreed, shows the count first, and lists the message on that patient", async () => {
    const c = await clinic("PR-Send");
    const agreed = await c.register("Agreed");
    const refused = await c.register("Refused");
    const notAsked = await c.register("NotAsked");
    await answer(c, c.reception, agreed, "yes", "none", null, "fr");
    await answer(c, c.reception, refused, "no", null, null, null);

    const one = (id: string) => call<Estimate>(c.owner, "select public.preview_news($1, $2) as r", [c.org, { patient_id: id }]);
    expect(await one(agreed)).toMatchObject({ matched: 1, recipients: 1 });
    expect(await one(refused)).toMatchObject({ matched: 1, recipients: 0 });
    expect(await one(notAsked)).toMatchObject({ matched: 1, recipients: 0 });
    // A list with all three: only the one who agreed.
    expect(await call<Estimate>(c.owner, "select public.preview_news($1, '{}') as r", [c.org])).toMatchObject({ matched: 3, recipients: 1 });

    await call(c.owner, "select public.send_news($1, $2, null, 'Journée de dépistage samedi.', 1, $3) as r",
      [c.org, { patient_id: agreed }, key()]);
    await expect(asUser(c.owner, "select public.send_news($1, $2, null, 'x', 0, $3)", [c.org, { patient_id: refused }, key()]))
      .rejects.toThrow("INVALID_REQUEST");
    await expect(asUser(c.owner, "select public.preview_news($1, $2)", [c.org, { patient_id: "not-a-uuid" }])).rejects.toThrow("INVALID_REQUEST");

    const messages = await call<{ kind: string; body: string; status: string; by: string }[]>(c.reception,
      "select public.list_patient_messages($1, $2) as r", [c.org, agreed]);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ kind: "news", body: "Journée de dépistage samedi.", status: "pending" });
    expect(await call<unknown[]>(c.reception, "select public.list_patient_messages($1, $2) as r", [c.org, refused])).toEqual([]);
  });

  it("keeps another clinic's patients out, and the messages to those who may read patients", async () => {
    const c = await clinic("PR-SendIso");
    const id = await c.register("Iso");
    await answer(c, c.reception, id, "yes", "none", null, "fr");
    const other = await clinic("PR-SendIsoOther");
    // The other clinic's owner, with this clinic's patient id: no match in their own clinic, and no access to this one.
    expect(await call<Estimate>(other.owner, "select public.preview_news($1, $2) as r", [other.org, { patient_id: id }]))
      .toMatchObject({ matched: 0, recipients: 0 });
    await expect(asUser(other.owner, "select public.list_patient_messages($1, $2)", [c.org, id])).rejects.toThrow("PERMISSION_DENIED");
    await expect(asUser(other.owner, "select public.list_patient_messages($1, $2)", [other.org, id])).rejects.toThrow("NOT_FOUND");
    // TD-293: reception may message one patient (patient.message), but not a group (tests/db/messaging-permission.test.ts).
    expect(await call<Estimate>(c.reception, "select public.preview_news($1, $2) as r", [c.org, { patient_id: id }]))
      .toMatchObject({ matched: 1, recipients: 1 });
    await expect(asUser(c.reception, "select public.preview_news($1, $2)", [c.org, {}])).rejects.toThrow("PERMISSION_DENIED");
  });
});
