import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";
import { call, COMPLAINT, DIAGNOSIS, runClinicDay } from "./fixtures/clinic-day";

/* TD-171: the whole record in one printout, for doctors only, audited. docs/feature-specs/td-171-patient-record-printout.md */
afterAll(async () => {
  await pool.end();
});

type Day = Awaited<ReturnType<typeof runClinicDay>>;
let d: Day;
let patient: string;
const exportSql = "select public.export_patient_record($1, $2, $3) as r";

beforeAll(async () => {
  d = await runClinicDay("Record-Export");
  patient = d.patient;
});

interface Exported {
  patient: { id: string; patient_number: string };
  clinical: { items: unknown[]; vitals: unknown[]; diagnoses: { label: string }[] };
  visits: { id: string; notes: { kind: string; draft?: unknown; versions: { content: { complaint: string } }[] }[] }[];
  lab: { id: string }[];
  documents: unknown[];
  sites: string[];
  reason: string;
  printed_by: string;
}

describe("printing a patient's whole record (TD-171)", () => {
  it("gives the doctor every visit with its signed notes, the clinical card and the validated results", async () => {
    const r = await call<Exported>(d.doctor.user, exportSql, [d.org, patient, "patient_request"]);
    expect(r.patient.id).toBe(patient);
    expect(r.reason).toBe("patient_request");
    expect(r.printed_by).toBe("Dr Daniel Médecin");
    expect(r.sites).toHaveLength(1);
    expect(r.visits.map((v) => v.id)).toContain(d.visitId);
    const notes = r.visits.flatMap((v) => v.notes);
    expect(notes.length).toBeGreaterThan(0);
    expect(notes[0]!.versions[0]!.content.complaint).toBe(COMPLAINT);
    expect(notes.every((n) => !("draft" in n))).toBe(true);
    expect(r.clinical.vitals.length).toBeGreaterThan(0);
    expect(r.clinical.diagnoses.map((x) => x.label)).toContain(DIAGNOSIS.label);
    expect(r.lab.map((o) => o.id)).toContain(d.order);
  });

  it("prints only signed text: a note being amended shows its signed version, never the new draft", async () => {
    await call(d.doctor.user, "select public.start_amendment($1, $2, $3, $4, $5) as r",
      [d.org, d.note, d.signedRowVersion, "Correction de la durée", key()]);
    const r = await call<Exported>(d.doctor.user, exportSql, [d.org, patient, "transfer_of_care"]);
    const note = r.visits.flatMap((v) => v.notes).find((n) => (n as unknown as { id: string }).id === d.note)!;
    expect(note).not.toHaveProperty("draft");
    expect(note).not.toHaveProperty("amend_reason");
    expect(note.versions[0]!.content.complaint).toBe(COMPLAINT);
  });

  it("writes one audit event with the reason and counts, and no medical content", async () => {
    const before = await asSuperuser<{ n: string }>("select count(*) as n from audit_events where organization_id = $1 and action = 'patient.record_export'", [d.org]);
    await call(d.doctor.user, exportSql, [d.org, patient, "legal_request"]);
    const events = await asSuperuser<{ summary: Record<string, unknown> }>(
      "select summary from audit_events where organization_id = $1 and action = 'patient.record_export' order by seq desc", [d.org]);
    expect(events.rows).toHaveLength(Number(before.rows[0]!.n) + 1);
    const summary = events.rows[0]!.summary;
    expect(summary).toMatchObject({ section: "legal_request", visits: expect.any(Number), notes: expect.any(Number), lab_orders: expect.any(Number) });
    expect(Object.keys(summary).sort()).toEqual(["documents", "lab_orders", "notes", "patient_number", "section", "visits"]);
    expect(JSON.stringify(summary)).not.toMatch(/Fièvre|Paludisme|B54/);
  });

  it("is refused to every other role, to another clinic's doctor, and for an unknown reason", async () => {
    for (const who of [d.owner, d.reception.user, d.cashier.user, d.nurse.user, d.lab.user, d.store.user]) {
      await expect(asUser(who, exportSql, [d.org, patient, "patient_request"])).rejects.toThrow(/PERMISSION_DENIED/);
    }
    const other = await createClinic("Record-Export-B");
    const otherDoctor = (await addStaff(other.owner, other.org, ["doctor"], "Dr Autre")).user;
    await expect(asUser(otherDoctor, exportSql, [d.org, patient, "patient_request"])).rejects.toThrow(/PERMISSION_DENIED/);
    await expect(asUser(otherDoctor, exportSql, [other.org, patient, "patient_request"])).rejects.toThrow(/NOT_FOUND/);
    await expect(asUser(null, exportSql, [d.org, patient, "patient_request"])).rejects.toThrow(/permission denied/);
    await expect(asUser(d.doctor.user, exportSql, [d.org, patient, "curiosity"])).rejects.toThrow(/INVALID_REQUEST/);
  });
});
