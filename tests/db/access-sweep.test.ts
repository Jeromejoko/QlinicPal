import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, createUser, key, pool } from "./helpers";
import { call, runClinicDay } from "./fixtures/clinic-day";

/*
 * Epic 10: 10.02 role and permission sweep, 10.03 cross-clinic isolation sweep.
 * Clinic A runs a full clinic day (fixtures/clinic-day.ts), so its records are real. Then EVERY server command is called
 * with A's real record ids by: each role of A, a suspended member of A, a person with no clinic, and the owner of clinic B
 * (who holds every role in B). Every table is read the same way. Nothing here depends on a list of commands kept by hand:
 * a new command or table is swept automatically, and a change in who may use a command fails the reviewed access matrix.
 */
afterAll(async () => {
  await pool.end();
});

const ROLES = ["owner", "clinic_admin", "receptionist", "cashier", "nurse", "doctor", "lab_technician", "pharmacist",
  "inventory_officer", "discount_approver", "refund_approver", "register_import"] as const;
type Role = (typeof ROLES)[number];
const MATRIX_FILE = "tests/db/access-matrix.json";
const MATRIX_DOC = "docs/testing/access-matrix.md";

interface Fn { name: string; args: string[]; types: string[] }

/** Calls a command as a signed-in person and returns "OK:<json>" or the error code. Rolled back unless `commit`. */
async function attempt(user: string, fn: string, args: unknown[], commit = false): Promise<string> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("set local role authenticated");
    await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: user, role: "authenticated", aal: "aal2" })]);
    const r = await client.query<{ r: unknown }>(`select public.${fn}(${args.map((_, i) => `$${i + 1}`).join(", ")}) as r`, args);
    await client.query(commit ? "commit" : "rollback");
    return `OK:${JSON.stringify(r.rows[0]?.r ?? null)}`;
  } catch (error) {
    await client.query("rollback");
    return (error as Error).message;
  } finally {
    client.release();
  }
}

/** Inputs that pass the first checks, so a call reaches the permission check rather than stopping at "bad input". */
const TEXT: Record<string, string> = {
  "request_adjustment.p_kind": "discount", "request_credit_refund.p_method": "cash", "set_member_status.p_status": "active", "record_report_export.p_report": "volume",
  "record_report_export.p_format": "xlsx", "export_patient_record.p_reason": "patient_request",
  "create_import_batch.p_kind": "spreadsheet", "decide_import_row.p_decision": "skip", "review_import_row.p_action": "reject",
};

let a: Awaited<ReturnType<typeof runClinicDay>>;
let b: Awaited<ReturnType<typeof createClinic>>;
let people: Record<Role, string>;
let suspended: string;
let outsider: string;
let fns: Fn[];
let candidates: Record<string, string[]>;
let rowVersionSql: string;
let tenantTables: string[];
let aIds: Set<string>;
let leftBehind: { expense: string; bill: string; writeOff: string };

const rowVersionOf = async (id: string) =>
  (await asSuperuser<{ rv: number }>(rowVersionSql, [id])).rows[0]?.rv ?? 1;

/** The arguments for one call: real ids of clinic A (or random ones), plausible values for the rest. */
async function argsFor(f: Fn, org: string, opts: { real: boolean; pick?: Record<string, number>; ids?: Record<string, string[]> }) {
  const ids = { ...candidates, ...opts.ids };
  const values: unknown[] = [];
  let firstRecord: string | null = null;
  for (const [i, name] of f.args.entries()) {
    const type = f.types[i]!;
    let v: unknown;
    if (name === "p_organization_id") v = org;
    else if (name === "p_idempotency_key") v = key();
    else if (type === "uuid") v = (opts.real ? ids[name]?.[opts.pick?.[name] ?? 0] : undefined) ?? randomUUID();
    else if (type === "uuid[]") v = (opts.real ? ids[name] : undefined) ?? [randomUUID()];
    else if (name === "p_row_version") v = firstRecord && opts.real ? await rowVersionOf(firstRecord) : 1;
    else if (type === "text") v = TEXT[`${f.name}.${name}`] ?? "x";
    else if (type === "text[]") v = ["x"];
    else if (["integer", "bigint", "numeric"].includes(type)) v = 1;
    else if (type === "boolean") v = false;
    else if (type === "date") v = new Date().toISOString().slice(0, 10);
    else if (type === "timestamp with time zone") v = new Date().toISOString();
    else if (type === "jsonb") v = "{}";
    else throw new Error(`no test value for ${type}`);
    if (type === "uuid" && name !== "p_organization_id" && !firstRecord) firstRecord = v as string;
    values.push(v);
  }
  return values;
}

