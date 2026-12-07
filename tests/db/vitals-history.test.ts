import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Group 6: vital signs (05.01), medical history (05.02), allergies and medicines (05.03). Synthetic people only.
interface Vitals { id: string; temperature: number | null; pulse: number | null; systolic: number | null; diastolic: number | null;
  weight: number | null; glucose: number | null; struck_at: string | null; struck_reason: string | null; can_strike: boolean;
  recorded_by_name: string; ticket_number: number }
interface Item { id: string; kind: string; label: string; detail: string | null; year: number | null; status: string | null;
  allergy_type: string | null; severity: string | null; row_version: number }
interface Clinical { no_known_allergies: { confirmed_by_name: string } | null; items: Item[]; vitals: Vitals[] }

const register = (user: string, org: string, facility: string, family: string) =>
  asUser<{ r: { patient_id: string } }>(user,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $4) as r",
    [org, facility, family, key()]).then((r) => r.rows[0]!.r.patient_id);
const checkIn = (user: string, org: string, facility: string, patient: string) =>
  asUser<{ r: { id: string; row_version: number } }>(user,
    "select public.check_in_patient($1, $2, $3, 'consultation', 'normal', 'triage', null, null, $4) as r",
    [org, facility, patient, key()]).then((r) => r.rows[0]!.r);
const record = (user: string, org: string, visit: string, measures: Record<string, unknown>, note: string | null = null, idem = key()) =>
  asUser<{ r: Clinical }>(user, "select public.record_vital_signs($1, $2, $3, $4, $5) as r",
    [org, visit, JSON.stringify(measures), note, idem]).then((r) => r.rows[0]!.r);
const strike = (user: string, org: string, id: string, reason: string | null) =>
  asUser<{ r: Clinical }>(user, "select public.strike_vital_signs($1, $2, $3, $4) as r", [org, id, reason, key()]).then((r) => r.rows[0]!.r);
const open = (user: string, org: string, patient: string) =>
  asUser<{ r: Clinical }>(user, "select public.get_patient_clinical($1, $2) as r", [org, patient]).then((r) => r.rows[0]!.r);
const add = (user: string, org: string, patient: string, kind: string, label: string,
  o: { detail?: string | null; year?: number | null; status?: string | null; type?: string | null; severity?: string | null } = {}) =>
  asUser<{ r: Clinical }>(user, "select public.add_background_item($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) as r",
    [org, patient, kind, label, o.detail ?? null, o.year ?? null, o.status ?? null, o.type ?? null, o.severity ?? null, key()])
    .then((r) => r.rows[0]!.r);
const update = (user: string, org: string, item: Item, patch: Partial<Item>) => {
  const n = { ...item, ...patch };
  return asUser<{ r: Clinical }>(user, "select public.update_background_item($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) as r",
    [org, item.id, item.row_version, n.label, n.detail, n.year, n.status, n.allergy_type, n.severity, key()]).then((r) => r.rows[0]!.r);
};
const remove = (user: string, org: string, item: Item, reason: string | null) =>
  asUser<{ r: Clinical }>(user, "select public.remove_background_item($1, $2, $3, $4, $5) as r", [org, item.id, item.row_version, reason, key()])
    .then((r) => r.rows[0]!.r);
const noAllergies = (user: string, org: string, patient: string) =>
  asUser<{ r: Clinical }>(user, "select public.confirm_no_known_allergies($1, $2, $3) as r", [org, patient, key()]).then((r) => r.rows[0]!.r);

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nadia Nurse");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Dr Daniel");
  const a = await register(reception.user, c.org, c.facility, "Alpha");
  const b = await register(reception.user, c.org, c.facility, "Bravo");
  return { ...c, reception, nurse, doctor, a, b };
}

