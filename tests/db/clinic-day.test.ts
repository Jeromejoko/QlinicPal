import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

/*
 * Epic 10 (10.01 end-to-end workflow, 10.04 financial validation, 10.05 clinical validation).
 * One clinic day, through the real server commands, each step by the role that does it at Kintsugi:
 * booking → arrival → triage → payment → consultation (diagnosis, prescription, lab request) → lab → second bill with an
 * approved discount → refund → follow-up → expense → stock use → cash register closed and checked.
 * Then the money, clinical and privacy rules are checked against the database itself. Synthetic data only.
 */
type J = Record<string, unknown> & { id: string; row_version: number };
const call = <T = J>(user: string, sql: string, args: unknown[]) => asUser<{ r: T }>(user, sql, args).then((r) => r.rows[0]!.r);
// The clinic is new, so a window around today holds only this day's records, whatever the hour in Douala.
const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const [from, to] = [day(-1), day(1)];
const sum = (rows: { n: string | number }[]) => rows.reduce((a, r) => a + Number(r.n), 0);

const COMPLAINT = "Fièvre depuis trois jours, frissons";
const DIAGNOSIS = { code: "B54", label: "Paludisme", certainty: "confirmed" };
const MEDICINE = { medicine: "Artéméther-luméfantrine", strength: "20/120 mg", form: "tablet", dose: "4 comprimés",
  route: "oral", frequency: "2 fois par jour", duration_days: 3, quantity: "24" };

/** The next 20-minute slot at least 5 minutes ahead in Douala, today; null late in the evening. */
function nextSlotToday(): string | null {
  const nowDouala = new Date(Date.now() + 60 * 60000); // Africa/Douala is UTC+1, no daylight saving
  const minutes = nowDouala.getUTCHours() * 60 + nowDouala.getUTCMinutes() + 5;
  const slot = Math.ceil(minutes / 20) * 20;
  if (slot > 23 * 60 + 20) return null;
  const at = new Date(Date.UTC(nowDouala.getUTCFullYear(), nowDouala.getUTCMonth(), nowDouala.getUTCDate(), 0, slot) - 60 * 60000);
  return at.toISOString();
}

