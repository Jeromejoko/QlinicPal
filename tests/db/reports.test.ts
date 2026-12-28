import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asUser, clinicDay, createClinic, key, passLabGate, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Group 22: reports and date-range filters (09.06-09.13). Counts and amounts only. Synthetic data only.
type Report = Record<string, unknown> & { totals: Record<string, unknown> };
interface Visit { id: string; row_version: number }
interface Note { id: string; row_version: number }

const call = <T>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
const today = clinicDay();
const daysAgo = (n: number) => clinicDay(-n);
const report = (user: string, name: string, org: string, facility: string | null = null, from = daysAgo(1), to = daysAgo(-1)) =>
  call<Report>(user, `select public.report_${name}($1, $2, $3, $4) as r`, [org, facility, from, to]);
const register = (user: string, org: string, facility: string, given: string) =>
  call<{ patient_id: string }>(user,
    "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, null, null, null, null, null, null, '[]', $4) as r",
    [org, facility, given, key()]).then((r) => r.patient_id);
const checkIn = (user: string, org: string, facility: string, patient: string, priority = "normal") =>
  call<Visit>(user, "select public.check_in_patient($1, $2, $3, 'consultation', $4, 'doctor', null, null, $5) as r",
    [org, facility, patient, priority, key()]);
const DX: { code: string | null; label: string; certainty: string }[] = [{ code: "B54", label: "Paludisme", certainty: "confirmed" }];

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carine Caisse");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Dr Daniel");
  const doctor2 = await addStaff(c.owner, c.org, ["doctor"], "Dr Diane");
  const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
  const store = await addStaff(c.owner, c.org, ["inventory_officer"], "Ivan Inventory");
  return { ...c, reception, cashier, doctor, doctor2, lab, store };
}

/** A doctor signs a consultation with diagnoses, then ends the visit. */
async function consult(c: Awaited<ReturnType<typeof clinic>>, doctor: string, given: string, dx = DX) {
  const visit = await checkIn(c.reception.user, c.org, c.facility, await register(c.reception.user, c.org, c.facility, given));
  const called = await call<Visit>(doctor, "select public.move_visit($1, $2, $3, 'call', null, $4) as r",
    [c.org, visit.id, visit.row_version, key()]);
  const n = await call<Note>(doctor, "select public.start_note($1, $2, 'consultation', $3) as r", [c.org, visit.id, key()]);
  await call(doctor, "select public.sign_note($1, $2, $3, $4, $5) as r",
    [c.org, n.id, n.row_version, JSON.stringify({ complaint: "Fièvre", diagnoses: dx }), key()]);
  const now = await call<Visit>(doctor, "select public.get_visit($1, $2) as r", [c.org, visit.id]).catch(() => called);
  await call(doctor, "select public.close_visit($1, $2, $3, 'home', null, null, null, $4) as r", [c.org, visit.id, now.row_version, key()]);
  return visit;
}

