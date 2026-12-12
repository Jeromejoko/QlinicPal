/*
 * Creates the demo clinic on a Supabase project (run by .github/workflows/demo-clinic.yml; docs/runbooks/demo-clinic.md).
 * Accounts are made with the service key (e-mail confirmed, no message sent); everything else is done by each person
 * signed in with their password, through the app's own server commands, exactly as in the browser.
 * The password and keys come from the environment and are never printed.
 *
 *   SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, DEMO_PASSWORD, [DEMO_TAG], [GITHUB_STEP_SUMMARY]
 *   node --experimental-strip-types scripts/demo-clinic/run.ts
 */
import { appendFileSync } from "node:fs";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { Json, seedDemoClinic, type Driver } from "./seed.ts";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const url = required("SUPABASE_URL");
const anonKey = required("SUPABASE_ANON_KEY");
const password = required("DEMO_PASSWORD");
if (password.length < 10) throw new Error("DEMO_PASSWORD must have at least 10 characters");
const admin = createClient(url, required("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false, autoRefreshToken: false } });

const emails = new Map<string, string>();
const sessions = new Map<string, SupabaseClient>();
async function as(userId: string): Promise<SupabaseClient> {
  const known = sessions.get(userId);
  if (known) return known;
  const client = createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await client.auth.signInWithPassword({ email: emails.get(userId)!, password });
  if (error) throw new Error(`sign-in failed for ${emails.get(userId)}: ${error.message}`);
  sessions.set(userId, client);
  return client;
}
const plain = (args: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(args).map(([k, v]) => [k, v instanceof Json ? v.value : v]));

const driver: Driver = {
  async createUser(email, fullName) {
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: fullName } });
    if (error) {
      throw new Error(`could not create ${email}: ${error.message}` +
        (/already/i.test(error.message) ? " (a demo clinic with these addresses exists: run again with another tag)" : ""));
    }
    emails.set(data.user.id, email);
    return data.user.id;
  },
  async call<T>(userId: string, fn: string, args: Record<string, unknown>) {
    const { data, error } = await (await as(userId)).rpc(fn, plain(args));
    if (error) throw new Error(`${fn}: ${error.message}`);
    return data as T;
  },
  async rows<T>(userId: string, fn: string, args: Record<string, unknown>) {
    const { data, error } = await (await as(userId)).rpc(fn, plain(args));
    if (error) throw new Error(`${fn}: ${error.message}`);
    return (data ?? []) as T[];
  },
};

const tag = (process.env.DEMO_TAG ?? "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 12);
const demo = await seedDemoClinic(driver, { tag, log: (line) => console.log(`✓ ${line}`) });

const lines = [
  `## Demo clinic created: ${demo.clinicName}`,
  "",
  `${demo.counts.patients} synthetic patients, ${demo.counts.visitsToday} visits today, ${demo.counts.appointments} appointments.`,
  "Every account uses the password saved in the `DEMO_PASSWORD` secret.",
  "",
  "| Role | E-mail |",
  "|---|---|",
  ...Object.entries(demo.users).map(([role, u]) => `| ${role} (${u.name}) | \`${u.email}\` |`),
];
console.log(lines.join("\n"));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join("\n")}\n`);
