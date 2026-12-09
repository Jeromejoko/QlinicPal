import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asServiceRole, asSuperuser, asUser, createUser, pool } from "./helpers";

/* TD-016: error reports, cleaned twice, readable by nobody signed in. docs/feature-specs/td-016-error-monitoring.md */
afterAll(async () => {
  await asSuperuser("delete from app_errors where fingerprint like 'test%'");
  await pool.end();
});

let person: string;
beforeAll(async () => {
  person = await createUser("Rapport Erreur");
});

const fp = () => `test${randomUUID().replace(/-/g, "").slice(0, 20)}`;
const report = (userId: string | null, values: Partial<Record<"kind" | "fingerprint" | "message" | "stack" | "route" | "version" | "browser", string>>) =>
  asUser(userId, "select public.report_client_error($1, $2, $3, $4, $5, $6, $7)", [
    values.kind ?? "screen", values.fingerprint ?? fp(), values.message ?? "TypeError: x is undefined", values.stack ?? null,
    values.route ?? "/patients", values.version ?? "abc1234", values.browser ?? "Chrome 131 mobile"]);
const row = async (fingerprint: string) =>
  (await asSuperuser<Record<string, string | number | null>>("select * from app_errors where fingerprint = $1", [fingerprint])).rows;

describe("error monitoring (TD-016)", () => {
  it("cleans what the browser sent: emails, quoted values, ids, numbers, the address's query", async () => {
    const f = fp();
    const id = randomUUID();
    await report(person, {
      fingerprint: f,
      message: `Error: duplicate for "Ngono Marie" (aline@example.test) phone 677123456 record ${id}\nsecond line with details`,
      stack: `at save (https://app.test/assets/Patient-abc.js:1:23456)\nat 'Ngono' 6771234567 ${id}`,
      route: `/patients/${id}/visits/12?q=Ngono#notes`,
    });
    const [stored] = await row(f);
    expect(stored!.message).toBe('Error: duplicate for "…" ([email]) phone # record :id');
    expect(stored!.stack).toBe('at save (https://app.test/assets/Patient-abc.js:1:23456)\nat "…" # :id');
    expect(stored!.route).toBe("/patients/:id/visits/:id");
    expect(JSON.stringify(stored)).not.toMatch(/Ngono|aline|677123456|details/);
  });

  it("counts the same error once per day, with how many times it happened", async () => {
    const f = fp();
    for (let i = 0; i < 3; i++) await report(person, { fingerprint: f });
    const rows = await row(f);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.occurrences).toBe(3);
  });

  it("refuses anonymous callers and unknown kinds, and keeps the browser and version fields plain", async () => {
    await expect(report(null, {})).rejects.toThrow(/permission denied/);
    await expect(report(person, { kind: "server_function" })).rejects.toThrow(/INVALID_REQUEST/);
    await expect(report(person, { fingerprint: "Not a fingerprint!" })).rejects.toThrow(/INVALID_REQUEST/);
    const f = fp();
    await report(person, { fingerprint: f, version: "abc<script>", browser: "Chrome <b>131</b>" });
    const [stored] = await row(f);
    expect(stored!.app_version).toBe("abcscript");
    expect(stored!.browser).toBe("Chrome b131b");
  });

  it("nobody signed in can read or change the list", async () => {
    await expect(asUser(person, "select * from app_errors")).rejects.toThrow(/permission denied/);
    await expect(asUser(person, "delete from app_errors")).rejects.toThrow(/permission denied/);
    await expect(asUser(null, "select * from app_errors")).rejects.toThrow(/permission denied/);
    // Server functions report with their service-role key: their name and the error's type, counted per day.
    await expect(asUser(person, "select public.report_server_error('invite-staff', 'TypeError')")).rejects.toThrow(/permission denied/);
    for (let i = 0; i < 2; i++) await asServiceRole("select public.report_server_error('invite-staff', 'TypeError <x@y.cm>')");
    const server = await asSuperuser<{ message: string; occurrences: number }>(
      "select message, occurrences from app_errors where kind = 'server_function' and day = current_date");
    expect(server.rows).toEqual([{ message: "invite-staff: TypeError xy.cm", occurrences: 2 }]);
    await asSuperuser("delete from app_errors where kind = 'server_function'");
  });

  it("stops adding new kinds after 500 in a day, and forgets rows older than 90 days", async () => {
    await asSuperuser(`insert into app_errors (day, fingerprint, kind, message) values (current_date - 91, 'testold', 'screen', 'old')`);
    await asSuperuser(`insert into app_errors (fingerprint, kind, message)
      select 'testfill' || g, 'screen', 'filler' from generate_series(1, 500 - (select count(*)::int from app_errors where day = current_date)) g`);
    const f = fp();
    await report(person, { fingerprint: f });
    expect(await row(f)).toHaveLength(0);
    await asSuperuser("delete from app_errors where fingerprint like 'testfill%'");
    await report(person, { fingerprint: f });
    expect(await row(f)).toHaveLength(1);
    expect(await row("testold")).toHaveLength(0);
  });
  it("gives the daily check counts only, and only to the service key (TD-181)", async () => {
    type Summary = { kinds: number; total: number; new_kinds: number };
    const summary = async () => (await asServiceRole<{ s: Summary }>("select public.error_summary() as s")).rows[0]!.s;
    await expect(asUser(person, "select public.error_summary()")).rejects.toThrow(/permission denied/);
    await expect(asUser(null, "select public.error_summary()")).rejects.toThrow(/permission denied/);
    const before = await summary();
    const [fresh, seen] = [fp(), fp()];
    await asSuperuser(`insert into app_errors (fingerprint, kind, message, occurrences) values ($1, 'screen', 'a', 3), ($2, 'screen', 'b', 2)`,
      [fresh, seen]);
    await asSuperuser(`insert into app_errors (day, last_seen_at, fingerprint, kind, message) values
      (current_date - 5, now() - interval '5 days', $1, 'screen', 'b')`, [seen]);
    const after = await summary();
    expect(after).toEqual({ kinds: before.kinds + 2, total: before.total + 5, new_kinds: before.new_kinds + 1 });
    expect(Object.keys(after).sort()).toEqual(["kinds", "new_kinds", "total"]);
  });
});
