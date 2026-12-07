import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Group 9: exam requests, referrals, certificates, documents (05.10-05.13). Synthetic people and text only.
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

const doc = (user: string, org: string, note: string, document: string, index: number | null = null) =>
  asUser<{ r: Record<string, unknown> }>(user, "select public.get_note_document($1, $2, $3, $4) as r", [org, note, document, index])
    .then((r) => r.rows[0]!.r);

const TEXT = { complaint: "Fièvre depuis 4 jours", examination: "Rate palpable", assessment: "Paludisme probable" };
const DX = [{ code: "B54", label: "Paludisme", certainty: "provisional" }];
const RX = [{ medicine: "Paracétamol", dose: "1 comprimé", frequency: "3 fois par jour" }];
const LAB = { category: "lab", test: "Goutte épaisse", urgent: true, note: "Avant tout traitement" };
const XRAY = { category: "imaging", test: "Radiographie du thorax", urgent: false, note: null };
const REFERRAL = { to: "Hôpital Laquintinie", specialty: "Pédiatrie", reason: "Avis spécialisé", urgent: true };
const SICK = { kind: "sick_leave", start_on: "2026-12-07", days: 3, purpose: null, remarks: null };
const FIT = { kind: "fitness", start_on: null, days: null, purpose: "Pratique du football", remarks: "Apte sans restriction" };
const CAME = { kind: "attendance", start_on: null, days: null, purpose: null, remarks: null };
const FULL = { ...TEXT, diagnoses: DX, prescriptions: RX, requests: [LAB, XRAY], referral: REFERRAL, certificates: [SICK, FIT, CAME] };

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nadia Nurse");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Dr Daniel");
  const a = await register(reception.user, c.org, c.facility, "Alpha");
  const visit = await checkIn(reception.user, c.org, c.facility, a);
  return { ...c, reception, nurse, doctor, a, visit };
}

