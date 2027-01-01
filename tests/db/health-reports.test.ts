import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedDemoClinic } from "../../scripts/demo-clinic/seed";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";
import { call, runClinicDay } from "./fixtures/clinic-day";
import { local } from "./fixtures/demo-driver";

/* 11.12 Government health reporting, phase 1 (docs/feature-specs/11.12-dhis2-reporting.md): the counters, rules, forms,
   the monthly report's versions, approval and lock, files, rights and isolation. Synthetic data only. */
afterAll(async () => {
  await pool.end();
});

type Day = Awaited<ReturnType<typeof runClinicDay>>;
type Line = { id: string; name: string; rule: Record<string, unknown> | null; computed: number | null; value: number | null;
  reason: string | null; data_element_uid: string | null };
type Report = { id: string; row_version: number; current_version: number; period: string;
  version: { version: number; status: string; lines: Line[]; warnings: Record<string, number> };
  versions: { version: number; status: string }[] };
type Form = { id: string; row_version: number; name: string; lines: (Line & { position: number })[] };

let d: Day;
let admin: { user: string; membership: string };
let thisMonth: string;
let lastMonth: string;
let lastMonthEnd: string;
let monthEnd: string;

const count = async (org: string, facility: string, from: string, to: string, rule: unknown) =>
  (await asSuperuser<{ n: number }>("select private.health_count($1, $2, $3, $4, private.health_rule($1, $5)) as n",
    [org, facility, from, to, JSON.stringify(rule)])).rows[0]!.n;
const prepare = (who: string, org: string, facility: string, form: string, period: string) =>
  call<Report>(who, "select public.prepare_health_report($1, $2, $3, $4, $5) as r", [org, facility, form, period, key()]);
const lineOf = (r: Report, pick: (l: Line) => boolean) => r.version.lines.find(pick)!;

beforeAll(async () => {
  d = await runClinicDay("Health");
  admin = await addStaff(d.owner, d.org, ["clinic_admin"], "Adèle Admin");
  const m = await asSuperuser<{ this: string; last: string; last_end: string; end: string }>(`select
      to_char(date_trunc('month', (now() at time zone 'Africa/Douala')::date), 'YYYY-MM-DD') as this,
      to_char(date_trunc('month', (now() at time zone 'Africa/Douala')::date) - interval '1 month', 'YYYY-MM-DD') as last,
      to_char(date_trunc('month', (now() at time zone 'Africa/Douala')::date) - interval '1 day', 'YYYY-MM-DD') as last_end,
      to_char(date_trunc('month', (now() at time zone 'Africa/Douala')::date) + interval '1 month' - interval '1 day', 'YYYY-MM-DD') as end`);
  ({ this: thisMonth, last: lastMonth, last_end: lastMonthEnd, end: monthEnd } = m.rows[0]!);
});

