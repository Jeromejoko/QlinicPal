import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asServiceRole, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// 02.12 Paper register import, phase 2: spreadsheets and register photos in batches
// (docs/feature-specs/02.12-register-import-phase-2.md, ADR 0009). Synthetic people only.
const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);

interface Row {
  id: string; line: number; state: string; error_code: string | null; row_version: number; reviewed: boolean;
  review_result: string | null; patient_id: string | null; undo_result: string | null; source: string;
  matches?: { patient_id: string; reasons: string[] }[]; in_file?: { line: number; reasons: string[] }[];
  confidence?: Record<string, number>; illegible?: string[]; record?: Record<string, unknown>;
}
interface Batch {
  id: string; kind: string; first_imported_at: string | null; undone_at: string | null;
  counts: Record<string, number>; page_counts: Record<string, number>; rows?: Row[]; with_rows?: boolean;
}

async function clinic(label: string) {
  const c = await createClinic(label);
  const admin = await addStaff(c.owner, c.org, ["clinic_admin"], "Adèle Admin");
  // Reviewing register photos needs bulk import and reading patient documents: a clinic admin who is also a doctor.
  const reviewer = await addStaff(c.owner, c.org, ["clinic_admin", "doctor"], "Rémi Relecteur");
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Accueil");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Daniel Owona");
  const batch = (user: string, kind: "spreadsheet" | "photos") =>
    call<Batch>(user, "select public.create_import_batch($1, $2, $3, $4, $5) as r",
      [c.org, c.facility, kind, kind === "spreadsheet" ? "registre.csv" : null, key()]);
  const stage = (user: string, batchId: string, rows: { line: number; record: object }[]) =>
    call<{ rows: Row[] }>(user, "select public.stage_import_rows($1, $2, $3, $4) as r",
      [c.org, batchId, JSON.stringify(rows), key()]).then((r) => r.rows);
  const decide = (user: string, row: Row, decision: string, patientId: string | null = null, reason: string | null = null) =>
    call<Row>(user, "select public.decide_import_row($1, $2, $3, $4, $5, $6, $7) as r",
      [c.org, row.id, row.row_version, decision, patientId, reason, key()]);
  const confirm = (user: string, batchId: string, rowIds: string[] | null = null) =>
    call<{ imported: number; duplicate: number; error: number; batch: Batch }>(user,
      "select public.confirm_import_batch($1, $2, $3, $4) as r", [c.org, batchId, rowIds, key()]);
  const undo = (user: string, batchId: string, reason = "Mauvais fichier importé") =>
    call<Batch>(user, "select public.undo_import_batch($1, $2, $3, $4) as r", [c.org, batchId, reason, key()]);
  const get = (user: string, batchId: string) =>
    call<Batch>(user, "select public.get_import_batch($1, $2) as r", [c.org, batchId]);
  const register = (user: string, family: string, given: string, phone: string | null) =>
    call<{ patient_id: string }>(user,
      "select public.register_patient($1, $2, $3, $4, 'female', null, 40, $5, null, null, null, null, null, '[]', $6) as r",
      [c.org, c.facility, family, given, phone, key()]);
  return { ...c, admin, reviewer, reception, doctor, batch, stage, decide, confirm, undo, get, register };
}

const person = (family: string, given: string, extra: object = {}) => ({
  family_name: family, given_names: given, sex: "female", estimated_age_years: 40, ...extra,
});

const audits = (entity: string, action: string) =>
  asSuperuser<{ summary: Record<string, unknown> }>(
    "select summary from audit_events where entity_id = $1 and action = $2 order by occurred_at", [entity, action])
    .then((r) => r.rows.map((x) => x.summary));
const patients = (org: string) =>
  asSuperuser<{ id: string; status: string; legacy_register_number: string | null }>(
    "select id, status, legacy_register_number from patients where organization_id = $1 order by created_at", [org])
    .then((r) => r.rows);