/** One call per alternative record (an item id may be a lab item, a stock item or an invoice line). */
function picks(f: Fn, ids = candidates): Record<string, number>[] {
  const out: Record<string, number>[] = [{}];
  f.args.forEach((name, i) => {
    if (f.types[i] === "uuid") (ids[name] ?? []).slice(1).forEach((_, k) => out.push({ [name]: k + 1 }));
  });
  return out;
}

const code = (result: string) => (result.startsWith("OK:") ? "OK" : result);
/** "Not allowed" and "not found" are both a refusal; which one a stranger gets is noted in TD-160. */
// A command granted to the service key only (set_message_sender) is refused by PostgreSQL itself: a refusal too.
const refusal = (result: string) =>
  (["PERMISSION_DENIED", "NOT_FOUND"].includes(result) || result.startsWith("permission denied for function ") ? "REFUSED" : code(result));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const leaks = (result: string) => result.startsWith("OK:") && ([...aIds].some((id) => result.includes(id)) || result.includes("Synthia"));

beforeAll(async () => {
  a = await runClinicDay("Sweep-A");
  const admin = await addStaff(a.owner, a.org, ["clinic_admin"], "Admin Sweep");
  const discount = await addStaff(a.owner, a.org, ["discount_approver"], "Remises Sweep");
  const refund = await addStaff(a.owner, a.org, ["refund_approver"], "Rembours Sweep");
  const pharmacist = await addStaff(a.owner, a.org, ["pharmacist"], "Pharmacien Sweep");
  const importer = await addStaff(a.owner, a.org, ["register_import"], "Registres Sweep");
  people = { owner: a.owner, clinic_admin: admin.user, receptionist: a.reception.user, cashier: a.cashier.user, nurse: a.nurse.user,
    doctor: a.doctor.user, lab_technician: a.lab.user, pharmacist: pharmacist.user, inventory_officer: a.store.user, discount_approver: discount.user,
    refund_approver: refund.user, register_import: importer.user };

  // A colleague with every role leaves pending requests behind (expense, supplier bill, stock write-off) and is then suspended.
  const leaver = await addStaff(a.owner, a.org, ROLES.filter((r) => r !== "owner"), "Ancien Collègue");
  const pending = await call(leaver.user,
    "select public.create_expense($1, $2, $3, 'Fournitures de bureau', 2500, current_date, null, $4) as r",
    [a.org, a.facility, a.expenseCategory, key()]);
  const supplier = await call(leaver.user, "select public.save_supplier($1, null, null, 'Pharma Test SARL', null, null, false, $2) as r",
    [a.org, key()]);
  const bill = await call(leaver.user,
    "select public.create_supplier_bill($1, $2, $3, 'FAC-001', $4, 'Gants', 12000, current_date, current_date + 30, $5) as r",
    [a.org, a.facility, supplier.id, a.expenseCategory, key()]);
  const lot = (await asSuperuser<{ id: string }>("select id from stock_lots where organization_id = $1", [a.org])).rows[0]!.id;
  const writeOff = await call(leaver.user, "select public.request_stock_adjustment($1, $2, $3, -1, 'damaged', 'Boîte abîmée', $4) as r",
    [a.org, a.pharmacy, lot, key()]);
  const count = await call(leaver.user, "select public.start_stock_count($1, $2, null, $3) as r", [a.org, a.pharmacy, key()]);
  leftBehind = { expense: pending.id, bill: bill.id, writeOff: writeOff.id };
  await asUser(a.owner, "select public.set_member_status($1, $2, 'suspended', $3)", [a.org, leaver.membership, key()]);
  suspended = leaver.user;

  // The side records too (allergy, contacts, insurance, chronic follow-up, department, specialty, leave, purchase order),
  // so their tables and commands are swept with real rows.
  await call(a.nurse.user, "select public.add_background_item($1, $2, 'allergy', 'Pénicilline', 'Urticaire', null, null, 'drug', 'severe', $3) as r",
    [a.org, a.patient, key()]);
  const contacts = await call(a.reception.user, "select public.set_patient_emergency_contacts($1, $2, 1, $3, $4) as r",
    [a.org, a.patient, JSON.stringify([{ full_name: "Marie Testa", relationship: "parent", phone: "+237699111222" }]), key()]);
  await call(a.reception.user, "select public.set_patient_insurance($1, $2, $3, $4, $5) as r", [a.org, a.patient, contacts.row_version,
    JSON.stringify([{ insurer_name: "Assurance Test SA", policy_number: "POL-001", policy_holder: "Employeur Test", coverage_percent: 80,
      valid_until: "2027-12-31" }]), key()]);
  const chronic = await call<{ chronic: { id: string }[] }>(a.doctor.user,
    "select public.enrol_chronic($1, $2, $3, 'hypertension', null, null, 30, $4) as r", [a.org, a.patient, a.facility, key()]);
  const department = await call<{ department_id: string }>(a.owner, "select public.create_department($1, $2, 'Médecine générale', $3) as r", [a.org, a.facility, key()]);
  const specialty = await call<{ specialty_id: string }>(a.owner, "select public.create_specialty($1, 'Médecine interne', $2) as r", [a.org, key()]);
  await asUser(a.owner, "select public.set_member_specialties($1, $2, $3::uuid[], $4)", [a.org, a.doctor.membership, [specialty.specialty_id], key()]);
  // An appointment tomorrow at 10:00 in Douala, so the appointment commands always have a booked one (at any hour of the run).
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  await call(a.reception.user, "select public.book_appointment($1, $2, $3, $4, $5, 'consultation', null, $6) as r",
    [a.org, a.facility, a.patient, a.doctor.membership, `${tomorrow}T09:00:00Z`, key()]);
  const leaveDay = new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 10);
  const timeOff = await call(a.reception.user, "select public.add_time_off($1, $2, $3, $4, $5, 'training', $6) as r",
    [a.org, a.facility, a.doctor.membership, leaveDay, leaveDay, key()]);
  const purchase = await call(a.store.user, "select public.save_purchase_order($1, null, null, $2, $3, null, 'Commande mensuelle', $4, $5) as r",
    [a.org, a.facility, supplier.id, JSON.stringify([{ item_id: a.item, quantity: 10, unit_cost_minor: 1500 }]), key()]);

  // A test cancelled after its bill was paid (TD-103): a credit with a refund due, for request_credit_refund.
  const creditPatient = await call<{ patient_id: string }>(a.reception.user,
    "select public.register_patient($1, $2, $3, 'Crédit', 'female', null, 30, '+237699000002', null, null, null, null, null, '[]', $4) as r",
    [a.org, a.facility, "Balayage", key()]);
  const creditVisit = await call(a.reception.user, "select public.check_in_patient($1, $2, $3, 'lab_only', 'normal', 'doctor', null, null, $4) as r",
    [a.org, a.facility, creditPatient.patient_id, key()]);
  const creditOrder = await call<{ items: { id: string; row_version: number }[] }>(a.lab.user,
    "select public.create_lab_order($1, $2, 'walk_in', null, null, false, $3, $4) as r", [a.org, creditVisit.id, [a.ge], key()]);
  const creditBill = (await asSuperuser<{ id: string; row_version: number }>(
    "select i.id, i.row_version from invoices i where i.visit_id = $1 and exists (select 1 from invoice_items it where it.invoice_id = i.id)",
    [creditVisit.id])).rows[0]!;
  const issuedCredit = await call<{ row_version: number }>(a.cashier.user, "select public.issue_invoice($1, $2, $3, $4) as r",
    [a.org, creditBill.id, creditBill.row_version, key()]);
  await call(a.cashier.user, "select public.record_payment($1, $2, $3, $4, $5) as r",
    [a.org, creditBill.id, issuedCredit.row_version, JSON.stringify([{ method: "cash", amount_minor: 2000 }]), key()]);
  await call(a.lab.user, "select public.cancel_lab_item($1, $2, $3, 'Patient parti', $4) as r",
    [a.org, creditOrder.items[0]!.id, creditOrder.items[0]!.row_version, key()]);

  // Import batches (02.12): a spreadsheet with one staged line, register photos with one page and one typed line.
  const sheet = await call(a.owner, "select public.create_import_batch($1, $2, 'spreadsheet', 'registre.xlsx', $3) as r", [a.org, a.facility, key()]);
  const staged = await call<{ rows: { id: string }[] }>(a.owner, "select public.stage_import_rows($1, $2, $3, $4) as r", [a.org, sheet.id,
    JSON.stringify([{ line: 2, record: { family_name: "Ndzi", given_names: "Import Balayage", sex: "female", estimated_age_years: 40,
      legacy_register_number: "B-77" } }]), key()]);
  // Reviewing photos needs both bulk import and reading patient documents: here a clinic admin who is also a doctor.
  const reviewer = (await addStaff(a.owner, a.org, ["clinic_admin", "doctor"], "Relecture Sweep")).user;
  const photos = await call(reviewer, "select public.create_import_batch($1, $2, 'photos', null, $3) as r", [a.org, a.facility, key()]);
  const pageId = randomUUID();
  await asUser(reviewer, "insert into storage.objects (bucket_id, name, owner, metadata) values ('clinic-files', $1, auth.uid(), $2)",
    [`org/${a.org}/imports/${photos.id}/${pageId}.jpg`, JSON.stringify({ mimetype: "image/jpeg", size: 2048 })]);
  await call(reviewer, "select public.add_import_page($1, $2, $3, 'Livre 1', '12', $4) as r", [a.org, photos.id, pageId, key()]);
  const typed = await call(reviewer, "select public.add_page_row($1, $2, $3, $4) as r", [a.org, pageId,
    JSON.stringify({ family_name: "Abena", given_names: "Page Balayage", sex: "male", estimated_age_years: 30, legacy_register_number: "P-12" }), key()]);

  b = await createClinic("Sweep-B");
  await asUser(b.owner, "select public.set_member_roles($1, $2, $3, $4)", [b.org, b.ownerMembership, [...ROLES], key()]);
  outsider = await createUser("Personne Extérieure");

  const ids = async (sql: string) => (await asSuperuser<{ id: string }>(sql, [a.org])).rows.map((r) => r.id);
  candidates = {
    p_visit_id: [a.visitId], p_patient_id: [a.patient], p_invoice_id: [a.consultInvoice, a.labInvoice], p_note_id: [a.note],
    p_facility_id: [a.facility], p_session_id: [a.session], p_expense_id: [a.expense, pending.id], p_receipt_id: [a.receipt],
    p_adjustment_id: [a.discountRequest, a.refundRequest, writeOff.id], p_bill_id: [bill.id], p_count_id: [count.id],
    p_supplier_id: [supplier.id], p_service_id: [a.consultation, a.geService], p_test_id: [a.ge],
    p_test_ids: [a.ge], p_item_ids: [a.labItem], p_order_id: [a.order, purchase.id], p_enrolment_id: [chronic.chronic[0]!.id],
    p_department_id: [department.department_id], p_specialty_id: [specialty.specialty_id], p_specialty_ids: [specialty.specialty_id], p_time_off_id: [timeOff.id], p_location_id: [a.pharmacy], p_from_location_id: [a.pharmacy],
    p_to_location_id: [a.pharmacy], p_category_id: [a.expenseCategory, a.category],
    p_item_id: [a.labItem, a.item, ...(await ids("select id from invoice_items where organization_id = $1")),
      ...(await ids("select id from patient_background_items where organization_id = $1"))],
    p_lot_id: await ids("select id from stock_lots where organization_id = $1"),
    p_membership_id: [a.doctor.membership, a.cashier.membership], p_assigned_membership_id: [a.doctor.membership],
    p_follow_up_membership_id: [a.doctor.membership], p_follow_up_id: await ids("select id from follow_ups where organization_id = $1"),
    p_appointment_id: await ids("select id from appointments where organization_id = $1"),
    p_vital_signs_id: await ids("select id from vital_signs where organization_id = $1"),
    p_specimen_id: await ids("select id from lab_specimens where organization_id = $1"),
    p_credit_id: await ids("select id from invoice_credits where organization_id = $1"),
    p_batch_id: [sheet.id, photos.id], p_page_id: [pageId], p_row_id: [staged.rows[0]!.id, typed.id], p_row_ids: [staged.rows[0]!.id],
    p_patient_a: [a.patient], p_patient_b: [a.patient], p_keep_id: [a.patient], p_merge_id: [a.patient], p_user_id: [a.doctor.user],
  };

  fns = (await asSuperuser<Fn>(
    `select p.proname as name, p.proargnames[1:p.pronargs] as args,
            (select array_agg(format_type(t, null) order by i) from unnest(p.proargtypes) with ordinality u(t, i)) as types
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proargnames[1] = 'p_organization_id' order by p.proname collate "C"`)).rows;

  const withRowVersion = (await asSuperuser<{ t: string }>(
    `select c.table_name as t from information_schema.columns c where c.table_schema = 'public' and c.column_name = 'row_version'
     and exists (select 1 from information_schema.columns i where i.table_schema = 'public' and i.table_name = c.table_name
                 and i.column_name = 'id') order by 1`)).rows.map((r) => r.t);
  rowVersionSql = `select rv from (${withRowVersion.map((t) => `select row_version as rv from public.${t} where id = $1`).join(" union all ")}) x limit 1`;

  tenantTables = (await asSuperuser<{ t: string }>(
    `select c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'r'
       and exists (select 1 from pg_attribute x where x.attrelid = c.oid and x.attname = 'organization_id' and not x.attisdropped)
     order by 1`)).rows.map((r) => r.t);
  aIds = new Set();
  for (const t of tenantTables) {
    const hasId = (await asSuperuser("select 1 from information_schema.columns where table_schema = 'public' and table_name = $1 and column_name = 'id'", [t])).rowCount;
    if (hasId) for (const id of await ids(`select id::text as id from public.${t} where organization_id = $1`)) if (UUID.test(id)) aIds.add(id);
  }
}, 120000);

