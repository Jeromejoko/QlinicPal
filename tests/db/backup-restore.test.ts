import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asSuperuser, asUser, createUser, key, pool } from "./helpers";
import { runClinicDay } from "./fixtures/clinic-day";

/*
 * 10.10: a backup can be restored. A full clinic day is recorded, the whole database is copied with pg_dump (the tool
 * behind Supabase's own backups and `supabase db dump`), and the copy is restored into an empty database. Then the
 * restored database must be the same, record for record, and must still work: same rules, same answers, the audit
 * chain still intact, numbering that carries on without reusing a number. Synthetic data only.
 * The steps for a real restore are in docs/runbooks/backup-restore.md.
 */
const RESTORED = "qlinicpal_restore";
const source = new URL(process.env.TEST_DATABASE_ADMIN_URL ?? "postgres://postgres@127.0.0.1:54329/postgres");
source.pathname = "/qlinicpal_test";
const target = new URL(source);
target.pathname = `/${RESTORED}`;
const admin = new URL(source);
admin.pathname = "/postgres";
// The PostgreSQL tools must match the server's version; CI installs them (see .github/workflows/ci.yml).
const tool = (name: string) => (process.env.PG_BIN ? join(process.env.PG_BIN, name) : name);

let restored: pg.Pool;
let day: Awaited<ReturnType<typeof runClinicDay>>;
let dir: string;
const facts: string[] = [];

/** Same as asUser, on the restored database. */
async function asUserRestored<T extends pg.QueryResultRow>(userId: string, sql: string, args: unknown[] = []) {
  const client = await restored.connect();
  try {
    await client.query("begin");
    await client.query("set local role authenticated");
    await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: userId, role: "authenticated", aal: "aal2" })]);
    const r = await client.query<T>(sql, args);
    await client.query("commit");
    return r;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

/** A fingerprint of every table's content and of every rule, command, trigger and grant, for one database. */
async function fingerprint(q: (sql: string) => Promise<pg.QueryResult>) {
  const tables = (await q(`select schemaname as s, tablename as t from pg_tables
      where schemaname not in ('pg_catalog', 'information_schema') order by 1, 2`)).rows as { s: string; t: string }[];
  const content: Record<string, string> = {};
  for (const { s, t } of tables) {
    const r = await q(`select count(*)::int as n, md5(coalesce(string_agg(x::text, '|' order by x::text), '')) as h
      from "${s}"."${t}" x`);
    content[`${s}.${t}`] = `${r.rows[0].n} ${r.rows[0].h}`;
  }
  const rules = (await q(`select
      (select md5(string_agg(format('%s.%s %s', n.nspname, c.relname, c.relrowsecurity), ',' order by n.nspname, c.relname))
         from pg_class c join pg_namespace n on n.oid = c.relnamespace where c.relkind = 'r' and n.nspname in ('public', 'private')) as rls,
      (select md5(string_agg(format('%s %s %s %s %s', schemaname, tablename, policyname, cmd, qual), ',' order by schemaname, tablename, policyname))
         from pg_policies) as policies,
      (select md5(string_agg(pg_get_functiondef(p.oid) || coalesce(array_to_string(p.proacl, ','), ''), ',' order by p.oid::regprocedure::text))
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'private') and p.prokind = 'f') as commands,
      (select md5(string_agg(format('%s %s', tgrelid::regclass, pg_get_triggerdef(oid)), ',' order by tgrelid::regclass::text, tgname))
         from pg_trigger where not tgisinternal) as triggers,
      (select md5(string_agg(g, ',' order by g)) from (select format('%s %s %s %s', grantee, table_schema, table_name, privilege_type) as g
         from information_schema.role_table_grants where table_schema in ('public', 'private')) x) as grants`)).rows[0];
  return { content, rules };
}

beforeAll(async () => {
  day = await runClinicDay("Backup");
  dir = mkdtempSync(join(tmpdir(), "qlinicpal-backup-"));
  const file = join(dir, "clinic.dump");
  let start = Date.now();
  execFileSync(tool("pg_dump"), ["--format=custom", "--file", file, source.toString()], { stdio: "pipe" });
  facts.push(`backup: ${(statSync(file).size / 1024).toFixed(0)} kB in ${Date.now() - start} ms`);

  const a = new pg.Client({ connectionString: admin.toString() });
  await a.connect();
  await a.query(`drop database if exists ${RESTORED} with (force)`);
  await a.query(`create database ${RESTORED}`);
  await a.end();
  start = Date.now();
  execFileSync(tool("pg_restore"), ["--exit-on-error", "--single-transaction", "--dbname", target.toString(), file], { stdio: "pipe" });
  facts.push(`restore: ${Date.now() - start} ms`);
  restored = new pg.Pool({ connectionString: target.toString(), max: 2 });
}, 120000);