describe("spreadsheet rows are checked like the template says", () => {
  it("flags each line's error with the phase-1 code, and saves nothing before Import", async () => {
    const c = await clinic("Bulk-Check");
    const b = await c.batch(c.admin.user, "spreadsheet");
    const rows = await c.stage(c.admin.user, b.id, [
      { line: 2, record: person("Atangana", "Bonne Ligne", { phone: "+237690000101" }) },
      { line: 3, record: { family_name: "Sans", sex: "female", estimated_age_years: 30, phone: "+237690000102" } },
      { line: 4, record: person("Sans", "Sexe", { sex: null, phone: "+237690000103" }) },
      { line: 5, record: person("Sans", "Age", { estimated_age_years: null, phone: "+237690000104" }) },
      { line: 6, record: person("Sans", "Contact") },
      { line: 7, record: person("Mauvais", "Numero", { phone: "690000105" }) },
      { line: 8, record: person("Mauvais", "Diagnostic", { phone: "+237690000106", key_diagnoses: ["flu"] }) },
      { line: 9, record: person("Registre", "Seul", { legacy_register_number: "R-9" }) },
    ]);
    expect(rows.map((r) => [r.line, r.state, r.error_code])).toEqual([
      [2, "ready", null], [3, "error", "INVALID_NAME"], [4, "error", "SEX_REQUIRED"], [5, "error", "DOB_OR_AGE_REQUIRED"],
      [6, "error", "PHONE_OR_REGISTER_REQUIRED"], [7, "error", "INVALID_PHONE"], [8, "error", "INVALID_DIAGNOSIS"],
      [9, "ready", null],
    ]);
    expect(await patients(c.org)).toEqual([]);
    // A line number twice, or more than 100 lines in one call, is refused.
    await expect(c.stage(c.admin.user, b.id, [{ line: 2, record: person("Encore", "Deux") }])).rejects.toThrow("INVALID_REQUEST");
    await expect(c.stage(c.admin.user, b.id, Array.from({ length: 101 }, (_, i) => ({ line: 100 + i, record: {} }))))
      .rejects.toThrow("INVALID_REQUEST");
    // Import takes the good lines only; the errors stay for the report.
    const done = await c.confirm(c.admin.user, b.id);
    expect(done).toMatchObject({ imported: 2, duplicate: 0, error: 0 });
    expect(done.batch.counts).toMatchObject({ rows: 8, imported: 2, error: 6 });
    expect((await patients(c.org)).length).toBe(2);
    // An imported batch takes no more lines.
    await expect(c.stage(c.admin.user, b.id, [{ line: 50, record: person("Tard", "Ligne") }])).rejects.toThrow("ALREADY_IMPORTED");
    // The audit trail says how many, never who.
    const staged = await audits(b.id, "import.rows_stage");
    expect(staged).toEqual([{ rows: 8, error: 6, duplicate: 0 }]);
    expect(JSON.stringify(staged)).not.toContain("Atangana");
  });
});

