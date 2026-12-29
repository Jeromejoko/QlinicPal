import { randomUUID } from "node:crypto";
import pg from "pg";

const adminUrl = new URL(process.env.TEST_DATABASE_ADMIN_URL ?? "postgres://postgres@127.0.0.1:54329/postgres");
adminUrl.pathname = "/qlinicpal_test";

/**
 * The clinic's calendar day (YYYY-MM-DD), `offset` days from today. Test clinics are in Africa/Douala (UTC+1), so between
 * 23:00 and 00:00 UTC this is already the next day: never use the UTC date for "today" in a test.
 */
export const clinicDay = (offset = 0) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Douala" }).format(new Date(Date.now() + offset * 86400000));

export const pool = new pg.Pool({ connectionString: adminUrl.toString(), max: 4 });

/** Run SQL as the database owner (bypasses RLS). Only for test setup and inspection. */
export async function asSuperuser<T extends pg.QueryResultRow = pg.QueryResultRow>(
  sql: string,
  params: unknown[] = [],
): Promise<pg.QueryResult<T>> {
  return pool.query<T>(sql, params);
}

/** Create a synthetic sign-in account; returns its user id. */
export async function createUser(fullName: string): Promise<string> {
  const id = randomUUID();
  await pool.query("insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)", [
    id,
    `${id}@example.test`,
    { full_name: fullName },
  ]);
  return id;
}

/**
 * Run SQL exactly as the app would for a signed-in user: role `authenticated`, JWT `sub` = userId.
 * Pass userId null to act as an anonymous (signed-out) visitor.
 */
export async function asUser<T extends pg.QueryResultRow = pg.QueryResultRow>(
  userId: string | null,
  sql: string,
  params: unknown[] = [],
): Promise<pg.QueryResult<T>> {
  return runAs<T>(userId, "aal2", sql, params);
}

/**
 * Same as asUser, but signed in with a password only (no second factor, "aal1"): sensitive permissions do not count
 * (docs/feature-specs/01.05-second-factor-idle-sign-out.md). asUser stands for a fully confirmed sign-in.
 */
export async function asUserWithoutSecondFactor<T extends pg.QueryResultRow = pg.QueryResultRow>(
  userId: string,
  sql: string,
  params: unknown[] = [],
): Promise<pg.QueryResult<T>> {
  return runAs<T>(userId, "aal1", sql, params);
}

async function runAs<T extends pg.QueryResultRow>(
  userId: string | null,
  aal: "aal1" | "aal2",
  sql: string,
  params: unknown[],
): Promise<pg.QueryResult<T>> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(`set local role ${userId ? "authenticated" : "anon"}`);
    await client.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify(userId ? { sub: userId, role: "authenticated", aal } : { role: "anon" }),
    ]);
    const result = await client.query<T>(sql, params);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

export const key = (): string => `test-${randomUUID()}`;

/** Create a clinic owned by a new user; returns ids. */
export async function createClinic(label: string) {
  const owner = await createUser(`Owner ${label}`);
  const slug = `clinic-${label.toLowerCase()}-${randomUUID().slice(0, 8)}`;
  const { rows } = await asUser<{ r: { organization_id: string; facility_id: string; membership_id: string } }>(
    owner,
    "select public.create_organization($1, $2, $3, $4, $5) as r",
    [`Clinique ${label}`, slug, `${label} Centre`, label.replace(/[^A-Za-z0-9]/g, "").slice(0, 4).toUpperCase(), key()],
  );
  const r = rows[0]!.r;
  // Most tests were written with 20-minute appointments; new clinics default to 30 (reception-booking.md), tested there.
  await asSuperuser("update organizations set appointment_slot_minutes = 20 where id = $1", [r.organization_id]);
  return { owner, slug, org: r.organization_id, facility: r.facility_id, ownerMembership: r.membership_id };
}

export async function addStaff(actor: string, org: string, roles: string[], name = "Staff") {
  const user = await createUser(name);
  const { rows } = await asUser<{ r: { membership_id: string } }>(
    actor,
    "select public.add_staff_member($1, $2, $3, $4) as r",
    [org, user, roles, key()],
  );
  return { user, membership: rows[0]!.r.membership_id };
}

/** Imaging check-in is off for every clinic until Settings turns it on (ADR 0012). */
export const turnImagingOn = (org: string) => asSuperuser(
  `update organizations set queue_services = (select jsonb_agg(case when e ->> 'service' = 'imaging' then e || '{"enabled": true}' else e end order by n)
     from jsonb_array_elements(queue_services) with ordinality x(e, n)) where id = $1`, [org]);

