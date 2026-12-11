import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// UX restructure PR 7: a patient's prescriptions for the patient file. Synthetic people and text only.
interface Note { id: string; row_version: number; draft: Record<string, unknown> | null }
interface Row { note_id: string; visit_id: string; version: number; amended: boolean; doctor_name: string; facility_name: string;
  ticket_number: number; medicines: { medicine: string }[]; review_in_days: number | null }

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const register = (user: string, org: string, facility: string, family: string) =>
  call<{ patient_id: string }>(user,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $4) as r",
    [org, facility, family, key()]).then((r) => r.patient_id);
const checkIn = (user: string, org: string, facility: string, patient: string) =>
  call<{ id: string }>(user, "select public.check_in_patient($1, $2, $3, 'consultation', 'normal', 'doctor', null, null, $4) as r",
    [org, facility, patient, key()]).then((v) => v.id);
const start = (user: string, org: string, visit: string, kind = "consultation") =>
  call<Note>(user, "select public.start_note($1, $2, $3, $4) as r", [org, visit, kind, key()]);
const save = (user: string, org: string, n: Note, content: Record<string, unknown>) =>
  call<Note>(user, "select public.save_note_draft($1, $2, $3, $4, $5) as r", [org, n.id, n.row_version, JSON.stringify(content), key()]);
const sign = (user: string, org: string, n: Note, content: Record<string, unknown>) =>
  call<Note>(user, "select public.sign_note($1, $2, $3, $4, $5) as r", [org, n.id, n.row_version, JSON.stringify(content), key()]);
const amend = (user: string, org: string, n: Note, reason: string) =>
  call<Note>(user, "select public.start_amendment($1, $2, $3, $4, $5) as r", [org, n.id, n.row_version, reason, key()]);
const list = (user: string, org: string, patient: string) =>
  call<Row[]>(user, "select public.list_patient_prescriptions($1, $2) as r", [org, patient]);
const close = (user: string, org: string, visit: string) =>
  asSuperuser("update public.visits set status = 'clinically_closed', closed_at = now() where id = $1", [visit]).then(() => [user, org]);

const AMOX = { medicine: "Amoxicilline", dose: "1 gélule", frequency: "3 fois par jour", duration_days: 7 };
const PARA = { medicine: "Paracétamol", dose: "1 comprimé", frequency: "si fièvre" };
const NOTE = { complaint: "Fièvre", diagnoses: [{ code: null, label: "Fièvre isolée", certainty: "confirmed" }] };

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nadia Nurse");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Dr Daniel");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carine Caisse");
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  const patient = await register(reception.user, c.org, c.facility, "Alpha");
  return { ...c, reception, nurse, doctor, cashier, lab, patient };
}

describe("a patient's prescriptions (UX restructure PR 7)", () => {
  it("lists the latest signed version of each consultation with medicines, newest first, never drafts", async () => {
    const c = await clinic("Rx-List");
    // Visit 1: signed with one medicine, then amended to two.
    const v1 = await checkIn(c.reception.user, c.org, c.facility, c.patient);
    let n1 = await start(c.doctor.user, c.org, v1);
    n1 = await sign(c.doctor.user, c.org, n1, { ...NOTE, prescriptions: [AMOX] });
    n1 = await amend(c.doctor.user, c.org, n1, "Paracétamol ajouté");
    n1 = await sign(c.doctor.user, c.org, n1, { ...n1.draft, prescriptions: [AMOX, PARA] });
    await close(c.doctor.user, c.org, v1);
    // Visit 2: signed without medicines, and a nursing note: not listed.
    const v2 = await checkIn(c.reception.user, c.org, c.facility, c.patient);
    await sign(c.doctor.user, c.org, await start(c.doctor.user, c.org, v2), NOTE);
    await close(c.doctor.user, c.org, v2);
    // Visit 3: a draft with medicines, never listed.
    const v3 = await checkIn(c.reception.user, c.org, c.facility, c.patient);
    await save(c.doctor.user, c.org, await start(c.doctor.user, c.org, v3), { ...NOTE, prescriptions: [PARA] });

    const rows = await list(c.doctor.user, c.org, c.patient);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ visit_id: v1, version: 2, amended: true, doctor_name: "Dr Daniel", ticket_number: 1 });
    expect(rows[0]!.medicines.map((m) => m.medicine)).toEqual(["Amoxicilline", "Paracétamol"]);
    // Nurses read it too.
    expect(await list(c.nurse.user, c.org, c.patient)).toHaveLength(1);
  });

  it("is for nurses and doctors only, and each opening is in the record's access list with the count only", async () => {
    const c = await clinic("Rx-Who");
    for (const u of [c.reception.user, c.cashier.user, c.lab.user, c.owner]) {
      await expect(list(u, c.org, c.patient)).rejects.toThrow("PERMISSION_DENIED");
    }
    await list(c.doctor.user, c.org, c.patient);
    const logged = await asSuperuser<{ action: string; summary: Record<string, unknown> }>(
      "select action, summary from audit_events where organization_id = $1 and action = 'patient.prescriptions_open'", [c.org]);
    expect(logged.rows).toHaveLength(1);
    expect(logged.rows[0]!.summary).toMatchObject({ section: "prescriptions", prescriptions: 0 });
    expect(JSON.stringify(logged.rows[0]!.summary)).not.toContain("Amoxicilline");
  });

  it("keeps clinics and sites apart", async () => {
    const c = await clinic("Rx-Iso");
    const other = await clinic("Rx-Other");
    await expect(list(c.doctor.user, c.org, other.patient)).rejects.toThrow("NOT_FOUND");
    await expect(list(c.doctor.user, other.org, other.patient)).rejects.toThrow("PERMISSION_DENIED");
    await expect(asUser(null, "select public.list_patient_prescriptions($1, $2)", [c.org, c.patient])).rejects.toThrow();
  });
});
