import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, makeLabTestFree, passLabGate, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Group 13: samples, sample status, result entry, abnormal and critical flags (06.06-06.08, 06.10). Synthetic data only.
interface Item { id: string; test_name: string; status: string; specimen_id: string | null; specimen_number: string | null;
  result_flag: string | null; result_version: number; row_version: number }
interface Specimen { id: string; specimen_number: string; sample_type: string; item_ids: string[]; rejected_at: string | null;
  reject_reason: string | null; collected_by_name: string; row_version: number }
interface Value { key: string; name: string; unit: string | null; value: unknown; range: Record<string, number | null> | null; flag: string | null }
interface Result { item_id: string; version: number | null; values: Value[] | null; flag: string | null; comment: string | null;
  parameters: unknown[] }
interface Detail { id: string; order_number: string; items: Item[]; specimens: Specimen[]; results: Result[]; family_name: string;
  phone_primary?: string; row_version: number }

const HB = { key: "hb", name: "Hémoglobine", kind: "number", unit: "g/dL", decimals: 1, ranges: [
  { sex: "male", age_from_days: 6570, low: 13, high: 17, critical_low: 7, critical_high: 20 },
  { sex: "female", age_from_days: 6570, low: 12, high: 16, critical_low: 7, critical_high: 20 },
  { age_to_days: 6570, low: 11, high: 15 }] };
const NFS = { name: "NFS", section: "haematology", sample_type: "blood", parameters: [HB,
  { key: "gb", name: "Globules blancs", kind: "number", unit: "10³/µL", decimals: 1, ranges: [{ low: 4, high: 10 }] },
  { key: "remark", name: "Remarque", kind: "text" }] };
const GE = { name: "Goutte épaisse", section: "parasitology", sample_type: "blood", parameters: [
  { key: "result", name: "Résultat", kind: "choice", choices: ["Négatif", "Positif"], abnormal: ["Positif"] }] };
const URINE = { name: "ECBU", section: "microbiology", sample_type: "urine", parameters: [{ key: "aspect", name: "Aspect", kind: "text" }] };

const detail = (user: string, org: string, id: string) =>
  asUser<{ r: Detail }>(user, "select public.get_lab_order($1, $2) as r", [org, id]).then((r) => r.rows[0]!.r);
const collect = (user: string, org: string, order: string, items: string[], idem = key()) =>
  passLabGate(order).then(() => asUser<{ r: Detail }>(user, "select public.collect_lab_samples($1, $2, $3, $4) as r",
    [org, order, items, idem])).then((r) => r.rows[0]!.r);
const reject = (user: string, org: string, s: Specimen, reason: string | null) =>
  asUser<{ r: Detail }>(user, "select public.reject_lab_sample($1, $2, $3, $4, $5) as r", [org, s.id, s.row_version, reason, key()])
    .then((r) => r.rows[0]!.r);
const enter = (user: string, org: string, item: Item, values: unknown, comment: string | null = null) =>
  asUser<{ r: Detail }>(user, "select public.enter_lab_result($1, $2, $3, $4, $5, null, $6) as r",
    [org, item.id, item.row_version, JSON.stringify(values), comment, key()]).then((r) => r.rows[0]!.r);
const byName = (d: Detail, name: string) => d.items.find((i) => i.test_name === name)!;
const resultOf = (d: Detail, item: Item) => d.results.find((r) => r.item_id === item.id)!;