describe("counters (11.12)", () => {
  it("count the clinic day's visit, patient, diagnosis and lab test, with sex, age and codes", async () => {
    const c = (rule: unknown) => count(d.org, d.facility, thisMonth, monthEnd, rule);
    // The patient is a woman born in 1990, seen today for a consultation; malaria (B54) confirmed; thick smear positive.
    expect(await c({ counter: "visits" })).toBe(1);
    expect(await c({ counter: "visits", visit_types: ["consultation", "emergency"], sex: "female", age_min_months: 60 })).toBe(1);
    expect(await c({ counter: "visits", sex: "male" })).toBe(0);
    expect(await c({ counter: "visits", age_max_months: 60 })).toBe(0);
    expect(await c({ counter: "visits", visit_types: ["follow_up"] })).toBe(0);
    expect(await c({ counter: "new_patients" })).toBe(1);
    expect(await c({ counter: "diagnoses", icd10: ["B50-B54"] })).toBe(1);
    expect(await c({ counter: "diagnoses", icd10: ["b54"], certainty: "confirmed" })).toBe(1);
    expect(await c({ counter: "diagnoses", icd10: ["B54"] })).toBe(1);
    expect(await c({ counter: "diagnoses", icd10: ["A00-A09", "J00-J22"] })).toBe(0);
    expect(await c({ counter: "lab_tests", test_ids: [d.ge] })).toBe(1);
    expect(await c({ counter: "lab_tests", test_ids: [d.ge], result: "positive" })).toBe(1);
    expect(await c({ counter: "lab_tests", test_ids: [d.ge], result: "positive", sex: "male" })).toBe(0);
    const outcome = (await asSuperuser<{ o: string | null }>("select outcome as o from visits where id = $1", [d.visitId])).rows[0]!.o;
    expect(await c({ counter: "referrals" })).toBe(outcome === "referred" || outcome === "transferred" ? 1 : 0);
    // Nothing is counted for another month or another clinic's site.
    expect(await count(d.org, d.facility, lastMonth, lastMonthEnd, { counter: "diagnoses", icd10: ["B54"] })).toBe(0);
    const other = await createClinic("HealthOther");
    expect(await count(d.org, other.facility, thisMonth, monthEnd, { counter: "visits" })).toBe(0);
  });

  it("a code matches its subcodes, a range covers its categories, and uncoded diagnoses are only warned about", async () => {
    const m = await asSuperuser<{ a: boolean; b: boolean; c: boolean; e: boolean }>(`select
      private.icd_matches(private.icd_key('B50.9'), '["B50"]') as a, private.icd_matches(private.icd_key('a09'), '["A00-A09"]') as b,
      private.icd_matches(private.icd_key('A10'), '["A00-A09"]') as c, private.icd_matches(private.icd_key(null), '["A00-A09"]') as e`);
    expect(m.rows[0]).toEqual({ a: true, b: true, c: false, e: false });
    const w = await asSuperuser<{ w: Record<string, number> }>("select private.health_warnings($1, $2, $3, $4) as w",
      [d.org, d.facility, thisMonth, monthEnd]);
    expect(w.rows[0]!.w).toEqual({ uncoded_diagnoses: 0, no_birth_date: 0, imported_patients: 0 });
  });

  it("new patients count at their first visit at the site (TD-262); imported and unseen records are not new", async () => {
    const reg = (family: string) => call<{ patient_id: string }>(d.reception.user,
      "select public.register_patient($1, $2, $3, 'Test', 'male', '2024-01-10', null, null, null, null, null, null, null, '[]', $4) as r",
      [d.org, d.facility, family, key()]).then((r) => r.patient_id);
    const siteB = (await asSuperuser<{ id: string }>(
      "insert into facilities (organization_id, name, code, timezone) values ($1, 'Site Nouveaux', 'SNX', 'Africa/Douala') returning id",
      [d.org])).rows[0]!.id;
    const checkIn = (facility: string, patient: string) => call(d.owner,
      "select public.check_in_patient($1, $2, $3, 'consultation', 'normal', 'doctor', null, null, $4) as r", [d.org, facility, patient, key()]);
    const rule = { counter: "new_patients", sex: "male", age_max_months: 60 };
    const before = { a: await count(d.org, d.facility, thisMonth, monthEnd, rule), b: await count(d.org, siteB, thisMonth, monthEnd, rule) };
    const unseen = await reg("Jamais Vu");
    const seenAtB = await reg("Vu Ailleurs");
    const seenBefore = await reg("Deja Vu");
    void unseen;
    await checkIn(siteB, seenAtB);
    // A visit last month at site A: not new this month, even with a visit today.
    const old = await checkIn(d.facility, seenBefore) as { id: string };
    await asSuperuser("update visits set ticket_date = $2 where id = $1", [old.id, lastMonth]);
    await checkIn(d.facility, seenBefore).catch(() => undefined);
    expect(await count(d.org, d.facility, thisMonth, monthEnd, rule)).toBe(before.a);
    expect(await count(d.org, siteB, thisMonth, monthEnd, rule)).toBe(before.b + 1);
    expect(await count(d.org, d.facility, lastMonth, lastMonthEnd, rule)).toBeGreaterThanOrEqual(1);
    // An imported record seen this month is not new; it shows as imported.
    const imp = await call<{ patient_id: string }>(d.owner, "select public.import_patient($1, $2, $3, 'create', null, null, $4) as r",
      [d.org, siteB, JSON.stringify({ family_name: "Importe", given_names: "Test", sex: "male", date_of_birth: "2024-01-10",
        legacy_register_number: "HR-1" }), key()]);
    await checkIn(siteB, imp.patient_id);
    expect(await count(d.org, siteB, thisMonth, monthEnd, rule)).toBe(before.b + 1);
    const w = await asSuperuser<{ w: Record<string, number> }>("select private.health_warnings($1, $2, $3, $4) as w",
      [d.org, siteB, thisMonth, monthEnd]);
    expect(w.rows[0]!.w.imported_patients).toBe(1);
  });

  it("rules are checked: unknown counters, options and values, and another clinic's tests are refused", async () => {
    const other = await createClinic("HealthRules");
    const otherTest = await call(other.owner, "select public.create_lab_test($1, $2, $3) as r", [other.org, JSON.stringify({
      name: "Test fictif", code: "TF", section: "parasitology", sample_type: "blood",
      parameters: [{ key: "result", name: "Résultat", kind: "choice", choices: ["Négatif", "Positif"], abnormal: ["Positif"] }] }), key()]);
    for (const bad of [{ counter: "deaths" }, { counter: "visits", colour: "red" }, { counter: "visits", sex: "woman" },
      { counter: "visits", age_min_months: 60, age_max_months: 12 }, { counter: "visits", visit_types: ["party"] },
      { counter: "diagnoses" }, { counter: "diagnoses", icd10: ["B5"] }, { counter: "diagnoses", icd10: ["B54-B50"] },
      { counter: "diagnoses", icd10: ["B54"], certainty: "maybe" }, { counter: "lab_tests", test_ids: ["nope"] },
      { counter: "lab_tests", test_ids: [otherTest.id] }, { counter: "lab_tests", test_ids: [d.ge], result: "high" },
      { counter: "referrals", outcomes: ["home"] }, { counter: "new_patients", icd10: ["B54"] }]) {
      await expect(asSuperuser("select private.health_rule($1, $2)", [d.org, JSON.stringify(bad)]), JSON.stringify(bad))
        .rejects.toThrow(/INVALID_RULE/);
    }
    const ok = await asSuperuser<{ r: unknown }>("select private.health_rule($1, $2) as r",
      [d.org, JSON.stringify({ counter: "diagnoses", icd10: ["b50.9", "A00-A09", "b50.9"], sex: null, age_min_months: 0 })]);
    expect(ok.rows[0]!.r).toEqual({ counter: "diagnoses", icd10: ["B509", "A00-A09"] });
  });
});

