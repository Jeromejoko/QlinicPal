import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asServiceRole, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Backlog task 22: patient segments and News messages. Synthetic data; random numbers so reruns never clash.
interface Found { total: number; with_news: number; patients: { id: string; family_name: string; news: string }[] }
interface Estimate { matched: number; recipients: number; whatsapp: number; sms: number; cost_minor: number; budget_left_minor: number | null }
const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const day = (n: number) => asSuperuser<{ d: string }>(
  "select to_char((now() at time zone 'Africa/Douala')::date + $1::int, 'YYYY-MM-DD') as d", [n]).then((r) => r.rows[0]!.d);
const phone = () => `+2376${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const register = async (given: string, o: { sex?: string; age?: number; city?: string | null; news?: boolean; whatsapp?: boolean } = {}) => {
    const id = await call<{ patient_id: string }>(reception.user,
      "select public.register_patient($1, $2, $3, 'Synthia', $4, null, $5, null, null, null, null, null, null, '[]', $6) as r",
      [c.org, c.facility, given, o.sex ?? "female", o.age ?? 30, key()]).then((r) => r.patient_id);
    // A WhatsApp number comes with the reminder consent (11.03); News consent is its own answer (task 20).
    await asSuperuser(`update patients set city = $2, phone_primary = $3, whatsapp_phone = $4,
      message_consent = case when $4::text is null then message_consent else 'yes' end,
      message_channel = case when $4::text is null then message_channel else 'whatsapp' end,
      message_language = case when $4::text is null then message_language else 'fr' end,
      message_consent_at = case when $4::text is null then message_consent_at else now() end,
      news_consent = $5, news_consent_at = case when $5::text is null then null else now() end where id = $1`,
    [id, o.city ?? null, phone(), o.whatsapp ? phone() : null, o.news === undefined ? null : o.news ? "yes" : "no"]);
    return id;
  };
  const visit = async (patient: string, daysAgo: number) => {
    const v = await call<{ id: string }>(reception.user,
      "select public.check_in_patient($1, $2, $3, 'consultation', 'normal', 'doctor', null, null, $4) as r",
      [c.org, c.facility, patient, key()]);
    if (daysAgo > 0) {
      await asSuperuser(`update visits set status = 'clinically_closed', outcome = 'home', ticket_date = $2::date,
        checked_in_at = $2::date + time '09:00' where id = $1`, [v.id, await day(-daysAgo)]);
    }
  };
  return { ...c, reception, register, visit };
}

describe("patient segments and News (backlog task 22)", () => {
  it("finds patients by visit, age, sex, town and last visit, and saves a filter as a segment", async () => {
    const c = await clinic("Seg-Find");
    const back = await c.register("Alpha", { city: "Douala", news: true, whatsapp: true });
    await c.visit(back, 400);
    await c.visit(back, 0);
    const fresh = await c.register("Bravo", { city: " douala ", sex: "male", age: 8 });
    await c.visit(fresh, 0);
    const gone = await c.register("Charlie", { city: "Yaoundé", news: true, age: 70 });
    await c.visit(gone, 300);
    const today = await day(0);
    const find = (filter: object) => call<Found>(c.owner, "select public.find_segment_patients($1, $2, 50, 0) as r", [c.org, filter]);

    expect((await find({ visit: "new", from: today, to: today })).patients.map((p) => p.family_name)).toEqual(["Bravo"]);
    expect((await find({ visit: "returning", from: today, to: today })).patients.map((p) => p.family_name)).toEqual(["Alpha"]);
    expect((await find({ visit: "seen", from: today, to: today, town: "douala" })).total).toBe(2);
    expect((await find({ visit: "lapsed" })).patients.map((p) => p.family_name)).toEqual(["Charlie"]);
    expect((await find({ town: "DOUALA" })).total).toBe(2);
    expect((await find({ sex: "male" })).total).toBe(1);
    expect((await find({ age_min: 65 })).patients.map((p) => p.family_name)).toEqual(["Charlie"]);
    expect((await find({ age_max: 14 })).patients.map((p) => p.family_name)).toEqual(["Bravo"]);
    expect((await find({ last_visit_to: await day(-100) })).patients.map((p) => p.family_name)).toEqual(["Charlie"]);
    const all = await find({});
    expect(all).toMatchObject({ total: 3, with_news: 2 });

    // Bad filters and wrong people.
    await expect(find({ visit: "new" })).rejects.toThrow(/INVALID_REQUEST/);
    await expect(find({ nonsense: 1 })).rejects.toThrow(/INVALID_REQUEST/);
    await expect(find({ age_min: "old" })).rejects.toThrow(/INVALID_REQUEST/);
    await expect(asUser(c.reception.user, "select public.find_segment_patients($1, '{}', 50, 0)", [c.org])).rejects.toThrow(/PERMISSION_DENIED/);
    const other = await createClinic("Seg-Other");
    await expect(asUser(other.owner, "select public.find_segment_patients($1, '{}', 50, 0)", [c.org])).rejects.toThrow(/PERMISSION_DENIED/);

    // Saved segments: a name per clinic, archived not deleted, audited.
    const saved = await call<{ id: string }>(c.owner, "select public.save_patient_segment($1, 'Douala', $2, $3) as r",
      [c.org, { town: "Douala" }, key()]);
    await expect(asUser(c.owner, "select public.save_patient_segment($1, ' douala ', '{}', $2)", [c.org, key()])).rejects.toThrow(/NAME_TAKEN/);
    expect(await call<unknown[]>(c.owner, "select public.list_patient_segments($1) as r", [c.org]))
      .toEqual([expect.objectContaining({ id: saved.id, name: "Douala", filter: { town: "Douala" } })]);
    expect(await call<unknown[]>(other.owner, "select public.list_patient_segments($1) as r", [other.org])).toEqual([]);
    await asUser(c.owner, "select public.archive_patient_segment($1, $2, $3)", [c.org, saved.id, key()]);
    expect(await call<unknown[]>(c.owner, "select public.list_patient_segments($1) as r", [c.org])).toEqual([]);
    const audit = await asSuperuser("select action from audit_events where organization_id = $1 and action like 'segment.%' order by seq", [c.org]);
    expect(audit.rows.map((r) => r.action)).toEqual(["segment.save", "segment.archive"]);
  });

  it("sends News only to patients who agreed, after showing the count and the cost, and checks consent again at sending", async () => {
    const c = await clinic("Seg-News");
    const wa = await c.register("Echo", { news: true, whatsapp: true });
    const sms = await c.register("Foxtrot", { news: true });
    await c.register("Golf", { news: false });
    const leaving = await c.register("Hotel", { news: true, whatsapp: true });

    const estimate = await call<Estimate>(c.owner, "select public.preview_news($1, '{}') as r", [c.org]);
    expect(estimate).toMatchObject({ matched: 4, recipients: 3, whatsapp: 2, sms: 1, cost_minor: 2 * 20 + 100, budget_left_minor: null });

    const send = (expected: number, body = "Journée de dépistage gratuit samedi.") =>
      call<{ id: string; recipients: number }>(c.owner, "select public.send_news($1, '{}', null, $2, $3, $4) as r",
        [c.org, body, expected, key()]);
    // The count changed since it was shown: shown again first.
    await expect(send(2)).rejects.toThrow(/CONFLICT/);
    await expect(send(3, "  ")).rejects.toThrow(/INVALID_REQUEST/);
    await expect(asUser(c.reception.user, "select public.send_news($1, '{}', null, 'x', 3, $2)", [c.org, key()])).rejects.toThrow(/PERMISSION_DENIED/);
    // Over the month's budget: nothing queued.
    await asSuperuser("insert into messaging_settings (organization_id, monthly_budget_minor) values ($1, 100)", [c.org]);
    await expect(send(3)).rejects.toThrow(/BUDGET_EXCEEDED/);
    await asSuperuser("update messaging_settings set monthly_budget_minor = null where organization_id = $1", [c.org]);

    const sent = await send(3);
    expect(sent.recipients).toBe(3);
    // Hotel replies STOP before the messages go out.
    await asSuperuser("update patients set news_consent = 'no' where id = $1", [leaving]);

    // Only the service key may claim; the jobs carry the text, the number and the channel.
    await expect(asUser(c.owner, "select public.claim_news(50)", [])).rejects.toThrow();
    const jobs = (await asServiceRole<{ r: { message_id: string; channel: string; phone: string; body: string; clinic_name: string }[] }>(
      "select public.claim_news(200) as r", [])).rows[0]!.r.filter((j) => j.clinic_name === "Clinique Seg-News");
    expect(jobs.map((j) => j.channel).sort()).toEqual(["sms", "whatsapp"]);
    expect(jobs.every((j) => j.body === "Journée de dépistage gratuit samedi.")).toBe(true);
    const log = await asSuperuser<{ patient_id: string; template: string; to_masked: string }>(
      "select patient_id, template, to_masked from message_log where organization_id = $1 order by patient_id", [c.org]);
    expect(log.rows.map((r) => r.patient_id).sort()).toEqual([wa, sms].sort());
    expect(log.rows.every((r) => r.template === "news" && r.to_masked.includes("*"))).toBe(true);

    const history = await call<{ recipients: number; pending: number; skipped: number; body: string }[]>(c.owner,
      "select public.list_news_broadcasts($1) as r", [c.org]);
    expect(history).toEqual([expect.objectContaining({ recipients: 3, pending: 0, skipped: 1 })]);
    // A second claim finds nothing more for this clinic.
    const again = (await asServiceRole<{ r: { clinic_name: string }[] }>("select public.claim_news(200) as r", [])).rows[0]!.r;
    expect(again.filter((j) => j.clinic_name === "Clinique Seg-News")).toEqual([]);
    // The audit holds counts only, never the text.
    const audit = await asSuperuser<{ summary: Record<string, unknown> }>(
      "select summary from audit_events where organization_id = $1 and action = 'news.send'", [c.org]);
    expect(audit.rows).toHaveLength(1);
    expect(JSON.stringify(audit.rows[0]!.summary)).not.toContain("dépistage");
  });
});
