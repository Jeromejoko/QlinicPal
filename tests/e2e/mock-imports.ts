import type { Route } from "@playwright/test";
import type { MockState } from "./mock-supabase";

// 02.12 phase 2 (docs/feature-specs/02.12-register-import-phase-2.md): the bulk import commands, simplified. The real
// rules are tested against PostgreSQL in tests/db/register-import-bulk.test.ts; this only lets the screens be driven.
// Synthetic data only.

type Rec = Record<string, unknown>;
export interface MockBatchRow {
  id: string; line: number; page_id: string | null; source: "file" | "ai" | "manual"; state: string; error_code: string | null;
  decision: "create" | "use_existing" | null; decision_patient_id: string | null; decision_reason: string | null;
  reviewed: boolean; review_result: string | null; reviewed_by: string | null; reject_reason: string | null;
  patient_id: string | null; patient_number: string | null; undo_result: string | null; row_version: number;
  record: Rec; confidence: Record<string, number> | null; illegible: string[]; matches: Rec[]; in_file: Rec[];
}
export interface MockImportPage {
  id: string; position: number; register_book: string | null; register_page: string | null; mime_type: string; status: string;
  error_code: string | null; read_at: string | null; model: string | null; input_tokens: number | null; output_tokens: number | null;
}
export interface MockBatch {
  id: string; kind: "spreadsheet" | "photos"; file_name: string | null; facility_id: string; created_at: string;
  first_imported_at: string | null; undo_until: string | null; undone_at: string | null; undo_reason: string | null;
  row_version: number; rows: MockBatchRow[]; pages: MockImportPage[]; discarded_at?: string | null;
}
export interface MockBulk { ai_enabled: boolean; threshold: number; ai_enabled_at: string | null; batches: MockBatch[] }

export const BULK_RPCS = ["list_import_batches", "get_import_batch", "create_import_batch", "stage_import_rows", "decide_import_row",
  "confirm_import_batch", "undo_import_batch", "set_import_ai", "add_import_page", "open_import_page", "add_page_row",
  "review_import_row", "discard_import_batch", "stop_import_page"];

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const lower = (v: unknown) => String(v ?? "").trim().toLowerCase();

function errorCode(r: Rec): string | null {
  if (!lower(r.family_name) || !lower(r.given_names)) return "INVALID_NAME";
  if (r.sex !== "female" && r.sex !== "male") return "SEX_REQUIRED";
  const age = r.estimated_age_years;
  if ((age === null || age === undefined) && !r.date_of_birth) return "DOB_OR_AGE_REQUIRED";
  if (age !== null && age !== undefined && r.date_of_birth) return "DOB_OR_AGE";
  if (r.date_of_birth && !ISO.test(String(r.date_of_birth))) return "INVALID_REQUEST";
  if (age !== null && age !== undefined && (typeof age !== "number" || age < 0 || age > 130)) return "INVALID_REQUEST";
  if (!r.phone && !r.legacy_register_number) return "PHONE_OR_REGISTER_REQUIRED";
  if (r.phone && !/^\+\d{8,15}$/.test(String(r.phone))) return "INVALID_PHONE";
  if (r.first_visit_on && !ISO.test(String(r.first_visit_on))) return "INVALID_REGISTER";
  if (r.sex && Array.isArray(r.key_diagnoses) && r.key_diagnoses.some((d) => !["hypertension", "diabetes", "hiv", "asthma",
    "epilepsy", "sickle_cell", "other"].includes(String(d)))) return "INVALID_DIAGNOSIS";
  return null;
}

