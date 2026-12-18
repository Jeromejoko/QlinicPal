import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// 02.12 Paper register import, phase 1 (docs/feature-specs/02.12-register-import.md). Synthetic people only.
const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);

interface Match { patient_id: string; reasons: string[] }
interface Imported { patient_id: string; patient_number: string; import_id: string; decision: string }

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nadia Nurse");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Daniel Owona");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carine Caisse");
  const check = (user: string, record: object) =>
    call<{ matches: Match[] }>(user, "select public.check_patient_import($1, $2) as r", [c.org, record]);
  const importPatient = (user: string, record: object, decision = "create", patientId: string | null = null,
    reason: string | null = null, idem = key()) =>
    call<Imported>(user, "select public.import_patient($1, $2, $3, $4, $5, $6, $7) as r",
      [c.org, c.facility, record, decision, patientId, reason, idem]);
  const search = (user: string, query: string) =>
    asUser<{ patient_id: string; match: string }>(user,
      "select patient_id, match from public.search_patients($1, $2)", [c.org, query]).then((r) => r.rows);
  return { ...c, reception, nurse, doctor, cashier, check, importPatient, search };
}

const RECORD = {
  family_name: "Mbarga", given_names: "Synthia", sex: "female", estimated_age_years: 46, phone: "+237690112233",
  legacy_register_number: "B3/ 1287", register_book: "Registre 3", register_page: "42", first_visit_on: "2015-06-01",
  first_visit_approximate: true, history_summary: "Tension suivie depuis 2015 (synthétique).", key_diagnoses: ["hypertension"],
};

const audits = (entity: string, action: string) =>
  asSuperuser<{ summary: Record<string, unknown>; actor_user_id: string }>(
    "select summary, actor_user_id from audit_events where entity_id = $1 and action = $2 order by occurred_at", [entity, action])
    .then((r) => r.rows);

describe("import checks", () => {
  it("needs a name, a sex, a date of birth or an age, and a phone or a register number", async () => {
    const c = await clinic("Imp-Required");
    const without = (field: string, extra: object = {}) => {
      const r: Record<string, unknown> = { ...RECORD, ...extra };
      delete r[field];
      return r;
    };
    await expect(c.check(c.reception.user, without("given_names"))).rejects.toThrow("INVALID_NAME");
    await expect(c.check(c.reception.user, without("sex"))).rejects.toThrow("SEX_REQUIRED");
    await expect(c.check(c.reception.user, { ...RECORD, sex: "unknown" })).rejects.toThrow("SEX_REQUIRED");
    await expect(c.check(c.reception.user, without("estimated_age_years"))).rejects.toThrow("DOB_OR_AGE_REQUIRED");
    await expect(c.check(c.reception.user, { ...RECORD, date_of_birth: "1980-01-01" })).rejects.toThrow("DOB_OR_AGE");
    await expect(c.check(c.reception.user, without("phone", { legacy_register_number: null })))
      .rejects.toThrow("PHONE_OR_REGISTER_REQUIRED");
    await expect(c.check(c.reception.user, { ...RECORD, phone: "690112233" })).rejects.toThrow("INVALID_PHONE");
    await expect(c.check(c.reception.user, { ...RECORD, key_diagnoses: ["flu"] })).rejects.toThrow("INVALID_DIAGNOSIS");
    await expect(c.check(c.reception.user, { ...RECORD, first_visit_on: "2999-01-01" })).rejects.toThrow("INVALID_REQUEST");
    // The register number alone is enough without a phone; nothing is saved by the check.
    expect((await c.check(c.reception.user, without("phone"))).matches).toEqual([]);
    // Saving runs the same checks.
    await expect(c.importPatient(c.reception.user, without("sex"))).rejects.toThrow("SEX_REQUIRED");
    const { rows } = await asSuperuser("select 1 from patients where organization_id = $1", [c.org]);
    expect(rows).toHaveLength(0);
  });
});

