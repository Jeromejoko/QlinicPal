import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Group 10: chronic disease monitoring (05.15). Synthetic people only.
interface Followup { id: string; programme: string; other_name: string | null; systolic_max: number | null; diastolic_max: number | null;
  glucose_max: number | null; review_every_days: number; last_visit_on: string | null; next_due_on: string | null; overdue: boolean;
  ended_at: string | null; end_reason: string | null; row_version: number }
interface Card { chronic: Followup[]; diagnoses: { code: string | null; label: string; main: boolean; ticket_date: string }[] }

const register = (user: string, org: string, facility: string, family: string) =>
  asUser<{ r: { patient_id: string } }>(user,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 50, '+237699000001', null, null, null, null, null, '[]', $4) as r",
    [org, facility, family, key()]).then((r) => r.rows[0]!.r.patient_id);
const checkIn = (user: string, org: string, facility: string, patient: string) =>
  asUser<{ r: { id: string; row_version: number } }>(user,
    "select public.check_in_patient($1, $2, $3, 'consultation', 'normal', 'doctor', null, null, $4) as r",
    [org, facility, patient, key()]).then((r) => r.rows[0]!.r);
const enrol = (user: string, org: string, patient: string, facility: string, programme: string, targets: unknown = null, every = 30,
  name: string | null = null) =>
  asUser<{ r: Card }>(user, "select public.enrol_chronic($1, $2, $3, $4, $5, $6, $7, $8) as r",
    [org, patient, facility, programme, name, targets === null ? null : JSON.stringify(targets), every, key()]).then((r) => r.rows[0]!.r);
const update = (user: string, org: string, f: Followup, targets: unknown, every: number) =>
  asUser<{ r: Card }>(user, "select public.update_chronic($1, $2, $3, $4, $5, $6) as r",
    [org, f.id, f.row_version, targets === null ? null : JSON.stringify(targets), every, key()]).then((r) => r.rows[0]!.r);
const end = (user: string, org: string, f: Followup, reason: string | null) =>
  asUser<{ r: Card }>(user, "select public.end_chronic($1, $2, $3, $4, $5) as r", [org, f.id, f.row_version, reason, key()])
    .then((r) => r.rows[0]!.r);
const card = (user: string, org: string, patient: string) =>
  asUser<{ r: Card }>(user, "select public.get_patient_clinical($1, $2) as r", [org, patient]).then((r) => r.rows[0]!.r);
const due = (user: string, org: string, facility: string, within = 14) =>
  asUser<{ r: (Followup & { family_name: string; phone_primary: string | null })[] }>(user,
    "select public.list_chronic_due($1, $2, $3) as r", [org, facility, within]).then((r) => r.rows[0]!.r);
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
const dateIn = (n: number) => new Date(Date.now() + 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nadia Nurse");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Dr Daniel");
  const a = await register(reception.user, c.org, c.facility, "Alpha");
  return { ...c, reception, nurse, doctor, a };
}