describe("vital signs (05.01)", () => {
  it("are recorded for an active visit, with range checks", async () => {
    const c = await clinic("Vitals-Record");
    const v = await checkIn(c.reception.user, c.org, c.facility, c.a);
    await expect(record(c.nurse.user, c.org, v.id, {})).rejects.toThrow("NO_MEASURE");
    await expect(record(c.nurse.user, c.org, v.id, { temperature: 52 })).rejects.toThrow("VITAL_OUT_OF_RANGE");
    await expect(record(c.nurse.user, c.org, v.id, { temperature: 37.25 })).rejects.toThrow("VITAL_OUT_OF_RANGE");
    await expect(record(c.nurse.user, c.org, v.id, { pulse: 80.5 })).rejects.toThrow("VITAL_OUT_OF_RANGE");
    await expect(record(c.nurse.user, c.org, v.id, { systolic: 120 })).rejects.toThrow("VITAL_OUT_OF_RANGE");
    await expect(record(c.nurse.user, c.org, v.id, { systolic: 80, diastolic: 90 })).rejects.toThrow("VITAL_OUT_OF_RANGE");
    await expect(record(c.nurse.user, c.org, v.id, { pulse: "80" })).rejects.toThrow("INVALID_REQUEST");
    await expect(record(c.nurse.user, c.org, v.id, { mood: 3 })).rejects.toThrow("INVALID_REQUEST");
    await expect(record(c.nurse.user, c.org, v.id, { pulse: 80 }, "x".repeat(301))).rejects.toThrow("NOTE_TOO_LONG");

    const idem = key();
    const card = await record(c.nurse.user, c.org, v.id,
      { temperature: 38.4, pulse: 104, systolic: 135, diastolic: 85, weight: 64.5, glucose: 5.6, spo2: 97, pain: 3 }, "Fièvre depuis hier", idem);
    expect(card.vitals).toHaveLength(1);
    expect(card.vitals[0]).toMatchObject({ temperature: 38.4, pulse: 104, systolic: 135, diastolic: 85, weight: 64.5, glucose: 5.6,
      recorded_by_name: "Nadia Nurse", can_strike: true, ticket_number: 1 });
    // A retry gives the same answer and records nothing more.
    await record(c.nurse.user, c.org, v.id, { temperature: 38.4, pulse: 104, systolic: 135, diastolic: 85, weight: 64.5, glucose: 5.6,
      spo2: 97, pain: 3 }, "Fièvre depuis hier", idem);
    const stored = await asSuperuser<{ temperature_tenths: number; weight_tenths: number }>(
      "select temperature_tenths, weight_tenths from vital_signs where visit_id = $1", [v.id]);
    expect(stored.rows).toEqual([{ temperature_tenths: 384, weight_tenths: 645 }]);
    // The doctor sees them; the card says the doctor cannot strike the nurse's measures.
    expect((await open(c.doctor.user, c.org, c.a)).vitals[0]!.can_strike).toBe(false);

    // Not after the visit is cancelled.
    await asUser(c.reception.user, "select public.move_visit($1, $2, $3, 'cancel', 'other', $4)", [c.org, v.id, v.row_version, key()]);
    await expect(record(c.nurse.user, c.org, v.id, { pulse: 80 })).rejects.toThrow("VISIT_NOT_ACTIVE");
  });

  it("are never changed; only the person who recorded them marks them entered in error, once", async () => {
    const c = await clinic("Vitals-Strike");
    const v = await checkIn(c.reception.user, c.org, c.facility, c.a);
    const card = await record(c.nurse.user, c.org, v.id, { temperature: 39.9 });
    const id = card.vitals[0]!.id;
    await expect(asSuperuser("update vital_signs set pulse = 70 where id = $1", [id])).rejects.toThrow("APPEND_ONLY");
    await expect(asSuperuser("delete from vital_signs where id = $1", [id])).rejects.toThrow("APPEND_ONLY");
    await expect(strike(c.doctor.user, c.org, id, "Mauvais patient")).rejects.toThrow("PERMISSION_DENIED");
    await expect(strike(c.nurse.user, c.org, id, " ")).rejects.toThrow("REASON_REQUIRED");
    const after = await strike(c.nurse.user, c.org, id, "Thermomètre mal placé");
    expect(after.vitals[0]).toMatchObject({ temperature: 39.9, struck_reason: "Thermomètre mal placé", can_strike: false });
    await expect(strike(c.nurse.user, c.org, id, "Encore")).rejects.toThrow("ALREADY_STRUCK");
    await expect(asSuperuser("update vital_signs set struck_reason = 'autre' where id = $1", [id])).rejects.toThrow("APPEND_ONLY");
  });
});