describe("duplicates in a bulk import", () => {
  it("warns about records already in the clinic and about repeats in the file, and imports only after a decision", async () => {
    const c = await clinic("Bulk-Dup");
    const existing = await c.register(c.reception.user, "Essomba", "Déjà Là", "+237690000201");
    const b = await c.batch(c.admin.user, "spreadsheet");
    const rows = await c.stage(c.admin.user, b.id, [
      { line: 2, record: person("Essomba", "Autre Prenom", { phone: "+237690000201", legacy_register_number: "D-1" }) },
      { line: 3, record: person("Fouda", "Deux Fois", { legacy_register_number: "D-2" }) },
      { line: 4, record: person("Fouda", "Deux Fois", { legacy_register_number: "D-3" }) },
      { line: 5, record: person("Ngono", "Seule", { legacy_register_number: "D-4" }) },
    ]);
    const [phoneDup, first, repeat, alone] = rows as [Row, Row, Row, Row];
    expect(phoneDup.state).toBe("duplicate");
    expect(phoneDup.matches).toEqual([expect.objectContaining({ patient_id: existing.patient_id, reasons: ["phone"] })]);
    expect(first.state).toBe("ready");
    expect(repeat.state).toBe("duplicate");
    expect(repeat.in_file).toEqual([expect.objectContaining({ line: 3, reasons: ["name"] })]);
    expect(alone.state).toBe("ready");

    // Undecided duplicates are not imported, even if listed.
    await expect(c.confirm(c.admin.user, b.id, [phoneDup.id])).rejects.toThrow("NOT_READY");
    // Use existing only with one of the row's matches; create anyway only with a reason.
    await expect(c.decide(c.admin.user, phoneDup, "use_existing", alone.id)).rejects.toThrow("INVALID_REQUEST");
    await expect(c.decide(c.admin.user, repeat, "create", null, "")).rejects.toThrow("REASON_REQUIRED");
    const linked = await c.decide(c.admin.user, phoneDup, "use_existing", existing.patient_id);
    expect(linked.state).toBe("ready");
    // An old version of the row is refused.
    await expect(c.decide(c.admin.user, phoneDup, "skip")).rejects.toThrow("CONFLICT");
    const skipped = await c.decide(c.admin.user, repeat, "skip");
    expect(skipped.state).toBe("skipped");

    const done = await c.confirm(c.admin.user, b.id);
    expect(done).toMatchObject({ imported: 3, duplicate: 0 });
    const all = await patients(c.org);
    expect(all.length).toBe(3); // the existing one, Fouda (once), Ngono
    // The existing record was linked, not copied, and got the register number it did not have.
    expect(all.find((p) => p.id === existing.patient_id)!.legacy_register_number).toBe("D-1");
    const decisions = await asSuperuser<{ decision: string; batch_id: string }>(
      "select decision, batch_id from register_imports where organization_id = $1 order by imported_at", [c.org]);
    expect(decisions.rows.map((r) => r.decision).sort()).toEqual(["created", "created", "linked"]);
    expect(decisions.rows.every((r) => r.batch_id === b.id)).toBe(true);
  });

  it("a record registered meanwhile turns a ready row back into a duplicate at Import", async () => {
    const c = await clinic("Bulk-Race");
    const b = await c.batch(c.admin.user, "spreadsheet");
    const [row] = await c.stage(c.admin.user, b.id, [{ line: 2, record: person("Biya", "Entre Temps", { phone: "+237690000301" }) }]);
    expect(row!.state).toBe("ready");
    await c.register(c.reception.user, "Autre", "Personne", "+237690000301");
    const done = await c.confirm(c.admin.user, b.id);
    expect(done).toMatchObject({ imported: 0, duplicate: 1 });
    expect((await c.get(c.admin.user, b.id)).rows![0]!.state).toBe("duplicate");
    // Nothing was imported, so there is nothing to undo.
    await expect(c.undo(c.admin.user, b.id)).rejects.toThrow("NOTHING_TO_UNDO");
  });
});

