import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, clinicDay, createClinic, key, passLabGate, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Group 14: validation, report, results for doctors and nurses, lab revenue (06.11-06.14). Synthetic data only.
interface Item { id: string; test_name: string; status: string; validated_version: number; row_version: number; result_flag?: string | null }
interface Validated { item_id: string; test_name: string; version: number; values: { key: string; value: unknown; flag: string | null }[];
  flag: string | null; validated_by_name: string; correcting: boolean }
interface Detail { id: string; order_number: string; items: Item[]; second_validation: boolean;
  results: { item_id: string; version: number | null; entered_by_me: boolean; correction_reason: string | null; validated_version: number }[] }
interface ReaderOrder { id: string; order_number: string; items: Item[]; results: Validated[] }
interface Invoice { id: string; status: string; total_minor: number; row_version: number }

const HB = { name: "Hémoglobine", section: "haematology", sample_type: "blood", parameters: [
  { key: "hb", name: "Hémoglobine", kind: "number", unit: "g/dL", decimals: 1, ranges: [{ low: 12, high: 16, critical_low: 7 }] }] };
const GE = { name: "Goutte épaisse", section: "parasitology", sample_type: "blood", parameters: [
  { key: "result", name: "Résultat", kind: "choice", choices: ["Négatif", "Positif"], abnormal: ["Positif"] }] };
const FREE = { name: "Test sans prix", section: "other", sample_type: "urine", parameters: [{ key: "x", name: "X", kind: "text" }] };

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const detail = (user: string, org: string, id: string) => call<Detail>(user, "select public.get_lab_order($1, $2) as r", [org, id]);
const collect = (user: string, org: string, d: Detail) =>
  passLabGate(d.id).then(() => call<Detail>(user, "select public.collect_lab_samples($1, $2, $3, $4) as r",
    [org, d.id, d.items.map((i) => i.id), key()]));
const enter = (user: string, org: string, item: Item, values: unknown, reason: string | null = null) =>
  call<Detail>(user, "select public.enter_lab_result($1, $2, $3, $4, null, $5, $6) as r",
    [org, item.id, item.row_version, JSON.stringify(values), reason, key()]);
const validate = (user: string, org: string, item: Item, idem = key()) =>
  call<Detail>(user, "select public.validate_lab_result($1, $2, $3, $4) as r", [org, item.id, item.row_version, idem]);
const visitOrders = (user: string, org: string, visit: string) =>
  call<ReaderOrder[]>(user, "select public.list_visit_lab_orders($1, $2) as r", [org, visit]);
const report = (user: string, org: string, id: string) =>
  call<ReaderOrder & { pending: string[]; clinic: { name: string }; site: { name: string }; family_name: string }>(user,
    "select public.get_lab_report($1, $2) as r", [org, id]);
const patientResults = (user: string, org: string, patient: string) =>
  call<ReaderOrder[]>(user, "select public.list_patient_lab_results($1, $2) as r", [org, patient]);
const settings = (user: string, org: string, on: boolean) =>
  call<{ row_version: number }>(user, "select public.update_lab_settings($1, (select row_version from organizations where id = $1), $2, $3) as r",
    [org, on, key()]);
const byName = (d: { items: Item[] }, name: string) => d.items.find((i) => i.test_name === name)!;