describe("import a patient", () => {
  it("creates the record tagged as from the register, with the import, an audit entry and an estimated birth date", async () => {
    const c = await clinic("Imp-Create");
    const r = await c.importPatient(c.reception.user, RECORD);
    expect(r.decision).toBe("created");
    const { rows } = await asSuperuser<Record<string, unknown>>(
      "select source, imported_by is not null as by, imported_at is not null as at, legacy_register_number, legacy_register_key, register_book, register_page, dob_is_estimated from patients where id = $1",
      [r.patient_id]);
    expect(rows[0]).toMatchObject({ source: "register", by: true, at: true, legacy_register_number: "B3/ 1287",
      legacy_register_key: "B31287", register_book: "Registre 3", register_page: "42", dob_is_estimated: true });
    const imp = await asSuperuser<Record<string, unknown>>("select decision, key_diagnoses, first_visit_approximate from register_imports where id = $1",
      [r.import_id]);
    expect(imp.rows[0]).toMatchObject({ decision: "created", key_diagnoses: ["hypertension"], first_visit_approximate: true });
    const audit = await audits(r.patient_id, "patient.import");
    expect(audit).toHaveLength(1);
    expect(audit[0]!.summary).toMatchObject({ source: "register", decision: "created", book: "Registre 3", page: "42", has_history: true });
    // No medical content in the audit trail.
    expect(JSON.stringify(audit[0]!.summary)).not.toContain("Tension");
    // A repeated request (same key) imports once.
    const idem = key();
    const once = await c.importPatient(c.reception.user, { ...RECORD, family_name: "Essomba", phone: "+237690000777", legacy_register_number: "X1" },
      "create", null, null, idem);
    const twice = await c.importPatient(c.reception.user, { ...RECORD, family_name: "Essomba", phone: "+237690000777", legacy_register_number: "X1" },
      "create", null, null, idem);
    expect(twice.patient_id).toBe(once.patient_id);
  });

  it("shows likely matches by name and age, phone or register number; creating anyway needs a reason", async () => {
    const c = await clinic("Imp-Dup");
    const first = await c.importPatient(c.reception.user, RECORD);
    // Same name, age within two years (estimated).
    const byName = await c.check(c.reception.user, { ...RECORD, estimated_age_years: 47, phone: "+237677000001", legacy_register_number: "Z9" });
    expect(byName.matches).toEqual([expect.objectContaining({ patient_id: first.patient_id, reasons: ["name"] })]);
    // Another name, same phone; another name, same register number written differently.
    const byPhone = await c.check(c.reception.user, { ...RECORD, family_name: "Atangana", legacy_register_number: null });
    expect(byPhone.matches[0]!.reasons).toEqual(["phone"]);
    const byNumber = await c.check(c.reception.user, { ...RECORD, family_name: "Atangana", phone: null, legacy_register_number: "b3-1287" });
    expect(byNumber.matches[0]!.reasons).toEqual(["register"]);
    // Same name, far older: not a match.
    expect((await c.check(c.reception.user, { ...RECORD, estimated_age_years: 80, phone: null, legacy_register_number: "Q1" })).matches).toEqual([]);

    await expect(c.importPatient(c.reception.user, { ...RECORD, family_name: "Atangana", legacy_register_number: null }))
      .rejects.toThrow("POSSIBLE_DUPLICATE");
    await expect(c.importPatient(c.reception.user, { ...RECORD, family_name: "Atangana", legacy_register_number: null }, "create", null, "x"))
      .rejects.toThrow("REASON_REQUIRED");
    const anyway = await c.importPatient(c.reception.user, { ...RECORD, family_name: "Atangana", legacy_register_number: null },
      "create", null, "Sœur jumelle, même téléphone");
    expect(anyway.decision).toBe("created_anyway");
    const reason = await asSuperuser<{ override_reason: string }>("select override_reason from register_imports where id = $1", [anyway.import_id]);
    expect(reason.rows[0]!.override_reason).toBe("Sœur jumelle, même téléphone");

    // Use existing: the import goes on the chosen record; no new patient.
    const linked = await c.importPatient(c.reception.user, { ...RECORD, register_page: "43" }, "use_existing", first.patient_id);
    expect(linked).toMatchObject({ patient_id: first.patient_id, decision: "linked" });
    const count = await asSuperuser<{ n: number }>("select count(*)::int as n from patients where organization_id = $1", [c.org]);
    expect(count.rows[0]!.n).toBe(2);
    expect(await audits(first.patient_id, "patient.import")).toHaveLength(2);

    // "Possible duplicates" and the registration check see the register number too.
    const reg = await c.importPatient(c.reception.user, { ...RECORD, family_name: "Ngono", given_names: "Fictive", phone: null,
      legacy_register_number: "77/A" });
    await c.importPatient(c.reception.user, { ...RECORD, family_name: "Fouda", given_names: "Autre", phone: null,
      legacy_register_number: "77 A" }, "create", null, "Deux personnes dans le registre");
    const pairs = await asUser<{ reason: string; patient_a: string; patient_b: string }>(c.owner,
      "select reason, patient_a, patient_b from public.list_possible_duplicates($1)", [c.org]);
    expect(pairs.rows.find((p) => [p.patient_a, p.patient_b].includes(reg.patient_id))!.reason).toBe("register");
    const similar = await asUser<{ reason: string }>(c.reception.user,
      "select reason from public.find_similar_patients($1, 'Nobody', 'Here', null, null, '[]', '77-a')", [c.org]);
    expect(similar.rows.map((x) => x.reason)).toEqual(["register", "register"]);
  });

  it("is for those who register patients, at their sites; another clinic's patients are never matched", async () => {
    const c = await clinic("Imp-Rights");
    const other = await clinic("Imp-Rights-Other");
    await c.importPatient(c.reception.user, RECORD);
    await expect(c.importPatient(c.cashier.user, { ...RECORD, family_name: "Other" })).rejects.toThrow("PERMISSION_DENIED");
    await expect(c.check(c.cashier.user, RECORD)).rejects.toThrow("PERMISSION_DENIED");
    await expect(call(other.reception.user, "select public.import_patient($1, $2, $3, 'create', null, null, $4) as r",
      [c.org, c.facility, RECORD, key()])).rejects.toThrow("PERMISSION_DENIED");
    expect((await other.check(other.reception.user, RECORD)).matches).toEqual([]);
    const theirs = await other.importPatient(other.reception.user, RECORD);
    await expect(c.importPatient(c.reception.user, RECORD, "use_existing", theirs.patient_id)).rejects.toThrow("NOT_FOUND");
  });
});

