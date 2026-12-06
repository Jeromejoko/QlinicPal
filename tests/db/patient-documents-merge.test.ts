import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Synthetic people only.
interface Reg { family: string; given?: string; dob?: string | null; age?: number | null; phone?: string | null; city?: string | null;
  ids?: unknown[] }
const register = (user: string, org: string, facility: string, r: Reg) =>
  asUser<{ r: { patient_id: string; patient_number: string } }>(user,
    "select public.register_patient($1, $2, $3, $4, 'female', $5, $6, $7, null, null, $8, null, null, $9, $10) as r",
    [org, facility, r.family, r.given ?? "Synthia", r.dob ?? null, r.dob ? null : (r.age ?? 40), r.phone ?? null, r.city ?? null,
     JSON.stringify(r.ids ?? []), key()]).then((x) => x.rows[0]!.r);
const record = (user: string, org: string, patient: string) =>
  asUser<{ r: Record<string, unknown> & { row_version: number; status: string } }>(user,
    "select public.open_patient_record($1, $2) as r", [org, patient]).then((x) => x.rows[0]!.r);
const version = (patient: string) =>
  asSuperuser<{ row_version: number }>("select row_version from patients where id = $1", [patient]).then((r) => r.rows[0]!.row_version);

const path = (org: string, patient: string, doc: string, ext = "pdf") => `org/${org}/patients/${patient}/${doc}.${ext}`;
const upload = (user: string, name: string, mimetype = "application/pdf", size = 2048) =>
  asUser(user, "insert into storage.objects (bucket_id, name, owner, metadata) values ('clinic-files', $1, auth.uid(), $2)",
    [name, { mimetype, size }]);
const addDocument = (user: string, org: string, patient: string, doc: string, category = "referral", title = "Lettre de référence",
  idem = key()) =>
  asUser<{ r: { id: string; category: string; title: string; mime_type: string; size_bytes: number; uploaded_by: string } }>(user,
    "select public.add_patient_document($1, $2, $3, $4, $5, $6) as r", [org, patient, doc, category, title, idem])
    .then((x) => x.rows[0]!.r);
const listDocuments = (user: string, org: string, patient: string) =>
  asUser<{ r: { id: string; title: string }[] }>(user, "select public.list_patient_documents($1, $2) as r", [org, patient])
    .then((x) => x.rows[0]!.r);
const openDocument = (user: string, org: string, doc: string) =>
  asUser<{ r: { storage_path: string } }>(user, "select public.open_patient_document($1, $2) as r", [org, doc]).then((x) => x.rows[0]!.r);
const seeFile = (user: string, name: string) =>
  asUser<{ name: string }>(user, "select name from storage.objects where name = $1", [name]).then((x) => x.rows.length === 1);

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nadia Nurse");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Dr Daniel");
  const p = await register(reception.user, c.org, c.facility, { family: "Alpha" });
  return { ...c, reception, nurse, doctor, patient: p.patient_id };
}