async function clinic(label: string) {
  const c = await createClinic(label);
  // These tests are about validation, not the pay-first rule (lab-redesign.test.ts): each order is paid at once.
  await asSuperuser("update public.organizations set payment_timing = 'after_visit' where id = $1", [c.org]);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carine Caisse");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nadia Nurse");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Dr Daniel");
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  const lab2 = await addStaff(c.owner, c.org, ["lab_technician"], "Léa Labo");
  const service = (name: string, amount: number) =>
    call<{ id: string }>(c.owner, "select public.create_service($1, $2, null, 'laboratory', $3, $4) as r", [c.org, name, amount, key()])
      .then((s) => s.id);
  const test = async (d: Record<string, unknown>, price: number | null) =>
    (await call<{ id: string }>(lab.user, "select public.create_lab_test($1, $2, $3) as r", [c.org, JSON.stringify({
      ...d, service_id: price === null ? null : await service(String(d.name), price) }), key()])).id;
  const tests = { hb: await test(HB, 3000), ge: await test(GE, 2000), free: await test(FREE, null) };
  const patient = await call<{ patient_id: string }>(reception.user,
    "select public.register_patient($1, $2, 'Charlie', 'Synthia', 'female', null, 30, '+237699000003', null, null, null, null, null, '[]', $3) as r",
    [c.org, c.facility, key()]).then((r) => r.patient_id);
  let first = true;
  const order = async (testIds: string[], pay = true) => {
    // A patient has one open visit at a time: later orders are for new patients.
    const who = first ? patient : await call<{ patient_id: string }>(reception.user,
      "select public.register_patient($1, $2, 'Delta', 'Synthia', 'female', null, 40, null, null, null, null, null, null, '[]', $3) as r",
      [c.org, c.facility, key()]).then((r) => r.patient_id);
    first = false;
    const visit = await call<{ id: string }>(reception.user,
      "select public.check_in_patient($1, $2, $3, 'lab_only', 'normal', 'doctor', null, null, $4) as r", [c.org, c.facility, who, key()]);
    // UAT-50: a test with no price is ordered only on an urgent request.
    const o = await call<{ id: string }>(lab.user, "select public.create_lab_order($1, $2, 'walk_in', null, null, $5, $3, $4) as r",
      [c.org, visit.id, testIds, key(), testIds.includes(tests.free)]);
    // Samples wait for payment (queue fixes: pay before service, whatever the clinic's timing): the cashier takes it.
    const due = await asSuperuser<{ n: string }>("select coalesce(sum(total_minor), 0) as n from invoices where visit_id = $1", [visit.id]);
    if (pay && Number(due.rows[0]!.n) > 0) {
      await asUser(cashier.user, "select public.take_visit_payment($1, $2, 'mobile_money', 'mtn', 'MM-TEST-1', $3)",
        [c.org, visit.id, key()]);
    }
    return { visit: visit.id, id: o.id };
  };
  return { ...c, reception, cashier, nurse, doctor, lab, lab2, tests, patient, order };
}

