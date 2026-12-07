import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Group 8: diagnoses, treatment plans and prescriptions (05.07-05.09). Synthetic people and text only.
interface Note { id: string; kind: string; status: string; current_version: number; row_version: number;
  draft: Record<string, unknown> | null; versions: { version: number; content: Record<string, unknown> }[] }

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
const sign = (user: string, org: string, n: Note, content: Record<string, unknown>) =>
  asUser<{ r: Note }>(user, "select public.sign_note($1, $2, $3, $4, $5) as r", [org, n.id, n.row_version, JSON.stringify(content), key()])
    .then((r) => r.rows[0]!.r);
const amend = (user: string, org: string, n: Note, reason: string) =>
  asUser<{ r: Note }>(user, "select public.start_amendment($1, $2, $3, $4, $5) as r", [org, n.id, n.row_version, reason, key()])
    .then((r) => r.rows[0]!.r);
const prescription = (user: string, org: string, note: string, version: number | null = null) =>
  asUser<{ r: Record<string, unknown> & { prescriptions: unknown[]; doctor: Record<string, unknown> } }>(user,
    "select public.get_prescription($1, $2, $3) as r", [org, note, version]).then((r) => r.rows[0]!.r);

const AMOX = { medicine: "Amoxicilline", strength: "500 mg", form: "capsule", dose: "1 gélule", route: "oral", frequency: "3 fois par jour",
  duration_days: 7, quantity: "21", instructions: "Pendant les repas" };
const PARA = { medicine: "Paracétamol", dose: "1 comprimé", frequency: "si fièvre, au plus 3 fois par jour" };
const TEXT = { complaint: "Fièvre et mal de gorge", examination: "Amygdales rouges" };
const DX = [{ code: "j03.9", label: "Angine", certainty: "provisional" }, { code: null, label: "Fièvre isolée", certainty: "confirmed" }];

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nadia Nurse");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Dr Daniel");
  await asSuperuser("update memberships set professional_reg_no = 'ONMC-0001', job_title = 'Médecin généraliste' where id = $1",
    [doctor.membership]);
  const a = await register(reception.user, c.org, c.facility, "Alpha");
  const visit = await checkIn(reception.user, c.org, c.facility, a);
  return { ...c, reception, nurse, doctor, a, visit };
}