describe("patient documents (02.09)", () => {
  it("reception uploads a document; nurses and doctors list it; the audit keeps the category, not the title", async () => {
    const c = await clinic("Doc-Add");
    const doc = randomUUID();
    await upload(c.reception.user, path(c.org, c.patient, doc));
    const added = await addDocument(c.reception.user, c.org, c.patient, doc, "referral", "  Lettre   du Dr Testa ");
    expect(added).toMatchObject({ id: doc, category: "referral", title: "Lettre du Dr Testa", mime_type: "application/pdf",
      size_bytes: 2048, uploaded_by: "Aline Reception" });
    expect((await listDocuments(c.nurse.user, c.org, c.patient)).map((d) => d.id)).toEqual([doc]);
    expect((await listDocuments(c.doctor.user, c.org, c.patient)).map((d) => d.id)).toEqual([doc]);
    // Reception can add but not read.
    await expect(listDocuments(c.reception.user, c.org, c.patient)).rejects.toThrow("PERMISSION_DENIED");
    const { rows } = await asSuperuser<{ action: string; summary: Record<string, unknown> }>(
      "select action, summary from audit_events where entity_id = $1", [doc]);
    expect(rows).toEqual([{ action: "patient.document_add", summary: expect.objectContaining({ category: "referral" }) }]);
    expect(JSON.stringify(rows)).not.toContain("Testa");
  });

  it("a retry with the same key gives the same document; the same document cannot be added twice", async () => {
    const c = await clinic("Doc-Retry");
    const doc = randomUUID();
    await upload(c.reception.user, path(c.org, c.patient, doc));
    const idem = key();
    await addDocument(c.reception.user, c.org, c.patient, doc, "other", "Scan", idem);
    await expect(addDocument(c.reception.user, c.org, c.patient, doc, "other", "Scan", idem)).resolves.toMatchObject({ id: doc });
    await expect(addDocument(c.reception.user, c.org, c.patient, doc, "other", "Scan")).rejects.toThrow("ALREADY_EXISTS");
  });

  it("refuses a missing, oversized or wrong-type file, a bad category or title, and a file in another place", async () => {
    const c = await clinic("Doc-Bad");
    await expect(addDocument(c.reception.user, c.org, c.patient, randomUUID())).rejects.toThrow("FILE_NOT_FOUND");
    const big = randomUUID();
    await upload(c.reception.user, path(c.org, c.patient, big), "application/pdf", 10485761);
    await expect(addDocument(c.reception.user, c.org, c.patient, big)).rejects.toThrow("INVALID_FILE");
    const gif = randomUUID();
    await upload(c.reception.user, path(c.org, c.patient, gif, "png"), "image/gif");
    await expect(addDocument(c.reception.user, c.org, c.patient, gif)).rejects.toThrow("INVALID_FILE");
    const ok = randomUUID();
    await upload(c.reception.user, path(c.org, c.patient, ok, "jpg"), "image/jpeg");
    await expect(addDocument(c.reception.user, c.org, c.patient, ok, "x-ray")).rejects.toThrow("INVALID_CATEGORY");
    await expect(addDocument(c.reception.user, c.org, c.patient, ok, "imaging", " a ")).rejects.toThrow("INVALID_TITLE");
    // A file uploaded for another patient cannot be recorded against this one.
    const other = await register(c.reception.user, c.org, c.facility, { family: "Bravo" });
    await expect(addDocument(c.reception.user, c.org, other.patient_id, ok)).rejects.toThrow("FILE_NOT_FOUND");
  });

  it("storage only accepts uploads in a patient folder of your clinic, from someone allowed to upload", async () => {
    const c = await clinic("Doc-Store");
    const b = await clinic("Doc-Store-B");
    // Another clinic, an unknown patient, a malformed name, or a role without upload rights: refused.
    await expect(upload(b.reception.user, path(c.org, c.patient, randomUUID()))).rejects.toThrow();
    await expect(upload(c.reception.user, path(c.org, randomUUID(), randomUUID()))).rejects.toThrow();
    await expect(upload(c.reception.user, `org/${c.org}/patients/${c.patient}/notes.pdf`)).rejects.toThrow();
    const accountant = await addStaff(c.owner, c.org, ["cashier"], "Cora Cashier");
    await expect(upload(accountant.user, path(c.org, c.patient, randomUUID()))).rejects.toThrow();
    // Nobody may replace or delete a patient file.
    const doc = randomUUID();
    await upload(c.reception.user, path(c.org, c.patient, doc));
    await asUser(c.owner, "delete from storage.objects where name = $1", [path(c.org, c.patient, doc)]);
    await asUser(c.owner, "update storage.objects set metadata = '{}' where name = $1", [path(c.org, c.patient, doc)]);
    const { rows } = await asSuperuser<{ metadata: { size: number } }>("select metadata from storage.objects where name = $1",
      [path(c.org, c.patient, doc)]);
    expect(rows[0]!.metadata.size).toBe(2048);
  });

  it("a file can be fetched only right after opening it through the logged command, by an allowed person", async () => {
    const c = await clinic("Doc-Open");
    const doc = randomUUID();
    const name = path(c.org, c.patient, doc);
    await upload(c.reception.user, name);
    await addDocument(c.reception.user, c.org, c.patient, doc);
    expect(await seeFile(c.doctor.user, name)).toBe(false);
    expect((await openDocument(c.doctor.user, c.org, doc)).storage_path).toBe(name);
    expect(await seeFile(c.doctor.user, name)).toBe(true);
    // Opening is personal: the nurse has not opened it.
    expect(await seeFile(c.nurse.user, name)).toBe(false);
    // Reception, even the uploader, cannot open or fetch it.
    await expect(openDocument(c.reception.user, c.org, doc)).rejects.toThrow("PERMISSION_DENIED");
    expect(await seeFile(c.reception.user, name)).toBe(false);
    // The opening is logged and shows in the record's access list.
    const access = await asUser<{ action: string; section: string }>(c.owner,
      "select action, section from public.list_patient_access($1, $2)", [c.org, c.patient]);
    expect(access.rows.map((a) => a.action)).toEqual(expect.arrayContaining(["patient.document_open", "patient.document_add"]));
    // The permission to fetch runs out.
    await asSuperuser("alter table audit_events disable trigger user");
    await asSuperuser("update audit_events set occurred_at = now() - interval '11 minutes' where entity_id = $1", [doc]);
    await asSuperuser("alter table audit_events enable trigger user");
    expect(await seeFile(c.doctor.user, name)).toBe(false);
    // Another clinic's doctor cannot open it.
    const b = await clinic("Doc-Open-B");
    await expect(openDocument(b.doctor.user, c.org, doc)).rejects.toThrow("PERMISSION_DENIED");
    await expect(openDocument(b.doctor.user, b.org, doc)).rejects.toThrow("NOT_FOUND");
  });

  it("a document added by mistake is removed with a reason: hidden but kept", async () => {
    const c = await clinic("Doc-Remove");
    const doc = randomUUID();
    await upload(c.reception.user, path(c.org, c.patient, doc));
    await addDocument(c.reception.user, c.org, c.patient, doc);
    const remove = (user: string, reason: string | null) =>
      asUser(user, "select public.remove_patient_document($1, $2, $3, $4)", [c.org, doc, reason, key()]);
    await expect(remove(c.reception.user, "duplicate")).rejects.toThrow("PERMISSION_DENIED");
    await expect(remove(c.nurse.user, null)).rejects.toThrow("INVALID_REQUEST");
    await remove(c.nurse.user, "wrong_patient");
    expect(await listDocuments(c.doctor.user, c.org, c.patient)).toEqual([]);
    await expect(openDocument(c.doctor.user, c.org, doc)).rejects.toThrow("NOT_FOUND");
    await expect(remove(c.nurse.user, "duplicate")).rejects.toThrow("NOT_FOUND");
    const { rows } = await asSuperuser<{ remove_reason: string }>("select remove_reason from patient_documents where id = $1", [doc]);
    expect(rows).toEqual([{ remove_reason: "wrong_patient" }]);
  });

  it("the documents table is not readable from the browser", async () => {
    const c = await clinic("Doc-Table");
    await expect(asUser(c.doctor.user, "select * from public.patient_documents")).rejects.toThrow("permission denied");
  });
});

