import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, createClinic, key, pool } from "./helpers";
import { call, DIAGNOSIS, type J } from "./fixtures/clinic-day";

/*
 * 10.06: a weak connection never records anything twice. When the connection drops after a button is pressed, the
 * person cannot know whether it was saved, and presses again. A form (registering, payment, stock in and out) keeps the
 * same request key until it succeeds, so the second press is the same request: the server returns the first answer and
 * records nothing new. A one-click action (issue a bill, sign) sends a new key but also the version of the record the
 * page showed; if the first press went through, the record has changed and the repeat is refused.
 * Synthetic data only.
 */
afterAll(async () => {
  await pool.end();
});

let c: Awaited<ReturnType<typeof createClinic>>;
let reception: string;
let cashier: string;
let doctor: { user: string; membership: string };
let store: string;
const count = (sql: string, args: unknown[]) => asSuperuser<{ n: number }>(sql, args).then((r) => r.rows[0]!.n);

beforeAll(async () => {
  c = await createClinic("Retry");
  reception = (await addStaff(c.owner, c.org, ["receptionist"], "Accueil Reprise")).user;
  cashier = (await addStaff(c.owner, c.org, ["cashier"], "Caisse Reprise")).user;
  doctor = await addStaff(c.owner, c.org, ["doctor"], "Médecin Reprise");
  store = (await addStaff(c.owner, c.org, ["inventory_officer"], "Magasin Reprise")).user;
});

/** Sends the same request twice, as a person does after a lost answer, and checks both answers are the same. */
async function twice<T = J>(user: string, sql: string, args: unknown[]) {
  const first = await call<T>(user, sql, args);
  const again = await call<T>(user, sql, args);
  expect(again).toEqual(first);
  return first;
}