describe("exam requests, referrals and certificates (05.10-05.12)", () => {
  it("a doctor signs a consultation with exams, a referral and certificates", async () => {
    const c = await clinic("Docs-Sign");
    const n = await sign(c.doctor.user, c.org, await start(c.doctor.user, c.org, c.visit.id),
      { ...FULL, requests: [LAB, { category: "imaging", test: "Radiographie du thorax" }] });
    expect(n.versions[0]!.content).toMatchObject({ requests: [LAB, XRAY], referral: REFERRAL, certificates: [SICK, FIT, CAME] });
    expect(n.versions[0]!.content.certificates).toEqual([SICK, FIT, CAME]);
  });

  it("checks each part and the kind of note", async () => {
    const c = await clinic("Docs-Rules");
    const n = await start(c.doctor.user, c.org, c.visit.id);
    const bad = async (content: Record<string, unknown>, code: string) =>
      expect(save(c.doctor.user, c.org, n, { ...TEXT, ...content })).rejects.toThrow(code);
    await bad({ requests: [{ ...LAB, category: "blood" }] }, "INVALID_EXAM_REQUEST");
    await bad({ requests: [{ ...LAB, test: "x" }] }, "INVALID_EXAM_REQUEST");
    await bad({ requests: [{ ...LAB, urgent: "yes" }] }, "INVALID_EXAM_REQUEST");
    await bad({ requests: [{ ...LAB, note: "x".repeat(301) }] }, "INVALID_EXAM_REQUEST");
    await bad({ requests: Array.from({ length: 21 }, () => LAB) }, "TOO_MANY_ITEMS");
    await bad({ referral: { ...REFERRAL, to: " " } }, "INVALID_REFERRAL");
    await bad({ referral: { ...REFERRAL, reason: null } }, "INVALID_REFERRAL");
    await bad({ referral: [REFERRAL] }, "INVALID_REFERRAL");
    await bad({ certificates: [{ ...SICK, days: null }] }, "INVALID_CERTIFICATE");
    await bad({ certificates: [{ ...SICK, days: 400 }] }, "INVALID_CERTIFICATE");
    await bad({ certificates: [{ ...SICK, start_on: "2026-02-30" }] }, "INVALID_CERTIFICATE");
    await bad({ certificates: [{ ...SICK, purpose: "Sport" }] }, "INVALID_CERTIFICATE");
    await bad({ certificates: [{ ...FIT, purpose: null }] }, "INVALID_CERTIFICATE");
    await bad({ certificates: [{ ...CAME, days: 2 }] }, "INVALID_CERTIFICATE");
    await bad({ certificates: [{ ...CAME, kind: "death" }] }, "INVALID_CERTIFICATE");
    await bad({ certificates: [CAME, CAME, CAME, CAME] }, "TOO_MANY_ITEMS");

    const nursing = await start(c.nurse.user, c.org, c.visit.id, "nursing");
    for (const extra of [{ requests: [LAB] }, { referral: REFERRAL }, { certificates: [CAME] }]) {
      await expect(save(c.nurse.user, c.org, nursing, { complaint: "Pansement", ...extra })).rejects.toThrow("INVALID_REQUEST");
    }
  });

  it("each part needs its own permission", async () => {
    const c = await clinic("Docs-Perm");
    const officer = await addStaff(c.owner, c.org, ["nurse"], "Olivier Officer");
    for (const missing of ["lab.request", "referral.create", "certificate.issue"]) {
      const role = await asSuperuser<{ id: string }>(
        "insert into roles (organization_id, key, name_en, name_fr) values ($1, $2, 'Officer', 'Agent') returning id",
        [c.org, `officer_${missing.split(".")[0]}`]).then((r) => r.rows[0]!.id);
      await asSuperuser(`insert into role_permissions (role_id, permission_key) select $1, rp.permission_key from role_permissions rp
        join roles r on r.id = rp.role_id where r.organization_id is null and r.key = 'doctor' and rp.permission_key <> $2`, [role, missing]);
      await asSuperuser("delete from membership_roles where membership_id = $1", [officer.membership]);
      await asSuperuser("insert into membership_roles (organization_id, membership_id, role_id) values ($1, $2, $3)",
        [c.org, officer.membership, role]);
      const part = { "lab.request": { requests: [LAB] }, "referral.create": { referral: REFERRAL },
        "certificate.issue": { certificates: [SICK] } }[missing]!;
      const n = await start(officer.user, c.org, c.visit.id);
      await expect(save(officer.user, c.org, n, { ...TEXT, ...part })).rejects.toThrow("PERMISSION_DENIED");
      await expect(sign(officer.user, c.org, n, { ...TEXT, diagnoses: DX, ...part })).rejects.toThrow("PERMISSION_DENIED");
    }
  });
});

