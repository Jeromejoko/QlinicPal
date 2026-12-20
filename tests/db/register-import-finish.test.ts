import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asServiceRole, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// 02.12 finishing work (docs/feature-specs/02.12-import-finish.md): discard a batch (TD-244), stop a stuck reading
// (TD-245), other conditions from the register (TD-241). Synthetic people only.
const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);

async function clinic(label: string) {
  const c = await createClinic(label);
  const admin = await addStaff(c.owner, c.org, ["clinic_admin"], "Adèle Admin");
  const clerk = await addStaff(c.owner, c.org, ["register_import"], "Claire Registres");
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Accueil");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Daniel Owona");
  const batch = (user: string, kind: "spreadsheet" | "photos") =>
    call<{ id: string }>(user, "select public.create_import_batch($1, $2, $3, $4, $5) as r",
      [c.org, c.facility, kind, kind === "spreadsheet" ? "registre.csv" : null, key()]);
  const page = async (user: string, batchId: string) => {
    const pageId = randomUUID();
    const path = `org/${c.org}/imports/${batchId}/${pageId}.jpg`;
    await asUser(user, "insert into storage.objects (bucket_id, name, owner, metadata) values ('clinic-files', $1, auth.uid(), $2)",
      [path, JSON.stringify({ mimetype: "image/jpeg", size: 4096 })]);
    await call(user, "select public.add_import_page($1, $2, $3, 'Registre 9', '3', $4) as r", [c.org, batchId, pageId, key()]);
    return { pageId, path };
  };
  const discard = (user: string, batchId: string, k = key()) =>
    call<{ rows: number; pages: number; paths: string[] }>(user, "select public.discard_import_batch($1, $2, $3) as r", [c.org, batchId, k]);
  return { ...c, admin, clerk, reception, doctor, batch, page, discard };
}

const person = (family: string, given: string, extra: object = {}) => ({
  family_name: family, given_names: given, sex: "female", estimated_age_years: 40, legacy_register_number: `R-${given}`, ...extra,
});

describe("discard a batch nothing was imported from (TD-244)", () => {
  it("deletes its lines and pages, hides it, refuses it afterwards, and lets the importer delete the photos", async () => {
    const c = await clinic("Fin-Discard");
    const b = await c.batch(c.clerk.user, "photos");
    const { pageId, path } = await c.page(c.clerk.user, b.id);
    await call(c.clerk.user, "select public.add_page_row($1, $2, $3, $4) as r", [c.org, pageId, JSON.stringify(person("Essomba", "Une")), key()]);

    // The photo cannot be deleted while the batch is live.
    const del = (user: string) => asUser(user, "delete from storage.objects where name = $1 returning name", [path]).then((r) => r.rows.length);
    expect(await del(c.clerk.user)).toBe(0);
    await expect(c.discard(c.reception.user, b.id)).rejects.toThrow("PERMISSION_DENIED");
    await expect(c.discard(c.doctor.user, b.id)).rejects.toThrow("PERMISSION_DENIED");
    // A photos batch is the reviewers' work: an importer who may not see the photos may not discard it.
    await expect(c.discard(c.admin.user, b.id)).rejects.toThrow("PERMISSION_DENIED");

    const k = key();
    const done = await c.discard(c.clerk.user, b.id, k);
    expect(done).toMatchObject({ rows: 1, pages: 1, paths: [path] });
    expect(await c.discard(c.clerk.user, b.id, k)).toEqual(done);
    await expect(c.discard(c.clerk.user, b.id)).rejects.toThrow("BATCH_DISCARDED");

    const left = await asSuperuser<{ rows: string; pages: string; discarded: boolean }>(`select
      (select count(*) from import_batch_rows where batch_id = $1) as rows, (select count(*) from import_pages where batch_id = $1) as pages,
      (select discarded_at is not null from import_batches where id = $1) as discarded`, [b.id]);
    expect(left.rows[0]).toEqual({ rows: "0", pages: "0", discarded: true });
    const list = await call<{ batches: { id: string }[] }>(c.clerk.user, "select public.list_import_batches($1) as r", [c.org]);
    expect(list.batches.map((x) => x.id)).not.toContain(b.id);
    await expect(call(c.clerk.user, "select public.get_import_batch($1, $2) as r", [c.org, b.id])).rejects.toThrow("BATCH_DISCARDED");
    await expect(call(c.clerk.user, "select public.stage_import_rows($1, $2, '[]', $3) as r", [c.org, b.id, key()]))
      .rejects.toThrow("BATCH_DISCARDED");

    // Now the photo may go: by the person who discarded the batch only, for 10 minutes.
    const other = await clinic("Fin-Discard-Other");
    expect(await del(other.clerk.user)).toBe(0);
    expect(await del(c.reception.user)).toBe(0);
    expect(await del(c.owner)).toBe(0);
    expect(await del(c.clerk.user)).toBe(1);

    const audit = await asSuperuser<{ summary: object }>("select summary from audit_events where entity_id = $1 and action = 'import.batch_discard'", [b.id]);
    expect(audit.rows[0]!.summary).toEqual({ kind: "photos", rows: 1, pages: 1 });
  });

  it("is refused once a line was imported, and in another clinic", async () => {
    const c = await clinic("Fin-Discard-Late");
    const other = await clinic("Fin-Discard-Late-B");
    const b = await c.batch(c.admin.user, "spreadsheet");
    await call(c.admin.user, "select public.stage_import_rows($1, $2, $3, $4) as r",
      [c.org, b.id, JSON.stringify([{ line: 2, record: person("Mvondo", "Deux") }]), key()]);
    await expect(other.discard(other.admin.user, b.id)).rejects.toThrow("NOT_FOUND");
    await expect(call(other.admin.user, "select public.discard_import_batch($1, $2, $3) as r", [c.org, b.id, key()]))
      .rejects.toThrow("PERMISSION_DENIED");
    await call(c.admin.user, "select public.confirm_import_batch($1, $2, null, $3) as r", [c.org, b.id, key()]);
    await expect(c.discard(c.admin.user, b.id)).rejects.toThrow("ALREADY_IMPORTED");
  });
});

