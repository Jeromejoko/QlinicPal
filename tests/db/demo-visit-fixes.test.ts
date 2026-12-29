// The first demo visit (docs/feature-specs/demo-visit-fixes.md, ADR 0016): "Emergency, pay later" stays pay later when no
// price is linked, the visit is found again in Finance until it is billed, "paid" means money was received, and a colleague
// hears of an unsigned note but never reads it. Synthetic data only.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
type Arrived = { id: string; stage: string; gate_outcome: string | null };
type Unbilled = { visit_id: string; family_name: string; visit_type: string; service_label: string; gate_reason: string | null };
type Decision = { outcome: string; reason: string | null; prepaid: boolean };

/** A clinic with a priced consultation service that no visit type uses, as in the demo. */
async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carine Caisse");
  const nurse = await addStaff(c.owner, c.org, ["nurse"], "Nadia Nurse");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Daniel Tchoua");
  const doctor2 = await addStaff(c.owner, c.org, ["doctor"], "Dora Mbarga");
  const service = (name: string, category: string, price: number) => call<{ id: string }>(c.owner,
    "select public.create_service($1, $2, null, $3, $4, $5) as r", [c.org, name, category, price, key()]).then((r) => r.id);
  const consult = await service("Consultation générale", "consultation", 5000);
  const link = () => asUser(c.owner, "select public.set_visit_type_service($1, 'consultation', $2, $3)", [c.org, consult, key()]);
  const arrive = async (family: string, settle: string, o: { reason?: string; urgent?: boolean; payer?: string } = {}) => {
    const p = await call<{ patient_id: string }>(reception.user,
      "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 41, null, null, null, null, null, null, '[]', $4) as r",
      [c.org, c.facility, family, key()]);
    const card = await call<{ walk_in_id: string }>(reception.user, "select public.add_walk_in_card($1, $2, $3, $4) as r",
      [c.org, c.facility, p.patient_id, key()]);
    return call<Arrived>(reception.user,
      "select public.arrive_visit($1, $2, null, null, $3, $4, $5, null, null, null, $8, null, null, $6, $7) as r",
      [c.org, c.facility, card.walk_in_id, o.urgent ?? false, settle, key(), o.reason ?? null, o.payer ?? null]);
  };
  const unbilled = (user = cashier.user) => asUser<Unbilled>(user,
    "select visit_id, family_name, visit_type, service_label, gate_reason from public.list_unbilled_visits($1, $2)", [c.org, c.facility])
    .then((r) => r.rows);
  const decisions = (visit: string) => call<{ decisions: Decision[] }>(cashier.user,
    "select public.get_visit_billing($1, $2) as r", [c.org, visit]).then((r) => r.decisions);
  const bill = async (visit: string, id = consult) => {
    const i = await call<{ id: string; row_version: number }>(cashier.user, "select public.start_invoice($1, $2, $3) as r", [c.org, visit, key()]);
    return call<{ id: string; row_version: number }>(cashier.user, "select public.add_invoice_item($1, $2, $3, $4, 1, $5) as r",
      [c.org, i.id, i.row_version, id, key()]);
  };
  const boardCard = async (visit: string) => (await call<{ visits: { visit_id: string; gate_outcome: string; gate_prepaid: boolean }[] }>(
    reception.user, "select public.reception_board($1, $2) as r", [c.org, c.facility])).visits.find((v) => v.visit_id === visit);
  return { ...c, reception, cashier, nurse, doctor, doctor2, service, consult, link, arrive, unbilled, decisions, bill, boardCard };
}

