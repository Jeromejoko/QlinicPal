import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asServiceRole, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Backlog task 20: reminders and news are two consents; a STOP reply turns news (and reminders) off. Since UAT-33 one
// answer (set_patient_messaging) sets both; TD-291 removed the commands that set one alone. Synthetic data only.
/** A number no other test uses: a STOP reply reaches every clinic on the platform number. */
const uniquePhone = () => `+2376${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;

interface Rec { row_version: number; news: { consent: string | null; recorded_by: string | null; source: string | null };
  messages: { consent: string | null } }
const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);

async function clinic(label: string, phone: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  const patient = await call<{ patient_id: string }>(reception.user,
    `select public.register_patient($1, $2, 'Ndongo', 'Clarisse Test', 'female', '1990-03-04', null,
       $3, null, null, null, 'fr', null, '[]', $4) as r`, [c.org, c.facility, phone, key()]).then((r) => r.patient_id);
  const version = async () =>
    (await asSuperuser<{ v: number }>("select row_version as v from patients where id = $1", [patient])).rows[0]!.v;
  const news = async (user: string, answer: string, idem = key()) =>
    call<{ row_version: number; record: Rec }>(user, "select public.set_patient_messaging($1, $2, $3, $4, $5, null, $6, $7) as r",
      [c.org, patient, await version(), answer, answer === "yes" ? "none" : null, answer === "yes" ? "fr" : null, idem]);
  const reminders = async (values: [string, string | null, string | null, string | null]) =>
    call(reception.user, "select public.set_patient_messaging($1, $2, $3, $4, $5, $6, $7, $8) as r",
      [c.org, patient, await version(), ...values, key()]);
  const record = () => call<Rec>(reception.user, "select public.open_patient_record($1, $2) as r", [c.org, patient]);
  return { ...c, reception, lab, patient, version, news, reminders, record };
}

describe("news consent (backlog task 20)", () => {
  it("one answer: not asked, then yes, then no; kept in the history and the audit; the older commands are gone", async () => {
    const c = await clinic("News-A", uniquePhone());
    expect((await c.record()).news.consent).toBeNull();

    const idem = key();
    const saved = await c.news(c.reception.user, "yes", idem);
    expect(saved.record.news).toMatchObject({ consent: "yes", recorded_by: "Aline Reception", source: "staff" });
    expect(saved.record.messages.consent).toBe("yes");
    // Pressing again returns the first answer and records nothing twice.
    const again = await call<{ row_version: number }>(c.reception.user,
      "select public.set_patient_messaging($1, $2, $3, 'yes', 'none', null, 'fr', $4) as r", [c.org, c.patient, saved.row_version - 1, idem]);
    expect(again.row_version).toBe(saved.row_version);
    // TD-291: nobody can set one of the two consents alone any more.
    await expect(asUser(c.reception.user, "select public.set_patient_news_consent($1, $2, $3, 'no', $4)",
      [c.org, c.patient, saved.row_version, key()])).rejects.toThrow(/does not exist/);
    await expect(asUser(c.reception.user, "select public.set_patient_message_consent($1, $2, $3, 'no', null, null, null, $4)",
      [c.org, c.patient, saved.row_version, key()])).rejects.toThrow(/does not exist/);

    await c.news(c.reception.user, "no");
    const history = await call<{ kind: string; source: string; consent: string }[]>(c.reception.user,
      "select public.list_patient_message_consents($1, $2) as r", [c.org, c.patient]);
    expect(history.filter((h) => h.kind === "news").map((h) => h.consent)).toEqual(["no", "yes"]);
    const audit = await asSuperuser<{ n: number }>(
      "select count(*)::int as n from audit_events where organization_id = $1 and entity_id = $2 and action = 'patient.update'",
      [c.org, c.patient]);
    expect(audit.rows[0]!.n).toBe(2); // the yes, then the no

    await expect(c.news(c.reception.user, "maybe")).rejects.toThrow(/INVALID_REQUEST/);
    await expect(c.news(c.lab.user, "yes")).rejects.toThrow(/PERMISSION_DENIED/);
  });

  it("a STOP reply turns news and reminders off, for that number only, and is kept as the patient's own choice", async () => {
    const phone = uniquePhone();
    const c = await clinic("News-B", phone);
    const other = await clinic("News-B2", uniquePhone());
    await c.reminders(["yes", "whatsapp", phone, "fr"]); // one answer: reminders and clinic messages
    await other.news(other.reception.user, "yes");

    await expect(asUser(c.reception.user, "select public.record_stop_reply($1, null)", [phone])).rejects.toThrow(/permission denied/);
    await expect(asServiceRole("select public.record_stop_reply('not a number', null)")).rejects.toThrow(/INVALID_REQUEST/);
    const result = await asServiceRole<{ r: { unsubscribed: number } }>("select public.record_stop_reply($1, null) as r", [phone]);
    expect(result.rows[0]!.r.unsubscribed).toBe(1);

    const rec = await c.record();
    expect(rec.news).toMatchObject({ consent: "no", source: "stop_reply", recorded_by: null });
    expect(rec.messages.consent).toBe("no");
    expect((await other.record()).news.consent).toBe("yes"); // another number: untouched
    const history = await asSuperuser<{ kind: string; source: string; consent: string }>(
      "select kind, source, consent from patient_message_consents where patient_id = $1 and source = 'stop_reply' order by kind",
      [c.patient]);
    expect(history.rows).toEqual([{ kind: "news", source: "stop_reply", consent: "no" },
      { kind: "reminders", source: "stop_reply", consent: "no" }]);
    // The planned reminders are cancelled with the consent (11.03 trigger), and a second STOP changes nothing.
    expect((await asServiceRole<{ r: { unsubscribed: number } }>("select public.record_stop_reply($1, null) as r", [phone]))
      .rows[0]!.r.unsubscribed).toBe(0);
    const audit = await asSuperuser<{ summary: unknown }>(
      "select summary from audit_events where entity_id = $1 and action = 'patient.stop_reply'", [c.patient]);
    expect(audit.rowCount).toBe(1);
    expect(JSON.stringify(audit.rows)).not.toContain(phone.slice(4));
  });

  it("a STOP sent to a clinic's own WhatsApp number only reaches that clinic", async () => {
    const phone = uniquePhone();
    const a = await clinic("News-C", phone);
    const b = await clinic("News-C2", phone);
    await a.news(a.reception.user, "yes");
    await b.news(b.reception.user, "yes");
    const own = uniquePhone();
    await asSuperuser("insert into messaging_settings (organization_id, whatsapp_sender) values ($1, $2)", [a.org, own]);
    const result = await asServiceRole<{ r: { unsubscribed: number } }>("select public.record_stop_reply($1, $2) as r", [phone, own]);
    expect(result.rows[0]!.r.unsubscribed).toBe(1);
    expect((await a.record()).news.consent).toBe("no");
    expect((await b.record()).news.consent).toBe("yes");
  });

  it("news_phone: only active patients who said yes", async () => {
    const phone = uniquePhone();
    const c = await clinic("News-D", phone);
    const phoneOf = () => asSuperuser<{ p: string | null }>("select private.news_phone(p) as p from patients p where id = $1", [c.patient])
      .then((r) => r.rows[0]!.p);
    expect(await phoneOf()).toBeNull();
    await c.news(c.reception.user, "yes");
    expect(await phoneOf()).toBe(phone);
    await c.news(c.reception.user, "no");
    expect(await phoneOf()).toBeNull();
  });
});