describe("the database is built so that clinics stay apart (10.03)", () => {
  it("every table has row security, and the app can write to none of them directly", async () => {
    const tables = await asSuperuser<{ t: string; rls: boolean; org: boolean }>(
      `select c.relname as t, c.relrowsecurity as rls,
              exists (select 1 from pg_attribute x where x.attrelid = c.oid and x.attname = 'organization_id' and not x.attisdropped) as org
       from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r', 'p')`);
    expect(tables.rows.filter((r) => !r.rls).map((r) => r.t)).toEqual([]);
    // The only tables without a clinic column: the clinics themselves, people's own profiles, the shared role catalogue
    // and the cleaned error log, which holds no clinic and no person (TD-016) and which nobody signed in can read.
    expect(tables.rows.filter((r) => !r.org).map((r) => r.t).sort()).toEqual(["app_errors", "organizations", "permissions", "profiles", "role_permissions"]);
    const views = await asSuperuser("select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('v', 'm')");
    expect(views.rowCount).toBe(0);
    const writes = await asSuperuser<{ t: string; p: string }>(
      `select table_name as t, privilege_type as p from information_schema.role_table_grants
       where table_schema = 'public' and grantee in ('authenticated', 'anon', 'PUBLIC')
         and privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')`);
    expect(writes.rows).toEqual([]);
    const anonReads = await asSuperuser("select 1 from information_schema.role_table_grants where table_schema = 'public' and grantee = 'anon'");
    expect(anonReads.rowCount).toBe(0);
  });

  it("every link between two clinic records includes the clinic, so a record can never point into another clinic", async () => {
    const loose = await asSuperuser<{ name: string }>(
      `select con.conname as name from pg_constraint con
       join pg_class src on src.oid = con.conrelid join pg_namespace n on n.oid = src.relnamespace
       where con.contype = 'f' and n.nspname = 'public'
         and exists (select 1 from pg_attribute x where x.attrelid = con.conrelid and x.attname = 'organization_id')
         and exists (select 1 from pg_attribute x where x.attrelid = con.confrelid and x.attname = 'organization_id')
         and not exists (select 1 from unnest(con.conkey) k join pg_attribute x on x.attrelid = con.conrelid and x.attnum = k
                         where x.attname = 'organization_id')
       order by 1`);
    // Staff roles point to the shared role catalogue, which has no clinic-specific roles (checked below).
    expect(loose.rows.map((r) => r.name)).toEqual(["membership_roles_role_id_fkey"]);
    const clinicRoles = await asSuperuser("select 1 from roles where organization_id is not null or not is_system");
    expect(clinicRoles.rowCount).toBe(0);
  });

  it("refuses a lab request line linked to another clinic's bill line (found by this sweep, fixed in 20270109000001)", async () => {
    // Clinic B bills a consultation; then try to point clinic A's lab line at B's bill line, even as the database owner.
    const service = await call(b.owner, "select public.create_service($1, 'Consultation', null, 'consultation', 3000, $2) as r", [b.org, key()]);
    const patient = await call<{ patient_id: string }>(b.owner,
      "select public.register_patient($1, $2, 'Test', 'Bravo', 'male', null, 40, null, null, null, null, null, null, '[]', $3) as r",
      [b.org, b.facility, key()]);
    const visit = await call(b.owner, "select public.check_in_patient($1, $2, $3, 'consultation', 'normal', 'doctor', null, null, $4) as r",
      [b.org, b.facility, patient.patient_id, key()]);
    let invoice = await call(b.owner, "select public.start_invoice($1, $2, $3) as r", [b.org, visit.id, key()]);
    invoice = await call(b.owner, "select public.add_invoice_item($1, $2, $3, $4, 1, $5) as r", [b.org, invoice.id, invoice.row_version, service.id, key()]);
    const bLine = (await asSuperuser<{ id: string }>("select id from invoice_items where invoice_id = $1", [invoice.id])).rows[0]!.id;
    await expect(asSuperuser("update lab_order_items set invoice_item_id = $1 where id = $2", [bLine, a.labItem])).rejects.toThrow(/foreign key/);
  });

  it("every command runs with fixed rights, is closed to signed-out visitors, and the helpers are out of reach", async () => {
    const bad = await asSuperuser<{ name: string }>(
      `select p.proname as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and (not p.prosecdef or not coalesce('search_path=""' = any(p.proconfig), false)
             or has_function_privilege('anon', p.oid, 'execute'))`);
    expect(bad.rows.map((r) => r.name)).toEqual([]);
    const schemas = await asSuperuser<{ private: boolean; anon_app: boolean }>(
      "select has_schema_privilege('authenticated', 'private', 'usage') as private, has_schema_privilege('anon', 'private', 'usage') as anon_app");
    expect(schemas.rows[0]).toEqual({ private: false, anon_app: false });
    expect(fns.length).toBeGreaterThan(150);
  });
});