describe("allergies, medicines and history (05.02, 05.03)", () => {
  it("are added, changed and removed with checks", async () => {
    const c = await clinic("Background");
    expect(await open(c.nurse.user, c.org, c.a)).toMatchObject({ no_known_allergies: null, items: [], vitals: [] });
    await expect(add(c.nurse.user, c.org, c.a, "allergy", "P", { type: "drug" })).rejects.toThrow("INVALID_LABEL");
    await expect(add(c.nurse.user, c.org, c.a, "allergy", "Pénicilline")).rejects.toThrow("INVALID_REQUEST");
    await expect(add(c.nurse.user, c.org, c.a, "condition", "Asthme", { year: 1850 })).rejects.toThrow("INVALID_YEAR");
    await expect(add(c.nurse.user, c.org, c.a, "condition", "Asthme", { detail: "x".repeat(301) })).rejects.toThrow("DETAIL_TOO_LONG");
    await expect(add(c.nurse.user, c.org, c.a, "medication", "Metformine", { status: "ongoing" })).rejects.toThrow("INVALID_REQUEST");
    await expect(add(c.nurse.user, c.org, c.a, "surgery", "Appendicectomie", { type: "drug" })).rejects.toThrow("INVALID_REQUEST");

    await add(c.nurse.user, c.org, c.a, "allergy", "Pénicilline", { type: "drug", severity: "severe", detail: "Urticaire" });
    await add(c.doctor.user, c.org, c.a, "medication", "Metformine 500 mg", { detail: "2 fois par jour" });
    await add(c.nurse.user, c.org, c.a, "condition", "Diabète de type 2", { year: 2019 });
    await add(c.nurse.user, c.org, c.a, "surgery", "Appendicectomie", { year: 2004 });
    const card = await add(c.nurse.user, c.org, c.a, "family", "Hypertension (mère)");
    expect(card.items.map((i) => [i.kind, i.status])).toEqual([
      ["allergy", "active"], ["condition", "ongoing"], ["family", null], ["medication", "current"], ["surgery", null]]);

    const med = card.items.find((i) => i.kind === "medication")!;
    await expect(update(c.nurse.user, c.org, { ...med, row_version: 9 }, { status: "stopped" })).rejects.toThrow("CONFLICT");
    const changed = await update(c.nurse.user, c.org, med, { status: "stopped" });
    expect(changed.items.find((i) => i.id === med.id)).toMatchObject({ status: "stopped", row_version: 2 });

    const surgery = card.items.find((i) => i.kind === "surgery")!;
    await expect(remove(c.nurse.user, c.org, surgery, null)).rejects.toThrow("REASON_REQUIRED");
    const removed = await remove(c.nurse.user, c.org, surgery, "Mauvais patient");
    expect(removed.items.map((i) => i.kind)).not.toContain("surgery");
    expect((await asSuperuser("select removed_reason from patient_background_items where id = $1", [surgery.id])).rows[0])
      .toEqual({ removed_reason: "Mauvais patient" });
  });

  it("no known allergies only without an allergy; adding one clears it", async () => {
    const c = await clinic("NKA");
    const card = await noAllergies(c.nurse.user, c.org, c.a);
    expect(card.no_known_allergies).toMatchObject({ confirmed_by_name: "Nadia Nurse" });
    const withOne = await add(c.doctor.user, c.org, c.a, "allergy", "Arachide", { type: "food" });
    expect(withOne.no_known_allergies).toBeNull();
    expect(withOne.items[0]).toMatchObject({ severity: "unknown" });
    await expect(noAllergies(c.nurse.user, c.org, c.a)).rejects.toThrow("HAS_ALLERGIES");
    await remove(c.doctor.user, c.org, withOne.items[0]!, "Erreur de saisie");
    expect((await noAllergies(c.nurse.user, c.org, c.a)).no_known_allergies).not.toBeNull();
  });

  it("a merge moves everything to the kept record and clears no known allergies if needed", async () => {
    const c = await clinic("Clin-Merge");
    const v = await checkIn(c.reception.user, c.org, c.facility, c.b);
    await record(c.nurse.user, c.org, v.id, { pulse: 72 });
    await add(c.nurse.user, c.org, c.b, "allergy", "Sulfamides", { type: "drug" });
    await noAllergies(c.nurse.user, c.org, c.a);
    await asUser(c.reception.user, "select public.move_visit($1, $2, $3, 'cancel', 'other', $4)", [c.org, v.id, v.row_version, key()]);
    const ver = (id: string) => asSuperuser<{ row_version: number }>("select row_version from patients where id = $1", [id]).then((r) => r.rows[0]!.row_version);
    await asUser(c.owner, "select public.merge_patients($1, $2, $3, $4, $5, 'Doublon créé à l''accueil', $6)",
      [c.org, c.a, await ver(c.a), c.b, await ver(c.b), key()]);
    const kept = await open(c.doctor.user, c.org, c.a);
    expect(kept.items.map((i) => i.label)).toEqual(["Sulfamides"]);
    expect(kept.vitals).toHaveLength(1);
    expect(kept.no_known_allergies).toBeNull();
    await expect(add(c.nurse.user, c.org, c.b, "condition", "Asthme")).rejects.toThrow("PATIENT_MERGED");
  });
});