/** A pharmacy visit as made before check-in stopped offering it (P-001): still opened and finished. */
export const oldPharmacyVisit = (org: string, facility: string, patient: string, by: string) => asSuperuser<{ id: string; label: string }>(
  `insert into visits (organization_id, facility_id, patient_id, ticket_number, ticket_date, visit_type, priority, waiting_for, service, created_by)
   select $1, $2, $3, private.next_number($1, $2, 'visit_ticket', d.today::text), d.today, 'pharmacy_only', 'normal', 'pharmacy', 'pharmacy', $4
   from (select (now() at time zone 'Africa/Douala')::date as today) d
   returning id, service_prefix || '-' || lpad(service_number::text, 3, '0') as label`, [org, facility, patient, by]).then((r) => r.rows[0]!);

/** Run SQL as the Supabase service role, which only server functions hold. */
export async function asServiceRole<T extends pg.QueryResultRow = pg.QueryResultRow>(
  sql: string,
  params: unknown[] = [],
): Promise<pg.QueryResult<T>> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("set local role service_role");
    await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "service_role" })]);
    const result = await client.query<T>(sql, params);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

export async function invite(actor: string, org: string, roles: string[], name = "Invitee") {
  const user = await createUser(name);
  const { rows } = await asUser<{ r: { membership_id: string } }>(
    actor,
    "select public.invite_staff_member($1, $2, $3, $4) as r",
    [org, user, roles, key()],
  );
  return { user, membership: rows[0]!.r.membership_id };
}

/**
 * UAT-50: a test needs a price before the lab can order it. Tests that are not about billing give their lab tests
 * a free price (0): like "no price" before, a free test adds no bill line.
 */
export async function makeLabTestFree(testId: string): Promise<void> {
  await asSuperuser(
    `with t as (select t.id, t.organization_id, t.name from public.lab_tests t where t.id = $1),
          s as (insert into public.services (organization_id, name, category)
                select organization_id, name || ' ' || left(id::text, 8), 'laboratory' from t returning id, organization_id),
          p as (insert into public.service_prices (organization_id, service_id, amount_minor, currency)
                select s.organization_id, s.id, 0, o.default_currency from s join public.organizations o on o.id = s.organization_id)
     update public.lab_tests l set service_id = (select id from s) where l.id = $1`, [testId]);
}

// 03.08d payment gate: tests about something else pass a visit's or a lab request's gate the way the data migration
// does (before_gate), leaving bills and versions untouched. tests/db/payment-gate.test.ts covers the gate itself.
export async function passGate(visitId: string): Promise<void> {
  await passGateRow(visitId, null);
}

// ADR 0018: a sample also needs the request checked in; set here directly, as the data migration does.
export async function passLabGate(orderId: string): Promise<void> {
  const r = await asSuperuser<{ visit_id: string; gate_outcome: string | null }>(
    "select visit_id, gate_outcome from lab_orders where id = $1", [orderId]);
  if (r.rows[0]!.gate_outcome === null) await passGateRow(r.rows[0]!.visit_id, orderId);
  await asSuperuser(`with w as (select set_config('app.lab_check_in_write', 'on', true) as x)
    update lab_orders o set checked_in_at = now() from w where o.id = $1 and w.x = 'on' and o.checked_in_at is null`, [orderId]);
}

/** ADR 0018: check a lab request in as staff do. `extra`: the payment taken, or the reason it goes on unpaid. */
export async function checkInLab<T = { id: string; row_version: number; board_stage: string }>(user: string, org: string, orderId: string,
  extra: { payment?: object; reason?: string; note?: string; idempotencyKey?: string; version?: number } = {}): Promise<T> {
  const version = extra.version
    ?? (await asSuperuser<{ row_version: number }>("select row_version from lab_orders where id = $1", [orderId])).rows[0]!.row_version;
  const r = await asUser<{ r: T }>(user, "select public.check_in_lab_order($1,$2,$3,$4,$5,$6,$7) as r", [org, orderId, version,
    extra.payment ? JSON.stringify(extra.payment) : null, extra.reason ?? null, extra.note ?? null, extra.idempotencyKey ?? key()]);
  return r.rows[0]!.r;
}

async function passGateRow(visitId: string, orderId: string | null): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('app.gate_migrating', 'on', true)");
    await client.query(
      `insert into payment_decisions (organization_id, facility_id, visit_id, lab_order_id, outcome, source, currency)
       select v.organization_id, v.facility_id, v.id, $2, 'before_gate', 'migration', 'XAF' from visits v
       where v.id = $1 and ($2::uuid is not null or v.gate_outcome is null)`, [visitId, orderId]);
    await client.query("commit");
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
  }
}