describe("people outside the clinic (10.02, 10.03)", () => {
  it("are refused by every command, with the same answer whether or not the record exists", async () => {
    const callers: [string, string][] = [["no clinic", outsider], ["owner of another clinic", b.owner], ["suspended colleague", suspended]];
    const problems: string[] = [];
    for (const [who, user] of callers) {
      for (const f of fns) {
        for (const pick of picks(f)) {
          const real = await attempt(user, f.name, await argsFor(f, a.org, { real: true, pick }));
          const fake = await attempt(user, f.name, await argsFor(f, a.org, { real: false }));
          if (real.startsWith("OK:")) problems.push(`${who}: ${f.name} succeeded`);
          else if (refusal(real) !== refusal(fake)) problems.push(`${who}: ${f.name} says ${code(real)} for a real record, ${code(fake)} otherwise`);
        }
      }
    }
    expect(problems).toEqual([]);
  }, 120000);

  it("a suspended colleague can no longer withdraw the requests they left (found by this sweep, fixed in 20270109000002)", async () => {
    const version = (id: string) => rowVersionOf(id);
    for (const [fn, id] of [["cancel_expense", leftBehind.expense], ["cancel_supplier_bill", leftBehind.bill],
      ["cancel_stock_adjustment", leftBehind.writeOff]] as const) {
      expect(await attempt(suspended, fn, [a.org, id, await version(id), key()]), fn).toBe("PERMISSION_DENIED");
    }
  });

  it("cannot read a single row of the clinic's tables", async () => {
    const problems: string[] = [];
    for (const t of tenantTables) {
      for (const [who, user] of [["no clinic", outsider], ["owner of another clinic", b.owner], ["suspended colleague", suspended]] as const) {
        // Some tables are closed to the app altogether (read only through commands): that is "sees nothing" too.
        const seen = await asUser(user, `select 1 from public.${t} where organization_id = $1`, [a.org])
          .then((r) => r.rowCount ?? 0, (e: Error) => (/permission denied/.test(e.message) ? 0 : Promise.reject(e)));
        // A suspended person still sees their own staff record and roles (so the app can tell them), nothing else.
        const own = user === suspended && ["memberships", "membership_roles"].includes(t)
          ? (await asSuperuser(t === "memberships" ? "select 1 from memberships where user_id = $1"
            : "select 1 from membership_roles r join memberships m on m.id = r.membership_id where m.user_id = $1", [user])).rowCount ?? 0
          : 0;
        if (seen !== own) problems.push(`${who} sees ${seen} rows of ${t}`);
      }
      await expect(asUser(null, `select 1 from public.${t} limit 1`), t).rejects.toThrow(/permission denied/);
    }
    expect(problems).toEqual([]);
    // The sweep is only as good as the day's records: most clinic tables hold rows of clinic A.
    const filled: string[] = [];
    for (const t of tenantTables) {
      if ((await asSuperuser(`select 1 from public.${t} where organization_id = $1 limit 1`, [a.org])).rowCount) filled.push(t);
    }
    // 54 of 66 in December 2026; the empty ones are rare side records (merges, uploads, reversals…) each swept by its own tests.
    expect(filled.length, `empty: ${tenantTables.filter((t) => !filled.includes(t)).join(", ")}`).toBeGreaterThanOrEqual(54);
  });
});