describe("privacy (05.01-05.03)", () => {
  it("opening and changes are audited without values; other roles, sites and clinics are refused", async () => {
    const c = await clinic("Clin-Privacy");
    const v = await checkIn(c.reception.user, c.org, c.facility, c.a);
    await record(c.nurse.user, c.org, v.id, { temperature: 38.2 }, "Toux sèche");
    await add(c.nurse.user, c.org, c.a, "allergy", "Pénicilline", { type: "drug", detail: "Œdème" });
    await open(c.doctor.user, c.org, c.a);
    const audit = await asSuperuser<{ action: string; summary: Record<string, unknown> }>(
      "select action, summary from audit_events where entity_id = $1 and action like 'patient.%' order by seq", [c.a]);
    expect(audit.rows.map((r) => r.action)).toEqual(expect.arrayContaining(
      ["patient.vitals_record", "patient.background_add", "patient.clinical_open"]));
    const text = JSON.stringify(audit.rows);
    for (const secret of ["38", "Toux", "Pénicilline", "Œdème"]) expect(text).not.toContain(secret);
    const access = await asUser<{ action: string; section: string }>(c.owner, "select action, section from public.list_patient_access($1, $2)", [c.org, c.a]);
    expect(access.rows[0]).toEqual({ action: "patient.clinical_open", section: "clinical" });

    const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carl Cashier");
    const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Lab");
    const admin = await addStaff(c.owner, c.org, ["clinic_admin"], "Ada Admin");
    for (const who of [c.owner, c.reception.user, cashier.user, lab.user, admin.user]) {
      await expect(open(who, c.org, c.a)).rejects.toThrow("PERMISSION_DENIED");
      await expect(record(who, c.org, v.id, { pulse: 80 })).rejects.toThrow("PERMISSION_DENIED");
      await expect(add(who, c.org, c.a, "condition", "Asthme")).rejects.toThrow("PERMISSION_DENIED");
    }
    for (const table of ["vital_signs", "patient_background_items", "patient_allergy_status"]) {
      await expect(asUser(c.nurse.user, `select * from ${table}`)).rejects.toThrow(/permission denied/);
    }

    // A nurse limited to other sites cannot record there and does not see those measures.
    await asSuperuser("update memberships set all_facilities = false where id = $1", [c.nurse.membership]);
    await expect(record(c.nurse.user, c.org, v.id, { pulse: 80 })).rejects.toThrow("PERMISSION_DENIED");
    expect((await open(c.nurse.user, c.org, c.a)).vitals).toEqual([]);
    expect((await open(c.nurse.user, c.org, c.a)).items).toHaveLength(1);

    const other = await clinic("Clin-Privacy-B");
    await expect(open(other.nurse.user, c.org, c.a)).rejects.toThrow("PERMISSION_DENIED");
    await expect(open(other.nurse.user, other.org, c.a)).rejects.toThrow("NOT_FOUND");
    await expect(record(other.nurse.user, other.org, v.id, { pulse: 80 })).rejects.toThrow("NOT_FOUND");
    const chain = await asSuperuser<{ ok: boolean }>("select private.verify_audit_chain($1) as ok", [c.org]);
    expect(chain.rows[0]!.ok).toBe(true);
  });
});