afterAll(async () => {
  console.log(`Backup and restore of the test database\n${facts.join("\n")}`);
  await restored?.end();
  const a = new pg.Client({ connectionString: admin.toString() });
  await a.connect();
  await a.query(`drop database if exists ${RESTORED} with (force)`);
  await a.end();
  if (dir) rmSync(dir, { recursive: true, force: true });
  await pool.end();
});

describe("a backup of the database can be restored (10.10)", () => {
  it("the restored copy holds every record, rule and command of the original, unchanged", async () => {
    const before = await fingerprint((sql) => pool.query(sql));
    const after = await fingerprint((sql) => restored.query(sql));
    expect(Object.keys(after.content).length).toBe(Object.keys(before.content).length);
    for (const [table, value] of Object.entries(before.content)) expect(after.content[table], table).toBe(value);
    expect(after.rules).toEqual(before.rules);
    facts.push(`${Object.keys(before.content).length} tables compared, ${Object.values(before.content)
      .reduce((n, v) => n + Number(v.split(" ")[0]), 0)} rows`);
  });

  it("the audit chain is still intact, so the history can still be trusted", async () => {
    const r = await restored.query<{ ok: boolean }>("select private.verify_audit_chain($1) as ok", [day.org]);
    expect(r.rows[0]!.ok).toBe(true);
  });

  it("staff get the same answers from the restored copy, and strangers still get nothing", async () => {
    const sql = "select public.get_patient_clinical($1, $2) as r";
    const original = (await asUser<{ r: unknown }>(day.doctor.user, sql, [day.org, day.patient])).rows[0]!.r;
    const copy = (await asUserRestored<{ r: unknown }>(day.doctor.user, sql, [day.org, day.patient])).rows[0]!.r;
    expect(copy).toEqual(original);
    const bill = "select public.get_patient_billing($1, $2) as r";
    expect((await asUserRestored<{ r: unknown }>(day.cashier.user, bill, [day.org, day.patient])).rows[0]!.r)
      .toEqual((await asUser<{ r: unknown }>(day.cashier.user, bill, [day.org, day.patient])).rows[0]!.r);

    const stranger = await createUser("Personne Extérieure");
    await restored.query("insert into auth.users (id, email) values ($1, $2)", [stranger, `${stranger}@example.test`]);
    await expect(asUserRestored(stranger, sql, [day.org, day.patient])).rejects.toThrow(/PERMISSION_DENIED|NOT_FOUND/);
    await expect(asUserRestored(stranger, bill, [day.org, day.patient])).rejects.toThrow(/PERMISSION_DENIED|NOT_FOUND/);
    // The app has no direct access to the patients table, in the copy as in the original.
    await expect(asUserRestored(stranger, "select count(*) from patients")).rejects.toThrow(/permission denied/);
  });

  it("work carries on after a restore: new records get the next number, never one already used", async () => {
    const register = `select public.register_patient($1, $2, 'Essomba', 'Après Restauration', 'male', '1985-01-01', null,
      '+237699000999', null, null, null, null, null, '[]', $3) as r`;
    const r = await asUserRestored<{ r: { patient_id: string } }>(day.reception.user, register, [day.org, day.facility, key()]);
    const numbers = await restored.query<{ patient_number: string }>(
      "select patient_number from patients where organization_id = $1 order by created_at", [day.org]);
    const all = numbers.rows.map((x) => x.patient_number);
    expect(new Set(all).size).toBe(all.length);
    const added = await restored.query<{ patient_number: string }>("select patient_number from patients where id = $1", [r.rows[0]!.r.patient_id]);
    expect(all.at(-1)).toBe(added.rows[0]!.patient_number);
    // The new action is recorded in the audit chain, which still verifies.
    expect((await restored.query<{ ok: boolean }>("select private.verify_audit_chain($1) as ok", [day.org])).rows[0]!.ok).toBe(true);
    // And the original database is untouched by what happened in the copy.
    expect((await asSuperuser<{ n: number }>("select count(*)::int as n from patients where organization_id = $1", [day.org])).rows[0]!.n)
      .toBe(all.length - 1);
  });
});
