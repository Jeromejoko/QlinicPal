import { afterAll, describe, expect, it } from "vitest";
import { asSuperuser, key, pool } from "./helpers";
import { call, COMPLAINT, day, DIAGNOSIS, MEDICINE, runClinicDay } from "./fixtures/clinic-day";

afterAll(async () => {
  await pool.end();
});

/*
 * Epic 10 (10.01 end-to-end workflow, 10.04 financial validation, 10.05 clinical validation).
 * The clinic day (fixtures/clinic-day.ts) checks each step as it goes; then the money, clinical and privacy rules are
 * checked against the database itself. Synthetic data only.
 */
// The clinic is new, so a window around today holds only this day's records, whatever the hour in Douala.
const [from, to] = [day(-1), day(1)];
const sum = (rows: { n: string | number }[]) => rows.reduce((a, r) => a + Number(r.n), 0);

describe("a clinic day from booking to the checked cash register (10.01, 10.04, 10.05)", () => {
  it("runs every step and leaves records that add up", async () => {
    const d = await runClinicDay();
    const { org, owner, doctor, visitId, note, ge } = d;
    const signed = { row_version: d.signedRowVersion };
    const order = { id: d.order };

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
      [note])).rejects.toThrow();
    const amending = await call(doctor.user, "select public.start_amendment($1, $2, $3, 'Densité parasitaire ajoutée', $4) as r",
      [org, note, signed.row_version, key()]);
    const amended = await call(doctor.user, "select public.sign_note($1, $2, $3, $4, $5) as r", [org, note, amending.row_version,
      JSON.stringify({ complaint: COMPLAINT, examination: "Fébrile, pas de signe de gravité",
        assessment: "Paludisme simple, densité 12 000/µL", diagnoses: [DIAGNOSIS], prescriptions: [MEDICINE],
        requests: [{ category: "lab", test: "Goutte épaisse", urgent: true, note: null, test_id: ge }] }), key()]);
    expect(amended).toMatchObject({ status: "signed", current_version: 2 });
    const versions = await asSuperuser<{ version: number; assessment: string | null }>(
      "select version, content ->> 'assessment' as assessment from clinical_note_versions where note_id = $1 order by version", [note]);
    expect(versions.rows).toEqual([{ version: 1, assessment: null }, { version: 2, assessment: "Paludisme simple, densité 12 000/µL" }]);
    // The amendment kept the same lab request: nothing cancelled, nothing billed twice.
    expect((await asSuperuser("select 1 from lab_order_items where order_id = $1", [order.id])).rowCount).toBe(1);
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