describe("diagnoses and prescriptions (05.07-05.09)", () => {
  it("a doctor signs a consultation with diagnoses, medicines, advice and review", async () => {
    const c = await clinic("Rx-Sign");
    let n = await start(c.doctor.user, c.org, c.visit.id);
    n = await save(c.doctor.user, c.org, n, { ...TEXT, diagnoses: DX, prescriptions: [AMOX] });
    expect(n.draft).toMatchObject({ diagnoses: [{ code: "J03.9" }, { code: null }], prescriptions: [AMOX], advice: null, review_in_days: null });

    await expect(sign(c.doctor.user, c.org, n, TEXT)).rejects.toThrow("DIAGNOSIS_REQUIRED");
    const signed = await sign(c.doctor.user, c.org, n, { ...TEXT, diagnoses: DX, prescriptions: [AMOX, PARA],
      advice: "Boire beaucoup d'eau.", review_in_days: 7 });
    expect(signed.versions[0]!.content).toEqual({
      complaint: TEXT.complaint, history: null, examination: TEXT.examination, assessment: null, plan: null,
      diagnoses: [{ code: "J03.9", label: "Angine", certainty: "provisional" }, DX[1]],
      prescriptions: [AMOX, { ...PARA, strength: null, form: null, route: null, duration_days: null, quantity: null, instructions: null }],
      advice: "Boire beaucoup d'eau.", review_in_days: 7, requests: [], referral: null, certificates: [],
    });

    // Amending keeps the earlier medicines in version 1.
    let m = await amend(c.doctor.user, c.org, signed, "Durée corrigée");
    m = await sign(c.doctor.user, c.org, m, { ...m.draft, prescriptions: [{ ...AMOX, duration_days: 5 }] });
    expect(m.versions.map((v) => (v.content.prescriptions as { medicine: string }[]).length)).toEqual([1, 2]);
  });

  it("checks diagnoses, medicines, limits and the kind of note", async () => {
    const c = await clinic("Rx-Rules");
    const n = await start(c.doctor.user, c.org, c.visit.id);
    const bad = async (content: Record<string, unknown>, code: string) =>
      expect(save(c.doctor.user, c.org, n, { ...TEXT, ...content })).rejects.toThrow(code);
    await bad({ diagnoses: [{ code: "123", label: "Angine", certainty: "confirmed" }] }, "INVALID_DIAGNOSIS");
    await bad({ diagnoses: [{ code: null, label: "A", certainty: "confirmed" }] }, "INVALID_DIAGNOSIS");
    await bad({ diagnoses: [{ code: null, label: "Angine", certainty: "maybe" }] }, "INVALID_DIAGNOSIS");
    await bad({ diagnoses: [{ label: "Angine", certainty: "confirmed", note: "x" }] }, "INVALID_DIAGNOSIS");
    await bad({ diagnoses: Array.from({ length: 11 }, () => DX[1]) }, "TOO_MANY_ITEMS");
    await bad({ prescriptions: [{ medicine: "Amoxicilline", dose: "1" }] }, "PRESCRIPTION_INCOMPLETE");
    await bad({ prescriptions: [{ ...AMOX, route: "mouth" }] }, "INVALID_PRESCRIPTION");
    await bad({ prescriptions: [{ ...AMOX, duration_days: 0 }] }, "INVALID_PRESCRIPTION");
    await bad({ prescriptions: [{ ...AMOX, duration_days: 2.5 }] }, "INVALID_PRESCRIPTION");
    await bad({ prescriptions: [{ ...AMOX, instructions: "x".repeat(301) }] }, "INVALID_PRESCRIPTION");
    await bad({ prescriptions: Array.from({ length: 21 }, () => PARA) }, "TOO_MANY_ITEMS");
    await bad({ advice: "x".repeat(1001) }, "NOTE_TOO_LONG");
    await bad({ review_in_days: 400 }, "INVALID_REQUEST");

    // A nursing note has only the five parts.
    const nursing = await start(c.nurse.user, c.org, c.visit.id, "nursing");
    await expect(save(c.nurse.user, c.org, nursing, { complaint: "Pansement", prescriptions: [PARA] })).rejects.toThrow("INVALID_REQUEST");
    await expect(save(c.nurse.user, c.org, nursing, { complaint: "Pansement", diagnoses: DX })).rejects.toThrow("INVALID_REQUEST");
    const saved = await save(c.nurse.user, c.org, nursing, { complaint: "Pansement", diagnoses: [], prescriptions: [] });
    expect(saved.draft).toEqual({ complaint: "Pansement", history: null, examination: null, assessment: null, plan: null });
    expect((await sign(c.nurse.user, c.org, saved, { complaint: "Pansement" })).current_version).toBe(1);
  });

  it("only people with prescription.create add medicines", async () => {
    const c = await clinic("Rx-Perm");
    // A clinic's own role that may write consultations but not prescribe.
    const role = await asSuperuser<{ id: string }>(
      "insert into roles (organization_id, key, name_en, name_fr) values ($1, 'clinical_officer', 'Clinical officer', 'Agent clinique') returning id",
      [c.org]).then((r) => r.rows[0]!.id);
    await asSuperuser(`insert into role_permissions (role_id, permission_key) select $1, rp.permission_key from role_permissions rp
      join roles r on r.id = rp.role_id where r.organization_id is null and r.key = 'doctor' and rp.permission_key <> 'prescription.create'`, [role]);
    const officer = await addStaff(c.owner, c.org, ["nurse"], "Olivier Officer");
    await asSuperuser("delete from membership_roles where membership_id = $1", [officer.membership]);
    await asSuperuser("insert into membership_roles (organization_id, membership_id, role_id) values ($1, $2, $3)", [c.org, officer.membership, role]);

    const n = await start(officer.user, c.org, c.visit.id);
    await expect(save(officer.user, c.org, n, { ...TEXT, prescriptions: [PARA] })).rejects.toThrow("PERMISSION_DENIED");
    await expect(sign(officer.user, c.org, n, { ...TEXT, diagnoses: DX, prescriptions: [PARA] })).rejects.toThrow("PERMISSION_DENIED");
    expect((await sign(officer.user, c.org, n, { ...TEXT, diagnoses: DX })).current_version).toBe(1);
    const page = await asUser<{ r: { can_prescribe: boolean } }>(officer.user, "select public.open_visit_notes($1, $2) as r", [c.org, c.visit.id]);
    expect(page.rows[0]!.r.can_prescribe).toBe(false);
  });

  it("the prescription is printed by a nurse or doctor of the site and audited without text", async () => {
    const c = await clinic("Rx-Print");
    await asUser(c.nurse.user, "select public.add_background_item($1, $2, 'allergy', 'Pénicilline', 'Urticaire', null, null, 'drug', 'severe', $3)",
      [c.org, c.a, key()]);
    const page = await asUser<{ r: { allergies: unknown[]; can_prescribe: boolean } }>(c.doctor.user,
      "select public.open_visit_notes($1, $2) as r", [c.org, c.visit.id]);
    expect(page.rows[0]!.r).toMatchObject({ allergies: [{ label: "Pénicilline", severity: "severe" }], can_prescribe: true });

    const signed = await sign(c.doctor.user, c.org, await start(c.doctor.user, c.org, c.visit.id),
      { ...TEXT, diagnoses: DX, prescriptions: [PARA], advice: "Repos.", review_in_days: 3 });
    const p = await prescription(c.nurse.user, c.org, signed.id);
    expect(p).toMatchObject({ version: 1, latest_version: 1, advice: "Repos.", review_in_days: 3,
      doctor: { name: "Dr Daniel", reg_no: "ONMC-0001", job_title: "Médecin généraliste" },
      patient: { family_name: "Alpha" }, prescriptions: [expect.objectContaining({ medicine: "Paracétamol" })] });
    expect(p).not.toHaveProperty("diagnoses");
    await expect(prescription(c.nurse.user, c.org, signed.id, 2)).rejects.toThrow("NOT_FOUND");

    // A consultation without medicines has no prescription; a draft has none either.
    const b = await checkIn(c.reception.user, c.org, c.facility, await register(c.reception.user, c.org, c.facility, "Bravo"));
    const noRx = await sign(c.doctor.user, c.org, await start(c.doctor.user, c.org, b.id), { ...TEXT, diagnoses: DX });
    await expect(prescription(c.doctor.user, c.org, noRx.id)).rejects.toThrow("NO_PRESCRIPTION");
    const draft = await start(c.doctor.user, c.org, (await checkIn(c.reception.user, c.org, c.facility,
      await register(c.reception.user, c.org, c.facility, "Charlie"))).id);
    await expect(prescription(c.doctor.user, c.org, draft.id)).rejects.toThrow("NOT_FOUND");

    for (const who of [c.owner, c.reception.user]) await expect(prescription(who, c.org, signed.id)).rejects.toThrow("PERMISSION_DENIED");
    await asSuperuser("update memberships set all_facilities = false where id = $1", [c.nurse.membership]);
    await expect(prescription(c.nurse.user, c.org, signed.id)).rejects.toThrow("PERMISSION_DENIED");
    const other = await clinic("Rx-Print-B");
    await expect(prescription(other.doctor.user, c.org, signed.id)).rejects.toThrow("PERMISSION_DENIED");
    await expect(prescription(other.doctor.user, other.org, signed.id)).rejects.toThrow("NOT_FOUND");

    const audit = await asSuperuser<{ summary: Record<string, unknown> }>(
      "select summary from audit_events where entity_id = $1 and action = 'patient.prescription_print'", [c.a]);
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]!.summary).toMatchObject({ version: 1, section: "consultation" });
    expect(JSON.stringify(audit.rows)).not.toContain("Paracétamol");
    const chain = await asSuperuser<{ ok: boolean }>("select private.verify_audit_chain($1) as ok", [c.org]);
    expect(chain.rows[0]!.ok).toBe(true);
  });
});
