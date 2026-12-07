import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Group 7: consultation notes, signing and amendments (05.04-05.06, 05.14). Synthetic people and text only.
interface Version { version: number; content: Record<string, unknown>; amendment_reason: string | null; signed_by_name: string }
interface Note { id: string; kind: string; status: string; is_mine: boolean; late_entry: boolean; current_version: number; row_version: number;
  draft: Record<string, unknown> | null; amend_reason: string | null; versions: Version[]; author_name: string }

const register = (user: string, org: string, facility: string, family: string) =>
  asUser<{ r: { patient_id: string } }>(user,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $4) as r",
    [org, facility, family, key()]).then((r) => r.rows[0]!.r.patient_id);
const checkIn = (user: string, org: string, facility: string, patient: string) =>
  asUser<{ r: { id: string; row_version: number } }>(user,
    "select public.check_in_patient($1, $2, $3, 'consultation', 'normal', 'doctor', null, null, $4) as r",
    [org, facility, patient, key()]).then((r) => r.rows[0]!.r);
const start = (user: string, org: string, visit: string, kind = "consultation") =>
  asUser<{ r: Note }>(user, "select public.start_note($1, $2, $3, $4) as r", [org, visit, kind, key()]).then((r) => r.rows[0]!.r);
const save = (user: string, org: string, n: Note, content: Record<string, unknown>) =>
  asUser<{ r: Note }>(user, "select public.save_note_draft($1, $2, $3, $4, $5) as r", [org, n.id, n.row_version, JSON.stringify(content), key()])
    .then((r) => r.rows[0]!.r);
const sign = (user: string, org: string, n: Note, content: Record<string, unknown>, idem = key()) =>
  asUser<{ r: Note }>(user, "select public.sign_note($1, $2, $3, $4, $5) as r", [org, n.id, n.row_version, JSON.stringify(content), idem])
    .then((r) => r.rows[0]!.r);
const amend = (user: string, org: string, n: Note, reason: string | null) =>
  asUser<{ r: Note }>(user, "select public.start_amendment($1, $2, $3, $4, $5) as r", [org, n.id, n.row_version, reason, key()])
    .then((r) => r.rows[0]!.r);
const cancelAmend = (user: string, org: string, n: Note) =>
  asUser<{ r: Note }>(user, "select public.cancel_amendment($1, $2, $3, $4) as r", [org, n.id, n.row_version, key()]).then((r) => r.rows[0]!.r);
const open = (user: string, org: string, visit: string) =>
  asUser<{ r: { notes: Note[]; can_write_consultation: boolean; can_write_nursing: boolean; patient: { family_name: string } } }>(user,
    "select public.open_visit_notes($1, $2) as r", [org, visit]).then((r) => r.rows[0]!.r);

const NOTE = { complaint: "Fièvre et toux depuis 3 jours", history: "Pas de voyage récent.", examination: "Gorge rouge.",
  assessment: "Infection virale probable.", plan: "Repos, paracétamol, revoir si pas mieux.",
  // Since group 8 a consultation is signed with at least one diagnosis; the content is stored in this full shape.
  diagnoses: [{ code: "J06.9", label: "Infection respiratoire haute", certainty: "provisional" }], prescriptions: [], advice: null,
  review_in_days: null, requests: [], referral: null, certificates: [] };

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nadia Nurse");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Dr Daniel");
  const doctor2 = await addStaff(c.owner, c.org, ["doctor"], "Dr Eve");
  const a = await register(reception.user, c.org, c.facility, "Alpha");
  const visit = await checkIn(reception.user, c.org, c.facility, a);
  return { ...c, reception, nurse, doctor, doctor2, a, visit };
}