describe("undo an import batch", () => {
  it("removes untouched new records, keeps the ones used since, and takes a register number off a linked record", async () => {
    const c = await clinic("Bulk-Undo");
    const existing = await c.register(c.reception.user, "Mvondo", "Existant", "+237690000401");
    const b = await c.batch(c.admin.user, "spreadsheet");
    const rows = await c.stage(c.admin.user, b.id, [
      { line: 2, record: person("Nkolo", "Intacte", { legacy_register_number: "U-1" }) },
      { line: 3, record: person("Mballa", "Venue Depuis", { legacy_register_number: "U-2" }) },
      { line: 4, record: person("Etoa", "Modifiee", { legacy_register_number: "U-3" }) },
      { line: 5, record: person("Mvondo", "Lien", { phone: "+237690000401", legacy_register_number: "U-4" }) },
    ]);
    await c.decide(c.admin.user, rows[3]!, "use_existing", existing.patient_id);
    await c.confirm(c.admin.user, b.id);
    const imported = (await c.get(c.admin.user, b.id)).rows!;
    const [untouched, visited, edited] = imported.map((r) => r.patient_id!);

    // Before undo: an untouched import counts as no activity (its own registration rows do not count).
    const activity = (id: string) => asSuperuser<{ a: boolean }>("select private.patient_has_activity($1) as a", [id]).then((r) => r.rows[0]!.a);
    expect(await activity(untouched!)).toBe(false);
    // One patient comes in; another's record is corrected.
    await call(c.reception.user, "select public.check_in_patient($1, $2, $3, 'consultation', 'normal', 'doctor', null, null, $4) as r",
      [c.org, c.facility, visited, key()]);
    expect(await activity(visited!)).toBe(true);
    await asSuperuser("update patients set given_names = 'Modifiée Ensuite', row_version = row_version + 1 where id = $1", [edited]);

    await expect(c.undo(c.admin.user, b.id, "x")).rejects.toThrow("REASON_REQUIRED");
    await expect(c.undo(c.reception.user, b.id)).rejects.toThrow("PERMISSION_DENIED");
    const after = await c.undo(c.admin.user, b.id);
    expect(after.counts).toMatchObject({ removed: 1, kept: 2, unlinked: 1 });
    expect((await c.get(c.admin.user, b.id)).rows!.map((r) => r.undo_result)).toEqual(["removed", "kept", "kept", "unlinked"]);

    const all = await patients(c.org);
    expect(all.find((p) => p.id === untouched)!.status).toBe("removed");
    expect(all.find((p) => p.id === visited)!.status).toBe("active");
    expect(all.find((p) => p.id === existing.patient_id)).toMatchObject({ status: "active", legacy_register_number: null });

    // A removed record is hidden from search and refused by every command.
    const found = await asUser<{ patient_id: string }>(c.reception.user, "select patient_id from public.search_patients($1, 'Nkolo')", [c.org]);
    expect(found.rows).toEqual([]);
    await expect(call(c.reception.user, "select public.check_in_patient($1, $2, $3, 'consultation', 'normal', 'doctor', null, null, $4) as r",
      [c.org, c.facility, untouched, key()])).rejects.toThrow(/PATIENT_REMOVED|NOT_FOUND/);
    // The import of a removed or unlinked record is voided; the register history no longer shows it.
    const info = await call<{ imports: unknown[] }>(c.owner, "select public.get_register_info($1, $2) as r", [c.org, existing.patient_id]);
    expect(info.imports).toEqual([]);
    await expect(call(c.owner, "select public.get_register_info($1, $2) as r", [c.org, untouched])).rejects.toThrow("NOT_FOUND");
    // The same name can be imported again: removed records are not likely matches.
    const again = await c.batch(c.admin.user, "spreadsheet");
    const [fresh] = await c.stage(c.admin.user, again.id, [{ line: 2, record: person("Nkolo", "Intacte", { legacy_register_number: "U-1" }) }]);
    expect(fresh!.state).toBe("ready");

    // Once undone, the batch takes no more commands.
    await expect(c.undo(c.admin.user, b.id)).rejects.toThrow("BATCH_UNDONE");
    await expect(c.confirm(c.admin.user, b.id)).rejects.toThrow("BATCH_UNDONE");
    const logged = await audits(b.id, "import.batch_undo");
    expect(logged).toEqual([{ removed: 1, kept: 2, unlinked: 1 }]);
    expect((await audits(untouched!, "patient.remove")).length).toBe(1);
  });

  it("is refused after 24 hours", async () => {
    const c = await clinic("Bulk-Late");
    const b = await c.batch(c.admin.user, "spreadsheet");
    await c.stage(c.admin.user, b.id, [{ line: 2, record: person("Tsala", "Trop Tard", { legacy_register_number: "L-1" }) }]);
    await c.confirm(c.admin.user, b.id);
    await asSuperuser("update import_batches set first_imported_at = now() - interval '25 hours' where id = $1", [b.id]);
    await expect(c.undo(c.admin.user, b.id)).rejects.toThrow("UNDO_EXPIRED");
    expect((await patients(c.org))[0]!.status).toBe("active");
  });
});