describe("printable documents (05.10-05.13)", () => {
  it("each document shows what it should, and nothing more", async () => {
    const c = await clinic("Docs-Print");
    await asUser(c.nurse.user, "select public.add_background_item($1, $2, 'allergy', 'Pénicilline', 'Urticaire', null, null, 'drug', 'severe', $3)",
      [c.org, c.a, key()]);
    await asUser(c.nurse.user, "select public.record_vital_signs($1, $2, $3, null, $4)",
      [c.org, c.visit.id, JSON.stringify({ temperature: 38.6, pulse: 96 }), key()]);
    const n = await sign(c.doctor.user, c.org, await start(c.doctor.user, c.org, c.visit.id), FULL);

    const summary = await doc(c.nurse.user, c.org, n.id, "summary");
    expect(summary).toMatchObject({ document: "summary", version: 1, doctor: { name: "Dr Daniel" }, patient: { family_name: "Alpha" },
      content: { complaint: TEXT.complaint, requests: [LAB, XRAY] }, allergies: [{ label: "Pénicilline" }],
      vitals: [{ temperature: 38.6, pulse: 96 }] });
    const lab = await doc(c.doctor.user, c.org, n.id, "lab");
    expect(lab).toMatchObject({ requests: [LAB], complaint: TEXT.complaint, diagnoses: [{ code: "B54" }], allergies: [{ label: "Pénicilline" }] });
    expect(lab).not.toHaveProperty("prescriptions");
    expect((await doc(c.doctor.user, c.org, n.id, "imaging")).requests).toEqual([XRAY]);
    const referral = await doc(c.doctor.user, c.org, n.id, "referral");
    expect(referral).toMatchObject({ referral: REFERRAL, examination: TEXT.examination, diagnoses: DX, prescriptions: [expect.objectContaining(RX[0])],
      vitals: [{ temperature: 38.6 }] });
    const cert = await doc(c.doctor.user, c.org, n.id, "certificate", 1);
    expect(cert).toMatchObject({ certificate: FIT, patient: { family_name: "Alpha" } });
    for (const hidden of ["diagnoses", "content", "complaint", "allergies", "vitals", "prescriptions"]) expect(cert).not.toHaveProperty(hidden);
    expect(JSON.stringify(cert)).not.toContain("Paludisme");

    await expect(doc(c.doctor.user, c.org, n.id, "certificate", 3)).rejects.toThrow("NO_DOCUMENT");
    await expect(doc(c.doctor.user, c.org, n.id, "certificate")).rejects.toThrow("NO_DOCUMENT");
    await expect(doc(c.doctor.user, c.org, n.id, "invoice")).rejects.toThrow("INVALID_REQUEST");
    const b = await checkIn(c.reception.user, c.org, c.facility, await register(c.reception.user, c.org, c.facility, "Bravo"));
    const plain = await sign(c.doctor.user, c.org, await start(c.doctor.user, c.org, b.id), { ...TEXT, diagnoses: DX });
    for (const d of ["lab", "imaging", "referral"]) await expect(doc(c.doctor.user, c.org, plain.id, d)).rejects.toThrow("NO_DOCUMENT");
    expect((await doc(c.doctor.user, c.org, plain.id, "summary")).document).toBe("summary");
    const nursing = await sign(c.nurse.user, c.org, await start(c.nurse.user, c.org, b.id, "nursing"), { complaint: "Pansement" });
    await expect(doc(c.nurse.user, c.org, nursing.id, "summary")).rejects.toThrow("NOT_FOUND");
  });

  it("is refused to other roles, sites and clinics, and audited without text", async () => {
    const c = await clinic("Docs-Access");
    const n = await sign(c.doctor.user, c.org, await start(c.doctor.user, c.org, c.visit.id), FULL);
    const draft = await start(c.doctor.user, c.org, (await checkIn(c.reception.user, c.org, c.facility,
      await register(c.reception.user, c.org, c.facility, "Charlie"))).id);
    await expect(doc(c.doctor.user, c.org, draft.id, "summary")).rejects.toThrow("NOT_FOUND");
    await doc(c.nurse.user, c.org, n.id, "certificate", 0);
    for (const who of [c.owner, c.reception.user]) await expect(doc(who, c.org, n.id, "summary")).rejects.toThrow("PERMISSION_DENIED");
    await asSuperuser("update memberships set all_facilities = false where id = $1", [c.nurse.membership]);
    await expect(doc(c.nurse.user, c.org, n.id, "summary")).rejects.toThrow("PERMISSION_DENIED");
    const other = await clinic("Docs-Access-B");
    await expect(doc(other.doctor.user, c.org, n.id, "summary")).rejects.toThrow("PERMISSION_DENIED");
    await expect(doc(other.doctor.user, other.org, n.id, "summary")).rejects.toThrow("NOT_FOUND");

    const audit = await asSuperuser<{ summary: Record<string, unknown> }>(
      "select summary from audit_events where entity_id = $1 and action = 'patient.document_print'", [c.a]);
    expect(audit.rows.map((r) => r.summary)).toEqual([expect.objectContaining({ document: "certificate", version: 1, section: "consultation" })]);
    for (const text of ["Laquintinie", "football", "Goutte"]) expect(JSON.stringify(audit.rows)).not.toContain(text);
    const chain = await asSuperuser<{ ok: boolean }>("select private.verify_audit_chain($1) as ok", [c.org]);
    expect(chain.rows[0]!.ok).toBe(true);
  });
});
