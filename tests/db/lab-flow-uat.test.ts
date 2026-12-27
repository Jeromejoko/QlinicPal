import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, passLabGate, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// UAT batch 2, lab flow (docs/feature-specs/uat-batch2-lab-flow.md). Synthetic people and tests only.
//   UAT-46: the lab confirms normal results, a doctor the others. UAT-43: handed over when given, then History.
//   UAT-44: urgent tests skip pay-first, the bill stays owed. UAT-49: no SMS/WhatsApp. UAT-56: the doctor's bell.
interface Item { id: string; test_name: string; status: string; result_flag: string | null; row_version: number }
interface Detail { id: string; order_number: string; stage: string; pay_first: boolean; delivered_at: string | null;
  items: Item[]; deliveries: { method: string; delivered_by_name?: string }[] }
interface LabNotice { order_id: string; order_number: string; flag: string | null; all_done: boolean; patient_name: string | null; new: boolean }
interface Notices { clinician: boolean; unseen: number; latest_id: number | null; lab: LabNotice[]; lab_to_confirm: number | null }

const NUM = { name: "Glycémie", section: "biochemistry", sample_type: "blood", parameters: [
  { key: "glu", name: "Glucose", kind: "number", unit: "g/L", decimals: 2, ranges: [{ low: 0.7, high: 1.1, critical_high: 3 }] }] };
const GE = { name: "Goutte épaisse", section: "parasitology", sample_type: "blood", parameters: [
  { key: "result", name: "Résultat", kind: "choice", choices: ["Négatif", "Positif"], abnormal: ["Positif"] }] };
const TEXT = { name: "Aspect des urines", section: "other", sample_type: "urine", parameters: [{ key: "x", name: "Aspect", kind: "text" }] };

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const detail = (user: string, org: string, id: string) => call<Detail>(user, "select public.get_lab_order($1, $2) as r", [org, id]);
const collect = (user: string, org: string, d: Detail) =>
  passLabGate(d.id).then(() => call<Detail>(user, "select public.collect_lab_samples($1, $2, $3, $4) as r",
    [org, d.id, d.items.map((i) => i.id), key()]));
const enter = (user: string, org: string, item: Item, values: unknown) =>
  call<Detail>(user, "select public.enter_lab_result($1, $2, $3, $4, null, null, $5) as r",
    [org, item.id, item.row_version, JSON.stringify(values), key()]);
const validate = (user: string, org: string, item: Item) =>
  call<Detail>(user, "select public.validate_lab_result($1, $2, $3, $4) as r", [org, item.id, item.row_version, key()]);
const deliver = (user: string, org: string, d: Detail, method: string) =>
  call<Detail>(user, "select public.record_lab_delivery($1, $2, $3, $4) as r", [org, d.id, method, key()]);
const byName = (d: { items: Item[] }, name: string) => d.items.find((i) => i.test_name === name)!;

async function clinic(label: string) {
  const c = await createClinic(label);
  await asSuperuser("update public.organizations set payment_timing = 'after_visit' where id = $1", [c.org]);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carine Caisse");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nadia Nurse");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Dr Daniel");
  const doctor2 = await addStaff(c.owner, c.org, ["doctor"], "Dr Dora");
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  const service = (name: string, amount: number) =>
    call<{ id: string }>(c.owner, "select public.create_service($1, $2, null, 'laboratory', $3, $4) as r", [c.org, name, amount, key()])
      .then((s) => s.id);
  const test = async (d: Record<string, unknown>, price: number) =>
    (await call<{ id: string }>(lab.user, "select public.create_lab_test($1, $2, $3) as r", [c.org, JSON.stringify({
      ...d, service_id: await service(String(d.name), price) }), key()])).id;
  const tests = { glu: await test(NUM, 1500), ge: await test(GE, 2000), text: await test(TEXT, 1000) };
  let n = 0;
  // A request the doctor asked for, for a new synthetic patient; paid unless asked otherwise.
  const order = async (testIds: string[], opts: { pay?: boolean; urgent?: boolean; urgentVisit?: boolean } = {}) => {
    n += 1;
    const who = await call<{ patient_id: string }>(reception.user,
      "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 40, null, null, null, null, null, null, '[]', $4) as r",
      [c.org, c.facility, `Fictif${"ABCDEFGH"[n]}`, key()]).then((r) => r.patient_id);
    const visit = await call<{ id: string }>(reception.user,
      "select public.check_in_patient($1, $2, $3, 'lab_only', $4, 'doctor', null, null, $5) as r",
      [c.org, c.facility, who, opts.urgentVisit ? "urgent" : "normal", key()]);
    const o = await call<{ id: string }>(lab.user, "select public.create_lab_order($1, $2, 'walk_in', null, null, $3, $4, $5) as r",
      [c.org, visit.id, opts.urgent ?? false, testIds, key()]);
    // Synthetic set-up: the doctor is the one who asked (as from a consultation).
    await asSuperuser("update public.lab_orders set requested_by = $2 where id = $1", [o.id, doctor.user]);
    if (opts.pay ?? true) {
      await asUser(cashier.user, "select public.take_visit_payment($1, $2, 'mobile_money', 'mtn', 'MM-TEST-1', $3)",
        [c.org, visit.id, key()]);
    }
    return { visit: visit.id, id: o.id };
  };
  const ready = async (testIds: string[], values: Record<string, unknown>[]) => {
    const o = await order(testIds);
    let d = await collect(lab.user, c.org, await detail(lab.user, c.org, o.id));
    for (const [i, v] of values.entries()) d = await enter(lab.user, c.org, d.items[i]!, v);
    return d;
  };
  return { ...c, reception, cashier, nurse, doctor, doctor2, lab, tests, order, ready };
}

