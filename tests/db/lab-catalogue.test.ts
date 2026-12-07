import { afterAll, describe, expect, it } from "vitest";
import { definitionJson } from "../../src/features/lab/lab-format";
import { LAB_STARTER, starterDefinition } from "../../src/features/lab/lab-starter";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Group 11: laboratory test catalogue, prices and reference ranges (06.01, 06.02, 06.09).
interface LabTest { id: string; name: string; code: string | null; section: string; sample_type: string; turnaround_hours: number | null;
  parameters: Record<string, unknown>[]; archived: boolean; service_id: string | null; service_name: string | null;
  amount_minor: number | null; currency: string | null; row_version: number }

const smear = (extra: Record<string, unknown> = {}) => ({
  name: "Goutte épaisse", code: "ge", section: "parasitology", sample_type: "blood", turnaround_hours: 2,
  parameters: [
    { key: "result", name: "Résultat", kind: "choice", choices: ["Négatif", "Positif"], abnormal: ["Positif"] },
    { key: "density", name: "Densité parasitaire", kind: "number", unit: "/µL", decimals: 0,
      ranges: [{ sex: "any", high: 0 }] },
    { key: "remark", name: "Remarque", kind: "text" },
  ],
  ...extra,
});
const hb = (ranges: unknown[]) => ({ name: "Hémoglobine", section: "haematology", sample_type: "blood",
  parameters: [{ key: "hb", name: "Hémoglobine", kind: "number", unit: "g/dL", decimals: 1, ranges }] });

const create = (user: string, org: string, definition: unknown, idem = key()) =>
  asUser<{ r: LabTest }>(user, "select public.create_lab_test($1, $2, $3) as r", [org, JSON.stringify(definition), idem])
    .then((r) => r.rows[0]!.r);
const update = (user: string, org: string, t: LabTest, definition: unknown, archived = false) =>
  asUser<{ r: LabTest }>(user, "select public.update_lab_test($1, $2, $3, $4, $5, $6) as r",
    [org, t.id, t.row_version, JSON.stringify(definition), archived, key()]).then((r) => r.rows[0]!.r);
const list = (user: string, org: string, archived = false) =>
  asUser<{ r: LabTest[] }>(user, "select public.list_lab_tests($1, $2) as r", [org, archived]).then((r) => r.rows[0]!.r);
const service = (owner: string, org: string, name: string, category: string, amount: number) =>
  asUser<{ r: { id: string } }>(owner, "select public.create_service($1, $2, null, $3, $4, $5) as r", [org, name, category, amount, key()])
    .then((r) => r.rows[0]!.r.id);

async function clinic(label: string) {
  const c = await createClinic(label);
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Dr Daniel");
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  return { ...c, lab, doctor, reception };
}