describe("consultation notes (05.04-05.06)", () => {
  it("a doctor starts, saves and signs; drafts are private; signed versions never change", async () => {
    const c = await clinic("Notes-Sign");
    let n = await start(c.doctor.user, c.org, c.visit.id);
    expect(n).toMatchObject({ kind: "consultation", status: "draft", is_mine: true, late_entry: false, current_version: 0 });
    // Opening again gives the same note.
    expect((await start(c.doctor.user, c.org, c.visit.id)).id).toBe(n.id);
    n = await save(c.doctor.user, c.org, n, { complaint: "Fièvre" });
    expect(n.draft).toMatchObject({ complaint: "Fièvre", plan: null });
    await expect(save(c.doctor.user, c.org, { ...n, row_version: 1 }, { complaint: "x" })).rejects.toThrow("CONFLICT");
    await expect(save(c.doctor.user, c.org, n, { complaint: "x".repeat(501) })).rejects.toThrow("NOTE_TOO_LONG");
    await expect(save(c.doctor.user, c.org, n, { plan: "x".repeat(5001) })).rejects.toThrow("NOTE_TOO_LONG");
    await expect(save(c.doctor.user, c.org, n, { diagnosis: "x" })).rejects.toThrow("INVALID_REQUEST");

    // Another doctor and the nurse do not see the draft, and cannot touch it.
    expect((await open(c.doctor2.user, c.org, c.visit.id)).notes).toEqual([]);
    expect((await open(c.nurse.user, c.org, c.visit.id)).notes).toEqual([]);
    await expect(save(c.doctor2.user, c.org, n, { complaint: "Autre" })).rejects.toThrow("PERMISSION_DENIED");

    await expect(sign(c.doctor.user, c.org, n, { ...NOTE, complaint: " " })).rejects.toThrow("COMPLAINT_REQUIRED");
    const idem = key();
    const signed = await sign(c.doctor.user, c.org, n, NOTE, idem);
    expect(signed).toMatchObject({ status: "signed", current_version: 1, draft: null });
    expect(signed.versions).toEqual([expect.objectContaining({ version: 1, content: NOTE, amendment_reason: null, signed_by_name: "Dr Daniel" })]);
    expect((await sign(c.doctor.user, c.org, n, NOTE, idem)).row_version).toBe(signed.row_version);
    await expect(sign(c.doctor.user, c.org, signed, NOTE)).rejects.toThrow("INVALID_TRANSITION");
    await expect(save(c.doctor.user, c.org, signed, NOTE)).rejects.toThrow("INVALID_TRANSITION");

    // Now everyone with clinical access sees it.
    const seen = await open(c.nurse.user, c.org, c.visit.id);
    expect(seen.notes).toEqual([expect.objectContaining({ id: n.id, is_mine: false, draft: null, current_version: 1 })]);
    await expect(asSuperuser("update clinical_note_versions set content = '{}' where note_id = $1", [n.id])).rejects.toThrow("APPEND_ONLY");
    await expect(asSuperuser("delete from clinical_note_versions where note_id = $1", [n.id])).rejects.toThrow("APPEND_ONLY");
  });

  it("amendment: reason required, new version, earlier one kept; cancel goes back", async () => {
    const c = await clinic("Notes-Amend");
    let n = await sign(c.doctor.user, c.org, await start(c.doctor.user, c.org, c.visit.id), NOTE);
    await expect(amend(c.doctor2.user, c.org, n, "Erreur")).rejects.toThrow("PERMISSION_DENIED");
    await expect(amend(c.doctor.user, c.org, n, " ")).rejects.toThrow("REASON_REQUIRED");
    n = await amend(c.doctor.user, c.org, n, "Mauvaise dose notée");
    expect(n).toMatchObject({ status: "amending", amend_reason: "Mauvaise dose notée", draft: NOTE });
    // Others still see version 1 only.
    expect((await open(c.doctor2.user, c.org, c.visit.id)).notes[0]).toMatchObject({ current_version: 1, draft: null, amend_reason: null });
    n = await cancelAmend(c.doctor.user, c.org, n);
    expect(n).toMatchObject({ status: "signed", current_version: 1 });

    n = await amend(c.doctor.user, c.org, n, "Mauvaise dose notée");
    await expect(sign(c.doctor.user, c.org, n, NOTE)).rejects.toThrow("NOTHING_TO_CHANGE");
    const v2 = await sign(c.doctor.user, c.org, n, { ...NOTE, plan: "Repos, paracétamol 500 mg 3 fois par jour." });
    expect(v2.current_version).toBe(2);
    expect(v2.versions.map((v) => [v.version, v.amendment_reason])).toEqual([[2, "Mauvaise dose notée"], [1, null]]);
    expect(v2.versions[1]!.content.plan).toBe(NOTE.plan);
    const audit = await asSuperuser<{ action: string; summary: Record<string, unknown> }>(
      "select action, summary from audit_events where entity_id = $1 and action like 'patient.note\\_%' order by seq", [c.a]);
    expect(audit.rows.map((r) => r.action)).toEqual(["patient.note_start", "patient.note_sign", "patient.note_amend", "patient.note_amend",
      "patient.note_sign"]);
    expect(audit.rows.at(-1)!.summary).toMatchObject({ version: 2, section: "consultation" });
    for (const text of ["Fièvre", "paracétamol", "Mauvaise dose"]) expect(JSON.stringify(audit.rows)).not.toContain(text);
  });

  it("nurses write nursing notes, not consultations; late entries and cancelled visits", async () => {
    const c = await clinic("Notes-Kinds");
    await expect(start(c.nurse.user, c.org, c.visit.id, "consultation")).rejects.toThrow("PERMISSION_DENIED");
    const nursing = await sign(c.nurse.user, c.org, await start(c.nurse.user, c.org, c.visit.id, "nursing"), { complaint: "Pansement" });
    expect(nursing).toMatchObject({ kind: "nursing", current_version: 1 });
    const page = await open(c.nurse.user, c.org, c.visit.id);
    expect(page).toMatchObject({ can_write_consultation: false, can_write_nursing: true, patient: { family_name: "Alpha" } });
    expect((await open(c.doctor.user, c.org, c.visit.id)).can_write_consultation).toBe(true);

    // Started after the visit ended: a late entry.
    const v = await asUser<{ r: { row_version: number } }>(c.doctor.user, "select public.move_visit($1, $2, $3, 'call', null, $4) as r",
      [c.org, c.visit.id, c.visit.row_version, key()]).then((r) => r.rows[0]!.r);
    await asUser(c.doctor.user,
      "select public.close_visit($1, $2, $3, 'home', null, null, null, $4) as r", [c.org, c.visit.id, v.row_version, key()]).then(() => undefined);
    expect((await start(c.doctor.user, c.org, c.visit.id)).late_entry).toBe(true);

    const b = await register(c.reception.user, c.org, c.facility, "Bravo");
    const other = await checkIn(c.reception.user, c.org, c.facility, b);
    await asUser(c.reception.user, "select public.move_visit($1, $2, $3, 'cancel', 'other', $4)", [c.org, other.id, other.row_version, key()]);
    await expect(start(c.doctor.user, c.org, other.id)).rejects.toThrow("VISIT_CANCELLED");
  });

  it("other roles, sites and clinics are refused; opening is audited; audit chain intact", async () => {
    const c = await clinic("Notes-Roles");
    await sign(c.doctor.user, c.org, await start(c.doctor.user, c.org, c.visit.id), NOTE);
    const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carl Cashier");
    const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Lab");
    for (const who of [c.owner, c.reception.user, cashier.user, lab.user]) {
      await expect(open(who, c.org, c.visit.id)).rejects.toThrow("PERMISSION_DENIED");
      await expect(start(who, c.org, c.visit.id, "nursing")).rejects.toThrow("PERMISSION_DENIED");
    }
    for (const table of ["clinical_notes", "clinical_note_versions"]) {
      await expect(asUser(c.doctor.user, `select * from ${table}`)).rejects.toThrow(/permission denied/);
    }
    await open(c.doctor2.user, c.org, c.visit.id);
    const access = await asUser<{ action: string; section: string }>(c.owner, "select action, section from public.list_patient_access($1, $2)", [c.org, c.a]);
    expect(access.rows[0]).toEqual({ action: "patient.notes_open", section: "notes" });

    await asSuperuser("update memberships set all_facilities = false where id = $1", [c.doctor2.membership]);
    await expect(open(c.doctor2.user, c.org, c.visit.id)).rejects.toThrow("PERMISSION_DENIED");
    await expect(start(c.doctor2.user, c.org, c.visit.id)).rejects.toThrow("PERMISSION_DENIED");
    const other = await clinic("Notes-Roles-B");
    await expect(open(other.doctor.user, c.org, c.visit.id)).rejects.toThrow("PERMISSION_DENIED");
    await expect(open(other.doctor.user, other.org, c.visit.id)).rejects.toThrow("NOT_FOUND");
    const chain = await asSuperuser<{ ok: boolean }>("select private.verify_audit_chain($1) as ok", [c.org]);
    expect(chain.rows[0]!.ok).toBe(true);
  });
});