describe("register photos: read, reviewed by a person, then imported", () => {
  async function photoBatch(c: Awaited<ReturnType<typeof clinic>>) {
    const b = await c.batch(c.reviewer.user, "photos");
    const pageId = randomUUID();
    const path = `org/${c.org}/imports/${b.id}/${pageId}.jpg`;
    await asUser(c.reviewer.user, "insert into storage.objects (bucket_id, name, owner, metadata) values ('clinic-files', $1, auth.uid(), $2)",
      [path, JSON.stringify({ mimetype: "image/jpeg", size: 4096 })]);
    await call(c.reviewer.user, "select public.add_import_page($1, $2, $3, 'Registre 5', '17', $4) as r", [c.org, b.id, pageId, key()]);
    return { b, pageId, path };
  }
  const claim = (c: { org: string }, user: string, pageId: string) =>
    call<{ claimed_at: string; storage_path: string }>(user, "select public.claim_import_page($1, $2) as r", [c.org, pageId]);
  const save = (pageId: string, claimedAt: string, rows: object[]) =>
    asServiceRole<{ r: { rows: number } }>("select public.save_page_extraction($1, $2, $3, 'claude-opus-5-5', 5200, 3100) as r",
      [pageId, claimedAt, JSON.stringify(rows)]).then((r) => r.rows[0]!.r);

  it("needs the owner to turn AI reading on; then every read row waits for review", async () => {
    const c = await clinic("Bulk-Photo");
    const { b, pageId, path } = await photoBatch(c);

    // Off by default: the page cannot be sent to the reader.
    await expect(claim(c, c.reviewer.user, pageId)).rejects.toThrow("AI_OFF");
    await expect(call(c.admin.user, "select public.set_import_ai($1, true, 0.8, $2) as r", [c.org, key()])).rejects.toThrow("PERMISSION_DENIED");
    const setting = await call<{ ai_enabled: boolean; enabled_by: string }>(c.owner,
      "select public.set_import_ai($1, true, 0.85, $2) as r", [c.org, key()]);
    expect(setting).toMatchObject({ ai_enabled: true, threshold: 0.85 });

    // Only reviewers may have a page read; a clinic admin without document access may not.
    await expect(claim(c, c.admin.user, pageId)).rejects.toThrow("PERMISSION_DENIED");
    const claimed = await claim(c, c.reviewer.user, pageId);
    expect(claimed.storage_path).toBe(path);
    await expect(claim(c, c.reviewer.user, pageId)).rejects.toThrow("READING");
    // The browser cannot save a reading; only the server function's service key can.
    await expect(call(c.reviewer.user, "select public.save_page_extraction($1, $2, '[]', 'x', 1, 1) as r", [pageId, claimed.claimed_at]))
      .rejects.toThrow(/permission denied/);
    await expect(save(pageId, new Date(0).toISOString(), [])).rejects.toThrow("CONFLICT");

    const saved = await save(pageId, claimed.claimed_at, [
      { record: person("Owona", "Lue Bien", { legacy_register_number: "P-1", secret_field: "dropped" }),
        confidence: { family_name: 0.97, given_names: 0.95, legacy_register_number: 0.9 }, illegible: [] },
      { record: person("Ondoa", "Mal Lue", { legacy_register_number: "P-2", phone: "69000" }),
        confidence: { family_name: 0.6, phone: 0.3 }, illegible: ["phone", "not_a_field"] },
    ]);
    expect(saved.rows).toBe(2);
    let batch = await c.get(c.reviewer.user, b.id);
    const [good, poor] = batch.rows! as [Row, Row];
    expect(good).toMatchObject({ source: "ai", state: "ready", reviewed: false });
    expect(good.record).not.toHaveProperty("secret_field");
    // The page's book and page fill in the row.
    expect(good.record).toMatchObject({ register_book: "Registre 5", register_page: "17" });
    expect(poor).toMatchObject({ state: "error", error_code: "INVALID_PHONE", illegible: ["phone"] });
    expect(poor.confidence).toEqual({ family_name: 0.6, phone: 0.3 });
    expect(batch.page_counts).toMatchObject({ total: 1, read: 1, input_tokens: 5200, output_tokens: 3100 });
    expect(batch.counts).toMatchObject({ to_review: 2, reviewed: 0 });

    // Nothing is imported without review: listed rows are refused, and Import all takes none of them.
    await expect(c.confirm(c.reviewer.user, b.id, [good.id])).rejects.toThrow("NOT_REVIEWED");
    expect(await c.confirm(c.reviewer.user, b.id)).toMatchObject({ imported: 0 });
    expect(await patients(c.org)).toEqual([]);

    // Review: confirm one as read; correct the other (a bad correction is refused and changes nothing).
    const review = (row: Row, action: string, record: object | null = null, reason: string | null = null) =>
      call<Row>(c.reviewer.user, "select public.review_import_row($1, $2, $3, $4, $5, $6, $7) as r",
        [c.org, row.id, row.row_version, action, record ? JSON.stringify(record) : null, reason, key()]);
    await expect(call(c.admin.user, "select public.review_import_row($1, $2, $3, 'confirm', null, null, $4) as r",
      [c.org, good.id, good.row_version, key()])).rejects.toThrow("PERMISSION_DENIED");
    const confirmed = await review(good, "confirm");
    expect(confirmed).toMatchObject({ reviewed: true, review_result: "as_read", state: "ready" });
    await expect(review(poor, "confirm")).rejects.toThrow("INVALID_PHONE");
    const corrected = await review(poor, "confirm", { ...poor.record, phone: "+237690000555" });
    expect(corrected).toMatchObject({ reviewed: true, review_result: "corrected", state: "ready" });

    const done = await c.confirm(c.reviewer.user, b.id);
    expect(done).toMatchObject({ imported: 2 });
    batch = await c.get(c.reviewer.user, b.id);
    expect(batch.counts).toMatchObject({ imported: 2, to_review: 0, reviewed: 2 });

    // Each patient has the page photo as a register page document: the same file, one document each.
    const docs = await asSuperuser<{ id: string; patient_id: string; storage_path: string; category: string }>(
      "select id, patient_id, storage_path, category from patient_documents where organization_id = $1", [c.org]);
    expect(docs.rows).toHaveLength(2);
    expect(docs.rows.every((d) => d.storage_path === path && d.category === "register_page")).toBe(true);
    expect(new Set(docs.rows.map((d) => d.patient_id)).size).toBe(2);
    // The doctor opens it from the patient's file (logged), and may then read the photo.
    const readable = (user: string) => asUser(user, "select name from storage.objects where name = $1", [path]).then((x) => x.rows.length);
    expect(await readable(c.doctor.user)).toBe(0);
    await call(c.doctor.user, "select public.open_patient_document($1, $2) as r", [c.org, docs.rows[0]!.id]);
    expect(await readable(c.doctor.user)).toBe(1);

    // The audit trail of the reading holds counts and the model, never the text.
    const read = await audits(pageId, "import.page_read");
    expect(read[0]).toMatchObject({ rows: 2, model: "claude-opus-5-5", input_tokens: 5200 });
    expect(JSON.stringify(read)).not.toContain("Owona");
  });

  it("typed rows count as reviewed by the typist; a rejected row is never imported; pages open only when logged", async () => {
    const c = await clinic("Bulk-Typed");
    const { b, pageId, path } = await photoBatch(c);
    const typed = await call<Row>(c.reviewer.user, "select public.add_page_row($1, $2, $3, $4) as r",
      [c.org, pageId, JSON.stringify(person("Manga", "Tapee", { legacy_register_number: "T-1" })), key()]);
    expect(typed).toMatchObject({ source: "manual", reviewed: true, review_result: "typed", state: "ready" });
    await expect(call(c.reviewer.user, "select public.add_page_row($1, $2, $3, $4) as r",
      [c.org, pageId, JSON.stringify(person("Manga", "Sans Contact")), key()])).rejects.toThrow("PHONE_OR_REGISTER_REQUIRED");
    const other = await call<Row>(c.reviewer.user, "select public.add_page_row($1, $2, $3, $4) as r",
      [c.org, pageId, JSON.stringify(person("Zang", "Rejetee", { legacy_register_number: "T-2" })), key()]);
    await call(c.reviewer.user, "select public.review_import_row($1, $2, $3, 'reject', null, 'Ligne barrée', $4) as r",
      [c.org, other.id, other.row_version, key()]);
    expect(await c.confirm(c.reviewer.user, b.id)).toMatchObject({ imported: 1 });
    expect((await patients(c.org)).length).toBe(1);

    // The page photo: an importer with document access opens it (logged) and may then read it; others never.
    const readable = (user: string) => asUser(user, "select name from storage.objects where name = $1", [path]).then((x) => x.rows.length);
    expect(await readable(c.reviewer.user)).toBe(0);
    await call(c.reviewer.user, "select public.open_import_page($1, $2) as r", [c.org, pageId]);
    expect(await readable(c.reviewer.user)).toBe(1);
    await expect(call(c.admin.user, "select public.open_import_page($1, $2) as r", [c.org, pageId])).rejects.toThrow("PERMISSION_DENIED");
    expect(await readable(c.admin.user)).toBe(0);

    // A clinic admin without document access sees the counts of a photo batch, not its rows.
    const seen = await c.get(c.admin.user, b.id);
    expect(seen.with_rows).toBe(false);
    expect(seen.rows![0]).not.toHaveProperty("record");
  });
});