export function bulkImportRpc(route: Route, state: MockState, name: string, body: Rec,
  logAccess: (action: string, section: string | null) => void) {
  const json = (data: unknown, status = 200) =>
    route.fulfill({ status, contentType: "application/json", body: JSON.stringify(data) });
  const fail = (code: string) => json({ code: "P0001", message: code, details: null, hint: null }, 400);
  const perms = state.permissions ?? [];
  const bulk = (state.bulk ??= { ai_enabled: false, threshold: 0.8, ai_enabled_at: null, batches: [] });
  const importer = ["patient.import_bulk", "patient.create", "patient.read"].every((p) => perms.includes(p));
  const reviewer = importer && perms.includes("patient.import_review");
  if (!importer) return fail("PERMISSION_DENIED");
  state.rpcCalls.push({ name, body });

  const active = () => state.patients.filter((p) => p.status !== "merged" && p.status !== "removed");
  const stage = (b: MockBatch, row: MockBatchRow) => {
    const r = row.record;
    const code = errorCode(r);
    row.matches = code ? [] : active().map((p) => ({ p, reasons: [
      lower(p.family_name) === lower(r.family_name) && lower(p.given_names) === lower(r.given_names) ? "name" : null,
      r.phone && p.phone_primary === r.phone ? "phone" : null,
      r.legacy_register_number && p.legacy_register_number === r.legacy_register_number ? "register" : null,
    ].filter(Boolean) })).filter((m) => m.reasons.length > 0).map(({ p, reasons }) => ({ patient_id: p.id,
      patient_number: p.patient_number, family_name: p.family_name, given_names: p.given_names, sex: p.sex,
      date_of_birth: p.date_of_birth, dob_is_estimated: p.dob_is_estimated, phone: p.phone_primary,
      legacy_register_number: p.legacy_register_number ?? null, register_book: p.register_book ?? null, reasons }));
    row.in_file = code ? [] : b.rows.filter((o) => o.id !== row.id && !["rejected", "skipped", "error"].includes(o.state) &&
      o.line < row.line).map((o) => ({ row_id: o.id, line: o.line, reasons: [
      lower(o.record.family_name) === lower(r.family_name) && lower(o.record.given_names) === lower(r.given_names) ? "name" : null,
      r.phone && o.record.phone === r.phone ? "phone" : null,
      r.legacy_register_number && o.record.legacy_register_number === r.legacy_register_number ? "register" : null,
    ].filter(Boolean) })).filter((m) => m.reasons.length > 0);
    if (["imported", "skipped", "rejected"].includes(row.state)) return;
    row.error_code = code;
    row.state = code ? "error" : row.matches.length + row.in_file.length === 0 || row.decision === "use_existing" ||
      (row.decision === "create" && row.decision_reason) ? "ready" : "duplicate";
  };
  const counts = (b: MockBatch) => {
    const n = (f: (r: MockBatchRow) => boolean) => b.rows.filter(f).length;
    return { rows: b.rows.length, error: n((r) => r.state === "error"), duplicate: n((r) => r.state === "duplicate"),
      ready: n((r) => r.state === "ready"), imported: n((r) => r.state === "imported"), skipped: n((r) => r.state === "skipped"),
      rejected: n((r) => r.state === "rejected"), reviewed: n((r) => r.reviewed),
      to_review: b.kind === "photos" ? n((r) => !r.reviewed && !["imported", "skipped", "rejected"].includes(r.state)) : 0,
      removed: n((r) => r.undo_result === "removed"), kept: n((r) => r.undo_result === "kept"),
      unlinked: n((r) => r.undo_result === "unlinked") };
  };
  const batchJson = (b: MockBatch) => ({ id: b.id, kind: b.kind, file_name: b.file_name, facility_id: b.facility_id,
    created_at: b.created_at, created_by: "Aline Mbarga", first_imported_at: b.first_imported_at, undo_until: b.undo_until,
    undone_at: b.undone_at, undo_reason: b.undo_reason, row_version: b.row_version, counts: counts(b),
    page_counts: { total: b.pages.length, read: b.pages.filter((p) => p.status === "read").length,
      failed: b.pages.filter((p) => p.status === "failed").length, reading: 0, input_tokens: 0, output_tokens: 0 } });
  const rowJson = (b: MockBatch, r: MockBatchRow) => {
    const { record, matches, in_file, decision_reason, confidence, illegible, reject_reason, reviewed_by, ...rest } = r;
    return b.kind === "spreadsheet" || reviewer
      ? { ...rest, record, matches, in_file, decision_reason, confidence, illegible, reject_reason, reviewed_by } : rest;
  };
  const pageJson = (b: MockBatch, p: MockImportPage) => ({ ...p, rows: b.rows.filter((r) => r.page_id === p.id).length });
  const find = (id: unknown) => bulk.batches.find((b) => b.id === id);
  const findRow = (id: unknown) => {
    for (const b of bulk.batches) { const r = b.rows.find((x) => x.id === id); if (r) return { b, r }; }
    return null;
  };
  const newRow = (b: MockBatch, line: number, source: MockBatchRow["source"], record: Rec, pageId: string | null): MockBatchRow =>
    ({ id: `${b.id}-r${b.rows.length + 1}`, line, page_id: pageId, source, state: "ready", error_code: null, decision: null,
      decision_patient_id: null, decision_reason: null, reviewed: false, review_result: null, reviewed_by: null, reject_reason: null,
      patient_id: null, patient_number: null, undo_result: null, row_version: 1, record, confidence: null, illegible: [],
      matches: [], in_file: [] });

  if (name === "list_import_batches") {
    return json({ ai_enabled: bulk.ai_enabled, threshold: bulk.threshold, ai_enabled_at: bulk.ai_enabled_at,
      ai_enabled_by: bulk.ai_enabled ? "Aline Mbarga" : null, can_review: reviewer,
      can_set_ai: (state.roleKey ?? "owner") === "owner" && perms.includes("clinic.settings.manage"),
      batches: [...bulk.batches].filter((b) => !b.discarded_at).reverse().map(batchJson) });
  }
  if (name === "create_import_batch") {
    if (body.p_kind === "photos" && !reviewer) return fail("PERMISSION_DENIED");
    const b: MockBatch = { id: `batch-${bulk.batches.length + 1}`, kind: body.p_kind as MockBatch["kind"],
      file_name: (body.p_file_name as string | null) ?? null, facility_id: String(body.p_facility_id), created_at: new Date().toISOString(),
      first_imported_at: null, undo_until: null, undone_at: null, undo_reason: null, row_version: 1, rows: [], pages: [] };
    bulk.batches.push(b);
    logAccess("import.batch_create", null);
    return json(batchJson(b));
  }
  if (name === "set_import_ai") {
    if ((state.roleKey ?? "owner") !== "owner") return fail("PERMISSION_DENIED");
    Object.assign(bulk, { ai_enabled: body.p_enabled === true, threshold: Number(body.p_threshold),
      ai_enabled_at: body.p_enabled ? new Date().toISOString() : null });
    return json({ ai_enabled: bulk.ai_enabled, threshold: bulk.threshold });
  }
  if (name === "get_import_batch") {
    const b = find(body.p_batch_id);
    if (!b) return fail("NOT_FOUND");
    if (b.discarded_at) return fail("BATCH_DISCARDED");
    return json({ ...batchJson(b), with_rows: b.kind === "spreadsheet" || reviewer, ai_enabled: bulk.ai_enabled,
      threshold: bulk.threshold, pages: b.pages.map((p) => pageJson(b, p)), rows: b.rows.map((r) => rowJson(b, r)) });
  }

  // Commands on one batch or row.
  const hit = body.p_row_id ? findRow(body.p_row_id) : null;
  const pageBatch = body.p_page_id ? bulk.batches.find((x) => x.pages.some((p) => p.id === body.p_page_id)) : undefined;
  const b = hit?.b ?? pageBatch ?? find(body.p_batch_id);
  if (!b) return fail("NOT_FOUND");
  if (b.discarded_at) return fail("BATCH_DISCARDED");
  if (b.undone_at) return fail("BATCH_UNDONE");
  if (b.kind === "photos" && !reviewer && name !== "undo_import_batch" && name !== "confirm_import_batch") return fail("PERMISSION_DENIED");

  if (name === "discard_import_batch") {
    if (b.first_imported_at) return fail("ALREADY_IMPORTED");
    const out = { batch_id: b.id, rows: b.rows.length, pages: b.pages.length,
      paths: b.pages.map((p) => `org/o/imports/${b.id}/${p.id}.jpg`) };
    Object.assign(b, { rows: [], pages: [], discarded_at: new Date().toISOString() });
    logAccess("import.batch_discard", null);
    return json(out);
  }
  if (name === "stop_import_page") {
    const p = b.pages.find((x) => x.id === body.p_page_id)!;
    if (p.status !== "reading") return fail("NOT_READING");
    Object.assign(p, { status: "failed", error_code: "stopped" });
    logAccess("import.page_stop", null);
    return json(pageJson(b, p));
  }
  if (name === "stage_import_rows") {
    if (b.first_imported_at) return fail("ALREADY_IMPORTED");
    const out = (body.p_rows as { line: number; record: Rec }[]).map((item) => {
      const row = newRow(b, item.line, "file", item.record, null);
      b.rows.push(row);
      stage(b, row);
      return row;
    });
    return json({ rows: out.map((r) => rowJson(b, r)), batch: batchJson(b) });
  }
  if (name === "decide_import_row") {
    const r = hit!.r;
    if (r.row_version !== body.p_row_version) return fail("CONFLICT");
    if (r.state === "imported") return fail("ALREADY_IMPORTED");
    const d = body.p_decision;
    if (d === "skip") r.state = "skipped";
    else if (d === "include") { r.state = "ready"; stage(b, r); }
    else if (d === "use_existing") {
      if (!r.matches.some((m) => m.patient_id === body.p_patient_id)) return fail("NOT_FOUND");
      Object.assign(r, { decision: "use_existing", decision_patient_id: body.p_patient_id, decision_reason: null });
      stage(b, r);
    } else {
      const reason = String(body.p_reason ?? "").trim();
      if (reason.length < 3) return fail("REASON_REQUIRED");
      Object.assign(r, { decision: "create", decision_patient_id: null, decision_reason: reason });
      stage(b, r);
    }
    r.row_version += 1;
    return json(rowJson(b, r));
  }
  if (name === "add_import_page") {
    if (b.pages.length >= 50) return fail("TOO_MANY_PAGES");
    const upload = state.uploads.find((u) => u.includes(`/imports/${b.id}/${String(body.p_page_id)}.`));
    if (!upload) return fail("FILE_NOT_FOUND");
    const existing = b.pages.find((p) => p.id === body.p_page_id);
    if (existing) return json(pageJson(b, existing));
    const p: MockImportPage = { id: String(body.p_page_id), position: b.pages.length + 1, register_book: (body.p_book as string | null) ?? null,
      register_page: (body.p_page as string | null) ?? null, mime_type: "image/jpeg", status: "uploaded", error_code: null, read_at: null,
      model: null, input_tokens: null, output_tokens: null };
    b.pages.push(p);
    return json(pageJson(b, p));
  }
  if (name === "open_import_page") {
    const p = b.pages.find((x) => x.id === body.p_page_id)!;
    logAccess("import.page_open", null);
    return json({ storage_path: `org/o/imports/${b.id}/${p.id}.jpg` });
  }
  if (name === "add_page_row") {
    const p = b.pages.find((x) => x.id === body.p_page_id)!;
    const record = { ...(body.p_record as Rec), register_book: (body.p_record as Rec).register_book ?? p.register_book,
      register_page: (body.p_record as Rec).register_page ?? p.register_page };
    const code = errorCode(record);
    if (code) return fail(code);
    const r = newRow(b, Math.max(0, ...b.rows.map((x) => x.line)) + 1, "manual", record, p.id);
    Object.assign(r, { reviewed: true, review_result: "typed", reviewed_by: "Aline Mbarga" });
    b.rows.push(r);
    stage(b, r);
    return json(rowJson(b, r));
  }
  if (name === "review_import_row") {
    const r = hit!.r;
    if (r.row_version !== body.p_row_version) return fail("CONFLICT");
    if (body.p_action === "reject") {
      Object.assign(r, { state: "rejected", reviewed: true, review_result: "rejected", reviewed_by: "Aline Mbarga",
        reject_reason: body.p_reason ?? null });
    } else {
      const corrected = body.p_record !== null && body.p_record !== undefined;
      const record = corrected ? { ...(body.p_record as Rec) } : r.record;
      const code = errorCode(record);
      if (code) return fail(code);
      if (r.state === "rejected") r.state = "ready";
      Object.assign(r, { record, reviewed: true, review_result: corrected ? "corrected" : "as_read", reviewed_by: "Aline Mbarga" });
      stage(b, r);
    }
    r.row_version += 1;
    return json(rowJson(b, r));
  }
  if (name === "confirm_import_batch") {
    const result = { imported: 0, duplicate: 0, error: 0 };
    for (const r of b.rows) {
      if (r.state !== "ready" || (b.kind === "photos" && !r.reviewed)) continue;
      stage(b, r);
      if (r.state !== "ready") { result[r.state === "error" ? "error" : "duplicate"] += 1; continue; }
      const rec = r.record;
      let patient = r.decision === "use_existing" ? state.patients.find((p) => p.id === r.decision_patient_id) : undefined;
      if (!patient) {
        const age = (rec.estimated_age_years as number | null | undefined) ?? null;
        patient = { id: `p-${state.patients.length + 1}`, patient_number: `${state.facility.code}-${String(state.patients.length + 1).padStart(6, "0")}`,
          family_name: String(rec.family_name), given_names: String(rec.given_names), sex: String(rec.sex),
          date_of_birth: (rec.date_of_birth as string | null) ?? (age !== null ? `${new Date().getFullYear() - age}-01-01` : null),
          dob_is_estimated: age !== null, phone_primary: (rec.phone as string | null) ?? null, created_at: new Date().toISOString(),
          status: "active", ids: [], legacy_register_number: (rec.legacy_register_number as string | null) ?? null,
          register_book: (rec.register_book as string | null) ?? null, register_page: (rec.register_page as string | null) ?? null,
          source: "register", imported_at: new Date().toISOString() };
        state.patients.push(patient);
      }
      const page = b.pages.find((p) => p.id === r.page_id);
      if (page) {
        state.documents.push({ id: `doc-${state.documents.length + 1}`, patient_id: patient.id, category: "register_page",
          title: ["Register", page.register_book, page.register_page].filter(Boolean).join(" · "), mime_type: "image/jpeg",
          size_bytes: 245_760, uploaded_at: new Date().toISOString(), uploaded_by: "Aline Mbarga", register_book: page.register_book,
          register_page: page.register_page });
      }
      Object.assign(r, { state: "imported", patient_id: patient.id, patient_number: patient.patient_number });
      result.imported += 1;
    }
    if (result.imported > 0 && !b.first_imported_at) {
      b.first_imported_at = new Date().toISOString();
      b.undo_until = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
    }
    logAccess("import.batch_confirm", null);
    return json({ ...result, batch: batchJson(b) });
  }
  // undo_import_batch
  if (!b.first_imported_at) return fail("NOTHING_TO_UNDO");
  if (Date.parse(b.undo_until!) < Date.now()) return fail("UNDO_EXPIRED");
  const reason = String(body.p_reason ?? "").trim();
  if (reason.length < 3) return fail("REASON_REQUIRED");
  for (const r of b.rows.filter((x) => x.state === "imported")) {
    const p = state.patients.find((x) => x.id === r.patient_id)!;
    if (r.decision === "use_existing") r.undo_result = "unlinked";
    else if (state.visits.some((v) => v.patient_id === p.id)) r.undo_result = "kept";
    else { r.undo_result = "removed"; p.status = "removed"; }
  }
  Object.assign(b, { undone_at: new Date().toISOString(), undo_reason: reason, row_version: b.row_version + 1 });
  logAccess("import.batch_undo", null);
  return json(batchJson(b));
}

