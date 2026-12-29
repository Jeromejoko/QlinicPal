// Laboratory redesign (spec: docs/feature-specs/lab-redesign.md): walk-ins at the lab, the pay-first rule on samples,
// the lab's own payments and prices, cancelling a whole request, delivery, and what the lab still cannot open.
import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, checkInLab, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

type Item = { id: string; test_name: string; status: string; billing: string; row_version: number };
type Detail = {
  id: string; order_number: string; visit_id: string; source: string; stage: string; prescriber: string | null; urgent: boolean;
  pay_first: boolean; delivered_at: string | null; row_version: number; items: Item[];
  bill: { lab_visit: boolean; state: string; due_minor: number };
  patient_id: string; patient_number: string; family_name: string; phone_primary: string | null; registered_at_lab: boolean;
  deliveries: { method: string; status: string }[];
  results: { item_id: string; version: number }[];
};

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);

const HB = { name: "Hémoglobine", section: "haematology", sample_type: "blood",
  parameters: [{ key: "hb", name: "Hb", kind: "number", unit: "g/dL", decimals: 1, ranges: [{ low: 11.5, high: 16.5 }] }] };
const GLY = { name: "Glycémie", section: "biochemistry", sample_type: "serum",
  parameters: [{ key: "glu", name: "Glucose", kind: "number", unit: "g/L", decimals: 2, ranges: [{ low: 0.7, high: 1.1 }] }] };

async function clinic(label: string) {
  const c = await createClinic(label);
  const admin = await addStaff(c.owner, c.org, ["clinic_admin"], "Ada Admin");
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Dr Daniel");
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  const lab2 = await addStaff(c.owner, c.org, ["lab_technician"], "Léa Labo");
  const labCash = await addStaff(c.owner, c.org, ["lab_technician", "lab_payments"], "Lina Labo Caisse");
  const labPrices = await addStaff(c.owner, c.org, ["lab_prices"], "Paul Tarifs");
  const service = (name: string, amount: number) =>
    call<{ id: string }>(c.owner, "select public.create_service($1, $2, null, 'laboratory', $3, $4) as r", [c.org, name, amount, key()])
      .then((s) => s.id);
  const test = async (d: Record<string, unknown>, price: number | null) =>
    (await call<{ id: string }>(lab.user, "select public.create_lab_test($1, $2, $3) as r", [c.org, JSON.stringify({
      ...d, service_id: price === null ? null : await service(String(d.name), price) }), key()])).id;
  const tests = { hb: await test(HB, 3000), gly: await test(GLY, 2500) };
  return { ...c, admin, reception, doctor, lab, lab2, labCash, labPrices, tests };
}

type C = Awaited<ReturnType<typeof clinic>>;
const walkIn = (user: string, c: C, o: { patient?: string; newPatient?: Record<string, unknown>; tests: string[];
  prescriber?: string; urgent?: boolean; confirm?: boolean }, idem = key()) =>
  call<Detail & { patient_created: boolean }>(user,
    "select public.create_walk_in_lab_request($1, $2, $3, $4, $5, $6, $7, $8, $9) as r",
    [c.org, c.facility, o.patient ?? null, o.newPatient ? JSON.stringify(o.newPatient) : null, o.tests, o.prescriber ?? null,
      o.urgent ?? false, o.confirm ?? false, idem]);
const search = (user: string, c: C, q: string) =>
  call<{ patient_id: string; family_name: string; phone_primary: string; registered_at_lab: boolean; match: string }[]>(user,
    "select public.search_lab_patients($1, $2) as r", [c.org, q]);
const detail = (user: string, c: C, id: string) => call<Detail>(user, "select public.get_lab_order($1, $2) as r", [c.org, id]);
const collect = (user: string, c: C, d: Detail) =>
  call<Detail>(user, "select public.collect_lab_samples($1, $2, $3, $4) as r", [c.org, d.id, d.items.map((i) => i.id), key()]);
const pay = (user: string, c: C, d: Detail, amount: number) =>
  call<Detail & { receipt: { receipt_number: string } }>(user, "select public.take_lab_payment($1, $2, $3, $4) as r",
    [c.org, d.id, JSON.stringify([{ method: "cash", amount_minor: amount }]), key()]);