describe("chronic disease monitoring (05.15)", () => {
  it("enrols with targets; due date from enrolment then from the latest visit; change and end", async () => {
    const c = await clinic("Chronic-Enrol");
    let f = (await enrol(c.doctor.user, c.org, c.a, c.facility, "hypertension", { systolic_max: 140, diastolic_max: 90 }, 30)).chronic[0]!;
    expect(f).toMatchObject({ programme: "hypertension", systolic_max: 140, diastolic_max: 90, glucose_max: null, review_every_days: 30,
      last_visit_on: null, next_due_on: dateIn(30), overdue: false });

    // Enrolled 40 days ago, no visit since: overdue.
    await asSuperuser("update chronic_enrolments set enrolled_at = $2 where id = $1", [f.id, daysAgo(40)]);
    f = (await card(c.nurse.user, c.org, c.a)).chronic[0]!;
    expect(f).toMatchObject({ overdue: true, next_due_on: dateIn(-10) });
    // A visit today moves the next due date.
    await checkIn(c.reception.user, c.org, c.facility, c.a);
    f = (await card(c.nurse.user, c.org, c.a)).chronic[0]!;
    expect(f).toMatchObject({ last_visit_on: dateIn(0), next_due_on: dateIn(30), overdue: false });

    f = (await update(c.doctor.user, c.org, f, { systolic_max: 130, diastolic_max: 80, glucose_max: 7.0 }, 60)).chronic[0]!;
    expect(f).toMatchObject({ systolic_max: 130, glucose_max: 7, review_every_days: 60, next_due_on: dateIn(60) });
    await expect(update(c.doctor.user, c.org, { ...f, row_version: 1 }, null, 30)).rejects.toThrow("CONFLICT");
    await expect(end(c.doctor.user, c.org, f, " ")).rejects.toThrow("REASON_REQUIRED");
    f = (await end(c.doctor.user, c.org, f, "Suivi au CHU")).chronic[0]!;
    expect(f).toMatchObject({ end_reason: "Suivi au CHU", next_due_on: null, overdue: false });
    await expect(end(c.doctor.user, c.org, f, "Encore")).rejects.toThrow("INVALID_TRANSITION");
    // Once ended, the programme can be started again.
    expect((await enrol(c.doctor.user, c.org, c.a, c.facility, "hypertension")).chronic).toHaveLength(2);
  });

  it("checks programmes, names, targets and intervals", async () => {
    const c = await clinic("Chronic-Rules");
    await enrol(c.doctor.user, c.org, c.a, c.facility, "diabetes", { glucose_max: 7.2 });
    await expect(enrol(c.doctor.user, c.org, c.a, c.facility, "diabetes")).rejects.toThrow("ALREADY_FOLLOWED");
    await expect(enrol(c.doctor.user, c.org, c.a, c.facility, "cancer")).rejects.toThrow("INVALID_REQUEST");
    await expect(enrol(c.doctor.user, c.org, c.a, c.facility, "other", null, 30, " ")).rejects.toThrow("INVALID_NAME");
    await enrol(c.doctor.user, c.org, c.a, c.facility, "other", null, 90, "Insuffisance rénale");
    await expect(enrol(c.doctor.user, c.org, c.a, c.facility, "other", null, 90, "insuffisance RÉNALE".replace("É", "é")))
      .rejects.toThrow("ALREADY_FOLLOWED");
    expect((await enrol(c.doctor.user, c.org, c.a, c.facility, "other", null, 90, "Goutte")).chronic).toHaveLength(3);
    for (const t of [{ systolic_max: 140 }, { systolic_max: 300, diastolic_max: 90 }, { glucose_max: 2 }, { glucose_max: 7.25 },
                     { glucose_max: "7" }, { weight_max: 80 }]) {
      await expect(enrol(c.doctor.user, c.org, c.a, c.facility, "asthma", t)).rejects.toThrow("INVALID_TARGET");
    }
    await expect(enrol(c.doctor.user, c.org, c.a, c.facility, "asthma", null, 3)).rejects.toThrow("INVALID_INTERVAL");
    await expect(enrol(c.doctor.user, c.org, c.a, c.facility, "asthma", null, 400)).rejects.toThrow("INVALID_INTERVAL");
  });

  it("nurses read, doctors change; other roles, sites and clinics refused; due list; audit without targets", async () => {
    const c = await clinic("Chronic-Roles");
    await expect(enrol(c.nurse.user, c.org, c.a, c.facility, "hypertension")).rejects.toThrow("PERMISSION_DENIED");
    const f = (await enrol(c.doctor.user, c.org, c.a, c.facility, "hypertension", { systolic_max: 140, diastolic_max: 90 })).chronic[0]!;
    await expect(update(c.nurse.user, c.org, f, null, 30)).rejects.toThrow("PERMISSION_DENIED");
    for (const who of [c.owner, c.reception.user]) {
      await expect(card(who, c.org, c.a)).rejects.toThrow("PERMISSION_DENIED");
      await expect(due(who, c.org, c.facility)).rejects.toThrow("PERMISSION_DENIED");
    }
    await expect(asUser(c.doctor.user, "select * from chronic_enrolments")).rejects.toThrow(/permission denied/);

    // Due list: Bravo is overdue, Alpha due in 30 days (not within 14).
    const b = await register(c.reception.user, c.org, c.facility, "Bravo");
    const fb = (await enrol(c.doctor.user, c.org, b, c.facility, "diabetes", null, 14)).chronic[0]!;
    await asSuperuser("update chronic_enrolments set enrolled_at = $2 where id = $1", [fb.id, daysAgo(20)]);
    const list = await due(c.nurse.user, c.org, c.facility);
    expect(list).toEqual([expect.objectContaining({ family_name: "Bravo", programme: "diabetes", overdue: true, phone_primary: "+237699000001" })]);
    expect((await due(c.nurse.user, c.org, c.facility, 60)).map((r) => r.family_name)).toEqual(["Bravo", "Alpha"]);
    await expect(due(c.nurse.user, c.org, c.facility, 90)).rejects.toThrow("INVALID_REQUEST");

    await asSuperuser("update memberships set all_facilities = false where id = $1", [c.nurse.membership]);
    await expect(due(c.nurse.user, c.org, c.facility)).rejects.toThrow("PERMISSION_DENIED");
    const other = await clinic("Chronic-Roles-B");
    await expect(enrol(other.doctor.user, c.org, c.a, c.facility, "asthma")).rejects.toThrow("PERMISSION_DENIED");
    await expect(enrol(other.doctor.user, other.org, c.a, other.facility, "asthma")).rejects.toThrow("NOT_FOUND");
    await expect(due(other.doctor.user, other.org, c.facility)).rejects.toThrow("NOT_FOUND");

    const audit = await asSuperuser<{ action: string; summary: Record<string, unknown> }>(
      "select action, summary from audit_events where organization_id = $1 and (action like 'patient.chronic%' or action = 'clinical.chronic_list') order by seq",
      [c.org]);
    expect(audit.rows.map((r) => r.action)).toEqual(["patient.chronic_enrol", "patient.chronic_enrol", "clinical.chronic_list",
      "clinical.chronic_list"]);
    expect(audit.rows[0]!.summary).toMatchObject({ programme: "hypertension", section: "chronic" });
    expect(audit.rows[2]!.summary).toMatchObject({ count: 1, within_days: 14 });
    expect(JSON.stringify(audit.rows)).not.toContain("140");
    expect(JSON.stringify(audit.rows)).not.toContain("Bravo");
    const chain = await asSuperuser<{ ok: boolean }>("select private.verify_audit_chain($1) as ok", [c.org]);
    expect(chain.rows[0]!.ok).toBe(true);
  });

  it("lists past diagnoses from signed consultations, and merges move follow-ups", async () => {
    const c = await clinic("Chronic-Dx");
    const visit = await checkIn(c.reception.user, c.org, c.facility, c.a);
    const start = (await asUser<{ r: { id: string; row_version: number } }>(c.doctor.user, "select public.start_note($1, $2, 'consultation', $3) as r",
      [c.org, visit.id, key()])).rows[0]!.r;
    await asUser(c.doctor.user, "select public.save_note_draft($1, $2, $3, $4, $5)", [c.org, start.id, start.row_version,
      JSON.stringify({ complaint: "Céphalées", diagnoses: [{ code: "R51", label: "Céphalée", certainty: "provisional" }] }), key()]);
    expect((await card(c.doctor.user, c.org, c.a)).diagnoses).toEqual([]); // a draft does not count
    await asUser(c.doctor.user, "select public.sign_note($1, $2, $3, $4, $5)", [c.org, start.id, start.row_version + 1,
      JSON.stringify({ complaint: "Céphalées", diagnoses: [{ code: "I10", label: "Hypertension artérielle", certainty: "confirmed" },
        { code: null, label: "Stress", certainty: "provisional" }] }), key()]);
    expect((await card(c.nurse.user, c.org, c.a)).diagnoses).toEqual([
      expect.objectContaining({ code: "I10", label: "Hypertension artérielle", main: true, ticket_date: dateIn(0) }),
      expect.objectContaining({ code: null, label: "Stress", main: false }),
    ]);

    // Merge: Bravo into Alpha. Both followed for hypertension: Bravo's one is ended; its asthma moves over.
    const b = await register(c.reception.user, c.org, c.facility, "Bravo");
    await enrol(c.doctor.user, c.org, c.a, c.facility, "hypertension");
    await enrol(c.doctor.user, c.org, b, c.facility, "hypertension");
    await enrol(c.doctor.user, c.org, b, c.facility, "asthma");
    const v = (id: string) => asSuperuser<{ row_version: number }>("select row_version from patients where id = $1", [id]).then((r) => r.rows[0]!.row_version);
    await asUser(c.owner, "select public.merge_patients($1, $2, $3, $4, $5, 'Même personne', $6)", [c.org, c.a, await v(c.a), b, await v(b), key()]);
    const kept = (await card(c.doctor.user, c.org, c.a)).chronic;
    expect(kept.map((f) => [f.programme, f.end_reason])).toEqual([["hypertension", null], ["asthma", null], ["hypertension", "merged"]]);
  });
});