describe("duplicates and merge (02.10)", () => {
  async function pair(label: string) {
    const c = await clinic(label);
    const keep = await register(c.reception.user, c.org, c.facility,
      { family: "Mbarga", given: "Synthia", dob: "1990-03-01", city: "Douala", ids: [{ type: "national_id", value: "CM-777" }] });
    const dup = await register(c.reception.user, c.org, c.facility,
      { family: "MBARGÁ", given: "synthia", dob: "1990-07-15", phone: "+237699112233", ids: [{ type: "passport", value: "PX-55" }] });
    return { ...c, keep: keep.patient_id, dup: dup.patient_id, keepNumber: keep.patient_number, dupNumber: dup.patient_number };
  }
  const merge = (user: string, org: string, keep: string, keepV: number, dup: string, dupV: number, reason = "Même personne, enregistrée deux fois",
    idem = key()) =>
    asUser<{ r: { moved: { visits: string[]; documents: string[]; identifiers: string[]; fields_filled: string[] } } }>(user,
      "select public.merge_patients($1, $2, $3, $4, $5, $6, $7) as r", [org, keep, keepV, dup, dupV, reason, idem]).then((x) => x.rows[0]!.r);
  const duplicates = (user: string, org: string) =>
    asUser<{ patient_a: string; patient_b: string; reason: string }>(user, "select * from public.list_possible_duplicates($1)", [org])
      .then((x) => x.rows);

  it("lists records with the same name and birth year, or the same phone; only for those allowed to merge", async () => {
    const c = await pair("Dup-List");
    const samePhone = await register(c.reception.user, c.org, c.facility, { family: "Nkolo", phone: "+237699112233" });
    await register(c.reception.user, c.org, c.facility, { family: "Mbarga", dob: "1970-01-01" });
    const found = await duplicates(c.doctor.user, c.org);
    expect(found).toHaveLength(2);
    expect(found.map((f) => f.reason).sort()).toEqual(["name", "phone"]);
    expect(found.some((f) => [f.patient_a, f.patient_b].includes(samePhone.patient_id))).toBe(true);
    await expect(duplicates(c.reception.user, c.org)).rejects.toThrow("PERMISSION_DENIED");
    await expect(duplicates(c.nurse.user, c.org)).rejects.toThrow("PERMISSION_DENIED");
    const b = await clinic("Dup-List-B");
    expect(await duplicates(b.owner, b.org)).toEqual([]);
  });

  it("a pair marked as two different people is no longer suggested", async () => {
    const c = await pair("Dup-Dismiss");
    await asUser(c.doctor.user, "select public.dismiss_possible_duplicate($1, $2, $3)", [c.org, c.dup, c.keep]);
    await asUser(c.doctor.user, "select public.dismiss_possible_duplicate($1, $2, $3)", [c.org, c.keep, c.dup]);
    expect(await duplicates(c.doctor.user, c.org)).toEqual([]);
    const { rows } = await asSuperuser("select 1 from audit_events where organization_id = $1 and action = 'patient.duplicate_dismiss'", [c.org]);
    expect(rows).toHaveLength(1);
    await expect(asUser(c.reception.user, "select public.dismiss_possible_duplicate($1, $2, $3)", [c.org, c.dup, c.keep]))
      .rejects.toThrow("PERMISSION_DENIED");
  });

  it("merging moves visits, identity and attached documents, fills missing details, and marks the other record merged", async () => {
    const c = await pair("Merge-Do");
    // A closed visit and a document on the duplicate.
    const visit = (await asUser<{ r: { id: string; row_version: number } }>(c.reception.user,
      "select public.check_in_patient($1, $2, $3, 'consultation', 'normal', 'triage', null, null, $4) as r",
      [c.org, c.facility, c.dup, key()])).rows[0]!.r;
    await asUser(c.reception.user, "select public.move_visit($1, $2, $3, 'cancel', 'checked_in_by_mistake', $4)",
      [c.org, visit.id, visit.row_version, key()]);
    const doc = randomUUID();
    await upload(c.reception.user, path(c.org, c.dup, doc));
    await addDocument(c.reception.user, c.org, c.dup, doc);
    await asUser(c.reception.user, "select public.set_patient_emergency_contacts($1, $2, $3, $4, $5)",
      [c.org, c.dup, await version(c.dup), JSON.stringify([{ full_name: "Paul Testa", relationship: "sibling", phone: "+237677000002" }]), key()]);

    const result = await merge(c.doctor.user, c.org, c.keep, await version(c.keep), c.dup, await version(c.dup));
    expect(result.moved.visits).toEqual([visit.id]);
    expect(result.moved.documents).toEqual([doc]);
    expect(result.moved.identifiers).toHaveLength(1);
    expect(result.moved.fields_filled).toEqual(expect.arrayContaining(["phone_primary", "identifiers", "emergency_contacts"]));

    const kept = await record(c.doctor.user, c.org, c.keep);
    expect(kept).toMatchObject({ phone_primary: "+237699112233", city: "Douala", date_of_birth: "1990-03-01" });
    expect((kept.identifiers as { type: string }[]).map((i) => i.type).sort()).toEqual(["national_id", "passport"]);
    expect(kept.emergency_contacts).toHaveLength(1);
    expect((await listDocuments(c.doctor.user, c.org, c.keep)).map((d) => d.id)).toEqual([doc]);
    const merged = await record(c.doctor.user, c.org, c.dup);
    expect(merged).toMatchObject({ status: "merged", merged_into_number: c.keepNumber });

    // The kept record's previous state and the merge itself are kept; the audit names numbers, not people or the reason.
    const rev = await asSuperuser<{ section: string }>("select section from patient_revisions where patient_id = $1", [c.keep]);
    expect(rev.rows).toEqual([{ section: "merge" }]);
    const m = await asSuperuser<{ reason: string; merged_record: { family_name: string } }>(
      "select reason, merged_record from patient_merges where merged_patient_id = $1", [c.dup]);
    expect(m.rows[0]).toMatchObject({ reason: "Même personne, enregistrée deux fois", merged_record: { family_name: "MBARGÁ" } });
    const audit = await asSuperuser<{ summary: unknown }>(
      "select summary from audit_events where entity_id = $1 and action = 'patient.merged_into'", [c.dup]);
    expect(audit.rows).toEqual([{ summary: expect.objectContaining({ kept_number: c.keepNumber, patient_number: c.dupNumber }) }]);
    expect(JSON.stringify(audit.rows)).not.toMatch(/Mbarga|Même/i);
    // A merged record cannot be changed, merged again, or given documents; the pair is no longer suggested.
    await expect(merge(c.doctor.user, c.org, c.keep, await version(c.keep), c.dup, await version(c.dup))).rejects.toThrow("PATIENT_MERGED");
    await expect(upload(c.reception.user, path(c.org, c.dup, randomUUID()))).rejects.toThrow();
    expect(await duplicates(c.doctor.user, c.org)).toEqual([]);
    await expect(asUser(c.owner, "delete from patient_merges")).rejects.toThrow();
    await expect(asSuperuser("update patient_merges set reason = 'x'")).rejects.toThrow("APPEND_ONLY");
    const chain = await asSuperuser<{ ok: boolean }>("select private.verify_audit_chain($1) as ok", [c.org]);
    expect(chain.rows[0]!.ok).toBe(true);
  });

  it("refuses without permission, with a stale version, the same record twice, no reason, or a visit under way", async () => {
    const c = await pair("Merge-Refuse");
    const kv = await version(c.keep);
    const dv = await version(c.dup);
    await expect(merge(c.reception.user, c.org, c.keep, kv, c.dup, dv)).rejects.toThrow("PERMISSION_DENIED");
    await expect(merge(c.nurse.user, c.org, c.keep, kv, c.dup, dv)).rejects.toThrow("PERMISSION_DENIED");
    await expect(merge(c.doctor.user, c.org, c.keep, kv, c.keep, kv)).rejects.toThrow("SAME_PATIENT");
    await expect(merge(c.doctor.user, c.org, c.keep, kv, c.dup, dv, "  ")).rejects.toThrow("REASON_REQUIRED");
    await expect(merge(c.doctor.user, c.org, c.keep, kv + 1, c.dup, dv)).rejects.toThrow("CONFLICT");
    await asUser(c.reception.user, "select public.check_in_patient($1, $2, $3, 'consultation', 'normal', 'triage', null, null, $4)",
      [c.org, c.facility, c.dup, key()]);
    await expect(merge(c.doctor.user, c.org, c.keep, kv, c.dup, dv)).rejects.toThrow("PATIENT_IN_VISIT");
    const b = await clinic("Merge-Refuse-B");
    await expect(merge(b.owner, b.org, c.keep, kv, c.dup, dv)).rejects.toThrow("NOT_FOUND");
    await expect(merge(b.owner, c.org, c.keep, kv, c.dup, dv)).rejects.toThrow("PERMISSION_DENIED");
  });

  it("a retry with the same key returns the first result", async () => {
    const c = await pair("Merge-Retry");
    const idem = key();
    const kv = await version(c.keep);
    const dv = await version(c.dup);
    const first = await merge(c.owner, c.org, c.keep, kv, c.dup, dv, "Doublon", idem);
    await expect(merge(c.owner, c.org, c.keep, kv, c.dup, dv, "Doublon", idem)).resolves.toEqual(first);
  });
});