const enter = (user: string, c: C, item: Item, values: unknown) =>
  call<Detail>(user, "select public.enter_lab_result($1, $2, $3, $4, null, null, $5) as r",
    [c.org, item.id, item.row_version, JSON.stringify(values), key()]);
const validate = (user: string, c: C, item: Item) =>
  call<Detail>(user, "select public.validate_lab_result($1, $2, $3, $4) as r", [c.org, item.id, item.row_version, key()]);
const deliver = (user: string, c: C, d: Detail, method: string) =>
  call<Detail>(user, "select public.record_lab_delivery($1, $2, $3, $4) as r", [c.org, d.id, method, key()]);
const cancelOrder = (user: string, c: C, d: Detail, reason: string) =>
  call<Detail>(user, "select public.cancel_lab_order($1, $2, $3, $4, $5) as r", [c.org, d.id, d.row_version, reason, key()]);
const worklist = (user: string, c: C) =>
  call<{ orders: Detail[]; counts: Record<string, number> }>(user, "select public.list_lab_worklist($1, $2) as r", [c.org, c.facility]);
const history = (user: string, c: C, q: string | null) =>
  call<{ orders: Detail[]; total: number }>(user, "select public.list_lab_history($1, $2, $3) as r", [c.org, c.facility, q]);
const visit = (id: string) =>
  asSuperuser<{ status: string; outcome: string | null; waiting_for: string; visit_type: string }>(
    "select status, outcome, waiting_for, visit_type from public.visits where id = $1", [id]).then((r) => r.rows[0]!);
const audits = (org: string) =>
  asSuperuser<{ action: string }>("select action from public.audit_events where organization_id = $1", [org])
    .then((r) => r.rows.map((x) => x.action));
const byName = (d: Detail, name: string) => d.items.find((i) => i.test_name === name)!;

const AMINA = { family_name: "Echo", given_names: "Synthia", sex: "female", estimated_age_years: 34, phone: "+237699100001" };