async function clinic(label: string, sex = "female", dob: string | null = "1990-05-01") {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Dr Daniel");
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  const test = (d: unknown) => asUser<{ r: { id: string } }>(lab.user, "select public.create_lab_test($1, $2, $3) as r",
    [c.org, JSON.stringify(d), key()]).then(async (r) => { await makeLabTestFree(r.rows[0]!.r.id); return r.rows[0]!.r.id; });
  const tests = { nfs: await test(NFS), ge: await test(GE), urine: await test(URINE) };
  const patient = await asUser<{ r: { patient_id: string } }>(reception.user,
    "select public.register_patient($1, $2, 'Bravo', 'Synthia', $3, null, 30, '+237699000002', null, null, null, null, null, '[]', $4) as r",
    [c.org, c.facility, sex, key()]).then((r) => r.rows[0]!.r.patient_id);
  await asSuperuser("update patients set date_of_birth = $2, dob_is_estimated = false where id = $1", [patient, dob]);
  const visit = await asUser<{ r: { id: string } }>(reception.user,
    "select public.check_in_patient($1, $2, $3, 'lab_only', 'normal', 'doctor', null, null, $4) as r",
    [c.org, c.facility, patient, key()]).then((r) => r.rows[0]!.r);
  const order = await asUser<{ r: { id: string } }>(lab.user, "select public.create_lab_order($1, $2, 'walk_in', null, null, false, $3, $4) as r",
    [c.org, visit.id, [tests.nfs, tests.ge, tests.urine], key()]).then((r) => r.rows[0]!.r);
  return { ...c, reception, doctor, lab, tests, patient, visit, order };
}