describe("mixing another clinic's record ids into your own clinic (10.03)", () => {
  it("never reaches, shows or changes the other clinic's records", async () => {
    const fingerprint = async () => {
      const parts: string[] = [];
      for (const t of tenantTables) {
        const r = await asSuperuser<{ h: string }>(
          `select count(*) || ':' || coalesce(md5(string_agg(x::text, '|' order by x::text)), '') as h from public.${t} x where organization_id = $1`, [a.org]);
        parts.push(`${t}=${r.rows[0]!.h}`);
      }
      return parts;
    };
    const before = await fingerprint();
    // Clinic B's owner holds every role in B, and uses B's own clinic and site with A's patients, visits, invoices…
    const mixed = { p_facility_id: [(await asSuperuser<{ id: string }>("select id from facilities where organization_id = $1", [b.org])).rows[0]!.id, a.facility] };
    const problems: string[] = [];
    for (const f of fns) {
      const ids = { ...candidates, ...mixed };
      for (const pick of picks(f, ids)) {
        const result = await attempt(b.owner, f.name, await argsFor(f, b.org, { real: true, pick, ids: mixed }), true);
        if (leaks(result)) problems.push(`${f.name} returned clinic A's records`);
      }
    }
    expect(problems).toEqual([]);
    expect(await fingerprint()).toEqual(before); // and these calls were committed, not rolled back
  }, 120000);
});

