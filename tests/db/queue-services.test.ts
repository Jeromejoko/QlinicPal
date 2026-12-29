import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, oldPharmacyVisit, pool, turnImagingOn } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Queue services and numbers (docs/feature-specs/queue-services.md): a number per service and per day (C-001, L-001…),
// Lab / Pharmacy / Imaging walk-ins, their lists, Done, and the clinic's settings. Synthetic people only.
interface Row { visit_id: string; row_version: number; service: string; service_label: string; has_tests: boolean; family_name: string }

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const patient = (user: string, org: string, facility: string, family: string) =>
  call<{ patient_id: string }>(user,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $4) as r",
    [org, facility, family, key()]).then((r) => r.patient_id);
const service = (user: string, org: string, facility: string, p: string, s: string) =>
  call<{ id: string; status: string; waiting_for: string; visit_type: string; service: string; service_label: string }>(user,
    "select public.check_in_service($1, $2, $3, $4, false, $5) as r", [org, facility, p, s, key()]);
const list = (user: string, org: string, facility: string) =>
  call<Row[]>(user, "select public.service_queue($1, $2) as r", [org, facility]);
const board = (user: string, org: string, facility: string) =>
  call<{ services: { service: string; prefix: string }[]; visits: { visit_id: string; service_label: string }[] }>(user,
    "select public.reception_board($1, $2) as r", [org, facility]);

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const pharmacist = await addStaff(c.owner, c.org, ["pharmacist"], "Paul Pharma");
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  const admin = await addStaff(c.owner, c.org, ["clinic_admin"], "Ada Admin");
  // A consultation walk-in: a card on Booked, then Check in (Unpaid).
  const consult = async (family: string) => {
    const p = await patient(reception.user, c.org, c.facility, family);
    const card = await call<{ walk_in_id: string }>(reception.user, "select public.add_walk_in_card($1, $2, $3, $4) as r",
      [c.org, c.facility, p, key()]);
    return call<{ id: string }>(reception.user,
      "select test_support.arrive_visit($1, $2, null, null, $3, false, 'none', null, null, null, null, null, null, $4) as r",
      [c.org, c.facility, card.walk_in_id, key()]);
  };
  return { ...c, reception, pharmacist, lab, admin, consult };
}

describe("numbers per service", () => {
  it("counts each service from 1 each day: C-001, C-002, L-001, P-001", async () => {
    const c = await clinic("Qs-Numbers");
    const a = await c.consult("Alpha");
    const b = await c.consult("Bravo");
    const l = await service(c.reception.user, c.org, c.facility, await patient(c.reception.user, c.org, c.facility, "Lima"), "lab");
    const papa = await patient(c.reception.user, c.org, c.facility, "Papa");
    // Medicine without a consultation is a counter sale: nobody checks in for the pharmacy any more.
    await expect(service(c.reception.user, c.org, c.facility, papa, "pharmacy")).rejects.toThrow("SERVICE_OFF");
    await expect(service(c.pharmacist.user, c.org, c.facility, papa, "pharmacy")).rejects.toThrow("PERMISSION_DENIED");
    const p = await oldPharmacyVisit(c.org, c.facility, papa, c.reception.user);
    expect(l).toMatchObject({ service: "lab", service_label: "L-001", visit_type: "lab_only", waiting_for: "lab", status: "checked_in" });
    expect(p.label).toBe("P-001");
    const rows = await asSuperuser<{ id: string; label: string }>(
      "select id, service_prefix || '-' || lpad(service_number::text, 3, '0') as label from visits where organization_id = $1",
      [c.org]);
    const labels = new Map(rows.rows.map((r) => [r.id, r.label]));
    expect([labels.get(a.id), labels.get(b.id)]).toEqual(["C-001", "C-002"]);
    // The board shows every visit of the day with its number (Lab / Pharmacy walk-ins in "After consultation");
    // the services that are on.
    const bd = await board(c.reception.user, c.org, c.facility);
    expect(bd.visits.map((v) => v.service_label)).toEqual(["C-001", "C-002", "L-001", "P-001"]);
    expect(bd.services.map((s) => `${s.prefix}:${s.service}`)).toEqual(["C:consultation", "L:lab"]);
    // The next day starts again at 1 (another day's counter).
    const next = await asSuperuser<{ n: number }>(
      "select private.next_number($1, $2, 'service_ticket', ((now() at time zone 'Africa/Douala')::date + 1)::text || ':lab') as n", [c.org, c.facility]);
    expect(Number(next.rows[0]!.n)).toBe(1);
  });
});