describe("old register number in the search", () => {
  it("finds the patient however the number is written, only in their clinic", async () => {
    const c = await clinic("Imp-Search");
    const other = await clinic("Imp-Search-Other");
    const r = await c.importPatient(c.reception.user, RECORD);
    for (const q of ["B3/1287", "b3-1287", "B3 1287"]) {
      expect(await c.search(c.reception.user, q)).toEqual([{ patient_id: r.patient_id, match: "register" }]);
    }
    expect(await other.search(other.reception.user, "B3/1287")).toEqual([]);
  });

  it("the number, book and page are changed with an audit entry", async () => {
    const c = await clinic("Imp-Edit");
    const r = await c.importPatient(c.reception.user, RECORD);
    const v = (await asSuperuser<{ v: number }>("select row_version as v from patients where id = $1", [r.patient_id])).rows[0]!.v;
    const done = await call<{ legacy_register_number: string }>(c.reception.user,
      "select public.set_patient_register($1, $2, $3, $4, $5, $6, $7) as r", [c.org, r.patient_id, v, "B4-9", "Registre 4", "7", key()]);
    expect(done.legacy_register_number).toBe("B4-9");
    expect((await c.search(c.reception.user, "B49"))[0]!.patient_id).toBe(r.patient_id);
    await expect(call(c.reception.user, "select public.set_patient_register($1, $2, $3, null, null, null, $4) as r",
      [c.org, r.patient_id, v, key()])).rejects.toThrow("CONFLICT");
    await expect(call(c.cashier.user, "select public.set_patient_register($1, $2, $3, null, null, null, $4) as r",
      [c.org, r.patient_id, v + 1, key()])).rejects.toThrow("PERMISSION_DENIED");
    expect((await audits(r.patient_id, "patient.register_edit"))[0]!.summary).toMatchObject({ book: "Registre 4", page: "7" });
  });
});

