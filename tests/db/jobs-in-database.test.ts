import { afterAll, describe, expect, it } from "vitest";
import { asServiceRole, asSuperuser, asUser, createClinic, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Scheduled jobs in the database (docs/feature-specs/jobs-in-database.md). The test database has no pg_cron, pg_net
// or Vault: the migration schedules nothing here, and the reminder request says what is missing. Inside a rolled-back
// transaction, stand-ins for Vault and pg_net check the request it makes. No real address or key is used.
const request = () => asSuperuser<{ r: { status: string; missing?: string; request_id?: number } }>(
  "select private.request_reminder_sending() as r").then((r) => r.rows[0]!.r);

describe("jobs in the database", () => {
  it("does nothing while pg_net and Vault are missing", async () => {
    expect(await request()).toEqual({ status: "not_set_up", missing: "extensions" });
  });

  it("schedules nothing where pg_cron is missing, and the closing function is still there", async () => {
    const cron = await asSuperuser<{ n: string | null }>("select to_regnamespace('cron')::text as n");
    expect(cron.rows[0]!.n).toBeNull();
    const fn = await asSuperuser<{ f: string | null }>("select to_regprocedure('public.close_stale_visits()')::text as f");
    expect(fn.rows[0]!.f).toBe("close_stale_visits()");
  });

  it("is not callable by staff or the browser keys", async () => {
    const c = await createClinic("Jobs");
    await expect(asUser(c.owner, "select private.request_reminder_sending()")).rejects.toThrow(/permission denied/);
    await expect(asUser(null, "select private.request_reminder_sending()")).rejects.toThrow(/permission denied/);
    await expect(asServiceRole("select private.request_reminder_sending()")).rejects.toThrow(/permission denied/);
  });

  it("waits for both Vault secrets, then asks send-reminders with the service key", async () => {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query(`create schema vault; create schema net;
        create table vault.decrypted_secrets (name text primary key, decrypted_secret text);
        create table net.calls (id bigserial primary key, url text, body jsonb, headers jsonb, timeout integer);
        create function net.http_post(url text, body jsonb, params jsonb default '{}', headers jsonb default '{}',
                                      timeout_milliseconds integer default 5000) returns bigint
          language sql as $$ insert into net.calls (url, body, headers, timeout)
                             values (url, body, headers, timeout_milliseconds) returning id $$;`);
      const run = () => client.query<{ r: Record<string, unknown> }>("select private.request_reminder_sending() as r")
        .then((r) => r.rows[0]!.r);
      expect(await run()).toEqual({ status: "not_set_up", missing: "vault_secrets" });
      await client.query("insert into vault.decrypted_secrets values ('qlinicpal_project_url', 'https://example.test/')");
      expect(await run()).toEqual({ status: "not_set_up", missing: "vault_secrets" });
      await client.query("insert into vault.decrypted_secrets values ('qlinicpal_service_role_key', 'test-key-not-real')");
      expect(await run()).toMatchObject({ status: "requested", request_id: 1 });
      const calls = await client.query("select url, body, headers, timeout from net.calls");
      expect(calls.rows).toEqual([{ url: "https://example.test/functions/v1/send-reminders", body: {}, timeout: 120000,
        headers: { "Content-Type": "application/json", apikey: "test-key-not-real", Authorization: "Bearer test-key-not-real" } }]);
    } finally {
      await client.query("rollback");
      client.release();
    }
  });
});