describe("reports (09.06-09.13)", () => {
  it("counts patient volume for the period and site; dates and sites are checked", async () => {
    const c = await clinic("Rep-Volume");
    const other = await clinic("Rep-Volume-Other");
    await checkIn(c.reception.user, c.org, c.facility, await register(c.reception.user, c.org, c.facility, "Alpha"), "urgent");
    await checkIn(c.reception.user, c.org, c.facility, await register(c.reception.user, c.org, c.facility, "Bravo"));
    await checkIn(other.reception.user, other.org, other.facility, await register(other.reception.user, other.org, other.facility, "Echo"));

    const r = await report(c.owner, "patient_volume", c.org);
    expect(r).toMatchObject({ grain: "day", totals: { visits: 2, patients: 2, new_patients: 2, urgent: 1, cancelled: 0 } });
    expect(r.rows).toHaveLength(3);
    expect(r.by_type).toEqual([{ key: "consultation", visits: 2 }]);
    expect(r.by_sex).toEqual([{ key: "female", visits: 2 }]);
    expect(r.by_age).toEqual([{ key: "25_44", visits: 2 }]);
    expect(r.by_department).toEqual([{ name: null, visits: 2 }]);
    // A long period is grouped by month; an earlier period has nothing.
    expect(await report(c.owner, "patient_volume", c.org, c.facility, daysAgo(120), today)).toMatchObject({ grain: "month" });
    expect((await report(c.owner, "patient_volume", c.org, null, daysAgo(30), daysAgo(10))).totals).toMatchObject({ visits: 0 });

    // Task 23: reception and the lab have no reports.
    await expect(report(c.reception.user, "patient_volume", c.org)).rejects.toThrow("PERMISSION_DENIED");
    await expect(report(c.lab.user, "patient_volume", c.org)).rejects.toThrow("PERMISSION_DENIED");
    await expect(report(c.doctor.user, "patient_volume", c.org)).rejects.toThrow("PERMISSION_DENIED");
    await expect(report(c.cashier.user, "patient_volume", c.org)).rejects.toThrow("PERMISSION_DENIED");
    await expect(report(c.owner, "patient_volume", c.org, null, today, daysAgo(1))).rejects.toThrow("INVALID_DATES");
    await expect(report(c.owner, "patient_volume", c.org, null, daysAgo(400), today)).rejects.toThrow("INVALID_DATES");
    await expect(report(c.owner, "patient_volume", c.org, other.facility)).rejects.toThrow("NOT_FOUND");
    await expect(report(c.owner, "patient_volume", c.org, randomUUID())).rejects.toThrow("NOT_FOUND");
    await expect(report(c.owner, "patient_volume", other.org)).rejects.toThrow("PERMISSION_DENIED");
  });

  it("counts consultations and diagnoses; a doctor sees only their own", async () => {
    const c = await clinic("Rep-Consult");
    await consult(c, c.doctor.user, "Alpha");
    await consult(c, c.doctor.user, "Bravo", [...DX, { code: null, label: "Anémie", certainty: "provisional" }]);
    await consult(c, c.doctor2.user, "Charlie", [{ code: "J03.9", label: "Angine", certainty: "provisional" }]);

    const all = await report(c.owner, "consultations", c.org);
    expect(all).toMatchObject({ scope: "all", totals: { consultations: 3, visits_ended: 3 } });
    expect(all.clinicians).toMatchObject([{ name: "Daniel", consultations: 2, patients: 2 }, { name: "Diane", consultations: 1 }]);
    expect(all.outcomes).toEqual([{ key: "home", visits: 3 }]);
    expect(all.diagnoses).toEqual([{ code: "B54", label: "Paludisme", count: 2 }, { code: "J03.9", label: "Angine", count: 1 },
      { code: null, label: "Anémie", count: 1 }]);

    const mine = await report(c.doctor2.user, "consultations", c.org);
    expect(mine).toMatchObject({ scope: "own", totals: { consultations: 1, visits_ended: 1 } });
    expect(mine.clinicians).toMatchObject([{ name: "Diane", consultations: 1 }]);
    expect(mine.diagnoses).toEqual([{ code: "J03.9", label: "Angine", count: 1 }]);
    await expect(report(c.reception.user, "consultations", c.org)).rejects.toThrow("PERMISSION_DENIED");
  });

  it("counts laboratory tests per test", async () => {
    const c = await clinic("Rep-Lab");
    const test = async (name: string) => (await call<{ id: string }>(c.lab.user, "select public.create_lab_test($1, $2, $3) as r",
      [c.org, JSON.stringify({ name, section: "parasitology", sample_type: "blood",
        parameters: [{ key: "r", name: "Résultat", kind: "choice", choices: ["Négatif", "Positif"], abnormal: ["Positif"] }] }), key()])).id;
    const ge = await test("Goutte épaisse");
    const visit = await checkIn(c.reception.user, c.org, c.facility, await register(c.reception.user, c.org, c.facility, "Delta"));
    const order = await call<{ id: string }>(c.lab.user, "select public.create_lab_order($1, $2, 'walk_in', null, null, true, $3, $4) as r",
      [c.org, visit.id, [ge], key()]);
    let d = await call<{ id: string; items: { id: string; row_version: number }[] }>(c.lab.user,
      "select public.get_lab_order($1, $2) as r", [c.org, order.id]);
    await passLabGate(d.id);
    d = await call(c.lab.user, "select public.collect_lab_samples($1, $2, $3, $4) as r", [c.org, d.id, d.items.map((i) => i.id), key()]);
    d = await call(c.lab.user, "select public.enter_lab_result($1, $2, $3, $4, null, null, $5) as r",
      [c.org, d.items[0]!.id, d.items[0]!.row_version, JSON.stringify({ r: "Positif" }), key()]);
    await call(c.doctor.user, "select public.validate_lab_result($1, $2, $3, $4) as r", [c.org, d.items[0]!.id, d.items[0]!.row_version, key()]);

    const r = await report(c.owner, "laboratory", c.org);
    expect(r.totals).toMatchObject({ requested: 1, validated: 1, cancelled: 0, open: 0, urgent: 1, abnormal: 1 });
    expect(r.tests).toMatchObject([{ name: "Goutte épaisse", section: "parasitology", requested: 1, validated: 1, abnormal: 1 }]);
    expect(r.sections).toEqual([{ section: "parasitology", requested: 1, validated: 1 }]);
    await expect(report(c.store.user, "laboratory", c.org)).rejects.toThrow("PERMISSION_DENIED");
    await expect(report(c.lab.user, "laboratory", c.org)).rejects.toThrow("PERMISSION_DENIED"); // task 23
  });

  it("gives revenue per service and expenses per category to the owner only", async () => {
    const c = await clinic("Rep-Money");
    const svc = await call<{ id: string }>(c.owner, "select public.create_service($1, 'Consultation générale', null, 'consultation', 5000, $2) as r",
      [c.org, key()]);
    const visit = await checkIn(c.reception.user, c.org, c.facility, await register(c.reception.user, c.org, c.facility, "Echo"));
    let inv = await call<{ id: string; row_version: number }>(c.cashier.user, "select public.start_invoice($1, $2, $3) as r",
      [c.org, visit.id, key()]);
    inv = await call(c.cashier.user, "select public.add_invoice_item($1, $2, $3, $4, 2, $5) as r", [c.org, inv.id, inv.row_version, svc.id, key()]);
    await call(c.cashier.user, "select public.issue_invoice($1, $2, $3, $4) as r", [c.org, inv.id, inv.row_version, key()]);

    const rev = await report(c.owner, "revenue", c.org);
    expect(rev).toMatchObject({ currency: "XAF", totals: { invoices: 1, billed_minor: 10000, discounts_minor: 0, paid_minor: 0 } });
    expect(rev.by_service).toEqual([{ name: "Consultation générale", category: "consultation", quantity: 2, amount_minor: 10000 }]);
    expect(rev.by_department).toEqual([{ name: null, counter: false, amount_minor: 10000, invoices: 1 }]);

    const [category] = await call<{ id: string; name: string }[]>(c.owner, "select public.list_expense_categories($1) as r", [c.org]);
    const spend = (amount: number) => call<{ id: string; row_version: number }>(c.cashier.user,
      "select public.create_expense($1, $2, $3, 'Carburant du groupe électrogène', $4, (now() at time zone 'Africa/Douala')::date, null, $5) as r",
      [c.org, c.facility, category!.id, amount, key()]);
    const e = await spend(3000);
    await spend(700);
    await call(c.owner, "select public.decide_expense($1, $2, $3, true, null, $4) as r", [c.org, e.id, e.row_version, key()]);
    const exp = await report(c.owner, "expenses", c.org);
    expect(exp.totals).toMatchObject({ committed_minor: 3000, paid_minor: 0, pending_minor: 700, count: 1 });
    expect(exp.by_category).toEqual([{ name: category!.name, count: 1, amount_minor: 3000 }]);
    expect(exp.by_status).toEqual([{ status: "pending", count: 1, amount_minor: 700 }, { status: "approved", count: 1, amount_minor: 3000 }]);

    await expect(report(c.cashier.user, "revenue", c.org)).rejects.toThrow("PERMISSION_DENIED");
    await expect(report(c.reception.user, "expenses", c.org)).rejects.toThrow("PERMISSION_DENIED");
  });

  it("follows each item's stock over the period", async () => {
    const c = await clinic("Rep-Stock");
    const cat = await call<{ id: string }>(c.store.user, "select public.save_stock_category($1, null, null, 'Antalgiques', false, $2) as r",
      [c.org, key()]);
    const item = await call<{ id: string }>(c.store.user,
      "select public.save_inventory_item($1, null, null, $2, 'Paracétamol 500 mg', null, 'boîte', false, 10, false, $3) as r",
      [c.org, cat.id, key()]);
    const loc = await call<{ id: string }>(c.store.user,
      "select public.save_stock_location($1, $2, null, null, 'Magasin', 'store', null, false, $3) as r", [c.org, c.facility, key()]);
    await call(c.store.user, "select public.receive_stock($1, $2, $3, 50, null, null, 200, null, 'BL-1', null, $4) as r",
      [c.org, loc.id, item.id, key()]);
    await call(c.store.user, "select public.issue_stock($1, $2, $3, 8, null, 'care', null, null, $4) as r", [c.org, loc.id, item.id, key()]);
    await call(c.store.user, "select public.issue_stock($1, $2, $3, 2, null, 'supplier_return', null, null, $4) as r",
      [c.org, loc.id, item.id, key()]);

    const r = await report(c.store.user, "inventory", c.org);
    expect(r).toMatchObject({ currency: "XAF", totals: { received_value_minor: 10000 } });
    expect(r.items).toEqual([{ name: "Paracétamol 500 mg", unit: "boîte", category: "Antalgiques", opening: 0, received: 50, used: 8,
      returned: 2, other_out: 0, transfers: 0, corrections: 0, closing: 40, received_value_minor: 10000 }]);
    // A period starting tomorrow opens with what is left.
    expect((await report(c.owner, "inventory", c.org, null, daysAgo(-1), daysAgo(-2))).items).toMatchObject([{ opening: 40, closing: 40, received: 0 }]);
    await expect(report(c.doctor.user, "inventory", c.org)).rejects.toThrow("PERMISSION_DENIED");
    await expect(report(c.lab.user, "inventory", c.org)).rejects.toThrow("PERMISSION_DENIED");
  });
});