describe("validation, report and results for readers (06.11-06.13)", () => {
  it("validates, corrects with a reason and validates again; readers see only validated versions", async () => {
    const c = await clinic("LabValidation-Flow");
    const o = await c.order([c.tests.hb, c.tests.ge]);
    let d = await collect(c.lab.user, c.org, await detail(c.lab.user, c.org, o.id));
    d = await enter(c.lab.user, c.org, byName(d, "Hémoglobine"), { hb: 6.5 });
    await expect(validate(c.lab.user, c.org, byName(d, "Goutte épaisse"))).rejects.toThrow("INVALID_TRANSITION"); // no result yet

    // Entered, not validated: the doctor sees the status and flag but no values.
    let [seen] = await visitOrders(c.doctor.user, c.org, o.visit);
    expect(byName(seen!, "Hémoglobine")).toMatchObject({ status: "resulted", validated_version: 0 });
    expect(seen!.results).toEqual([]);

    // UAT-46: the haemoglobin of 6.5 is critical, so the lab cannot confirm it: a doctor does.
    await expect(validate(c.lab.user, c.org, byName(d, "Hémoglobine"))).rejects.toThrow("DOCTOR_CONFIRMS");
    const idem = key();
    d = await validate(c.doctor.user, c.org, byName(d, "Hémoglobine"), idem);
    expect(byName(d, "Hémoglobine")).toMatchObject({ status: "validated", validated_version: 1 });
    await expect(validate(c.lab.user, c.org, byName(d, "Hémoglobine"))).rejects.toThrow("INVALID_TRANSITION");
    [seen] = await visitOrders(c.nurse.user, c.org, o.visit);
    expect(seen!.results).toMatchObject([{ test_name: "Hémoglobine", version: 1, flag: "critical", validated_by_name: "Daniel",
      correcting: false, values: [{ key: "hb", value: 6.5, flag: "critical_low" }] }]);

    // Correction after validation needs a reason; the readers keep version 1 until version 2 is validated.
    await expect(enter(c.lab.user, c.org, byName(d, "Hémoglobine"), { hb: 12.5 })).rejects.toThrow("REASON_REQUIRED");
    await expect(enter(c.lab.user, c.org, byName(d, "Hémoglobine"), { hb: 12.5 }, "x")).rejects.toThrow("REASON_REQUIRED");
    d = await enter(c.lab.user, c.org, byName(d, "Hémoglobine"), { hb: 12.5 }, "Mauvais tube analysé");
    expect(d.results.find((r) => r.version === 2)).toMatchObject({ correction_reason: "Mauvais tube analysé", validated_version: 1 });
    [seen] = await visitOrders(c.doctor.user, c.org, o.visit);
    expect(seen!.results[0]).toMatchObject({ version: 1, correcting: true, values: [{ value: 6.5 }] });
    d = await validate(c.lab.user, c.org, byName(d, "Hémoglobine"));
    [seen] = await visitOrders(c.doctor.user, c.org, o.visit);
    expect(seen!.results[0]).toMatchObject({ version: 2, correcting: false, flag: "normal", values: [{ value: 12.5 }] });

    // The report: validated tests with values, the other as pending; the record lists the order.
    const r = await report(c.doctor.user, c.org, o.id);
    expect(r).toMatchObject({ family_name: "Charlie", pending: ["Goutte épaisse"], results: [{ test_name: "Hémoglobine", version: 2 }] });
    expect(r.clinic.name).toBeTruthy();
    expect((await report(c.lab.user, c.org, o.id)).results).toHaveLength(1);
    expect((await patientResults(c.doctor.user, c.org, c.patient)).map((x) => x.id)).toEqual([o.id]);

    // The order waits "to validate" until the smear is validated too, then sits in "Done" until it is delivered.
    const onList = async () => (await call<{ orders: { id: string; stage: string }[] }>(c.lab.user,
      "select public.list_lab_worklist($1, $2) as r", [c.org, c.facility])).orders.map((x) => [x.id, x.stage]);
    expect(await onList()).toEqual([[o.id, "in_progress"]]);
    d = await enter(c.lab.user, c.org, byName(d, "Goutte épaisse"), { result: "Négatif" });
    await validate(c.lab.user, c.org, byName(d, "Goutte épaisse"));
    expect(await onList()).toEqual([[o.id, "done"]]);

    const audit = await asSuperuser<{ action: string; summary: Record<string, unknown> }>(
      "select action, summary from audit_events where organization_id = $1 and action in ('patient.lab_validate', 'patient.lab_report', 'patient.lab_results_open', 'patient.lab_result') order by seq",
      [c.org]);
    expect(audit.rows.map((x) => x.action)).toEqual(["patient.lab_result", "patient.lab_validate", "patient.lab_result", "patient.lab_validate",
      "patient.lab_report", "patient.lab_report", "patient.lab_results_open", "patient.lab_result", "patient.lab_validate"]);
    expect(audit.rows[2]!.summary).toMatchObject({ correction: true, version: 2 });
    expect(JSON.stringify(audit.rows)).not.toMatch(/Hémoglobine|Goutte|Mauvais|6\.5|12\.5/);

    // UAT-53: the report is printed in the patient's language (else the clinic's), and a choice result shows its
    // normal answers.
    const printed = await report(c.lab.user, c.org, o.id) as unknown as { language: string; choice_normals: Record<string, Record<string, string[]>> };
    expect(printed.language).toBe("fr");
    expect(printed.choice_normals[byName(d, "Goutte épaisse").id]).toEqual({ result: ["Négatif"] });
    expect(Object.keys(printed.choice_normals)).toHaveLength(1);
    await asSuperuser("update patients set preferred_language = 'en' where id = $1", [c.patient]);
    expect((await report(c.lab.user, c.org, o.id) as unknown as { language: string }).language).toBe("en");
  });

  it("with the second-person setting, the one who entered a result cannot validate it", async () => {
    const c = await clinic("LabValidation-Second");
    await expect(settings(c.lab.user, c.org, true)).rejects.toThrow("PERMISSION_DENIED");
    await settings(c.owner, c.org, true);
    const changes = await asSuperuser("select 1 from audit_events where organization_id = $1 and action = 'clinic.lab_settings'", [c.org]);
    expect(changes.rowCount).toBe(1);
    const o = await c.order([c.tests.ge]);
    let d = await collect(c.lab.user, c.org, await detail(c.lab.user, c.org, o.id));
    d = await enter(c.lab.user, c.org, d.items[0]!, { result: "Négatif" });
    expect(d.second_validation).toBe(true);
    expect(d.results[0]!.entered_by_me).toBe(true);
    await expect(validate(c.lab.user, c.org, d.items[0]!)).rejects.toThrow("SAME_VALIDATOR");
    d = await validate(c.lab2.user, c.org, d.items[0]!);
    expect(d.items[0]!.status).toBe("validated");
    await settings(c.owner, c.org, false);
    const o2 = await c.order([c.tests.ge]);
    d = await collect(c.lab.user, c.org, await detail(c.lab.user, c.org, o2.id));
    d = await enter(c.lab.user, c.org, d.items[0]!, { result: "Négatif" });
    expect((await validate(c.lab.user, c.org, d.items[0]!)).items[0]!.status).toBe("validated");
  });

  it("the lab confirms normal results, a doctor the others; only the lab, nurses and doctors read results; other clinics are refused", async () => {
    const c = await clinic("LabValidation-Roles");
    const o = await c.order([c.tests.ge]);
    let d = await collect(c.lab.user, c.org, await detail(c.lab.user, c.org, o.id));
    d = await enter(c.lab.user, c.org, d.items[0]!, { result: "Positif" });
    expect(d.items[0]!.result_flag).toBe("abnormal");
    for (const who of [c.owner, c.nurse.user, c.reception.user]) await expect(validate(who, c.org, d.items[0]!)).rejects.toThrow("PERMISSION_DENIED");
    await expect(validate(c.lab.user, c.org, d.items[0]!)).rejects.toThrow("DOCTOR_CONFIRMS");
    // The doctor opens the request (audited) and confirms it.
    expect((await detail(c.doctor.user, c.org, o.id)).items[0]!.status).toBe("resulted");
    await validate(c.doctor.user, c.org, d.items[0]!);
    const by = await asSuperuser<{ summary: { by: string } }>(
      "select summary from audit_events where organization_id = $1 and action = 'patient.lab_validate'", [c.org]);
    expect(by.rows.map((x) => x.summary.by)).toEqual(["doctor"]);
    for (const who of [c.reception.user, c.cashier.user, c.owner]) {
      await expect(report(who, c.org, o.id)).rejects.toThrow("PERMISSION_DENIED");
      await expect(patientResults(who, c.org, c.patient)).rejects.toThrow("PERMISSION_DENIED");
    }
    await expect(patientResults(c.lab.user, c.org, c.patient)).rejects.toThrow("PERMISSION_DENIED"); // no full record for the lab
    const other = await createClinic("LabValidation-Roles-B");
    const otherDoctor = await addStaff(other.owner, other.org, ["doctor"], "Dr Autre");
    await expect(report(otherDoctor.user, other.org, o.id)).rejects.toThrow("NOT_FOUND");
    await expect(patientResults(otherDoctor.user, other.org, c.patient)).rejects.toThrow("NOT_FOUND");
    await expect(report(otherDoctor.user, c.org, o.id)).rejects.toThrow("PERMISSION_DENIED");
  });
});

