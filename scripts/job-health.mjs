// TD-277: turns the answer of `public.job_health()` into the text of a GitHub issue, or nothing when the database jobs
// are fine. Counts, times and secret names only, because the repository is public (docs/runbooks/error-monitoring.md).
// Usage: node scripts/job-health.mjs <answer file> <date> [project name]
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const JOBS = ["close-old-visits", "send-reminders"];

/** The problems found, one line each; empty when all is well. */
export function jobProblems(health) {
  if (!health || typeof health !== "object" || !Array.isArray(health.jobs) || !Array.isArray(health.secrets_missing)) {
    throw new Error("job-health: unexpected answer");
  }
  const out = [];
  if (!health.cron_available) {
    out.push("Supabase Cron is not turned on: no job runs (old visits stay open, no reminder is sent).");
    return out;
  }
  for (const name of JOBS) {
    const job = health.jobs.find((j) => j.name === name);
    if (!job || !job.scheduled) { out.push(`\`${name}\` is not scheduled.`); continue; }
    if (!job.active) out.push(`\`${name}\` is paused.`);
    if (job.failed > 0) out.push(`\`${name}\` failed **${job.failed}** time(s) of ${job.runs} run(s) in the last 24 hours.`);
    if (job.active && job.late) {
      out.push(`\`${name}\` has not succeeded since ${job.last_success_at ? job.last_success_at.slice(0, 16).replace("T", " ") + " UTC" : "it was scheduled"}.`);
    }
  }
  if (health.secrets_missing.length > 0) {
    out.push(`Vault secret(s) missing or empty: ${health.secrets_missing.map((s) => `\`${s}\``).join(", ")}. The reminder job does nothing until they are set.`);
  }
  const calls = health.reminder_calls;
  if (calls && calls.failed > 0) {
    out.push(`**${calls.failed}** of ${calls.total} call(s) to the send-reminders server function failed (error, timeout or not 2xx).`);
  }
  return out;
}

/** The issue text, or "" when there is nothing to report. */
export function jobHealthIssue(health, date, project) {
  const problems = jobProblems(health);
  if (problems.length === 0) return "";
  return [`On ${date}, the database jobs${project ? ` (${project})` : ""} need attention:`, "",
    ...problems.map((p) => `- ${p}`), "",
    "Run history: Supabase → Integrations → Cron → Jobs → (job) → History. What to do: `docs/runbooks/error-monitoring.md`."].join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file, date, project] = process.argv.slice(2);
  const text = readFileSync(file, "utf8");
  const issue = jobHealthIssue(JSON.parse(text), date, project);
  if (issue) console.log(issue);
}