describe("each role of the clinic (10.02)", () => {
  let matrix: Record<string, Role[]>;

  beforeAll(async () => {
    matrix = {};
    for (const f of fns) {
      const allowed: Role[] = [];
      for (const role of ROLES) {
        let through = false;
        for (const pick of picks(f)) {
          if (refusal(await attempt(people[role], f.name, await argsFor(f, a.org, { real: true, pick }))) !== "REFUSED") through = true;
        }
        if (through) allowed.push(role);
      }
      matrix[f.name] = allowed;
    }
  }, 120000);

  it("passes exactly the permission checks in the reviewed access matrix", () => {
    if (process.env.UPDATE_ACCESS_MATRIX) {
      writeFileSync(MATRIX_FILE, `${JSON.stringify(matrix, null, 1)}\n`);
      writeFileSync(MATRIX_DOC, matrixDoc(matrix));
    }
    // A change here means someone gained or lost access to a command: review it against docs/04, then run
    // `UPDATE_ACCESS_MATRIX=1 npm run test:db -- tests/db/access-sweep.test.ts` and commit both files.
    expect(matrix).toEqual(JSON.parse(readFileSync(MATRIX_FILE, "utf8")));
  });

  it("keeps the rules of docs/04 that matter most", () => {
    const only = (roles: Role[], commands: string[]) => {
      for (const c of commands) expect(matrix[c], c).toEqual(roles);
    };
    // Medical content: doctors and nurses only (the owner and the clinic admin do not read it).
    only(["nurse", "doctor"], ["get_patient_clinical", "open_visit_notes", "get_prescription", "get_note_document",
      "list_patient_lab_results", "record_vital_signs"]);
    only(["doctor"], ["sign_note", "start_amendment", "save_note_draft", "export_patient_record"]);
    // Lab work: lab technicians only.
    only(["lab_technician"], ["collect_lab_samples", "enter_lab_result", "list_lab_worklist"]);
    // UAT-46: the lab confirms normal results, a doctor the others (DOCTOR_CONFIRMS is checked in lab-flow-uat.test.ts).
    only(["doctor", "lab_technician"], ["validate_lab_result"]);
    only(["doctor"], ["list_lab_to_confirm"]);
    // Taking money: cashiers, and the owner, who does all non-clinical work (ADR 0006); approving and checking it:
    // the owner (and the approver roles for billing). An owner still cannot approve their own request (SELF_APPROVAL).
    only(["owner", "cashier"], ["record_payment", "open_cash_session", "issue_invoice", "start_invoice"]);
    // The day's register is the cashier's own, and only whoever opened a register closes it.
    only(["cashier"], ["close_cash_session"]);
    only(["owner"], ["reconcile_cash_session", "decide_expense", "decide_supplier_bill", "decide_stock_adjustment",
      "finance_statement", "transaction_register", "export_finance", "update_discount_settings"]);
    only(["owner", "discount_approver", "refund_approver"], ["decide_adjustment"]);
    // Staff and settings: owner and clinic admin.
    only(["owner", "clinic_admin"], ["add_staff_member", "invite_staff_member", "set_member_roles", "set_member_main_role", "update_clinic_profile",
      "update_security_settings", "setup_progress", "dismiss_setup_checklist"]);
    // No role reaches everything. The owner does all non-clinical work (ADR 0006), so reaches more than the others,
    // but none of the medical or lab commands above.
    for (const role of ROLES) {
      const reach = Object.values(matrix).filter((r) => r.includes(role)).length;
      expect(reach, role).toBeLessThan(fns.length * (role === "owner" ? 0.8 : 0.6));
    }
  });
});