describe("forms (11.12)", () => {
  const saveSql = "select public.save_health_report_form($1, $2, $3, $4, $5) as r";

  it("are set up by the owner or an admin, with DHIS2 ids and rules; other roles are refused", async () => {
    for (const who of [d.reception.user, d.doctor.user, d.nurse.user, d.cashier.user, d.lab.user]) {
      await expect(asUser(who, "select public.get_health_reporting($1)", [d.org])).rejects.toThrow(/PERMISSION_DENIED/);
      await expect(asUser(who, saveSql, [d.org, null, null, { name: "Formulaire", lines: [] }, key()])).rejects.toThrow(/PERMISSION_DENIED/);
    }
    const def = { name: "Rapport mensuel test", data_set_uid: "Ds123456789", lines: [
      { name: "Consultations", data_element_uid: "De123456789", category_option_combo_uid: "Co123456789", rule: { counter: "visits" } },
      { name: "Décès", data_element_uid: "De987654321", rule: null }] };
    const form = await call<Form>(admin.user, saveSql, [d.org, null, null, def, key()]);
    expect(form.lines.map((l) => [l.position, l.name, l.rule])).toEqual([[1, "Consultations", { counter: "visits" }], [2, "Décès", null]]);

    // Saving again keeps the lines' ids; reordering is allowed; a stale copy is refused.
    const again = await call<Form>(admin.user, saveSql, [d.org, form.id, form.row_version,
      { ...def, lines: [{ ...def.lines[1], id: form.lines[1]!.id }, { ...def.lines[0], id: form.lines[0]!.id }] }, key()]);
    expect(again.lines.map((l) => l.id)).toEqual([form.lines[1]!.id, form.lines[0]!.id]);
    await expect(asUser(admin.user, saveSql, [d.org, form.id, form.row_version, def, key()])).rejects.toThrow(/CONFLICT/);

    // The same data value twice, a combo without a data element, a bad id or rule: refused.
    const bad = (lines: unknown[]) => asUser(admin.user, saveSql, [d.org, again.id, again.row_version, { ...def, lines }, key()]);
    await expect(bad([def.lines[0], def.lines[0]])).rejects.toThrow(/DUPLICATE_LINE/);
    await expect(bad([{ name: "X", category_option_combo_uid: "Co123456789" }])).rejects.toThrow(/INVALID_UID/);
    await expect(bad([{ name: "X", data_element_uid: "short" }])).rejects.toThrow(/INVALID_UID/);
    await expect(bad([{ name: "X", rule: { counter: "visits", sex: "x" } }])).rejects.toThrow(/INVALID_RULE/);
    const after = await call<Form>(admin.user, "select public.get_health_report_form($1, $2) as r", [d.org, again.id]);
    expect(after.row_version).toBe(again.row_version);

    const other = await createClinic("HealthForms");
    await expect(asUser(other.owner, "select public.get_health_report_form($1, $2)", [other.org, form.id])).rejects.toThrow(/NOT_FOUND/);
    await expect(asUser(other.owner, "select public.get_health_report_form($1, $2)", [d.org, form.id])).rejects.toThrow(/PERMISSION_DENIED/);
  });

  it("the example form has typical lines with rules and no DHIS2 ids", async () => {
    const ex = await call<Form>(admin.user, "select public.create_example_health_report_form($1, $2) as r", [d.org, key()]);
    expect(ex.name).toMatch(/Exemple|Example/);
    expect(ex.lines.length).toBe(17);
    expect(ex.lines.filter((l) => l.rule === null).length).toBe(2);
    expect(ex.lines.every((l) => l.data_element_uid === null)).toBe(true);
    const all = await call<{ forms: { id: string; is_example: boolean; lines: number; covered: number }[]; can_approve: boolean }>(
      admin.user, "select public.get_health_reporting($1) as r", [d.org]);
    expect(all.forms.find((f) => f.id === ex.id)).toMatchObject({ is_example: true, lines: 17, covered: 15 });
    expect(all.can_approve).toBe(false);
    expect((await call<{ can_approve: boolean }>(d.owner, "select public.get_health_reporting($1) as r", [d.org])).can_approve).toBe(true);
  });
});