describe("samples and results (06.06-06.08, 06.10)", () => {
  it("takes one sample per sample type, numbered, and a rejected sample sends its tests back", async () => {
    const c = await clinic("LabResults-Samples");
    let d = await detail(c.lab.user, c.org, c.order.id);
    expect(d.family_name).toBe("Bravo");
    // The lab sees the phone (to reach the patient) but not the address or anything clinical (lab redesign).
    expect(d.phone_primary).toBe("+237699000002");
    expect(Object.keys(d)).not.toContain("address_text");
    expect(d.items.map((i) => i.status)).toEqual(["requested", "requested", "requested"]);

    const idem = key();
    d = await collect(c.lab.user, c.org, c.order.id, d.items.map((i) => i.id), idem);
    expect((await collect(c.lab.user, c.org, c.order.id, d.items.map((i) => i.id), idem)).specimens).toHaveLength(2); // same key
    const code = (await asSuperuser<{ code: string }>("select code from facilities where id = $1", [c.facility])).rows[0]!.code;
    const year = new Date().getFullYear();
    expect(d.specimens.map((s) => [s.specimen_number, s.sample_type, s.item_ids.length])).toEqual([
      [`${code}-S-${year}-000001`, "blood", 2], [`${code}-S-${year}-000002`, "urine", 1]]);
    expect(d.specimens[0]!.collected_by_name).toBe("Luc Labo");
    expect(byName(d, "NFS")).toMatchObject({ status: "collected", specimen_number: `${code}-S-${year}-000001` });
    await expect(collect(c.lab.user, c.org, c.order.id, [byName(d, "NFS").id])).rejects.toThrow("INVALID_TRANSITION");
    await expect(collect(c.lab.user, c.org, c.order.id, [])).rejects.toThrow("INVALID_TESTS");

    // The urine sample was leaking: rejected; the test is requested again and a new sample gets the next number.
    const urine = d.specimens[1]!;
    await expect(reject(c.lab.user, c.org, urine, " ")).rejects.toThrow("REASON_REQUIRED");
    await expect(reject(c.lab.user, c.org, { ...urine, row_version: 9 }, "Fuite")).rejects.toThrow("CONFLICT");
    d = await reject(c.lab.user, c.org, urine, "Flacon qui fuit");
    expect(byName(d, "ECBU")).toMatchObject({ status: "requested", specimen_id: null });
    expect(d.specimens[1]).toMatchObject({ reject_reason: "Flacon qui fuit", item_ids: [byName(d, "ECBU").id] });
    await expect(reject(c.lab.user, c.org, d.specimens[1]!, "Encore")).rejects.toThrow("INVALID_TRANSITION");
    d = await collect(c.lab.user, c.org, c.order.id, [byName(d, "ECBU").id]);
    expect(d.specimens.at(-1)!.specimen_number).toBe(`${code}-S-${year}-000003`);

    // A sample with a result cannot be rejected; the cancelled-test rule from group 12 still holds.
    d = await enter(c.lab.user, c.org, byName(d, "Goutte épaisse"), { result: "Négatif" });
    await expect(reject(c.lab.user, c.org, d.specimens[0]!, "Hémolysé")).rejects.toThrow("INVALID_TRANSITION");
    await expect(asUser(c.lab.user, "select public.cancel_lab_item($1, $2, $3, 'x', $4)",
      [c.org, byName(d, "NFS").id, byName(d, "NFS").row_version, key()])).rejects.toThrow("INVALID_TRANSITION");

    const audit = await asSuperuser<{ action: string; summary: Record<string, unknown> }>(
      "select action, summary from audit_events where organization_id = $1 and action like 'patient.lab_%' order by seq", [c.org]);
    expect(audit.rows.map((r) => r.action)).toEqual(["patient.lab_order", "patient.lab_open", "patient.lab_collect", "patient.lab_reject",
      "patient.lab_collect", "patient.lab_result"]);
    expect(audit.rows[2]!.summary).toMatchObject({ samples: 2, tests: 3 });
    expect(JSON.stringify(audit.rows)).not.toMatch(/NFS|Goutte|ECBU|Négatif|Flacon/);
  });

  it("checks values, rounds them, copies the range used, flags them and keeps every version", async () => {
    const c = await clinic("LabResults-Values");
    let d = await collect(c.lab.user, c.org, c.order.id, (await detail(c.lab.user, c.org, c.order.id)).items.map((i) => i.id));
    const nfs = byName(d, "NFS");
    for (const bad of [{ hb: 12 }, { hb: "12", gb: 5 }, { hb: 12, gb: 5, other: 1 }, { hb: 1e10, gb: 5 }, [12, 5], null,
                       { hb: 12, gb: 5, remark: "x".repeat(301) }]) {
      await expect(enter(c.lab.user, c.org, nfs, bad)).rejects.toThrow("INVALID_RESULT");
    }
    await expect(enter(c.lab.user, c.org, byName(d, "Goutte épaisse"), { result: "Douteux" })).rejects.toThrow("INVALID_RESULT");
    await expect(enter(c.lab.user, c.org, nfs, { hb: 12, gb: 5 }, "x".repeat(501))).rejects.toThrow("INVALID_RESULT");

    d = await enter(c.lab.user, c.org, nfs, { hb: 11.46, gb: 5 });
    expect(resultOf(d, nfs)).toMatchObject({ version: 1, flag: "abnormal", values: [
      { key: "hb", name: "Hémoglobine", unit: "g/dL", value: 11.5, flag: "low",
        range: { low: 12, high: 16, critical_low: 7, critical_high: 20 } },
      { key: "gb", value: 5, flag: "normal", range: { low: 4, high: 10 } },
      { key: "remark", value: null, flag: null }] });
    expect(byName(d, "NFS")).toMatchObject({ status: "resulted", result_flag: "abnormal", result_version: 1 });

    // Corrected before validation: a new version; the first stays.
    await expect(enter(c.lab.user, c.org, nfs, { hb: 6.2, gb: 5 })).rejects.toThrow("CONFLICT");
    d = await enter(c.lab.user, c.org, byName(d, "NFS"), { hb: 6.2, gb: 25, remark: "Contrôlé deux fois" }, "Appeler le médecin");
    expect(resultOf(d, nfs)).toMatchObject({ version: 2, flag: "critical", comment: "Appeler le médecin" });
    expect(resultOf(d, nfs).values!.map((v) => v.flag)).toEqual(["critical_low", "high", null]);
    const versions = await asSuperuser<{ version: number; flag: string }>(
      "select version, flag from lab_results where item_id = $1 order by version", [nfs.id]);
    expect(versions.rows).toEqual([{ version: 1, flag: "abnormal" }, { version: 2, flag: "critical" }]);
    await expect(asSuperuser("update lab_results set flag = 'normal' where item_id = $1", [nfs.id])).rejects.toThrow();

    d = await enter(c.lab.user, c.org, byName(d, "Goutte épaisse"), { result: "Positif" });
    expect(byName(d, "Goutte épaisse").result_flag).toBe("abnormal");
    d = await enter(c.lab.user, c.org, byName(d, "ECBU"), { aspect: "Trouble" });
    expect(byName(d, "ECBU").result_flag).toBeNull(); // nothing to compare

    // Still on the worklist while results wait for validation (group 14).
    const w = await asUser<{ r: { orders: { id: string }[] } }>(c.lab.user, "select public.list_lab_worklist($1, $2) as r", [c.org, c.facility]);
    expect(w.rows[0]!.r.orders.map((o) => o.id)).toEqual([c.order.id]);
  });

  it("uses the range for the patient's sex and age, and only ranges without ages when the birth date is unknown", async () => {
    const hbOnly = async (label: string, sex: string, dob: string | null, hb: number) => {
      const c = await clinic(label, sex, dob);
      let d = await collect(c.lab.user, c.org, c.order.id, [(await detail(c.lab.user, c.org, c.order.id)).items[0]!.id]);
      d = await enter(c.lab.user, c.org, byName(d, "NFS"), { hb, gb: 5 });
      return resultOf(d, byName(d, "NFS")).values![0]!;
    };
    expect(await hbOnly("LabResults-Man", "male", "1990-01-01", 12.5)).toMatchObject({ flag: "low", range: { low: 13 } });
    expect(await hbOnly("LabResults-Woman", "female", "1990-01-01", 12.5)).toMatchObject({ flag: "normal", range: { low: 12 } });
    const child = new Date(Date.now() - 5 * 365 * 86_400_000).toISOString().slice(0, 10);
    expect(await hbOnly("LabResults-Child", "male", child, 16)).toMatchObject({ flag: "high", range: { low: 11, high: 15 } });
    expect(await hbOnly("LabResults-Unknown", "male", null, 12.5)).toMatchObject({ flag: null, range: null });
    expect(await hbOnly("LabResults-Other", "other", "1990-01-01", 12.5)).toMatchObject({ flag: null, range: null });
  });

  it("only the lab takes samples and enters results; other clinics and sites are refused", async () => {
    const c = await clinic("LabResults-Roles");
    const d = await detail(c.lab.user, c.org, c.order.id);
    // The doctor opens a request to confirm results that are not normal (UAT-46), but takes no sample.
    await expect(detail(c.doctor.user, c.org, c.order.id)).resolves.toMatchObject({ id: c.order.id });
    await expect(detail(c.reception.user, c.org, c.order.id)).rejects.toThrow("PERMISSION_DENIED");
    for (const who of [c.doctor.user, c.reception.user]) {
      await expect(collect(who, c.org, c.order.id, [d.items[0]!.id])).rejects.toThrow("PERMISSION_DENIED");
    }
    const collected = await collect(c.lab.user, c.org, c.order.id, [d.items[0]!.id]);
    await expect(enter(c.doctor.user, c.org, byName(collected, "NFS"), { hb: 12, gb: 5 })).rejects.toThrow("PERMISSION_DENIED");
    await expect(enter(c.lab.user, c.org, byName(collected, "Goutte épaisse"), { result: "Négatif" })).rejects.toThrow("INVALID_TRANSITION");
    await expect(asUser(c.lab.user, "select * from lab_results")).rejects.toThrow(/permission denied/);
    await expect(asUser(c.lab.user, "select * from lab_specimens")).rejects.toThrow(/permission denied/);

    const other = await createClinic("LabResults-Roles-B");
    await expect(detail(other.owner, c.org, c.order.id)).rejects.toThrow("PERMISSION_DENIED");
    const otherLab = await addStaff(other.owner, other.org, ["lab_technician"], "Lea Labo");
    await expect(detail(otherLab.user, other.org, c.order.id)).rejects.toThrow("NOT_FOUND");
    await expect(enter(otherLab.user, other.org, byName(collected, "NFS"), { hb: 12, gb: 5 })).rejects.toThrow("NOT_FOUND");
  });
});