describe("pressing again after a lost answer records nothing twice (10.06)", () => {
  it("every command that changes records uses its request key, so a repeat returns the first answer", async () => {
    const commands = await asSuperuser<{ name: string; ok: boolean }>(`select p.proname as name,
        p.prosrc like '%private.idempotency_lookup(%' and p.prosrc like '%private.idempotency_store(%' as ok
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and 'p_idempotency_key' = any(p.proargnames)`);
    expect(commands.rows.length).toBeGreaterThan(100);
    expect(commands.rows.filter((r) => !r.ok).map((r) => r.name)).toEqual([]);

    // Commands the app can call that take no request key: they only read (and note the reading in the audit trail),
    // or repeating them changes nothing. A new command that changes records must take a key, or be added here with a reason.
    const keyless = await asSuperuser<{ name: string }>(`select p.proname as name from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.prokind = 'f' and p.provolatile = 'v'
        and not ('p_idempotency_key' = any(coalesce(p.proargnames, '{}')))
        and has_function_privilege('authenticated', p.oid, 'execute')`);
    const writes = keyless.rows.map((r) => r.name)
      .filter((name) => !/^(get_|list_|open_|report_|export_|accounts_|cash_|dashboard_|finance_|lab_revenue|stock_|transaction_)/.test(name));
    // dismiss_possible_duplicate: dismissing twice leaves one dismissal. record_report_export: notes an export attempt.
    // mark_notices_seen: moves the caller's own "seen up to" marker forward only, so a repeat changes nothing.
    // claim_import_page: holds a register page for the AI reader for 5 minutes; a repeat within them is refused (READING).
    // fhir_read, fhir_search (11.13): read-only API answers; they write only the audit row of each reading.
    // record_health_report_export (11.12): notes a file or printout of a government report, like record_report_export.
    expect(writes.sort()).toEqual(["claim_import_page", "dismiss_possible_duplicate", "fhir_read", "fhir_search", "mark_notices_seen",
      "record_health_report_export", "record_report_export"]);
  });

  it("registering a patient, then arriving: one patient, one visit", async () => {
    const register = `select public.register_patient($1, $2, 'Mbarga', 'Reprise Test', 'male', '1980-02-02', null,
      '+237699000321', null, null, null, null, null, '[]', $3) as r`;
    const k = key();
    const p = await twice<{ patient_id: string }>(reception, register, [c.org, c.facility, k]);
    expect(await count("select count(*)::int as n from patients where organization_id = $1", [c.org])).toBe(1);

    // The same key with different content is refused, never applied.
    await expect(call(reception, register.replace("Mbarga", "Fotso"), [c.org, c.facility, k])).rejects.toThrow(/IDEMPOTENCY_KEY_REUSED/);

    const checkIn = "select public.check_in_patient($1, $2, $3, 'consultation', 'normal', 'triage', null, $4, $5) as r";
    await twice(reception, checkIn, [c.org, c.facility, p.patient_id, doctor.membership, key()]);
    // A new press (new key) is refused: the patient is already waiting.
    await expect(call(reception, checkIn, [c.org, c.facility, p.patient_id, doctor.membership, key()])).rejects.toThrow(/ALREADY_CHECKED_IN/);
    expect(await count("select count(*)::int as n from visits where organization_id = $1", [c.org])).toBe(1);
  });

  it("taking a payment: one receipt, and the cash register counts it once", async () => {
    const visit = (await asSuperuser<{ id: string }>("select id from visits where organization_id = $1", [c.org])).rows[0]!.id;
    const service = await call(c.owner, "select public.create_service($1, 'Consultation', 'CONS', 'consultation', 5000, $2) as r", [c.org, key()]);
    const session = await twice(cashier, "select public.open_cash_session($1, $2, 10000, null, $3) as r", [c.org, c.facility, key()]);
    let inv = await twice(cashier, "select public.start_invoice($1, $2, $3) as r", [c.org, visit, key()]);
    inv = await twice(cashier, "select public.add_invoice_item($1, $2, $3, $4, 1, $5) as r", [c.org, inv.id, inv.row_version, service.id, key()]);
    expect(await count("select count(*)::int as n from invoice_items where invoice_id = $1", [inv.id])).toBe(1);
    inv = await twice(cashier, "select public.issue_invoice($1, $2, $3, $4) as r", [c.org, inv.id, inv.row_version, key()]);

    const pay = "select public.record_payment($1, $2, $3, $4, $5) as r";
    const parts = JSON.stringify([{ method: "cash", amount_minor: 5000 }]);
    await twice(cashier, pay, [c.org, inv.id, inv.row_version, parts, key()]);
    // A new press with the page's old version of the bill is refused: the bill has changed since.
    await expect(call(cashier, pay, [c.org, inv.id, inv.row_version, parts, key()])).rejects.toThrow(/CONFLICT|INVALID|PAID/);
    expect(await count("select count(*)::int as n from receipts where organization_id = $1", [c.org])).toBe(1);
    expect(await count("select count(*)::int as n from payments where organization_id = $1", [c.org])).toBe(1);
    // The register expects the opening float plus this one payment (the cashier counts blind, so read it directly).
    const owner = await call<{ expected_minor: number }>(c.owner, "select public.get_cash_session($1, $2) as r", [c.org, session.id]);
    expect(owner.expected_minor).toBe(15000);
  });

  it("receiving stock: the quantity is added once", async () => {
    const cat = await call(store, "select public.save_stock_category($1, null, null, 'Antalgiques', false, $2) as r", [c.org, key()]);
    const item = await twice(store,
      "select public.save_inventory_item($1, null, null, $2, 'Paracétamol 500', 'PARA', 'boîte', false, 5, false, $3) as r",
      [c.org, cat.id, key()]);
    const place = await twice(store, "select public.save_stock_location($1, $2, null, null, 'Magasin', 'store', null, false, $3) as r",
      [c.org, c.facility, key()]);
    await twice(store, "select public.receive_stock($1, $2, $3, 40, null, null, 500, null, 'BL-REPRISE', null, $4) as r",
      [c.org, place.id, item.id, key()]);
    expect(await count("select count(*)::int as n from stock_movements where organization_id = $1", [c.org])).toBe(1);
    expect(await count("select coalesce(sum(quantity), 0)::int as n from stock_movements where organization_id = $1", [c.org])).toBe(40);
  });

  it("signing a note: one signed version", async () => {
    const visit = (await asSuperuser<{ id: string }>("select id from visits where organization_id = $1", [c.org])).rows[0]!.id;
    const note = await twice(doctor.user, "select public.start_note($1, $2, 'consultation', $3) as r", [c.org, visit, key()]);
    const sign = "select public.sign_note($1, $2, $3, $4, $5) as r";
    const content = JSON.stringify({ complaint: "Céphalées", examination: "RAS", diagnoses: [DIAGNOSIS], prescriptions: [], requests: [] });
    await twice(doctor.user, sign, [c.org, note.id, note.row_version, content, key()]);
    await expect(call(doctor.user, sign, [c.org, note.id, note.row_version, content, key()])).rejects.toThrow();
    expect(await count("select count(*)::int as n from clinical_notes where visit_id = $1", [visit])).toBe(1);
    expect(await count("select count(*)::int as n from clinical_note_versions where note_id = $1", [note.id])).toBe(1);
  });
});
