import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL ?? "postgres://postgres@127.0.0.1:54329/postgres";
export const TEST_DB = "qlinicpal_test";

/** Recreate the test database: Supabase stand-in first, then every migration in order. */
export default async function setup(): Promise<void> {
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`drop database if exists ${TEST_DB} with (force)`);
  await admin.query(`create database ${TEST_DB}`);
  await admin.end();

  const url = new URL(ADMIN_URL);
  url.pathname = `/${TEST_DB}`;
  const db = new pg.Client({ connectionString: url.toString() });
  await db.connect();
  await db.query(readFileSync("tests/db/supabase-stub.sql", "utf8"));
  const dir = "supabase/migrations";
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    await db.query("begin");
    await db.query(readFileSync(join(dir, file), "utf8"));
    await db.query("commit");
  }
  await db.query(readFileSync("tests/db/undecided-visits.sql", "utf8"));
  await db.end();
}