const ROLE_LABEL: Record<Role, string> = { owner: "Owner", clinic_admin: "Admin", receptionist: "Recep.", cashier: "Cashier",
  nurse: "Nurse", doctor: "Doctor", lab_technician: "Lab", pharmacist: "Pharm.", inventory_officer: "Inventory", discount_approver: "Disc. appr.",
  refund_approver: "Refund appr.", register_import: "Reg. import" };

/** Rows the sweep cannot judge from one clinic day alone, and where their own tests are. */
const NOTES: Record<string, string> = {
  close_visit: "Checks the visit's state before the permission; the day's visit is already closed, so every role stops at the state check. Who may close: `followups-closure.test.ts`.",
  dashboard_summary: "Every member, by design: each sees only the tiles of their own role (`dashboard.test.ts`).",
  today_trends: "Every member, by design: each gets only the figures of their own role; money is the whole site's only with `finance.reports.read` (`today-trends.test.ts`).",
  list_services: "Every member: prices are shown wherever a service is chosen.",
  list_service_prices: "Every member: prices are shown wherever a service is chosen.",
  list_lab_tests: "Every member: the test list is shown wherever a test is requested.",
  list_lab_services_without_test: "Every member: the test list flags priced lab services with no test (UAT-48).",
  cancel_stock_adjustment: "Only the person who asked; here that was the suspended colleague, so nobody may.",
  cancel_stock_count: "Only the person who started it; here that was the suspended colleague, so nobody may.",
  cancel_supplier_bill: "Only the person who asked; here that was the suspended colleague, so nobody may.",
  dismiss_possible_duplicate: "Needs two similar patients; the day has one. Covered in `patient-documents-merge.test.ts`.",
  open_patient_document: "Needs an uploaded file; covered in `patient-documents-merge.test.ts`.",
  return_dispensed: "Needs medicine given out; the day has none. Pharmacy keeper and nurses: `pharmacy-dispensing.test.ts`.",
  cancel_counter_sale: "Needs a counter sale; the day has none. Pharmacy keeper and nurses: `counter-sales.test.ts`.",
  hand_over_counter_sale: "Needs a paid counter sale; the day has none. Pharmacy keeper and nurses: `counter-sales.test.ts`.",
  return_counter_sale: "Needs a counter sale handed over; the day has none. Pharmacy keeper and nurses: `counter-sales.test.ts`.",
  get_counter_bill: "Needs a counter bill; the day has none. Cashier and billing readers: `counter-sales.test.ts`.",
  get_patient_bill: "Needs a bill without a visit; the day has none. Cashier and billing readers: `patient-bills.test.ts`.",
  get_message_sender: "Every member: whose name the patient messages carry (no ids or keys). `message-consent.test.ts`.",
  set_message_sender: "Nobody signed in: the service key only (QlinicPal staff). `message-consent.test.ts`.",
  mark_message_sent: "Needs a reminder due; the day has none (no patient agreed to messages). Reception, nurses and doctors: `message-sending.test.ts`.",
  undo_message_sent: "Needs a reminder marked today; the day has none. Reception, nurses and doctors: `message-sending.test.ts`.",
};