const notices = (user: string, c: { org: string; facility: string }) =>
  call<Notices>(user, "select public.list_my_notices($1, $2) as r", [c.org, c.facility]);
const toConfirm = (user: string, c: { org: string; facility: string }) =>
  call<{ orders: Detail[] }>(user, "select public.list_lab_to_confirm($1, $2) as r", [c.org, c.facility]).then((r) => r.orders);

describe("UAT batch 2: who confirms a result (UAT-46)", () => {
  it("the lab confirms a normal result; abnormal, critical and uncompared results wait for a doctor", async () => {
    const c = await clinic("LabFlow-Confirm");
    const d = await c.ready([c.tests.glu, c.tests.ge, c.tests.text], [{ glu: 0.9 }, { result: "Positif" }, { x: "Trouble" }]);
    expect(d.items.map((i) => [i.test_name, i.result_flag])).toEqual(
      [["Glycémie", "normal"], ["Goutte épaisse", "abnormal"], ["Aspect des urines", null]]);
    await validate(c.lab.user, c.org, byName(d, "Glycémie"));
    for (const name of ["Goutte épaisse", "Aspect des urines"]) {
      await expect(validate(c.lab.user, c.org, byName(d, name))).rejects.toThrow("DOCTOR_CONFIRMS");
    }

    // Doctors see the requests waiting for them (and only those), then confirm them.
    expect((await toConfirm(c.doctor2.user, c)).map((o) => o.id)).toEqual([d.id]);
    await expect(toConfirm(c.lab.user, c)).rejects.toThrow("PERMISSION_DENIED");
    await expect(toConfirm(c.nurse.user, c)).rejects.toThrow("PERMISSION_DENIED");
    let doc = await detail(c.doctor2.user, c.org, d.id);
    doc = await validate(c.doctor2.user, c.org, byName(doc, "Goutte épaisse"));
    doc = await validate(c.doctor2.user, c.org, byName(doc, "Aspect des urines"));
    expect(doc.stage).toBe("done");
    expect(await toConfirm(c.doctor2.user, c)).toEqual([]);

    // A critical result goes first on the doctor's list.
    const crit = await c.ready([c.tests.glu], [{ glu: 3.5 }]);
    const abn = await c.ready([c.tests.ge], [{ result: "Positif" }]);
    expect(crit.items[0]!.result_flag).toBe("critical");
    expect((await toConfirm(c.doctor.user, c)).map((o) => o.id)).toEqual([crit.id, abn.id]);

    // Nurses still cannot open the request or confirm; other clinics are refused.
    await expect(detail(c.nurse.user, c.org, abn.id)).rejects.toThrow("PERMISSION_DENIED");
    await expect(validate(c.nurse.user, c.org, abn.items[0]!)).rejects.toThrow("PERMISSION_DENIED");
    const other = await createClinic("LabFlow-Confirm-B");
    const otherDoctor = await addStaff(other.owner, other.org, ["doctor"], "Dr Autre");
    await expect(validate(otherDoctor.user, other.org, abn.items[0]!)).rejects.toThrow("NOT_FOUND");
    await expect(detail(otherDoctor.user, other.org, abn.id)).rejects.toThrow("NOT_FOUND");
    await expect(validate(otherDoctor.user, c.org, abn.items[0]!)).rejects.toThrow("PERMISSION_DENIED");
  });
});