describe("lab revenue (06.14)", () => {
  it("counts tests and amounts per test: paid, to pay, no price and cancelled tests; owner only", async () => {
    const c = await clinic("LabRevenue");
    const a = await c.order([c.tests.hb, c.tests.ge, c.tests.free], false); // all kept; bill paid
    const b = await c.order([c.tests.hb, c.tests.ge], false); // smear cancelled; bill issued, not paid
    const inv = async (visit: string) => (await asSuperuser<{ id: string; row_version: number }>(
      "select id, row_version from invoices where visit_id = $1", [visit])).rows[0]!;
    let ia = await inv(a.visit);
    const issued = await call<Invoice>(c.cashier.user, "select public.issue_invoice($1, $2, $3, $4) as r", [c.org, ia.id, ia.row_version, key()]);
    await call(c.cashier.user, "select public.record_payment($1, $2, $3, $4, $5) as r",
      [c.org, issued.id, issued.row_version, JSON.stringify([{ method: "cash", amount_minor: 5000 }]), key()]);
    const smear = (await detail(c.lab.user, c.org, b.id)).items.find((i) => i.test_name === "Goutte épaisse")!;
    await call(c.lab.user, "select public.cancel_lab_item($1, $2, $3, 'Doublon', $4) as r", [c.org, smear.id, smear.row_version, key()]);
    ia = await inv(b.visit);
    await call(c.cashier.user, "select public.issue_invoice($1, $2, $3, $4) as r", [c.org, ia.id, ia.row_version, key()]);
    // Validate the first order's haemoglobin for the turnaround.
    let d = await collect(c.lab.user, c.org, await detail(c.lab.user, c.org, a.id));
    d = await enter(c.lab.user, c.org, byName(d, "Hémoglobine"), { hb: 13 });
    await validate(c.lab.user, c.org, byName(d, "Hémoglobine"));

    const today = clinicDay();
    const revenue = (user: string, facility: string | null, from = today, to = today) =>
      call<{ currency: string; tests: Record<string, unknown>[] }>(user, "select public.lab_revenue($1, $2, $3, $4) as r",
        [c.org, facility, from, to]);
    const r = await revenue(c.owner, c.facility);
    expect(r.currency).toBe("XAF");
    expect(r.tests).toMatchObject([
      { test_name: "Goutte épaisse", done: 1, billed_minor: 2000, paid_minor: 2000, to_pay_minor: 0, no_price: 0, validated: 0,
        avg_turnaround_hours: null },
      { test_name: "Hémoglobine", done: 2, billed_minor: 6000, paid_minor: 3000, to_pay_minor: 3000, validated: 1 },
      { test_name: "Test sans prix", done: 1, billed_minor: 0, no_price: 1 },
    ]);
    expect(Number(r.tests[1]!.avg_turnaround_hours)).toBeGreaterThanOrEqual(0);
    expect((await revenue(c.owner, null)).tests).toHaveLength(3);
    expect((await revenue(c.owner, null, "2020-01-01", "2020-01-31")).tests).toEqual([]);
    await expect(revenue(c.owner, null, "2020-01-01", "2021-06-01")).rejects.toThrow("INVALID_DATES");
    await expect(revenue(c.owner, null, today, "2020-01-01")).rejects.toThrow("INVALID_DATES");
    for (const who of [c.lab.user, c.cashier.user, c.doctor.user]) await expect(revenue(who, null)).rejects.toThrow("PERMISSION_DENIED");
    const other = await createClinic("LabRevenue-B");
    await expect(call(other.owner, "select public.lab_revenue($1, $2, $3, $4) as r", [other.org, c.facility, today, today]))
      .rejects.toThrow("NOT_FOUND");
    expect(JSON.stringify(r)).not.toMatch(/Charlie|Synthia/);
  });
});