describe("stop a stuck reading (TD-245)", () => {
  it("frees the page for another reading, and the reader's late answer saves nothing", async () => {
    const c = await clinic("Fin-Stop");
    await call(c.owner, "select public.set_import_ai($1, true, 0.8, $2) as r", [c.org, key()]);
    const b = await c.batch(c.clerk.user, "photos");
    const { pageId } = await c.page(c.clerk.user, b.id);
    const stop = (user: string, k = key()) =>
      call<{ status: string; error_code: string }>(user, "select public.stop_import_page($1, $2, $3) as r", [c.org, pageId, k]);
    await expect(stop(c.clerk.user)).rejects.toThrow("NOT_READING");
    const claimed = await call<{ claimed_at: string }>(c.clerk.user, "select public.claim_import_page($1, $2) as r", [c.org, pageId]);
    await expect(stop(c.admin.user)).rejects.toThrow("PERMISSION_DENIED");
    const stopKey = key();
    expect(await stop(c.clerk.user, stopKey)).toMatchObject({ status: "failed", error_code: "stopped" });
    // Pressed again after a lost answer: the same answer, nothing done twice.
    expect(await stop(c.clerk.user, stopKey)).toMatchObject({ status: "failed", error_code: "stopped" });
    await expect(asServiceRole("select public.save_page_extraction($1, $2, $3, 'claude-opus-5-5', 1, 1)",
      [pageId, claimed.claimed_at, JSON.stringify([{ record: person("Tard", "Venu") }])])).rejects.toThrow("CONFLICT");
    expect((await asSuperuser("select 1 from import_batch_rows where batch_id = $1", [b.id])).rows).toHaveLength(0);
    // Read again straight away.
    await call(c.clerk.user, "select public.claim_import_page($1, $2) as r", [c.org, pageId]);
    const audit = await asSuperuser("select 1 from audit_events where entity_id = $1 and action = 'import.page_stop'", [pageId]);
    expect(audit.rows).toHaveLength(1);
  });
});