describe("UAT batch 2: handover and shares (UAT-43, UAT-49, UAT-56)", () => {
  it("prints only once confirmed; only the lab marks it given; nothing is sent by SMS or WhatsApp", async () => {
    const c = await clinic("LabFlow-Give");
    let d = await c.ready([c.tests.glu], [{ glu: 0.8 }]);
    await expect(deliver(c.doctor.user, c.org, d, "print")).rejects.toThrow("NOT_VALIDATED");
    d = await validate(c.lab.user, c.org, d.items[0]!);
    // The doctor prints the report (logged); nurses may too; reception may not.
    d = await deliver(c.doctor.user, c.org, d, "print");
    await deliver(c.nurse.user, c.org, d, "print");
    await expect(deliver(c.reception.user, c.org, d, "print")).rejects.toThrow("PERMISSION_DENIED");
    // Only the lab hands it over.
    for (const who of [c.doctor.user, c.nurse.user]) await expect(deliver(who, c.org, d, "given")).rejects.toThrow("PERMISSION_DENIED");
    for (const m of ["sms", "whatsapp"]) await expect(deliver(c.lab.user, c.org, d, m)).rejects.toThrow("NOT_AVAILABLE");
    await expect(deliver(c.lab.user, c.org, d, "email")).rejects.toThrow("INVALID_REQUEST");
    d = await deliver(c.lab.user, c.org, d, "given");
    expect(d.delivered_at).not.toBeNull();
    expect(d.deliveries.map((x) => x.method)).toEqual(["print", "print", "given"]);
    const log = await asSuperuser<{ method: string; status: string }>(
      "select method, status from lab_deliveries where order_id = $1 order by delivered_at", [d.id]);
    expect(log.rows.every((r) => r.status === "done")).toBe(true);
    const audit = await asSuperuser<{ summary: { method: string } }>(
      "select summary from audit_events where organization_id = $1 and action = 'patient.lab_deliver' order by seq", [c.org]);
    expect(audit.rows.map((r) => r.summary.method)).toEqual(["print", "print", "given"]);
  });

  it("the doctor who asked is told when results are confirmed, abnormal ones marked, and how many wait", async () => {
    const c = await clinic("LabFlow-Notice");
    const start = await notices(c.doctor.user, c);
    expect(start).toMatchObject({ clinician: true, lab: [], lab_to_confirm: 0 });

    const normal = await c.ready([c.tests.glu], [{ glu: 0.9 }]);
    await validate(c.lab.user, c.org, normal.items[0]!);
    const abn = await c.ready([c.tests.ge], [{ result: "Positif" }]);
    let n = await notices(c.doctor.user, c);
    expect(n.lab_to_confirm).toBe(1);
    expect(n.lab).toMatchObject([{ order_id: normal.id, flag: null, all_done: true, new: true }]);
    expect(n.lab[0]!.patient_name).toMatch(/Synthia Fictif/);
    await validate(c.doctor2.user, c.org, abn.items[0]!);
    n = await notices(c.doctor.user, c);
    expect(n.lab_to_confirm).toBe(0);
    expect(n.lab.map((x) => [x.order_id, x.flag])).toEqual([[abn.id, "abnormal"], [normal.id, null]]);
    expect(n.unseen).toBeGreaterThanOrEqual(2);
    // Another doctor is not told about requests they did not ask for; lab notices are seen once the bell is opened.
    expect((await notices(c.doctor2.user, c)).lab).toEqual([]);
    await asUser(c.doctor.user, "select public.mark_notices_seen($1, $2, $3)", [c.org, c.facility, n.latest_id ?? 0]);
    n = await notices(c.doctor.user, c);
    expect(n.lab.every((x) => !x.new)).toBe(true);
    expect(n.unseen).toBe(0);
    // No result value, test name or note is in the bell ("40.98" in a time of day is not the result 0.9).
    expect(JSON.stringify(n)).not.toMatch(/Positif|Glyc|Goutte|(?<!\d)0\.9/);
  });

  it("an urgent unpaid request is first on the list and sampled once Emergency, pay later is recorded; its bill stays owed (UAT-44, 03.08d)", async () => {
    const c = await clinic("LabFlow-Urgent");
    await asSuperuser("update public.organizations set payment_timing = 'before_doctor' where id = $1", [c.org]);
    const plain = await c.order([c.tests.glu], { pay: false });
    const urgent = await c.order([c.tests.ge], { pay: false, urgent: true });
    expect((await detail(c.lab.user, c.org, plain.id)).pay_first).toBe(true);
    // 03.08d: urgent is not let through on its own; the lab records Emergency, pay later with a reason (below).
    let u = await detail(c.lab.user, c.org, urgent.id);
    expect(u).toMatchObject({ pay_first: true, stage: "to_sample" });
    // An ordinary request for an urgent visit is urgent too: tagged, before the others.
    const forUrgentVisit = await c.order([c.tests.text], { pay: false, urgentVisit: true });
    expect((await detail(c.lab.user, c.org, forUrgentVisit.id)).pay_first).toBe(true);
    const list = await call<{ orders: { id: string; urgent: boolean }[] }>(c.lab.user, "select public.list_lab_worklist($1, $2) as r", [c.org, c.facility]);
    expect(list.orders.map((o) => [o.id, o.urgent])).toEqual([[urgent.id, true], [forUrgentVisit.id, true], [plain.id, false]]);
    await call(c.lab.user,
      "select public.record_payment_decision($1, null, $2, 'pay_later', null, null, null, null, 'Urgence vitale', null, null, null, null, $3) as r",
      [c.org, urgent.id, key()]);
    u = await detail(c.lab.user, c.org, urgent.id);
    expect(u.pay_first).toBe(false);
    await collect(c.lab.user, c.org, u);
    const owed = await asSuperuser<{ n: string }>(
      "select count(*) as n from private.owed_bills($1, $2) b join invoices i on i.id = b.invoice_id where i.visit_id = $3", [c.org, c.facility, urgent.visit]);
    expect(Number(owed.rows[0]!.n)).toBe(1);
  });
});