function matrixDoc(m: Record<string, Role[]>): string {
  const head = `| Command | ${ROLES.map((r) => ROLE_LABEL[r]).join(" | ")} | Note |\n|---|${ROLES.map(() => "---").join("|")}|---|\n`;
  const rows = Object.entries(m).map(([f, roles]) =>
    `| \`${f}\` | ${ROLES.map((r) => (roles.includes(r) ? "✓" : "")).join(" | ")} | ${NOTES[f] ?? ""} |`).join("\n");
  return `# Access matrix: which role can use each server command

Generated by \`tests/db/access-sweep.test.ts\` (Epic 10, 10.02). Do not edit by hand: run
\`UPDATE_ACCESS_MATRIX=1 npm run test:db -- tests/db/access-sweep.test.ts\` after a reviewed change, and commit this file
with \`tests/db/access-matrix.json\`.

Each command was called with the real records of a clinic that has just run a full day, by one person per role.
✓ means the role can use the command on those records. It may still be refused for an ordinary reason: a record in
the wrong state, or a missing field. A blank means the database refused: \`PERMISSION_DENIED\`, or \`NOT_FOUND\` when
the record is not theirs to act on (only the author signs a note; only the person who asked can withdraw a request;
a cashier sees only their own register). People with no clinic, suspended staff and other clinics are refused
everywhere (not shown).

The rules behind this table are in \`docs/04-Roles-and-Permissions.md\`.

${head}${rows}
`;
}