describe("the monthly report (11.12)", () => {
  let form: Form;
  let report: Report;
  const consultWomen = (l: Line) => l.rule?.counter === "visits" && l.rule?.sex === "female" && l.rule?.age_min_months === 60;
  const malariaAll = (l: Line) => l.rule?.counter === "diagnoses" && l.rule?.certainty === undefined && JSON.stringify(l.rule?.icd10) === '["B50-B54"]';

  it("is prepared for a month that has ended, by the owner or an admin of the site", async () => {
    form = await call<Form>(admin.user, "select public.create_example_health_report_form($1, $2) as r", [d.org, key()]);
    await expect(asUser(d.reception.user, "select public.prepare_health_report($1, $2, $3, $4, $5)",
      [d.org, d.facility, form.id, lastMonth, key()])).rejects.toThrow(/PERMISSION_DENIED/);
    await expect(prepare(admin.user, d.org, d.facility, form.id, thisMonth)).rejects.toThrow(/PERIOD_NOT_ENDED/);
    await expect(prepare(admin.user, d.org, d.facility, form.id, "2026-01-15")).rejects.toThrow(/INVALID_PERIOD/);
    await expect(prepare(admin.user, d.org, d.facility, form.id, "2015-01-01")).rejects.toThrow(/INVALID_PERIOD/);
    const other = await createClinic("HealthPrep");
    await expect(prepare(admin.user, d.org, other.facility, form.id, lastMonth)).rejects.toThrow(/NOT_FOUND/);

    report = await prepare(admin.user, d.org, d.facility, form.id, lastMonth);
    expect(report).toMatchObject({ period: lastMonth, current_version: 1, version: { version: 1, status: "draft" } });
    expect(report.version.lines.length).toBe(17);
    expect(lineOf(report, consultWomen).computed).toBe(0);
    expect(lineOf(report, (l) => l.rule === null).computed).toBeNull();
    // Preparing again returns the same report.
    expect((await prepare(d.owner, d.org, d.facility, form.id, lastMonth)).id).toBe(report.id);
  });

  it("is counted again after the clinic day moves to that month, and corrections need a reason", async () => {
    await asSuperuser("update visits set ticket_date = ticket_date - interval '1 month', checked_in_at = checked_in_at - interval '1 month' where organization_id = $1", [d.org]);
    await asSuperuser("update lab_order_items set validated_at = validated_at - interval '1 month' where organization_id = $1", [d.org]);
    await asSuperuser("update patients set created_at = created_at - interval '1 month' where id = $1", [d.patient]);
    report = await call<Report>(admin.user, "select public.recount_health_report($1, $2, $3, $4) as r",
      [d.org, report.id, report.row_version, key()]);
    expect(lineOf(report, consultWomen).computed).toBe(1);
    expect(lineOf(report, malariaAll).computed).toBe(1);
    expect(lineOf(report, (l) => l.rule?.counter === "new_patients").computed).toBe(1);

    const correct = (value: number | null, reason: string | null, line = lineOf(report, consultWomen).id, row = report.row_version) =>
      call<Report>(admin.user, "select public.correct_health_report_value($1, $2, $3, $4, $5, $6, $7) as r",
        [d.org, report.id, row, line, value, reason, key()]);
    await expect(correct(3, null)).rejects.toThrow(/INVALID_REASON/);
    await expect(correct(-1, "Registre papier")).rejects.toThrow(/INVALID_VALUE/);
    await expect(correct(3, "Registre papier", "00000000-0000-4000-8000-000000000000")).rejects.toThrow(/NOT_FOUND/);
    await expect(correct(3, "Registre papier", undefined, report.row_version - 1)).rejects.toThrow(/CONFLICT/);
    report = await correct(3, "Deux patientes vues pendant la panne, notées sur papier");
    expect(lineOf(report, consultWomen)).toMatchObject({ computed: 1, value: 3, reason: "Deux patientes vues pendant la panne, notées sur papier" });
    // A typed-by-hand line.
    report = await correct(12, "Registre du laboratoire", lineOf(report, (l) => l.rule === null).id);
    // Recounting keeps corrections.
    report = await call<Report>(admin.user, "select public.recount_health_report($1, $2, $3, $4) as r",
      [d.org, report.id, report.row_version, key()]);
    expect(lineOf(report, consultWomen).value).toBe(3);

    const audit = await asSuperuser<{ summary: Record<string, unknown> }>(
      "select summary from audit_events where organization_id = $1 and action like 'health_report.%' order by seq", [d.org]);
    const text = JSON.stringify(audit.rows.map((r) => r.summary));
    expect(text).not.toMatch(/Ngono|Synthia|B54|"value"|"computed"/);
  });

  it("only the owner approves; an approved version is locked", async () => {
    const approveSql = "select public.approve_health_report($1, $2, $3, $4) as r";
    await expect(asUser(admin.user, approveSql, [d.org, report.id, report.row_version, key()])).rejects.toThrow(/PERMISSION_DENIED/);
    report = await call<Report>(d.owner, approveSql, [d.org, report.id, report.row_version, key()]);
    expect(report.version.status).toBe("approved");

    await expect(asUser(admin.user, "select public.recount_health_report($1, $2, $3, $4)", [d.org, report.id, report.row_version, key()]))
      .rejects.toThrow(/REPORT_APPROVED/);
    await expect(asUser(admin.user, "select public.correct_health_report_value($1, $2, $3, $4, $5, $6, $7)",
      [d.org, report.id, report.row_version, report.version.lines[0]!.id, 9, "Encore une erreur", key()])).rejects.toThrow(/REPORT_APPROVED/);
    await expect(asSuperuser("update health_report_versions set lines = '[]' where report_id = $1", [report.id])).rejects.toThrow(/REPORT_LOCKED/);
    await expect(asSuperuser("delete from health_report_versions where report_id = $1", [report.id])).rejects.toThrow(/REPORT_LOCKED/);
  });

  it("DHIS2 files need an approved version and the site's org unit; each file is audited without figures", async () => {
    const exportSql = "select public.record_health_report_export($1, $2, $3, $4) as r";
    await expect(asUser(admin.user, exportSql, [d.org, report.id, 1, "json"])).rejects.toThrow(/ORG_UNIT_MISSING/);
    const unitSql = "select public.set_facility_org_unit($1, $2, $3, $4) as r";
    await expect(asUser(d.reception.user, unitSql, [d.org, d.facility, "Ab123456789", key()])).rejects.toThrow(/PERMISSION_DENIED/);
    await expect(asUser(admin.user, unitSql, [d.org, d.facility, "12345", key()])).rejects.toThrow(/INVALID_ORG_UNIT/);
    await call(admin.user, unitSql, [d.org, d.facility, "Ab123456789", key()]);
    const site = await asSuperuser("insert into facilities (organization_id, name, code, timezone) values ($1, 'Site Fictif B', 'SFB', 'Africa/Douala') returning id", [d.org]);
    await expect(asUser(admin.user, unitSql, [d.org, site.rows[0]!.id, "Ab123456789", key()])).rejects.toThrow(/ORG_UNIT_TAKEN/);

    await call(admin.user, exportSql, [d.org, report.id, 1, "json"]);
    await call(admin.user, exportSql, [d.org, report.id, 1, "csv"]);
    await expect(asUser(admin.user, exportSql, [d.org, report.id, 1, "xml"])).rejects.toThrow(/INVALID_REQUEST/);
    const audit = await asSuperuser<{ summary: Record<string, unknown> }>(
      "select summary from audit_events where organization_id = $1 and action = 'health_report.export' order by seq desc limit 1", [d.org]);
    expect(audit.rows[0]!.summary).toMatchObject({ format: "csv", version: 1, status: "approved" });
  });

  it("a correction after approval is a new version with a reason; the approved one stays as it was", async () => {
    const reviseSql = "select public.revise_health_report($1, $2, $3, $4, $5) as r";
    await expect(asUser(admin.user, reviseSql, [d.org, report.id, report.row_version, " ", key()])).rejects.toThrow(/INVALID_REASON/);
    // The form changes after version 1: version 1 keeps its copy of the lines.
    const f = await call<Form>(admin.user, "select public.get_health_report_form($1, $2) as r", [d.org, form.id]);
    await call(admin.user, "select public.save_health_report_form($1, $2, $3, $4, $5) as r", [d.org, form.id, f.row_version,
      { name: f.name, lines: f.lines.map((l, i) => ({ ...l, name: i === 0 ? "Ligne renommée" : l.name })) }, key()]);

    report = await call<Report>(admin.user, reviseSql, [d.org, report.id, report.row_version, "Visites oubliées du 12", key()]);
    expect(report).toMatchObject({ current_version: 2, version: { version: 2, status: "draft" } });
    expect(report.versions.map((v) => [v.version, v.status])).toEqual([[2, "draft"], [1, "approved"]]);
    expect(lineOf(report, consultWomen).value).toBe(3);
    expect(report.version.lines[0]!.name).toBe("Ligne renommée");
    const v1 = await call<Report>(admin.user, "select public.get_health_report($1, $2, $3) as r", [d.org, report.id, 1]);
    expect(v1.version).toMatchObject({ version: 1, status: "approved" });
    expect(v1.version.lines[0]!.name).not.toBe("Ligne renommée");

    await expect(asUser(admin.user, "select public.record_health_report_export($1, $2, $3, $4)", [d.org, report.id, 2, "json"]))
      .rejects.toThrow(/REPORT_NOT_APPROVED/);
    await call(admin.user, "select public.record_health_report_export($1, $2, $3, $4) as r", [d.org, report.id, 2, "print"]);
    await expect(asUser(admin.user, reviseSql, [d.org, report.id, report.row_version, "Encore", key()])).rejects.toThrow(/REPORT_NOT_APPROVED/);

    const list = await call<{ id: string; current_version: number; status: string }[]>(admin.user,
      "select public.list_health_reports($1, null) as r", [d.org]);
    expect(list.find((r) => r.id === report.id)).toMatchObject({ current_version: 2, status: "draft" });
  });

  it("is not visible to another clinic, nor to someone who cannot reach the site", async () => {
    const other = await createClinic("HealthIso");
    await expect(asUser(other.owner, "select public.get_health_report($1, $2, null)", [other.org, report.id])).rejects.toThrow(/NOT_FOUND/);
    expect(await call(other.owner, "select public.list_health_reports($1, null) as r", [other.org])).toEqual([]);

    const site = await asSuperuser<{ id: string }>("select id from facilities where organization_id = $1 and code = 'SFB'", [d.org]);
    const adminB = await addStaff(d.owner, d.org, ["clinic_admin"], "Admin Site B");
    await asSuperuser("update memberships set all_facilities = false where organization_id = $1 and user_id = $2", [d.org, adminB.user]);
    await asSuperuser("insert into membership_facilities (organization_id, membership_id, facility_id) values ($1, $2, $3)",
      [d.org, adminB.membership, site.rows[0]!.id]);
    await expect(asUser(adminB.user, "select public.get_health_report($1, $2, null)", [d.org, report.id])).rejects.toThrow(/NOT_FOUND/);
    await expect(prepare(adminB.user, d.org, d.facility, form.id, lastMonth)).rejects.toThrow(/NOT_FOUND/);
    expect(await call(adminB.user, "select public.list_health_reports($1, null) as r", [d.org])).toEqual([]);
  });
});

