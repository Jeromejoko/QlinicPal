// TD-183 (TD-187: skipped on a project without custom SMTP): puts the sign-in email templates of supabase/templates/ into a Supabase project, so the project never drifts
// from the reviewed files. Run by .github/workflows/deploy-database.yml after the migrations (docs/runbooks/email-templates.md).
//
//   node scripts/email-templates.mjs push    set the six subjects and bodies on the project
//   node scripts/email-templates.mjs check   only compare: lists the templates that differ, exits 1 if any
//
// Settings come from the environment: SUPABASE_ACCESS_TOKEN, SUPABASE_PROJECT_REF. Only template names are printed.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const DIR = new URL("../supabase/templates/", import.meta.url);
const API = "https://api.supabase.com/v1/projects";

/** The Management API fields for the templates: mailer_subjects_<key> and mailer_templates_<key>_content. */
export function authConfig(dir = DIR) {
  const subjects = JSON.parse(readFileSync(new URL("subjects.json", dir), "utf8"));
  const config = {};
  for (const [key, { subject }] of Object.entries(subjects)) {
    config[`mailer_subjects_${key}`] = subject;
    config[`mailer_templates_${key}_content`] = readFileSync(new URL(`${key}.html`, dir), "utf8");
  }
  return config;
}

/** The template keys whose subject or body on the project differ from the files. */
export function differences(wanted, current) {
  const keys = new Set();
  for (const [field, value] of Object.entries(wanted)) {
    if ((current[field] ?? "").trim() !== value.trim()) keys.add(field.replace(/^mailer_(subjects|templates)_|_content$/g, ""));
  }
  return [...keys].sort();
}

async function call(method, ref, token, body, fetchImpl) {
  const response = await fetchImpl(`${API}/${ref}/config/auth`, {
    method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  // The body of an error can repeat the request: only the status is shown.
  if (!response.ok) throw new Error(`Supabase answered HTTP ${response.status} to ${method} config/auth`);
  return response.json();
}

// Supabase accepts template changes only on a project with custom SMTP (TD-187).
export function hasCustomSmtp(current) {
  return typeof current?.smtp_host === "string" && current.smtp_host.trim() !== "";
}

export async function run(command, { ref, token, fetchImpl = fetch, dir = DIR }) {
  const wanted = authConfig(dir);
  const current = await call("GET", ref, token, null, fetchImpl);
  const before = differences(wanted, current);
  if (command === "check") return { differ: before };
  if (command !== "push") throw new Error(`unknown command ${command}`);
  // Without custom SMTP the PATCH answers HTTP 400: skip it rather than fail the deploy.
  if (!hasCustomSmtp(current)) return { skipped: true, differ: before };
  if (before.length > 0) await call("PATCH", ref, token, wanted, fetchImpl);
  return { updated: before };
}

function need(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const command = process.argv[2] ?? "check";
  run(command, { ref: need("SUPABASE_PROJECT_REF"), token: need("SUPABASE_ACCESS_TOKEN") }).then((r) => {
    if (r.skipped) {
      // A GitHub Actions notice: shown on the run's summary, the step stays green.
      console.log("::notice title=Sign-in email templates skipped::This project has no custom SMTP, and Supabase allows template changes only with custom SMTP. Its sign-in emails keep Supabase's default text (TD-187).");
      return;
    }
    if (r.differ) {
      console.log(r.differ.length ? `Different on the project: ${r.differ.join(", ")}.` : "All six email templates match.");
      process.exit(r.differ.length ? 1 : 0);
    }
    console.log(r.updated.length ? `Email templates updated: ${r.updated.join(", ")}.` : "Email templates already up to date.");
  }).catch((error) => {
    console.error(`email-templates: ${error.message}`);
    process.exit(1);
  });
}