describe("who may import in bulk", () => {
  it("only owners and clinic admins, each in their own clinic", async () => {
    const c = await clinic("Bulk-Who");
    const other = await clinic("Bulk-Other");
    for (const user of [c.reception.user, c.doctor.user]) {
      await expect(c.batch(user, "spreadsheet")).rejects.toThrow("PERMISSION_DENIED");
      await expect(call(user, "select public.list_import_batches($1) as r", [c.org])).rejects.toThrow("PERMISSION_DENIED");
    }
    const b = await c.batch(c.admin.user, "spreadsheet");
    const [row] = await c.stage(c.admin.user, b.id, [{ line: 2, record: person("Etoundi", "Isolée", { legacy_register_number: "I-1" }) }]);
    // Another clinic's owner cannot reach the batch, with its own clinic or with this one.
    await expect(call(other.owner, "select public.get_import_batch($1, $2) as r", [other.org, b.id])).rejects.toThrow("NOT_FOUND");
    await expect(call(other.owner, "select public.get_import_batch($1, $2) as r", [c.org, b.id])).rejects.toThrow("PERMISSION_DENIED");
    await expect(call(other.owner, "select public.decide_import_row($1, $2, $3, 'skip', null, null, $4) as r",
      [other.org, row!.id, row!.row_version, key()])).rejects.toThrow("NOT_FOUND");
    await expect(call(other.owner, "select public.confirm_import_batch($1, $2, null, $3) as r", [other.org, b.id, key()]))
      .rejects.toThrow("NOT_FOUND");
    // The tables themselves are closed to everyone signed in.
    await expect(asUser(c.admin.user, "select * from import_batch_rows")).rejects.toThrow(/permission denied/);
    const list = await call<{ ai_enabled: boolean; can_review: boolean; batches: Batch[] }>(c.admin.user,
      "select public.list_import_batches($1) as r", [c.org]);
    expect(list).toMatchObject({ ai_enabled: false, can_review: false });
    expect(list.batches.map((x) => x.id)).toEqual([b.id]);
  });
});
