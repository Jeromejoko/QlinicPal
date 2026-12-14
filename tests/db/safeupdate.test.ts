import { afterAll, describe, expect, it } from "vitest";
import { asSuperuser, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

/*
 * Supabase's API loads the safeupdate extension: a DELETE or UPDATE without WHERE is refused ("DELETE requires a WHERE
 * clause"), even on a temporary table. The test database does not load it, so this checks the functions themselves:
 * every DELETE and UPDATE statement in our schemas has a WHERE. (Found in production on 14 December 2026: booking an
 * appointment failed because of one bare DELETE.)
 */
describe("no DELETE or UPDATE without WHERE (Supabase safeupdate)", () => {
  it("holds for every function in public, private and app", async () => {
    const fns = await asSuperuser<{ name: string; def: string }>(
      `select n.nspname || '.' || p.proname as name, pg_get_functiondef(p.oid) as def
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('public', 'private', 'app') and p.prokind = 'f' and p.prolang in
         (select oid from pg_language where lanname in ('plpgsql', 'sql'))`);
    expect(fns.rows.length).toBeGreaterThan(100);
    const bare: string[] = [];
    for (const { name, def } of fns.rows) {
      const body = def.replace(/--[^\n]*/g, " ");
      for (const statement of body.split(";")) {
        const s = statement.replace(/\s+/g, " ").trim();
        const m = /(?:^|\b(?:then|else|begin|loop|\$\$|\$function\$))\s*((?:delete from|update) [a-z_."]+.*)$/i.exec(s);
        if (m && !/\bwhere\b/i.test(m[1]!) && !/\bon conflict\b/i.test(s)) bare.push(`${name}: ${m[1]!.slice(0, 80)}`);
      }
    }
    expect(bare).toEqual([]);
  });
});