describe("imported history", () => {
  it("nurses and doctors read it (logged) and change it (audited); reception sees only that it exists", async () => {
    const c = await clinic("Imp-History");
    const r = await c.importPatient(c.reception.user, RECORD);
    interface Info { with_history: boolean; source: string; legacy_register_number: string;
      imports: { id: string; row_version: number; history_summary?: string; key_diagnoses?: string[] }[] }
    const info = (user: string) => call<Info>(user, "select public.get_register_info($1, $2) as r", [c.org, r.patient_id]);

    const desk = await info(c.reception.user);
    expect(desk).toMatchObject({ with_history: false, source: "register", legacy_register_number: "B3/ 1287" });
    expect(desk.imports).toHaveLength(1);
    expect(desk.imports[0]!.history_summary).toBeUndefined();
    expect(await audits(r.patient_id, "patient.import_open")).toHaveLength(0);

    const seen = await info(c.doctor.user);
    expect(seen.imports[0]).toMatchObject({ history_summary: RECORD.history_summary, key_diagnoses: ["hypertension"] });
    expect(await audits(r.patient_id, "patient.import_open")).toHaveLength(1);

    const imp = seen.imports[0]!;
    const update = (user: string, version: number) => call<{ history_summary: string }>(user,
      "select public.update_register_import($1, $2, $3, $4, $5, $6, $7, $8) as r",
      [c.org, imp.id, version, "2014-01-01", true, "Corrigé (synthétique).", ["hypertension", "diabetes"], key()]);
    await expect(update(c.reception.user, imp.row_version)).rejects.toThrow("PERMISSION_DENIED");
    expect((await update(c.nurse.user, imp.row_version)).history_summary).toBe("Corrigé (synthétique).");
    await expect(update(c.nurse.user, imp.row_version)).rejects.toThrow("CONFLICT");
    const edit = await audits(r.patient_id, "patient.import_edit");
    expect(edit).toHaveLength(1);
    expect(edit[0]!.summary).toMatchObject({ import_id: imp.id, diagnosis_count: 2 });
    expect(JSON.stringify(edit[0]!.summary)).not.toContain("Corrigé");
  });

  it("key diagnoses wait for a chronic follow-up until a nurse or doctor starts one", async () => {
    const c = await clinic("Imp-Chronic");
    const r = await c.importPatient(c.reception.user, { ...RECORD, key_diagnoses: ["hypertension", "diabetes"] });
    const waiting = (user: string, patient: string | null = null) =>
      call<{ patient_id: string; programme: string }[]>(user, "select public.list_register_diagnoses($1, $2) as r", [c.org, patient]);
    expect((await waiting(c.doctor.user)).map((x) => x.programme).sort()).toEqual(["diabetes", "hypertension"]);
    await expect(waiting(c.reception.user)).rejects.toThrow("PERMISSION_DENIED");
    await call(c.doctor.user, "select public.enrol_chronic($1, $2, $3, 'hypertension', null, $4, 30, $5) as r",
      [c.org, r.patient_id, c.facility, { systolic_max: 140, diastolic_max: 90 }, key()]);
    expect((await waiting(c.doctor.user, r.patient_id)).map((x) => x.programme)).toEqual(["diabetes"]);
  });
});

