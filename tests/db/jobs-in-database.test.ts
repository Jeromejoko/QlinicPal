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

  // TD-277: what the daily error check reads. Counts, times and secret names only.
  const health = (client: { query: typeof pool.query }) =>
    client.query<{ r: Record<string, unknown> }>("select public.job_health() as r").then((r) => r.rows[0]!.r);

  it("job health: says Cron is missing here, and that both secrets are missing", async () => {
    expect(await asServiceRole<{ r: unknown }>("select public.job_health() as r").then((r) => r.rows[0]!.r)).toEqual({
      cron_available: false, jobs: [], secrets_missing: ["qlinicpal_project_url", "qlinicpal_service_role_key"], reminder_calls: null });
  });

  it("job health: only the service key reads it", async () => {
    const c = await createClinic("JobHealth");
    await expect(asUser(c.owner, "select public.job_health()")).rejects.toThrow(/permission denied/);
    await expect(asUser(null, "select public.job_health()")).rejects.toThrow(/permission denied/);
  });

  it("job health: failed and late runs, a missing job, an empty secret, failed reminder calls", async () => {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query(`create schema cron; create schema vault; create schema net;
        create table cron.job (jobid bigint primary key, jobname text, active boolean);
        create table cron.job_run_details (runid bigserial primary key, jobid bigint, status text, start_time timestamptz,
                                           end_time timestamptz, return_message text);
        create table vault.decrypted_secrets (name text primary key, decrypted_secret text);
        create table net._http_response (id bigint primary key, status_code integer, error_msg text, timed_out boolean,
                                         created timestamptz);`);
      // Only close-old-visits is scheduled: one success 20 minutes ago, one failure, one run from two days ago.
      await client.query(`insert into cron.job values (1, 'close-old-visits', true);
        insert into cron.job_run_details (jobid, status, start_time, end_time, return_message) values
          (1, 'succeeded', now() - interval '20 minutes', now() - interval '19 minutes', 'ok'),
          (1, 'failed', now() - interval '50 minutes', now() - interval '50 minutes', 'ERROR: not a patient message'),
          (1, 'succeeded', now() - interval '2 days', now() - interval '2 days', 'ok');
        insert into vault.decrypted_secrets values ('qlinicpal_project_url', 'https://example.test'),
                                                   ('qlinicpal_service_role_key', '');
        insert into net._http_response values (1, 200, null, false, now() - interval '1 hour'),
          (2, 500, null, false, now() - interval '30 minutes'), (3, null, 'timeout', true, now() - interval '10 minutes'),
          (4, 500, null, false, now() - interval '3 days');`);
      const r = await health(client);
      expect(r).toMatchObject({
        cron_available: true, secrets_missing: ["qlinicpal_service_role_key"], reminder_calls: { total: 3, failed: 2 },
        jobs: [
          { name: "close-old-visits", scheduled: true, active: true, runs: 2, failed: 1, late: false },
          { name: "send-reminders", scheduled: false, active: false, runs: 0, failed: 0, last_success_at: null, late: true },
        ] });
      // No job message leaves the database.
      expect(JSON.stringify(r)).not.toContain("message");
      expect(JSON.stringify(r)).not.toContain("example.test");

      // Late: close-old-visits has not succeeded for 3 hours; a paused job is late too.
      await client.query(`update cron.job_run_details set end_time = now() - interval '3 hours' where status = 'succeeded';
        insert into cron.job values (2, 'send-reminders', false);
        insert into cron.job_run_details (jobid, status, start_time, end_time) values
          (2, 'succeeded', now() - interval '5 minutes', now() - interval '5 minutes');
        update vault.decrypted_secrets set decrypted_secret = 'test-key-not-real';`);
      expect(await health(client)).toMatchObject({ secrets_missing: [],
        jobs: [{ name: "close-old-visits", late: true }, { name: "send-reminders", scheduled: true, active: false, late: true }] });
    } finally {
      await client.query("rollback");
      client.release();
    }
  });
});