describe("Lab, Pharmacy and Imaging walk-ins", () => {
  it("go to their list; Done ends a pharmacy or imaging visit; the lab's worklist shows the L-number", async () => {
    const c = await clinic("Qs-Lists");
    const lima = await patient(c.reception.user, c.org, c.facility, "Lima");
    const papa = await patient(c.reception.user, c.org, c.facility, "Papa");
    const india = await patient(c.reception.user, c.org, c.facility, "India");
    const l = await service(c.reception.user, c.org, c.facility, lima, "lab");
    const p = await oldPharmacyVisit(c.org, c.facility, papa, c.reception.user);
    await expect(service(c.reception.user, c.org, c.facility, india, "imaging")).rejects.toThrow("SERVICE_OFF");
    await turnImagingOn(c.org);
    const i = await service(c.reception.user, c.org, c.facility, india, "imaging");
    expect(i.service_label).toBe("I-001");
    // The pharmacist cannot check in for imaging; the lab may for the lab.
    await expect(service(c.pharmacist.user, c.org, c.facility, await patient(c.reception.user, c.org, c.facility, "X"), "imaging"))
      .rejects.toThrow("PERMISSION_DENIED");
    await expect(service(c.reception.user, c.org, c.facility, lima, "imaging")).rejects.toThrow("ALREADY_CHECKED_IN");
    await expect(service(c.reception.user, c.org, c.facility, papa, "consultation")).rejects.toThrow("INVALID_REQUEST");

    const rows = await list(c.reception.user, c.org, c.facility);
    expect(rows.map((r) => `${r.service_label} ${r.family_name}`)).toEqual(["L-001 Lima", "P-001 Papa", "I-001 India"]);
    expect(rows[0]!.has_tests).toBe(false);
    const work = await call<{ waiting: { visit_id: string; service_label: string }[] }>(c.lab.user,
      "select public.list_lab_worklist($1, $2) as r", [c.org, c.facility]);
    expect(work.waiting).toMatchObject([{ visit_id: l.id, service_label: "L-001" }]);

    const done = (user: string, r: Row) => call<{ status: string; left_queue_at: string }>(user,
      "select public.finish_service_visit($1, $2, $3, $4) as r", [c.org, r.visit_id, r.row_version, key()]);
    await expect(done(c.lab.user, rows[1]!)).rejects.toThrow("PERMISSION_DENIED");
    expect(await done(c.pharmacist.user, rows[1]!)).toMatchObject({ status: "clinically_closed" });
    await expect(done(c.pharmacist.user, rows[1]!)).rejects.toThrow("CONFLICT");
    expect(await done(c.reception.user, rows[2]!)).toMatchObject({ status: "clinically_closed" });
    expect((await list(c.reception.user, c.org, c.facility)).map((r) => r.service_label)).toEqual(["L-001"]);
    const audit = await asSuperuser<{ n: number }>(
      "select count(*)::int as n from audit_events where organization_id = $1 and action = 'visit.service_done'", [c.org]);
    expect(audit.rows[0]!.n).toBe(2);
    // No bill when the clinic does not bill; Done takes them off the board; the lab walk-in stays until finished.
    const bills = await asSuperuser("select 1 from invoices where visit_id = any($1)", [[p.id, i.id]]);
    expect(bills.rowCount).toBe(0);
    expect((await board(c.reception.user, c.org, c.facility)).visits.map((v) => v.service_label)).toEqual(["L-001"]);
    // Lab walk-ins are finished from the board too (queue fixes), by the desk or the lab.
    expect(await done(c.lab.user, rows[0]!)).toMatchObject({ status: "clinically_closed" });
    // Another clinic sees nothing.
    const other = await createClinic("Qs-Other");
    await expect(list(other.owner, c.org, c.facility)).rejects.toThrow("PERMISSION_DENIED");
  });
});

describe("Settings: the services list", () => {
  it("turns a service off and changes letters; checks letters; only clinic settings rights", async () => {
    const c = await clinic("Qs-Settings");
    const version = async () => (await asSuperuser<{ row_version: number }>("select row_version from organizations where id = $1",
      [c.org])).rows[0]!.row_version;
    const set = async (user: string, services: unknown) => call<{ queue_services: { service: string; prefix: string; enabled: boolean }[] }>(
      user, "select public.set_queue_services($1, $2, $3, $4) as r", [c.org, await version(), JSON.stringify(services), key()]);
    const all = (over: Record<string, { prefix?: string; enabled?: boolean }> = {}) =>
      ["consultation", "lab", "pharmacy", "imaging"].map((s, n) => ({ service: s, prefix: "CLPI"[n], enabled: true, ...over[s] }));

    await expect(set(c.reception.user, all())).rejects.toThrow("PERMISSION_DENIED");
    await expect(set(c.admin.user, all({ lab: { prefix: "C" } }))).rejects.toThrow("INVALID_SERVICES");
    await expect(set(c.admin.user, all({ lab: { prefix: "LABO" } }))).rejects.toThrow("INVALID_SERVICES");
    await expect(set(c.admin.user, all().slice(0, 3))).rejects.toThrow("INVALID_SERVICES");
    const saved = await set(c.admin.user, all({ imaging: { enabled: false }, lab: { prefix: "lb" }, consultation: { enabled: false } }));
    expect(saved.queue_services).toEqual([
      { service: "consultation", prefix: "C", enabled: true }, { service: "lab", prefix: "LB", enabled: true },
      { service: "pharmacy", prefix: "P", enabled: false }, { service: "imaging", prefix: "I", enabled: false }]);
    await expect(service(c.reception.user, c.org, c.facility, await patient(c.reception.user, c.org, c.facility, "India"), "imaging"))
      .rejects.toThrow("SERVICE_OFF");
    expect((await service(c.reception.user, c.org, c.facility, await patient(c.reception.user, c.org, c.facility, "Lima"), "lab"))
      .service_label).toBe("LB-001");
    expect((await board(c.reception.user, c.org, c.facility)).services.map((s) => s.service)).toEqual(["consultation", "lab"]);
  });
});