describe("register page photos", () => {
  const upload = (user: string, name: string, mimetype = "image/jpeg", size = 2048) =>
    asUser(user, "insert into storage.objects (bucket_id, name, owner, metadata) values ('clinic-files', $1, auth.uid(), $2)",
      [name, { mimetype, size }]);

  it("reception adds them; nurses and doctors see them, each viewing logged; never readable without opening", async () => {
    const c = await clinic("Imp-Photo");
    const other = await clinic("Imp-Photo-Other");
    const r = await c.importPatient(c.reception.user, RECORD);
    const doc = randomUUID();
    const path = `org/${c.org}/patients/${r.patient_id}/${doc}.jpg`;
    await upload(c.reception.user, path);
    const added = await call<{ category: string; register_book: string; register_page: string }>(c.reception.user,
      "select public.add_register_page($1, $2, $3, $4, $5, $6) as r", [c.org, r.patient_id, doc, "Registre 3", "42", key()]);
    expect(added).toMatchObject({ category: "register_page", register_book: "Registre 3", register_page: "42" });
    expect((await call<{ page_count: number }>(c.reception.user, "select public.get_register_info($1, $2) as r",
      [c.org, r.patient_id])).page_count).toBe(1);

    // Reception cannot list or open them; another clinic neither.
    await expect(call(c.reception.user, "select public.list_patient_documents($1, $2) as r", [c.org, r.patient_id]))
      .rejects.toThrow("PERMISSION_DENIED");
    await expect(call(c.reception.user, "select public.open_patient_document($1, $2) as r", [c.org, doc]))
      .rejects.toThrow("PERMISSION_DENIED");
    await expect(call(other.doctor.user, "select public.open_patient_document($1, $2) as r", [c.org, doc]))
      .rejects.toThrow("PERMISSION_DENIED");
    const readable = (user: string) => asUser(user, "select name from storage.objects where name = $1", [path]).then((x) => x.rows.length);
    expect(await readable(c.doctor.user)).toBe(0);
    expect(await readable(other.doctor.user)).toBe(0);

    // The doctor lists them with book and page, opens one (logged), and only then may fetch the file.
    const list = await call<{ id: string; register_book: string }[]>(c.doctor.user,
      "select public.list_patient_documents($1, $2) as r", [c.org, r.patient_id]);
    expect(list).toEqual([expect.objectContaining({ id: doc, register_book: "Registre 3" })]);
    await call(c.doctor.user, "select public.open_patient_document($1, $2) as r", [c.org, doc]);
    expect(await readable(c.doctor.user)).toBe(1);
    expect(await readable(c.nurse.user)).toBe(0);
    const opened = await asSuperuser<{ actor_user_id: string }>(
      "select actor_user_id from audit_events where entity_id = $1 and action = 'patient.document_open'", [doc]);
    expect(opened.rows.map((x) => x.actor_user_id)).toEqual([c.doctor.user]);
    expect((await audits(doc, "patient.document_add"))[0]!.summary).toMatchObject({ category: "register_page", page: "42" });
  });

  it("only images, at the right place, by those who may upload", async () => {
    const c = await clinic("Imp-Photo-Rules");
    const r = await c.importPatient(c.reception.user, RECORD);
    const pdf = randomUUID();
    await upload(c.reception.user, `org/${c.org}/patients/${r.patient_id}/${pdf}.pdf`, "application/pdf");
    await expect(call(c.reception.user, "select public.add_register_page($1, $2, $3, null, null, $4) as r",
      [c.org, r.patient_id, pdf, key()])).rejects.toThrow("INVALID_FILE");
    await expect(call(c.reception.user, "select public.add_register_page($1, $2, $3, null, null, $4) as r",
      [c.org, r.patient_id, randomUUID(), key()])).rejects.toThrow("FILE_NOT_FOUND");
    await expect(upload(c.cashier.user, `org/${c.org}/patients/${r.patient_id}/${randomUUID()}.jpg`)).rejects.toThrow();
    await expect(call(c.cashier.user, "select public.add_register_page($1, $2, $3, null, null, $4) as r",
      [c.org, r.patient_id, pdf, key()])).rejects.toThrow("PERMISSION_DENIED");
  });
});