describe("laboratory test catalogue (06.01, 06.02, 06.09)", () => {
  it("the lab creates, links to a billing service, changes, archives and restores a test", async () => {
    const c = await clinic("Lab-Catalogue");
    const idem = key();
    let t = await create(c.lab.user, c.org, smear(), idem);
    expect(t).toMatchObject({ name: "Goutte épaisse", code: "GE", section: "parasitology", turnaround_hours: 2, archived: false,
      service_id: null, amount_minor: null, row_version: 1 });
    expect(t.parameters).toEqual([
      { key: "result", name: "Résultat", kind: "choice", choices: ["Négatif", "Positif"], abnormal: ["Positif"] },
      { key: "density", name: "Densité parasitaire", kind: "number", unit: "/µL", decimals: 0,
        ranges: [{ sex: "any", age_from_days: 0, age_to_days: null, low: null, high: 0, critical_low: null, critical_high: null }] },
      { key: "remark", name: "Remarque", kind: "text" },
    ]);
    expect((await create(c.lab.user, c.org, smear(), idem)).id).toBe(t.id); // same key, same answer

    // The owner creates the billing service; the lab links the test to it and sees the price.
    const ge = await service(c.owner, c.org, "Goutte épaisse", "laboratory", 2000);
    t = await update(c.lab.user, c.org, t, smear({ service_id: ge }));
    expect(t).toMatchObject({ service_id: ge, service_name: "Goutte épaisse", amount_minor: 2000, currency: "XAF", row_version: 2 });
    await asUser(c.owner, "select public.set_service_price($1, $2, 1, 2500, $3)", [c.org, ge, key()]);
    expect((await list(c.doctor.user, c.org))[0]).toMatchObject({ amount_minor: 2500 });

    await expect(update(c.lab.user, c.org, { ...t, row_version: 1 }, smear())).rejects.toThrow("CONFLICT");
    const same = await update(c.lab.user, c.org, t, smear({ service_id: ge }));
    expect(same.row_version).toBe(2); // nothing changed

    t = await update(c.lab.user, c.org, t, smear({ service_id: ge }), true);
    expect(t.archived).toBe(true);
    expect(await list(c.reception.user, c.org)).toEqual([]);
    expect(await list(c.reception.user, c.org, true)).toHaveLength(1);
    // A new test may take the archived one's name; restoring the old one then clashes.
    const again = await create(c.lab.user, c.org, smear());
    await expect(update(c.lab.user, c.org, t, smear({ service_id: ge }), false)).rejects.toThrow("NAME_TAKEN");
    await update(c.lab.user, c.org, again, smear({ name: "Goutte épaisse (2)", code: "GE2" }));
    t = await update(c.lab.user, c.org, t, smear({ service_id: ge }), false);
    expect(t.archived).toBe(false);

    const audit = await asSuperuser<{ action: string; summary: Record<string, unknown> }>(
      "select action, summary from audit_events where organization_id = $1 and entity_id = $2 order by seq", [c.org, t.id]);
    expect(audit.rows.map((r) => r.action)).toEqual(["lab.test_create", "lab.test_update", "lab.test_update", "lab.test_update"]);
    expect(audit.rows[1]!.summary).toMatchObject({ changes: { service_id: { from: null, to: ge } } });
  });

  it("records which results changed", async () => {
    const c = await clinic("Lab-Catalogue-Audit");
    const t = await create(c.lab.user, c.org, hb([{ sex: "female", low: 12, high: 16 }]));
    await update(c.lab.user, c.org, t, hb([{ sex: "female", low: 11.5, high: 16, critical_low: 7 }]));
    const audit = await asSuperuser<{ summary: Record<string, unknown> }>(
      "select summary from audit_events where organization_id = $1 and action = 'lab.test_update'", [c.org]);
    expect(audit.rows[0]!.summary).toEqual({ name: "Hémoglobine", changes: { parameters: ["hb"] } });
  });

  it("checks names, codes, sections, results, ranges and services", async () => {
    const c = await clinic("Lab-Catalogue-Rules");
    await create(c.lab.user, c.org, smear());
    await expect(create(c.lab.user, c.org, smear({ code: null }))).rejects.toThrow("NAME_TAKEN");
    await expect(create(c.lab.user, c.org, smear({ name: "Autre" }))).rejects.toThrow("LAB_CODE_TAKEN");
    await expect(create(c.lab.user, c.org, smear({ name: "X", code: null }))).rejects.toThrow("INVALID_NAME");
    await expect(create(c.lab.user, c.org, smear({ name: "Autre", code: "a b!" }))).rejects.toThrow("INVALID_CODE");
    await expect(create(c.lab.user, c.org, smear({ name: "Autre", code: null, section: "x" }))).rejects.toThrow("INVALID_REQUEST");
    await expect(create(c.lab.user, c.org, smear({ name: "Autre", code: null, turnaround_hours: 0 }))).rejects.toThrow("INVALID_REQUEST");

    const p = (parameters: unknown) => create(c.lab.user, c.org, { ...hb([]), parameters });
    const good = { key: "hb", name: "Hb", kind: "number" };
    for (const bad of [
      [], Array.from({ length: 31 }, (_, i) => ({ ...good, key: `k${i}` })), [good, good], [{ ...good, key: "Hb!" }],
      [{ ...good, name: "" }], [{ ...good, kind: "picture" }], [{ ...good, decimals: 4 }], [{ ...good, unit: "x".repeat(21) }],
      [{ key: "r", name: "R", kind: "choice", choices: ["Positif"] }],
      [{ key: "r", name: "R", kind: "choice", choices: ["Positif", "positif"] }],
      [{ key: "r", name: "R", kind: "choice", choices: ["Positif", "Négatif"], abnormal: ["Douteux"] }],
      [{ key: "r", name: "R", kind: "text", unit: "g/L" }],
      [{ key: "r", name: "R", kind: "choice", choices: ["A", "B"], ranges: [{ low: 1 }] }],
    ]) {
      await expect(p(bad)).rejects.toThrow(/INVALID_PARAMETERS|TOO_MANY_ITEMS/);
    }
    for (const range of [{}, { low: 5, high: 2 }, { sex: "other", low: 1 }, { low: 1, age_from_days: 10, age_to_days: 10 },
                         { low: 10, high: 20, critical_low: 11 }, { low: 10, high: 20, critical_high: 19 }, { low: "1" }]) {
      await expect(create(c.lab.user, c.org, hb([range]))).rejects.toThrow("INVALID_RANGE");
    }
    const ok = await create(c.lab.user, c.org, hb([{ sex: "male", age_from_days: 6570, low: 13, high: 17, critical_low: 7, critical_high: 20 },
      { sex: "female", age_from_days: 6570, low: 12, high: 16 }, { age_to_days: 6570, low: 11 }]));
    expect(ok.parameters[0]!.ranges).toHaveLength(3);

    const consult = await service(c.owner, c.org, "Consultation", "consultation", 5000);
    await expect(update(c.lab.user, c.org, ok, { ...hb([]), service_id: consult })).rejects.toThrow("INVALID_SERVICE");
    await expect(update(c.lab.user, c.org, ok, { ...hb([]), service_id: "not-a-uuid" })).rejects.toThrow("INVALID_SERVICE");
    const other = await createClinic("Lab-Catalogue-Rules-B");
    const foreign = await service(other.owner, other.org, "NFS", "laboratory", 3000);
    await expect(update(c.lab.user, c.org, ok, { ...hb([]), service_id: foreign })).rejects.toThrow("INVALID_SERVICE");
  });

  it("only the owner, admin and lab manage it; every member reads it; other clinics are refused", async () => {
    const c = await clinic("Lab-Catalogue-Roles");
    const admin = await addStaff(c.owner, c.org, ["clinic_admin"], "Ada Admin");
    await create(c.owner, c.org, smear());
    await create(admin.user, c.org, hb([{ low: 12, high: 16 }]));
    for (const who of [c.doctor.user, c.reception.user]) {
      await expect(create(who, c.org, smear({ name: "Autre", code: null }))).rejects.toThrow("PERMISSION_DENIED");
      expect((await list(who, c.org)).map((t) => t.name)).toEqual(["Hémoglobine", "Goutte épaisse"]);
    }
    await expect(asUser(c.lab.user, "select * from lab_tests")).rejects.toThrow(/permission denied/);
    const other = await createClinic("Lab-Catalogue-Roles-B");
    await expect(list(other.owner, c.org)).rejects.toThrow("PERMISSION_DENIED");
    await expect(create(other.owner, c.org, smear())).rejects.toThrow("PERMISSION_DENIED");
    const t = (await list(c.owner, c.org))[0]!;
    await expect(update(other.owner, other.org, t, smear())).rejects.toThrow("NOT_FOUND");
  });

  it("accepts every test of the starter list, in French and in English", async () => {
    for (const locale of ["fr", "en"] as const) {
      const c = await createClinic(`Lab-Starter-${locale}`);
      for (const s of LAB_STARTER) await create(c.owner, c.org, definitionJson(starterDefinition(s, locale)));
      expect(await list(c.owner, c.org)).toHaveLength(LAB_STARTER.length);
    }
  });
});