describe("laboratory redesign: walk-ins, pay first, deliver", () => {
  it("a lab-only user does walk-in → 2 tests → payment → samples → results → second-person validation → print", async () => {
    const c = await clinic("LabWalkIn");
    await call(c.owner, "select public.update_lab_settings($1, (select row_version from organizations where id = $1), true, $2) as r",
      [c.org, key()]);

    // No patient yet: the search finds nothing; a minimal patient is created with the request.
    expect(await search(c.lab.user, c, "Echo")).toEqual([]);
    const idem = key();
    let d: Detail = await walkIn(c.lab.user, c, { newPatient: AMINA, tests: [c.tests.hb, c.tests.gly] }, idem);
    expect(d).toMatchObject({ patient_created: true, source: "walk_in", stage: "to_sample", pay_first: true,
      family_name: "Echo", phone_primary: "+237699100001", registered_at_lab: true,
      bill: { lab_visit: true, state: "draft", due_minor: 5500 } });
    expect(d.items.map((i) => i.billing)).toEqual(["draft", "draft"]);
    // Retried with the same key: the same request, nothing created twice.
    expect((await walkIn(c.lab.user, c, { newPatient: AMINA, tests: [c.tests.hb, c.tests.gly] }, idem)).id).toBe(d.id);
    expect(await visit(d.visit_id)).toMatchObject({ visit_type: "lab_only", waiting_for: "lab", status: "checked_in" });

    // Found again by name and by phone, with the flag.
    expect(await search(c.lab.user, c, "echo synth")).toMatchObject([{ patient_id: d.patient_id, match: "name", registered_at_lab: true }]);
    expect(await search(c.lab.user, c, "699100001")).toMatchObject([{ patient_id: d.patient_id, match: "phone" }]);

    // The worklist: to sample, with counts.
    let w = await worklist(c.lab.user, c);
    expect(w.counts).toEqual({ to_sample: 1, in_progress: 0, to_validate: 0, done: 0 });

    // Pay first: no sample before the check-in (ADR 0018). The lab technician without the payments role cannot take it.
    await expect(collect(c.lab.user, c, d)).rejects.toThrow("CHECK_IN_REQUIRED");
    await expect(pay(c.lab.user, c, d, 5500)).rejects.toThrow("PERMISSION_DENIED");
    await expect(pay(c.labCash.user, c, d, 6000)).rejects.toThrow("AMOUNT_TOO_HIGH");
    const paid = await pay(c.labCash.user, c, d, 5500);
    expect(paid.receipt.receipt_number).toMatch(/-REC-/);
    // Paid is not checked in: it stays at Requested (ADR 0018).
    expect(paid).toMatchObject({ pay_first: true, board_stage: "requested", unpaid_minor: 0, bill: { state: "paid", due_minor: 0 } });
    await expect(pay(c.labCash.user, c, d, 100)).rejects.toThrow("NOTHING_TO_PAY");

    expect(await checkInLab(c.lab.user, c.org, d.id)).toMatchObject({ board_stage: "take_sample", pay_first: false });
    d = await collect(c.lab.user, c, paid);
    expect(d.stage).toBe("in_progress");
    d = await enter(c.lab.user, c, byName(d, "Hémoglobine"), { hb: 13.1 });
    d = await enter(c.lab.user, c, byName(d, "Glycémie"), { glu: 0.95 });
    expect(d.stage).toBe("to_validate");
    // Second person: the one who entered cannot validate; a colleague can.
    await expect(validate(c.lab.user, c, byName(d, "Hémoglobine"))).rejects.toThrow("SAME_VALIDATOR");
    await expect(deliver(c.lab.user, c, d, "print")).rejects.toThrow("NOT_VALIDATED");
    d = await validate(c.lab2.user, c, byName(d, "Hémoglobine"));
    d = await validate(c.lab2.user, c, byName(d, "Glycémie"));
    expect(d.stage).toBe("done");
    w = await worklist(c.lab.user, c);
    expect(w.counts.done).toBe(1);

    // UAT-43: printing is logged but is not a handover; the request stays in "Give result".
    d = await deliver(c.lab.user, c, d, "print");
    expect(d.delivered_at).toBeNull();
    expect(d.deliveries).toMatchObject([{ method: "print", status: "done" }]);
    expect((await history(c.lab.user, c, d.order_number)).total).toBe(0);
    // UAT-49: SMS and WhatsApp are not sent yet, so they cannot be recorded as sent.
    await expect(deliver(c.lab.user, c, d, "whatsapp")).rejects.toThrow("NOT_AVAILABLE");
    await expect(deliver(c.lab.user, c, d, "sms")).rejects.toThrow("NOT_AVAILABLE");
    // Given to the patient: handed over (who and when), off the worklist, and the walk-in's own visit closes.
    d = await deliver(c.lab.user, c, d, "given");
    expect(d.delivered_at).not.toBeNull();
    expect(d.deliveries.map((x) => x.method)).toEqual(["print", "given"]);
    expect(await visit(d.visit_id)).toMatchObject({ status: "clinically_closed", outcome: "home" });
    expect((await worklist(c.lab.user, c)).orders.map((o) => o.id)).not.toContain(d.id);

    // History: found by patient name, by test, and by number.
    expect((await history(c.lab.user, c, "echo")).orders.map((o) => o.id)).toEqual([d.id]);
    expect((await history(c.lab.user, c, "glyc")).total).toBe(1);
    expect((await history(c.lab.user, c, d.order_number)).total).toBe(1);
    expect((await history(c.lab.user, c, "nobody")).total).toBe(0);

    // The patient is in Patients, flagged, with the result on their record for the doctor.
    const found = await asUser<{ patient_id: string }>(c.reception.user,
      "select * from public.search_patients($1, 'Echo')", [c.org]).then((r) => r.rows);
    expect(found.map((x) => x.patient_id)).toEqual([d.patient_id]);
    const record = await call<{ registered_at_lab: boolean }>(c.reception.user, "select public.open_patient_record($1, $2) as r",
      [c.org, d.patient_id]);
    expect(record.registered_at_lab).toBe(true);
    const results = await call<{ id: string }[]>(c.doctor.user, "select public.list_patient_lab_results($1, $2) as r",
      [c.org, d.patient_id]);
    expect(results.map((r) => r.id)).toEqual([d.id]);

    // Reception completes the record: the flag goes.
    await asSuperuser("update public.patients set city = 'Douala' where id = $1", [d.patient_id]);
    expect((await call<{ registered_at_lab: boolean }>(c.reception.user, "select public.open_patient_record($1, $2) as r",
      [c.org, d.patient_id])).registered_at_lab).toBe(false);

    const actions = await audits(c.org);
    for (const a of ["patient.register", "visit.check_in", "patient.lab_order", "invoice.issue", "payment.record",
      "patient.lab_collect", "patient.lab_validate", "patient.lab_deliver", "visit.auto_done"]) {
      expect(actions).toContain(a);
    }
  });

  it("asks before creating a likely duplicate; joins a visit already open at the site; an external doctor is noted", async () => {
    const c = await clinic("LabWalkInDup");
    const first = await walkIn(c.lab.user, c, { newPatient: AMINA, tests: [c.tests.hb] });
    // Same phone: refused unless confirmed. The first patient still has an open visit, so a new one is used.
    await expect(walkIn(c.lab.user, c, { newPatient: { ...AMINA, given_names: "Autre" }, tests: [c.tests.hb] }))
      .rejects.toThrow("POSSIBLE_DUPLICATE");
    const second = await walkIn(c.lab.user, c, { newPatient: { ...AMINA, given_names: "Autre" }, tests: [c.tests.hb], confirm: true });
    expect(second.patient_id).not.toBe(first.patient_id);

    // The first patient again (picked from the search): the request joins their open visit, with an external doctor.
    const again = await walkIn(c.lab.user, c, { patient: first.patient_id, tests: [c.tests.gly], prescriber: "Externe" });
    expect(again).toMatchObject({ visit_id: first.visit_id, source: "external", prescriber: "Externe", patient_created: false });

    // Rules: tests, patient, name, phone, date of birth when the clinic requires it.
    await expect(walkIn(c.lab.user, c, { patient: first.patient_id, tests: [] })).rejects.toThrow("INVALID_TESTS");
    await expect(walkIn(c.lab.user, c, { newPatient: { ...AMINA, family_name: "" }, tests: [c.tests.hb], confirm: true }))
      .rejects.toThrow("INVALID_NAME");
    await expect(walkIn(c.lab.user, c, { newPatient: { ...AMINA, phone: "699" }, tests: [c.tests.hb], confirm: true }))
      .rejects.toThrow("INVALID_PHONE");
    await asSuperuser("update public.organizations set require_date_of_birth = true where id = $1", [c.org]);
    await expect(walkIn(c.lab.user, c, { newPatient: { family_name: "Foxtrot", given_names: "Synthia", sex: "male" },
      tests: [c.tests.hb] })).rejects.toThrow("DATE_OF_BIRTH_REQUIRED");
    const dob = await walkIn(c.lab.user, c, { newPatient: { family_name: "Foxtrot", given_names: "Synthia", sex: "male",
      date_of_birth: "1980-02-03" }, tests: [c.tests.hb] });
    expect(dob.patient_created).toBe(true);
  });

  it("an urgent request is sampled once checked in unpaid with a reason; a whole request is cancelled with a reason and its visit closes", async () => {
    const c = await clinic("LabUrgentCancel");
    const urgent = await walkIn(c.lab.user, c, { newPatient: AMINA, tests: [c.tests.hb], urgent: true });
    // 03.08d: urgent is not let through on its own; the lab checks it in with a reason.
    expect(urgent.pay_first).toBe(true);
    await checkInLab(c.lab.user, c.org, urgent.id, { reason: "urgent" });
    expect((await collect(c.lab.user, c, urgent)).stage).toBe("in_progress");
    // Sampled: the request can no longer be cancelled.
    await expect(cancelOrder(c.lab.user, c, await detail(c.lab.user, c, urgent.id), "Erreur")).rejects.toThrow("INVALID_TRANSITION");

    const d = await walkIn(c.lab.user, c, { newPatient: { ...AMINA, given_names: "Golf", phone: "+237699100002" },
      tests: [c.tests.hb, c.tests.gly] });
    await expect(cancelOrder(c.lab.user, c, d, " ")).rejects.toThrow("REASON_REQUIRED");
    await expect(cancelOrder(c.reception.user, c, d, "Patient parti")).rejects.toThrow("PERMISSION_DENIED");
    const cancelled = await cancelOrder(c.lab.user, c, d, "Patient parti");
    expect(cancelled.stage).toBe("cancelled");
    expect(cancelled.items.map((i) => i.billing)).toEqual(["removed", "removed"]);
    expect(await visit(d.visit_id)).toMatchObject({ status: "clinically_closed", outcome: "other" });
    expect(await audits(c.org)).toContain("patient.lab_cancel");
    expect((await worklist(c.lab.user, c)).orders.map((o) => o.id)).toEqual([urgent.id]);
  });

  it("a doctor-ordered request follows the same lifecycle; the old lab payment command keeps to lab-only visits", async () => {
    const c = await clinic("LabDoctorOrdered");
    const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carine Caisse");
    const patient = await call<{ patient_id: string }>(c.reception.user,
      "select public.register_patient($1, $2, 'Hotel', 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $3) as r",
      [c.org, c.facility, key()]).then((r) => r.patient_id);
    const v = await call<{ id: string }>(c.reception.user,
      "select public.check_in_patient($1, $2, $3, 'consultation', 'normal', 'doctor', null, null, $4) as r",
      [c.org, c.facility, patient, key()]);
    const o = await call<Detail>(c.doctor.user, "select public.create_lab_order($1, $2, 'walk_in', null, null, false, $3, $4) as r",
      [c.org, v.id, [c.tests.hb], key()]);
    let d = await detail(c.lab.user, c, o.id);
    expect(d).toMatchObject({ stage: "to_sample", pay_first: true, bill: { lab_visit: false } });
    await expect(collect(c.lab.user, c, d)).rejects.toThrow("CHECK_IN_REQUIRED");
    // Not a lab-only visit: the lab's payments role does not take it.
    await expect(pay(c.labCash.user, c, d, 3000)).rejects.toThrow("NOT_LAB_VISIT");

    // The main cashier issues and takes the bill as before: the money settled passes the request's gate.
    const inv = await asSuperuser<{ id: string; row_version: number }>(
      "select id, row_version from public.invoices where visit_id = $1 and status = 'draft'", [v.id]).then((r) => r.rows[0]!);
    const issued = await call<{ row_version: number; total_minor: number }>(cashier.user,
      "select public.issue_invoice($1, $2, $3, $4) as r", [c.org, inv.id, inv.row_version, key()]);
    await call(cashier.user, "select public.record_payment($1, $2, $3, $4, $5) as r",
      [c.org, inv.id, issued.row_version, JSON.stringify([{ method: "cash", amount_minor: issued.total_minor }]), key()]);
    await checkInLab(c.lab.user, c.org, o.id);
    d = await collect(c.lab.user, c, await detail(c.lab.user, c, o.id));
    d = await enter(c.lab.user, c, d.items[0]!, { hb: 12 });
    d = await validate(c.lab2.user, c, d.items[0]!);
    d = await deliver(c.lab.user, c, d, "print");
    expect(d.stage).toBe("done");
    // The doctor's visit is not closed by the lab.
    expect((await visit(v.id)).status).not.toBe("clinically_closed");
  });

  it("lab prices: the Lab prices role and the owner set a test's price; the lab technician does not", async () => {
    const c = await clinic("LabPrices");
    const free = await call<{ id: string; service_id: string | null }>(c.lab.user, "select public.create_lab_test($1, $2, $3) as r",
      [c.org, JSON.stringify({ name: "Sérologie", section: "serology", sample_type: "serum",
        parameters: [{ key: "r", name: "Résultat", kind: "text" }] }), key()]);
    const setPrice = (user: string, test: string, amount: number) =>
      call<{ service_id: string; amount_minor: number }>(user, "select public.set_lab_test_price($1, $2, $3, $4) as r",
        [c.org, test, amount, key()]);
    await expect(setPrice(c.lab.user, free.id, 4000)).rejects.toThrow("PERMISSION_DENIED");
    const priced = await setPrice(c.labPrices.user, free.id, 4000);
    expect(priced.service_id).toBeTruthy();
    expect(await setPrice(c.owner, c.tests.hb, 3500)).toMatchObject({ amount_minor: 3500 });
    await expect(setPrice(c.labPrices.user, free.id, -1)).rejects.toThrow("INVALID_AMOUNT");
    // The Lab prices role changes prices only: not the catalogue, not the worklist.
    await expect(call(c.labPrices.user, "select public.create_lab_test($1, $2, $3) as r",
      [c.org, JSON.stringify({ name: "X", section: "other", sample_type: "urine", parameters: [{ key: "x", name: "X", kind: "text" }] }),
        key()])).rejects.toThrow("PERMISSION_DENIED");
    await expect(worklist(c.labPrices.user, c)).rejects.toThrow("PERMISSION_DENIED");
    // A new walk-in is billed at the new price.
    const d = await walkIn(c.lab.user, c, { newPatient: AMINA, tests: [free.id] });
    expect(d.bill.due_minor).toBe(4000);
    expect(await audits(c.org)).toContain("lab.test_price");
  });

  it("the lab cannot open the clinical file or the full patient list; only owners give the lab add-on roles", async () => {
    const c = await clinic("LabRights");
    const d = await walkIn(c.lab.user, c, { newPatient: AMINA, tests: [c.tests.hb] });
    await expect(asUser(c.lab.user, "select public.get_patient_clinical($1, $2)", [c.org, d.patient_id]))
      .rejects.toThrow("PERMISSION_DENIED");
    await expect(asUser(c.lab.user, "select * from public.search_patients($1, 'Echo')", [c.org])).rejects.toThrow("PERMISSION_DENIED");
    await expect(asUser(c.lab.user, "select public.open_patient_record($1, $2)", [c.org, d.patient_id]))
      .rejects.toThrow("PERMISSION_DENIED");
    await expect(asUser(c.lab.user,
      "select public.register_patient($1, $2, 'India', 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $3)",
      [c.org, c.facility, key()])).rejects.toThrow("PERMISSION_DENIED");
    // Reception and doctors do not use the lab's walk-in or its search.
    await expect(search(c.reception.user, c, "Echo")).rejects.toThrow("PERMISSION_DENIED");
    await expect(walkIn(c.doctor.user, c, { newPatient: AMINA, tests: [c.tests.hb] })).rejects.toThrow("PERMISSION_DENIED");

    const rights = await asSuperuser<{ permission_key: string }>(
      "select rp.permission_key from public.role_permissions rp join public.roles r on r.id = rp.role_id " +
      "where r.organization_id is null and r.key = 'lab_technician'").then((r) => r.rows.map((x) => x.permission_key));
    expect(rights).toContain("lab.walk_in");
    expect(rights).toContain("lab.catalog.manage");
    expect(rights).not.toContain("clinical.read");

    // Only owners give the add-on roles.
    const staff = await addStaff(c.owner, c.org, ["lab_technician"], "Mia Labo");
    const setRoles = (user: string, roles: string[]) =>
      asUser(user, "select public.set_member_roles($1, $2, $3, $4)", [c.org, staff.membership, roles, key()]);
    await expect(setRoles(c.admin.user, ["lab_technician", "lab_payments"])).rejects.toThrow("OWNER_ONLY");
    await expect(setRoles(c.admin.user, ["lab_technician", "lab_prices"])).rejects.toThrow("OWNER_ONLY");
    await expect(addStaff(c.admin.user, c.org, ["lab_prices"], "Non")).rejects.toThrow("OWNER_ONLY");
    await setRoles(c.owner, ["lab_technician", "lab_payments", "lab_prices"]);
  });

  it("another clinic's lab sees nothing of these requests", async () => {
    const a = await clinic("LabIsoA");
    const b = await clinic("LabIsoB");
    const d = await walkIn(a.lab.user, a, { newPatient: AMINA, tests: [a.tests.hb] });
    const asB = { ...b, org: a.org, facility: a.facility } as C;
    await expect(detail(b.lab.user, asB, d.id)).rejects.toThrow();
    await expect(pay(b.labCash.user, asB, d, 3000)).rejects.toThrow();
    await expect(cancelOrder(b.lab.user, asB, d, "Erreur")).rejects.toThrow();
    await expect(search(b.lab.user, asB, "Echo")).rejects.toThrow();
    // In its own clinic, B's lab does not find A's patient, and cannot use A's test.
    expect(await search(b.lab.user, b, "Echo")).toEqual([]);
    await expect(walkIn(b.lab.user, b, { newPatient: AMINA, tests: [a.tests.hb] })).rejects.toThrow("INVALID_TESTS");
    await expect(detail(b.lab.user, b, d.id)).rejects.toThrow("NOT_FOUND");
  });
});