describe("an emergency with no price", () => {
  let c: Awaited<ReturnType<typeof clinic>>;
  beforeAll(async () => { c = await clinic("Demo-NoPrice"); });

  it("stays pay later with its reason, and is listed until the consultation is on a bill", async () => {
    await expect(c.arrive("Refused", "none")).rejects.toThrow("NO_SERVICE_PRICE");
    const v = await c.arrive("Emergency", "emergency", { reason: "Accident de la route" });
    expect(v).toMatchObject({ stage: "waiting", gate_outcome: "pay_later" });
    expect(await c.decisions(v.id)).toMatchObject([{ outcome: "pay_later", reason: "Accident de la route", prepaid: false }]);
    expect(await c.boardCard(v.id)).toMatchObject({ gate_outcome: "pay_later", gate_prepaid: false });
    expect(await c.unbilled()).toMatchObject([{ visit_id: v.id, family_name: "Emergency", visit_type: "consultation",
      service_label: expect.stringMatching(/^C-\d+$/), gate_reason: "Accident de la route" }]);

    // A medicine on the visit's bill does not make the consultation billed.
    const medicine = await c.service("Paracétamol 500 mg", "medication", 500);
    await c.bill(v.id, medicine);
    expect(await c.unbilled()).toHaveLength(1);
    // The service on the bill does; the bill is then owed like any other, still marked pay later with its reason.
    await c.bill(v.id);
    expect(await c.unbilled()).toEqual([]);
    const owed = await asUser(c.cashier.user,
      "select visit_id, due_minor, gate_outcome, gate_reason from public.list_unpaid_invoices($1)", [c.org]);
    expect(owed.rows).toMatchObject([{ visit_id: v.id, due_minor: "5500", gate_outcome: "pay_later", gate_reason: "Accident de la route" }]);
  });

  it("finds the visits recorded as covered before the change, and not the cancelled ones", async () => {
    // "Billed to invoice" for an urgent patient with no price leaves the same record as the emergencies did before.
    const old = await c.arrive("Older", "bill", { urgent: true, payer: "patient" });
    expect(old.gate_outcome).toBe("covered");
    expect(await c.unbilled()).toMatchObject([{ visit_id: old.id, gate_reason: null }]);
    const [row] = (await asSuperuser<{ row_version: number }>("select row_version from visits where id = $1", [old.id])).rows;
    await call(c.owner, "select public.move_visit($1, $2, $3, 'cancel', p_cancel_reason => 'other', p_idempotency_key => $4) as r",
      [c.org, old.id, row!.row_version, key()]);
    expect(await c.unbilled()).toEqual([]);
  });

  it("once the price is linked nothing changes: pay later with a bill, not on the list", async () => {
    await c.link();
    const v = await c.arrive("Priced", "emergency", { reason: "Détresse respiratoire" });
    expect(v.gate_outcome).toBe("pay_later");
    expect(await c.unbilled()).toEqual([]);
  });

  it("only billing staff of the clinic read the list", async () => {
    await expect(c.unbilled(c.nurse.user)).rejects.toThrow("PERMISSION_DENIED");
    await expect(c.unbilled(c.doctor.user)).rejects.toThrow("PERMISSION_DENIED");
    const other = await clinic("Demo-Other");
    await expect(c.unbilled(other.cashier.user)).rejects.toThrow("PERMISSION_DENIED");
    expect(await other.unbilled()).toEqual([]);
  });
});

describe("a colleague's unsigned consultation note", () => {
  it("is announced with its author and start, never its text; gone once signed", async () => {
    const c = await clinic("Demo-Notes");
    const v = await c.arrive("Shared", "emergency", { reason: "Accident de la route" });
    const start = async (user: string) => call(user, "select public.start_visit($1, $2, $3, $4) as r", [c.org, v.id,
      (await asSuperuser<{ row_version: number }>("select row_version from visits where id = $1", [v.id])).rows[0]!.row_version, key()]);
    await start(c.doctor.user);
    const n = await call<{ id: string; row_version: number; started_at: string }>(c.doctor.user,
      "select public.start_note($1, $2, 'consultation', $3) as r", [c.org, v.id, key()]);
    const content = { complaint: "Texte confidentiel du brouillon", history: null, examination: null, assessment: "Suspicion", plan: null,
      diagnoses: [{ code: null, label: "Entorse", certainty: "provisional" }] };
    const saved = await call<{ row_version: number }>(c.doctor.user, "select public.save_note_draft($1, $2, $3, $4, $5) as r",
      [c.org, n.id, n.row_version, JSON.stringify(content), key()]);
    const open = (user: string) => call<{ notes: unknown[]; unsigned_notes: { author_name: string; started_at: string }[] }>(user,
      "select public.open_visit_notes($1, $2) as r", [c.org, v.id]);

    const seen = await open(c.doctor2.user);
    expect(seen.unsigned_notes).toEqual([{ author_name: "Daniel Tchoua", started_at: n.started_at }]);
    expect(seen.notes).toEqual([]);
    expect(JSON.stringify(seen)).not.toContain("confidentiel");
    expect((await open(c.doctor.user)).unsigned_notes).toEqual([]);
    await expect(open(c.reception.user)).rejects.toThrow("PERMISSION_DENIED");

    await call(c.doctor.user, "select public.sign_note($1, $2, $3, $4, $5) as r", [c.org, n.id, saved.row_version, JSON.stringify(content), key()]);
    const after = await open(c.doctor2.user);
    expect(after.unsigned_notes).toEqual([]);
    expect(after.notes).toHaveLength(1);
  });
});