/** The register-page-read server function with the fake reader: two synthetic rows, one of them unsure. */
export function readPageFunction(state: MockState, body: Rec): { status: number; body: unknown } {
  const bulk = state.bulk;
  const b = bulk?.batches.find((x) => x.pages.some((p) => p.id === body.pageId));
  const page = b?.pages.find((p) => p.id === body.pageId);
  if (!bulk || !b || !page) return { status: 404, body: { error: "NOT_FOUND" } };
  if (!bulk.ai_enabled) return { status: 409, body: { error: "AI_OFF" } };
  if (page.status === "read") return { status: 409, body: { error: "ALREADY_READ" } };
  const rows: { record: Rec; confidence: Record<string, number>; illegible: string[] }[] = [
    { record: { family_name: "Exemple", given_names: "Synthétique Un", sex: "female", estimated_age_years: 34, legacy_register_number: "F-001" },
      confidence: { family_name: 0.96, given_names: 0.93, sex: 0.99, estimated_age_years: 0.9, legacy_register_number: 0.95 }, illegible: [] },
    { record: { family_name: "Exemple", given_names: "Synthétique Deux", sex: "male", estimated_age_years: 51, legacy_register_number: "F-002",
      key_diagnoses: ["hypertension"] },
      confidence: { family_name: 0.62, given_names: 0.41, sex: 0.97, estimated_age_years: 0.55, legacy_register_number: 0.88, key_diagnoses: 0.6 },
      illegible: ["phone"] },
  ];
  for (const r of rows) {
    const line = Math.max(0, ...b.rows.map((x) => x.line)) + 1;
    const record = { ...r.record, register_book: page.register_book, register_page: page.register_page };
    b.rows.push({ id: `${b.id}-r${b.rows.length + 1}`, line, page_id: page.id, source: "ai", state: errorCode(record) ? "error" : "ready",
      error_code: errorCode(record), decision: null, decision_patient_id: null, decision_reason: null, reviewed: false,
      review_result: null, reviewed_by: null, reject_reason: null, patient_id: null, patient_number: null, undo_result: null,
      row_version: 1, record, confidence: r.confidence, illegible: r.illegible, matches: [], in_file: [] });
  }
  Object.assign(page, { status: "read", read_at: new Date().toISOString(), model: "fake", input_tokens: 0, output_tokens: 0 });
  return { status: 200, body: { page_id: page.id, status: "read", rows: rows.length } };
}