describe("other conditions from the register (TD-241)", () => {
  it("are kept as free text for nurses and doctors only, checked, edited, and never in the audit trail", async () => {
    const c = await clinic("Fin-Cond");
    const imp = (record: object) => call<{ patient_id: string; import_id: string }>(c.reception.user,
      "select public.import_patient($1, $2, $3, 'create', null, null, $4) as r", [c.org, c.facility, JSON.stringify(record), key()]);
    await expect(imp(person("Trop", "Long", { other_conditions: ["x".repeat(81)] }))).rejects.toThrow("INVALID_CONDITION");
    await expect(imp(person("Trop", "Nombreux", { other_conditions: ["a1", "b2", "c3", "d4", "e5", "f6"] }))).rejects.toThrow("INVALID_CONDITION");
    await expect(imp(person("Pas", "Texte", { other_conditions: [3] }))).rejects.toThrow("INVALID_CONDITION");
    const done = await imp(person("Nkoulou", "Goitre", { key_diagnoses: ["hypertension"],
      other_conditions: ["  Goitre ", "goitre", "Ulcère  gastrique", ""] }));

    const info = (user: string) => call<{ imports: { id: string; row_version: number; other_conditions?: string[] }[] }>(user,
      "select public.get_register_info($1, $2) as r", [c.org, done.patient_id]);
    expect((await info(c.doctor.user)).imports[0]!.other_conditions).toEqual(["Goitre", "Ulcère gastrique"]);
    expect((await info(c.reception.user)).imports[0]).not.toHaveProperty("other_conditions");

    const audit = await asSuperuser<{ summary: object }>("select summary from audit_events where entity_id = $1 and action = 'patient.import'",
      [done.patient_id]);
    expect(audit.rows[0]!.summary).toMatchObject({ condition_count: 2 });
    expect(JSON.stringify(audit.rows)).not.toContain("Goitre");

    // Edit: a doctor changes them; leaving them out keeps them.
    const first = (await info(c.doctor.user)).imports[0]!;
    const edit = (version: number, conditions: string[] | null) => call<{ row_version: number; other_conditions: string[] }>(c.doctor.user,
      "select public.update_register_import($1, $2, $3, null, false, null, '{hypertension}', $4, $5) as r",
      [c.org, first.id, version, key(), conditions]);
    const edited = await edit(first.row_version, ["Goitre"]);
    expect(edited.other_conditions).toEqual(["Goitre"]);
    const kept = await edit(edited.row_version, null);
    expect(kept.other_conditions).toEqual(["Goitre"]);
    await expect(call(c.reception.user, "select public.update_register_import($1, $2, $3, null, false, null, '{}', $4, $5) as r",
      [c.org, first.id, kept.row_version, key(), ["Autre"]])).rejects.toThrow("PERMISSION_DENIED");
  });

  it("come through a spreadsheet and the AI reader", async () => {
    const c = await clinic("Fin-Cond-Batch");
    const b = await c.batch(c.admin.user, "spreadsheet");
    await call(c.admin.user, "select public.stage_import_rows($1, $2, $3, $4) as r",
      [c.org, b.id, JSON.stringify([{ line: 2, record: person("Feuille", "Trois", { other_conditions: ["Goitre"] }) }]), key()]);
    await call(c.admin.user, "select public.confirm_import_batch($1, $2, null, $3) as r", [c.org, b.id, key()]);
    const saved = await asSuperuser<{ o: string[] }>("select other_conditions as o from register_imports where batch_id = $1", [b.id]);
    expect(saved.rows[0]!.o).toEqual(["Goitre"]);

    await call(c.owner, "select public.set_import_ai($1, true, 0.8, $2) as r", [c.org, key()]);
    const p = await c.batch(c.clerk.user, "photos");
    const { pageId } = await c.page(c.clerk.user, p.id);
    const claimed = await call<{ claimed_at: string }>(c.clerk.user, "select public.claim_import_page($1, $2) as r", [c.org, pageId]);
    await asServiceRole("select public.save_page_extraction($1, $2, $3, 'claude-opus-5-5', 1, 1)",
      [pageId, claimed.claimed_at, JSON.stringify([{ record: person("Photo", "Quatre", { other_conditions: ["Hernie"] }) }])]);
    const batch = await call<{ rows: { record: { other_conditions?: string[] } }[] }>(c.clerk.user,
      "select public.get_import_batch($1, $2) as r", [c.org, p.id]);
    expect(batch.rows[0]!.record.other_conditions).toEqual(["Hernie"]);
  });
});