describe("the demo clinic (11.12)", () => {
  it("the example form's counters agree with simple counts of the demo data", async () => {
    const demo = await seedDemoClinic(local, { tag: `h${Date.now().toString(36)}` });
    const org = demo.organizationId;
    const site = (await asSuperuser<{ id: string }>("select id from facilities where organization_id = $1", [org])).rows[0]!.id;
    const c = (rule: unknown) => count(org, site, thisMonth, monthEnd, rule);
    const plain = async (sql: string) => Number((await asSuperuser<{ n: string }>(sql, [org])).rows[0]!.n);
    expect(await c({ counter: "visits" })).toBe(await plain(
      "select count(*) as n from visits where organization_id = $1 and status <> 'cancelled'"));
    expect(await c({ counter: "new_patients" })).toBe(await plain(`select count(*) as n from patients p where p.organization_id = $1
      and p.source = 'qlinicpal' and exists (select 1 from visits v where v.patient_id = p.id and v.status <> 'cancelled')`));
    // The demo has one malaria diagnosis (B54, provisional) and one R53.
    expect(await c({ counter: "diagnoses", icd10: ["B50-B54"] })).toBe(1);
    expect(await c({ counter: "diagnoses", icd10: ["B50-B54"], certainty: "confirmed" })).toBe(0);
    expect(await c({ counter: "diagnoses", icd10: ["R53"] })).toBe(1);
    const ge = (await asSuperuser<{ id: string }>("select id from lab_tests where organization_id = $1 and code = 'GE'", [org])).rows[0]!.id;
    expect(await c({ counter: "lab_tests", test_ids: [ge] })).toBe(await plain(`select count(*) as n from lab_order_items it
      join lab_tests t on t.id = it.test_id where it.organization_id = $1 and t.code = 'GE' and it.validated_version > 0 and it.status <> 'cancelled'`));
  });
});