describe("a clinic day from booking to the checked cash register (10.01, 10.04, 10.05)", () => {
  it("runs every step and leaves records that add up", async () => {
    // ── Set-up by the owner: staff, prices, lab test, stock, the doctor's hours ──
    const c = await createClinic("Clinic-Day");
    const { org, facility, owner } = c;
    const reception = await addStaff(owner, org, ["receptionist"], "Aline Accueil");
    const cashier = await addStaff(owner, org, ["cashier"], "Carine Caisse");
    const nurse = await addStaff(owner, org, ["nurse"], "Nadia Infirmière");
    const doctor = await addStaff(owner, org, ["doctor"], "Dr Daniel Médecin");
    const lab = await addStaff(owner, org, ["lab_technician"], "Luc Labo");
    const store = await addStaff(owner, org, ["inventory_officer"], "Ivan Magasin");

    const consultation = await call(owner, "select public.create_service($1, 'Consultation générale', 'CONS', 'consultation', 5000, $2) as r",
      [org, key()]);
    const geService = await call(owner, "select public.create_service($1, 'Goutte épaisse', 'GE', 'laboratory', 2000, $2) as r",
      [org, key()]);
    const ge = await call(lab.user, "select public.create_lab_test($1, $2, $3) as r", [org, JSON.stringify({
      name: "Goutte épaisse", code: "GE", section: "parasitology", sample_type: "blood", service_id: geService.id,
      parameters: [{ key: "result", name: "Résultat", kind: "choice", choices: ["Négatif", "Positif"], abnormal: ["Positif"] },
        { key: "density", name: "Densité parasitaire", kind: "number", unit: "/µL", decimals: 0 }] }), key()]);
    await call(reception.user, "select public.set_clinician_schedule($1, $2, $3, null, 20, $4, $5) as r", [org, facility, doctor.membership,
      JSON.stringify([1, 2, 3, 4, 5, 6, 7].map((day) => ({ day, start: "00:00", end: "23:40" }))), key()]);

    const cat = await call(store.user, "select public.save_stock_category($1, null, null, 'Antipaludiques', false, $2) as r", [org, key()]);
    const item = await call(store.user,
      "select public.save_inventory_item($1, null, null, $2, 'Artéméther-luméfantrine 20/120', 'ALU', 'boîte', false, 5, false, $3) as r",
      [org, cat.id, key()]);
    const pharmacy = await call(store.user,
      "select public.save_stock_location($1, $2, null, null, 'Pharmacie', 'pharmacy', null, false, $3) as r", [org, facility, key()]);
    await call(store.user, "select public.receive_stock($1, $2, $3, 100, null, null, 1500, null, 'BL-2026-001', null, $4) as r",
      [org, pharmacy.id, item.id, key()]);

    // ── Reception: register the patient, book and check in ──
    const patient = await call<{ patient_id: string }>(reception.user,
      "select public.register_patient($1, $2, 'Ngono', 'Synthia Test', 'female', '1990-05-14', null, '+237699000123', null, null, null, null, null, '[]', $3) as r",
      [org, facility, key()]).then((r) => r.patient_id);
    const slot = nextSlotToday();
    let visit: J;
    if (slot) {
      const appt = await call(reception.user, "select public.book_appointment($1, $2, $3, $4, $5, 'consultation', null, $6) as r",
        [org, facility, patient, doctor.membership, slot, key()]);
      visit = await call(reception.user, "select public.check_in_appointment($1, $2, $3, 'normal', 'triage', null, $4) as r",
        [org, appt.id, appt.row_version, key()]).then((r) => (r.visit ?? r) as J);
    } else {
      visit = await call(reception.user, "select public.check_in_patient($1, $2, $3, 'consultation', 'normal', 'triage', null, $4, $5) as r",
        [org, facility, patient, doctor.membership, key()]);
    }
    const visitId = visit.id;
    const current = () => asSuperuser<{ row_version: number; status: string; waiting_for: string }>(
      "select row_version, status, waiting_for from visits where id = $1", [visitId]).then((r) => r.rows[0]!);

    // ── Nurse: triage, then send to the doctor ──
    await call(nurse.user, "select public.move_visit($1, $2, $3, 'call', null, $4) as r", [org, visitId, (await current()).row_version, key()]);
    await call(nurse.user, "select public.record_vital_signs($1, $2, $3, null, $4) as r", [org, visitId,
      JSON.stringify({ temperature: 39.2, pulse: 104, systolic: 118, diastolic: 76, weight: 62, height: 165 }), key()]);
    await call(nurse.user, "select public.move_visit($1, $2, $3, 'send_to_doctor', null, $4) as r",
      [org, visitId, (await current()).row_version, key()]);
    expect(await current()).toMatchObject({ status: "checked_in", waiting_for: "doctor" });

    // ── D12: the doctor cannot call before the consultation is paid ──
    await expect(call(doctor.user, "select public.move_visit($1, $2, $3, 'call', null, $4) as r",
      [org, visitId, (await current()).row_version, key()])).rejects.toThrow();

    // ── Cashier: open the register, bill and take cash ──
    const session = await call(cashier.user, "select public.open_cash_session($1, $2, 10000, null, $3) as r", [org, facility, key()]);
    let inv = await call(cashier.user, "select public.start_invoice($1, $2, $3) as r", [org, visitId, key()]);
    inv = await call(cashier.user, "select public.add_invoice_item($1, $2, $3, $4, 1, $5) as r", [org, inv.id, inv.row_version, consultation.id, key()]);
    inv = await call(cashier.user, "select public.issue_invoice($1, $2, $3, $4) as r", [org, inv.id, inv.row_version, key()]);
    const consultInvoice = inv.id;
    const paid = await call<{ receipt_id: string; invoice: J }>(cashier.user, "select public.record_payment($1, $2, $3, $4, $5) as r",
      [org, inv.id, inv.row_version, JSON.stringify([{ method: "cash", amount_minor: 5000 }]), key()]);
    expect(paid.invoice).toMatchObject({ status: "paid", total_minor: 5000, paid_minor: 5000, due_minor: 0 });

    // ── Doctor: call, write, sign with a diagnosis, a prescription and a lab request ──
    await call(doctor.user, "select public.move_visit($1, $2, $3, 'call', null, $4) as r", [org, visitId, (await current()).row_version, key()]);
    let note = await call(doctor.user, "select public.start_note($1, $2, 'consultation', $3) as r", [org, visitId, key()]);
    note = await call(doctor.user, "select public.save_note_draft($1, $2, $3, $4, $5) as r",
      [org, note.id, note.row_version, JSON.stringify({ complaint: COMPLAINT }), key()]);
    const signed = await call(doctor.user, "select public.sign_note($1, $2, $3, $4, $5) as r", [org, note.id, note.row_version,
      JSON.stringify({ complaint: COMPLAINT, examination: "Fébrile, pas de signe de gravité", diagnoses: [DIAGNOSIS],
        prescriptions: [MEDICINE], requests: [{ category: "lab", test: "Goutte épaisse", urgent: true, note: null, test_id: ge.id }] }), key()]);
    expect(signed).toMatchObject({ status: "signed", current_version: 1 });

    // ── Laboratory: sample, result, validation ──
    const [order] = await call<J[]>(lab.user, "select public.list_visit_lab_orders($1, $2) as r", [org, visitId]);
    let detail = await call<J & { items: J[] }>(lab.user, "select public.get_lab_order($1, $2) as r", [org, order!.id]);
    detail = await call(lab.user, "select public.collect_lab_samples($1, $2, $3, $4) as r", [org, detail.id, detail.items.map((i) => i.id), key()]);
    detail = await call(lab.user, "select public.enter_lab_result($1, $2, $3, $4, null, null, $5) as r",
      [org, detail.items[0]!.id, detail.items[0]!.row_version, JSON.stringify({ result: "Positif", density: 12000 }), key()]);
    // 10.05: before validation the doctor sees no values.
    const [beforeValidation] = await call<(J & { results: unknown[] })[]>(doctor.user, "select public.list_visit_lab_orders($1, $2) as r", [org, visitId]);
    expect(beforeValidation!.results).toEqual([]);
    await call(lab.user, "select public.validate_lab_result($1, $2, $3, $4) as r", [org, detail.items[0]!.id, detail.items[0]!.row_version, key()]);
    const [afterValidation] = await call<(J & { results: { flag: string }[] })[]>(doctor.user,
      "select public.list_visit_lab_orders($1, $2) as r", [org, visitId]);
    expect(afterValidation!.results).toMatchObject([{ flag: "abnormal" }]);

    // ── Cashier: the lab bill, with a discount above the threshold approved by the owner, paid by MTN MoMo ──
    let labInv = await asSuperuser<{ r: J }>("select private.invoice_json(i.id) as r from invoices i where i.visit_id = $1 and i.status = 'draft'",
      [visitId]).then((r) => r.rows[0]!.r);
    expect(labInv).toMatchObject({ total_minor: 2000, items: [{ description: "Goutte épaisse" }] });
    const ask = await call(cashier.user, "select public.request_adjustment($1, $2, $3, 'discount', 500, 'Patient en difficulté', null, null, null, null, $4) as r",
      [org, labInv.id, labInv.row_version, key()]);
    await expect(call(cashier.user, "select public.decide_adjustment($1, $2, true, null, $3) as r", [org, ask.id, key()])).rejects.toThrow();
    await call(owner, "select public.decide_adjustment($1, $2, true, null, $3) as r", [org, ask.id, key()]);
    labInv = await asSuperuser<{ r: J }>("select private.invoice_json($1) as r", [labInv.id]).then((r) => r.rows[0]!.r);
    expect(labInv).toMatchObject({ subtotal_minor: 2000, discount_minor: 500, total_minor: 1500 });
    labInv = await call(cashier.user, "select public.issue_invoice($1, $2, $3, $4) as r", [org, labInv.id, labInv.row_version, key()]);
    await call(cashier.user, "select public.record_payment($1, $2, $3, $4, $5) as r", [org, labInv.id, labInv.row_version,
      JSON.stringify([{ method: "mobile_money", provider: "mtn", reference: "MP2612070042", amount_minor: 1500 }]), key()]);

    // ── A refund of 1 000 in cash on the consultation, approved by the owner ──
    const consultNow = await asSuperuser<{ r: J }>("select private.invoice_json($1) as r", [consultInvoice]).then((r) => r.rows[0]!.r);
    const refund = await call(cashier.user,
      "select public.request_adjustment($1, $2, $3, 'refund', 1000, 'Consultation de contrôle offerte', 'cash', null, null, $4, $5) as r",
      [org, consultInvoice, consultNow.row_version, paid.receipt_id, key()]);
    await call(owner, "select public.decide_adjustment($1, $2, true, null, $3) as r", [org, refund.id, key()]);

    // ── Doctor: end the visit with a follow-up in 14 days; a closed visit cannot be called again ──
    const fu = day(14);
    await call(doctor.user, "select public.close_visit($1, $2, $3, 'home', $4, $5, 'Contrôle goutte épaisse', $6) as r",
      [org, visitId, (await current()).row_version, fu, doctor.membership, key()]);
    expect(await current()).toMatchObject({ status: "clinically_closed" });
    await expect(call(doctor.user, "select public.move_visit($1, $2, $3, 'call', null, $4) as r",
      [org, visitId, (await current()).row_version, key()])).rejects.toThrow();

    // ── Nurse gives the medicine from the pharmacy ──
    await call(nurse.user, "select public.issue_stock($1, $2, $3, 1, null, 'care', null, null, $4) as r", [org, pharmacy.id, item.id, key()]);

    // ── An expense paid from the register, approved by the owner ──
    const [category] = await call<J[]>(owner, "select public.list_expense_categories($1) as r", [org]);
    let expense = await call(cashier.user,
      "select public.create_expense($1, $2, $3, 'Carburant du groupe électrogène', 3000, current_date, 'Station Total', $4) as r",
      [org, facility, category!.id, key()]);
    expense = await call(owner, "select public.decide_expense($1, $2, $3, true, null, $4) as r", [org, expense.id, expense.row_version, key()]);
    await call(cashier.user, "select public.pay_expense($1, $2, $3, 'cash', null, null, $4) as r", [org, expense.id, expense.row_version, key()]);

    // ── Cashier closes the register with the right count; the owner checks it ──
    // Cash: float 10 000 + 5 000 consultation − 1 000 refund − 3 000 expense = 11 000.
    const closed = await call(cashier.user, "select public.close_cash_session($1, $2, $3, 11000, null, $4) as r",
      [org, session.id, (await call(cashier.user, "select public.get_cash_session($1, $2) as r", [org, session.id])).row_version, key()]);
    expect(closed).toMatchObject({ status: "closed", cash_in_minor: 5000, cash_out_minor: 4000, expected_minor: 11000, difference_minor: 0 });
    await call(owner, "select public.reconcile_cash_session($1, $2, $3, null, $4) as r", [org, session.id, closed.row_version, key()]);

    // ════════ 10.04 Money: every figure traces to the journal, and the reports agree ════════
    const entries = await asSuperuser<{ kind: string; debit: string; credit: string }>(
      `select e.kind, sum(l.debit_minor) as debit, sum(l.credit_minor) as credit from journal_entries e
       join journal_lines l on l.entry_id = e.id where e.organization_id = $1 group by e.id, e.kind order by e.kind`, [org]);
    expect(entries.rows.map((e) => e.kind)).toEqual(["expense", "payment", "payment", "refund"]);
    for (const e of entries.rows) expect(Number(e.debit)).toBe(Number(e.credit)); // every entry balances
    const byAccount = await asSuperuser<{ account: string; n: string }>(
      `select l.account, sum(l.debit_minor - l.credit_minor) as n from journal_lines l where l.organization_id = $1
       group by l.account order by l.account`, [org]);
    expect(Object.fromEntries(byAccount.rows.map((r) => [r.account, Number(r.n)]))).toEqual({
      cash: 1000, mobile_money: 1500, patient_revenue: -6500, patient_refunds: 1000, expenses: 3000 });
    expect(sum(byAccount.rows)).toBe(0);

    const invoices = await asSuperuser<{ total: string; subtotal: string; discount: string; lines: string; paid: string; alloc: string }>(
      `select i.total_minor as total, i.total_minor + i.discount_minor as subtotal, i.discount_minor as discount,
              (select coalesce(sum(line_total_minor), 0) from invoice_items it where it.invoice_id = i.id) as lines, i.paid_minor as paid,
              (select coalesce(sum(a.amount_minor), 0) from payment_allocations a where a.invoice_id = i.id) as alloc
       from invoices i where i.organization_id = $1`, [org]);
    expect(invoices.rows).toHaveLength(2);
    for (const i of invoices.rows) {
      expect(Number(i.subtotal)).toBe(Number(i.lines)); // total = lines − discount
      expect(Number(i.paid)).toBe(Number(i.alloc)); // paid = what the payments allocated
    }

    const statement = await call<Record<string, number>>(owner, "select public.finance_statement($1, null, $2, $3) as r", [org, from, to]);
    expect(statement).toMatchObject({ received_minor: 6500, refunded_minor: 1000, reversed_minor: 0, net_revenue_minor: 5500,
      expenses_minor: 3000, result_minor: 2500, discounts_minor: 500 });
    const revenue = await call<{ totals: Record<string, number> }>(owner, "select public.report_revenue($1, null, $2, $3) as r", [org, from, to]);
    expect(revenue.totals).toMatchObject({ invoices: 2, billed_minor: 7000, discounts_minor: 500 });
    expect((await call<{ total_minor: number }>(owner, "select public.accounts_receivable($1, null) as r", [org])).total_minor).toBe(0);
    const register = await call<{ count: number; entries: { kind: string; in_register: boolean }[] }>(owner,
      "select public.transaction_register($1, null, $2, $3) as r", [org, from, to]);
    expect(register.count).toBe(4);
    // All four were made while the cashier's register session was open, so each is tied to it.
    expect(register.entries.filter((e) => e.in_register)).toHaveLength(4);
    const dash = await call<{ management: Record<string, unknown>; approvals: Record<string, number> }>(owner,
      "select public.dashboard_summary($1, null) as r", [org]);
    expect(dash.management).toMatchObject({ visits_today: 1, patients_today: 1, lab_tests_today: 1 });
    expect(dash.approvals).toMatchObject({ billing: 0, expenses: 0, cash_sessions: 0 });

    // Stock: 100 received at 1 500, 1 given.
    const stock = await call<{ items: Record<string, unknown>[]; totals: Record<string, number> }>(owner,
      "select public.report_inventory($1, null, $2, $3) as r", [org, from, to]);
    expect(stock.items).toMatchObject([{ name: "Artéméther-luméfantrine 20/120", received: 100, used: 1, closing: 99,
      received_value_minor: 150000 }]);

    // ════════ 10.05 Clinical: what was signed stays as signed; the record shows the day ════════
    await expect(asSuperuser("update clinical_note_versions set content = content || '{\"complaint\": \"x\"}' where note_id = $1",
      [note.id])).rejects.toThrow();
    const amending = await call(doctor.user, "select public.start_amendment($1, $2, $3, 'Densité parasitaire ajoutée', $4) as r",
      [org, note.id, signed.row_version, key()]);
    const amended = await call(doctor.user, "select public.sign_note($1, $2, $3, $4, $5) as r", [org, note.id, amending.row_version,
      JSON.stringify({ complaint: COMPLAINT, examination: "Fébrile, pas de signe de gravité",
        assessment: "Paludisme simple, densité 12 000/µL", diagnoses: [DIAGNOSIS], prescriptions: [MEDICINE],
        requests: [{ category: "lab", test: "Goutte épaisse", urgent: true, note: null, test_id: ge.id }] }), key()]);
    expect(amended).toMatchObject({ status: "signed", current_version: 2 });
    const versions = await asSuperuser<{ version: number; assessment: string | null }>(
      "select version, content ->> 'assessment' as assessment from clinical_note_versions where note_id = $1 order by version", [note.id]);
    expect(versions.rows).toEqual([{ version: 1, assessment: null }, { version: 2, assessment: "Paludisme simple, densité 12 000/µL" }]);
    // The amendment kept the same lab request: nothing cancelled, nothing billed twice.
    expect((await asSuperuser("select 1 from lab_order_items where order_id = $1", [order!.id])).rowCount).toBe(1);
    expect((await asSuperuser("select 1 from invoices where visit_id = $1", [visitId])).rowCount).toBe(2);

    const consult = await call<{ clinicians: { consultations: number }[]; diagnoses: { code: string; count: number }[] }>(owner,
      "select public.report_consultations($1, null, $2, $3) as r", [org, from, to]);
    expect(consult.diagnoses).toEqual([{ code: "B54", label: "Paludisme", count: 1 }]);
    const followUps = await asSuperuser("select 1 from follow_ups where visit_id = $1", [visitId]);
    expect(followUps.rowCount).toBe(1);

    // ════════ Privacy: the audit log never holds medical content or patient names ════════
    // (Stock rows name the product, e.g. the antimalarial received and given, but never the patient or the prescription.)
    const audit = await asSuperuser<{ action: string; summary: unknown }>(
      "select action, summary from audit_events where organization_id = $1", [org]);
    expect(audit.rowCount).toBeGreaterThan(20);
    const text = JSON.stringify(audit.rows.map((r) => r.summary));
    for (const secret of ["Paludisme", "B54", "Fièvre", "4 comprimés", "2 fois par jour", "gravité", "Positif", "12000", "Synthia", "Ngono", "699000123"]) {
      expect(text).not.toContain(secret);
    }
  });
});
